import { randomUUID } from "node:crypto";
import logger from "../../utils/logger.js";
import { GEMINI_MODEL, generateAiText, isTransientGeminiOverload, parseGeminiError } from "../core/gemini.js";
import { SYSTEM_PROMPT } from "./prompt.js";
import { buildFallbackReply, getCustomerServiceFallback } from "./fallback.js";

const createError = (message, status = 400) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

export const getAiChatResponse = async (message, _options = {}) => {
  if (!message || typeof message !== "string" || message.trim().length === 0) {
    throw createError("訊息內容不能為空", 400);
  }
  if (message.length > 1000) {
    throw createError("訊息長度不能超過 1000 個字元", 400);
  }

  const requestId = randomUUID();

  try {
    const responseText = await generateAiText(
      `${SYSTEM_PROMPT}\n\n用戶問題：${message}`,
      {},
      {
        onSuccess: (metrics) => {
          logger.info(`LLM_METRIC ${JSON.stringify({
            event: "customer_service_completed",
            feature: "customer_service",
            requestId,
            model: GEMINI_MODEL,
            ...metrics,
          })}`);
        },
        onError: ({ latencyMs, attempts, httpStatus, errorCode }) => {
          logger.error(`LLM_METRIC ${JSON.stringify({
            event: "customer_service_failed",
            feature: "customer_service",
            requestId,
            model: GEMINI_MODEL,
            latencyMs,
            attempts,
            httpStatus,
            errorCode,
          })}`);
        },
      },
    );

    return { message: responseText, stockData: null, timestamp: new Date() };
  } catch (error) {
    const parsedError = parseGeminiError(error);
    logger.error("Gemini 客服 API 錯誤", {
      requestId,
      feature: "customer_service",
      status: parsedError.httpStatus,
      errorCode: error?.code || error?.errorCode || parsedError.codeName || null,
    });
    const fallback = getCustomerServiceFallback(parsedError);
    if (fallback) return { message: fallback, stockData: null, timestamp: new Date() };
    if (isTransientGeminiOverload(error)) {
      return {
        message: buildFallbackReply("AI 客服目前請求量較高，請稍後再試。"),
        stockData: null,
        timestamp: new Date(),
      };
    }
    throw error;
  }
};