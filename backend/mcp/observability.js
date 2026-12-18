import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const contextStorage = new AsyncLocalStorage();
const observedClients = new WeakSet();

// 只用於日誌關聯，不傳入模型或 FinMind 查詢參數。
export const withFinMindMcpLogContext = (context, callback) => contextStorage.run(context, callback);

export const redactMcpLogText = (value) => {
  let text = String(value ?? "");
  for (const [name, secret] of Object.entries(process.env)) {
    if (secret && /TOKEN|SECRET|PASSWORD|API_KEY|DATABASE_URL|CLOUDINARY_URL/i.test(name)) {
      text = text.replaceAll(secret, "[redacted]");
    }
  }
  return text.replace(/([?&](?:token|api_key|access_token)=)[^&\s"']+/gi, "$1[redacted]");
};

const serialize = (value) => {
  try {
    return redactMcpLogText(JSON.stringify(value, function (key, item) {
      if (/^(?:token|access_token|api_key|apiKey|password|secret|authorization)$/i.test(key)) return "[redacted]";
      if (key === "blob" || (key === "data" && ["image", "audio"].includes(this?.type))) return "[binary omitted]";
      return item;
    }) ?? "null");
  } catch {
    return "[unserializable]";
  }
};

const contentLoggingEnabled = () => {
  const flag = process.env.FINMIND_MCP_LOG_CONTENT;
  return flag === undefined ? process.env.NODE_ENV !== "production" : /^(1|true)$/i.test(flag);
};

const preview = (value) => {
  const text = serialize(value);
  const configured = Number(process.env.FINMIND_MCP_LOG_MAX_CHARS);
  const limit = Number.isInteger(configured) && configured > 0 ? Math.min(configured, 32_000) : 8_000;
  return { text: text.slice(0, limit), totalChars: text.length, truncated: text.length > limit };
};

// 原始 MCP 回應先記錄，再交給 LangChain adapter；不變更結果、不攔截原始錯誤。
export const attachFinMindMcpLogging = (client, logger) => {
  if (observedClients.has(client)) return client;
  observedClients.add(client);
  const originalCallTool = client.callTool.bind(client);
  const emit = (level, fields) => {
    try {
      logger[level](`MCP_TOOL ${serialize(fields)}`);
    } catch {
      // 日誌服務失敗不得造成工具重試或取代原始結果。
    }
  };

  client.callTool = async (...args) => {
    const startedAt = Date.now();
    const context = contextStorage.getStore() || {};
    const common = { roomId: context.roomId, requestId: context.requestId, callId: randomUUID(), tool: args[0]?.name };
    emit("info", { ...common, event: "finmind_tool_started", arguments: preview(args[0]?.arguments || {}) });
    try {
      const result = await originalCallTool(...args);
      const content = Array.isArray(result?.content) ? result.content : [];
      emit(result?.isError ? "warn" : "info", {
        ...common,
        event: "finmind_tool_completed",
        durationMs: Date.now() - startedAt,
        isError: result?.isError === true,
        contentCount: content.length,
        contentTypes: content.map((item) => item?.type || "unknown"),
        textChars: content.reduce((total, item) => total + (typeof item?.text === "string" ? item.text.length : 0), 0),
        hasStructuredContent: result?.structuredContent !== undefined,
        resultPreview: contentLoggingEnabled() ? preview(result) : undefined,
      });
      return result;
    } catch (error) {
      emit("error", {
        ...common, event: "finmind_tool_failed", durationMs: Date.now() - startedAt,
        errorName: error?.name || "Error", errorCode: error?.code ?? null,
        errorMessage: preview(error?.message || String(error)),
      });
      throw error;
    }
  };
  return client;
};