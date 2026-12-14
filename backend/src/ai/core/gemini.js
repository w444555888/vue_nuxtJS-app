let geminiClientPromise;

export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";


export const extractGeminiText = (response) => {
  const parts = response?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return typeof response?.text === "string" ? response.text.trim() : "";
  }

  return parts
    .filter((part) => !part?.thought && typeof part?.text === "string")
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("\n")
    .trim();
};


export const getGeminiClient = async () => {
  if (!geminiClientPromise) {
    geminiClientPromise = (async () => {
      const apiKey = process.env.GOOGLE_API_KEY;
      if (!apiKey?.trim()) {
        throw new Error("缺少 GOOGLE_API_KEY，請在後端環境變數中設定 Google AI Studio API key");
      }
      const { GoogleGenAI } = await import("@google/genai");
      return new GoogleGenAI({ apiKey });
    })().catch((error) => {
      geminiClientPromise = undefined;
      throw error;
    });
  }
  return geminiClientPromise;
};


// 依據官方 SDK ApiError.status 
const RETRYABLE_HTTP_STATUSES = new Set([
  408, // Request Timeout
  429, // Too Many Requests
  500, // Internal Server Error
  502, // Bad Gateway
  503, // Service Unavailable
  504, // Gateway Timeout
]);


// 是否為合法 HTTP Status。
const toHttpStatus = (value) => {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || !/^\d{3}$/.test(value.trim()))
  ) {
    return null;
  }

  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : null;
};


// 官方 @google/genai 的 ApiError 主要使用：
// error.name    -> ApiError
// error.message -> 錯誤訊息
// error.status  -> HTTP Status
// 共用核心統一解析；各功能自行決定使用者文案。
export const parseGeminiError = (error) => {
  const rawMessage =
    error instanceof Error
      ? error.message
      : String(error ?? "Unknown Gemini error");

  // 優先使用官方 SDK 提供的 HTTP Status。
  let httpStatus = toHttpStatus(error?.status);
  let codeName = "";
  let message = rawMessage;

  // 部分錯誤訊息可能包含 Google API JSON 格式。
  try {
    const parsed = JSON.parse(rawMessage);
    const apiError = parsed?.error ?? parsed;

    if (apiError && typeof apiError === "object") {
      // SDK 沒有提供 Status 時，才使用 JSON 內的 code
      httpStatus ??= toHttpStatus(apiError.code);
      codeName = String(apiError.status ?? "").toLowerCase();
      message = String(apiError.message ?? rawMessage);
    }
  } catch {

  }

  return {
    httpStatus,
    codeName,
    message,
  };
};


// 是否為暫時性錯誤
export const isTransientGeminiOverload = (error) => {
  const { httpStatus, codeName, message } = parseGeminiError(error);
  const errorText = `${codeName} ${message}`.toLowerCase();

  return (
    RETRYABLE_HTTP_STATUSES.has(httpStatus) ||
    /resource_exhausted|unavailable|deadline_exceeded|too_many_requests|rate_limit_exceeded|high demand/i.test(
      errorText
    )
  );
};


// 等待指定毫秒數。
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// 最多請求兩次：第一次請求 + 一次重試。
const GEMINI_MAX_ATTEMPTS = 2;
// 退避的起始等待時間。
const GEMINI_RETRY_BASE_DELAY_MS = 1000;
// 退避的最大等待時間。
const GEMINI_RETRY_MAX_DELAY_MS = 8000;


// 等待範圍逐步加倍」的方式就是 Exponential Backoff，指數退避
const getRetryDelay = (attempt) => {
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new Error("attempt 必須是大於等於 0 的整數");
  }

  // 最大等待時間。
  const maxDelay = Math.min(
    GEMINI_RETRY_BASE_DELAY_MS * 2 ** attempt,
    GEMINI_RETRY_MAX_DELAY_MS
  );

  return Math.floor(Math.random() * maxDelay);
};

// 監控回呼失敗不能影響 Gemini API 的執行結果。
const notifyObservability = async (callback, payload) => {
  if (typeof callback !== "function") return;

  try {
    await callback(payload);
  } catch (error) {
    console.error("[Gemini Observability Error]", error);
  }
};

// 取得 Gemini Token 使用量。
const getGeminiTokenUsage = (result) => {
  const usage = result?.usageMetadata || {};

  return {
    inputTokens: usage.promptTokenCount ?? null,
    outputTokens: usage.candidatesTokenCount ?? null,
    totalTokens: usage.totalTokenCount ?? null,
  };
};

/**
 * 生成 AI 文字。
 * @param {Array} contents - 內容陣列。
 * @param {Object} config - 配置。
 * @param {Object} observability - 觀測回呼。
 * @returns {Promise<string>} 生成的文字。
 */
export const generateAiText = async (contents, config = {}, observability = {}) => {
  const ai = await getGeminiClient();
  const startedAt = Date.now();

  let result;
  let attempts = 0;

  for (let attempt = 0; attempt < GEMINI_MAX_ATTEMPTS; attempt += 1) {
    attempts = attempt + 1;

    try {
      result = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents,
        config,
      });

      break;
    } catch (error) {
      const isLastAttempt = attempt === GEMINI_MAX_ATTEMPTS - 1;

      // 最後一次請求失敗，或錯誤不可重試，就直接拋出。
      if (isLastAttempt || !isTransientGeminiOverload(error)) {
        const { httpStatus, codeName, message } =
          parseGeminiError(error);

        await notifyObservability(observability.onError, {
          latencyMs: Date.now() - startedAt,
          attempts,
          httpStatus,
          errorCode:
            error?.code || error?.status || codeName || null,
          errorMessage: message,
        });

        throw error;
      }

      await wait(getRetryDelay(attempt));
    }
  }


  const text = extractGeminiText(result);

  await notifyObservability(observability.onSuccess, {
    ...getGeminiTokenUsage(result),
    latencyMs: Date.now() - startedAt,
    attempts,
  });

  return text;
};
