import { ChatGoogle } from "@langchain/google/node";
import { createMiddleware, modelRetryMiddleware, toolRetryMiddleware } from "langchain";
import { GEMINI_MODEL } from "../../core/gemini.js";

export const STOCK_AGENT_LIMITS = Object.freeze({
  modelAttempts: 24,
  toolAttempts: 30,
  mcpQueries: 64,
  delegatedTasks: 6,
  parallelTasks: 3,
  recursionLimit: 32,
  timeoutMs: 120_000,
});

export const createStockModel = () => {
  const apiKey = process.env.GOOGLE_API_KEY;
  if (!apiKey?.trim()) throw new Error("缺少 GOOGLE_API_KEY，無法啟動股票 LangChain Agent");
  // 所有模型重試交給 middleware，避免 SDK 和 agent 層重複重試。
  return new ChatGoogle({ model: GEMINI_MODEL, apiKey, maxRetries: 0 });
};

export const getStockErrorStatus = (error) => {
  const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
};

export const isRetryableStockError = (error) => {
  if (["AbortError", "TimeoutError", "StockAgentLimitError"].includes(error?.name)) return false;
  const status = getStockErrorStatus(error);
  if (status !== null) return [408, 429, 500, 502, 503, 504].includes(status);
  const code = error?.code ?? error?.cause?.code;
  // MCP adapter 會把 transport 錯誤包成 ToolException，可能只留下文字。
  if (error?.name === "ToolException") {
    const message = error.message || "";
    const wrappedStatus = message.match(/\bHTTP(?:\s+status)?\s*[:=]?\s*(\d{3})\b/i);
    if (wrappedStatus) return [408, 429, 500, 502, 503, 504].includes(Number(wrappedStatus[1]));
    if (/\bECONNRESET\b|\bETIMEDOUT\b|\bEAI_AGAIN\b/i.test(message)) return true;
  }
  return ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN"].includes(code) ||
    /resource_exhausted|rate_limit_exceeded|service unavailable|high demand/i.test(error?.message || "");
};

export const stockAgentLimitError = (message) => {
  const error = new Error(message);
  error.name = "StockAgentLimitError";
  return error;
};

export const extractStockAgentText = (result) => {
  const last = result?.messages?.at(-1);
  // 只記錄結構、停止原因與計數，不記錄對話原文、工具資料或模型思考內容。
  const responseError = (message) => {
    const error = new Error(message);
    error.name = "StockAgentResponseError";
    const metadata = last?.response_metadata || {};
    const blocks = Array.isArray(last?.content) ? last.content : [];
    const messages = Array.isArray(result?.messages) ? result.messages : [];
    error.diagnostics = {
      messageType: last?.getType?.() || null,
      contentType: Array.isArray(last?.content) ? "array" : typeof last?.content,
      contentLength: typeof last?.content === "string" ? last.content.length : null,
      blockCount: blocks.length,
      blockTypes: [...new Set(blocks.map((block) => typeof block === "string"
        ? "string" : String(block?.type || "unknown").slice(0, 40)))],
      thoughtBlockCount: blocks.filter((block) => block?.thought || block?.type === "reasoning").length,
      toolCallCount: last?.tool_calls?.length || 0,
      // 安裝的 @langchain/google 使用 snake_case；additional_kwargs 保留原始名稱。
      finishReason: metadata.finish_reason ?? metadata.finishReason ?? last?.additional_kwargs?.finishReason ?? null,
      normalizedFinishReason: metadata.normalized_finish_reason ?? null,
      toolResultCount: messages.filter((item) => item.getType?.() === "tool").length,
      toolErrorCount: messages.filter((item) => item.getType?.() === "tool" && item.status === "error").length,
    };
    return error;
  };
  if (last?.getType?.() !== "ai" || last.tool_calls?.length) {
    throw responseError("股票 Agent 未完成最終回答");
  }
  const text = typeof last.content === "string"
    ? last.content
    : (Array.isArray(last.content) ? last.content : [])
      .filter((block) => block?.type === "text" && !block.thought && typeof block.text === "string")
      .map((block) => block.text)
      .join("\n");
  if (!text.trim()) throw responseError("股票 Agent 回傳空白回答");
  return text.trim();
};

export const createStockMetrics = () => ({
  attempts: 0, modelCalls: 0, toolAttempts: 0, delegatedTasks: 0,
  mcpQueries: 0,
  inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReported: false,
});

export const reserveStockToolAttempt = (metrics) => {
  if (metrics.toolAttempts >= STOCK_AGENT_LIMITS.toolAttempts) throw stockAgentLimitError("股票 Agent 已達工具呼叫上限");
  metrics.toolAttempts += 1;
};

export const reserveStockMcpQuery = (metrics) => {
  if (metrics.mcpQueries >= STOCK_AGENT_LIMITS.mcpQueries) throw stockAgentLimitError("股票 Agent 已達 MCP 查詢上限");
  metrics.mcpQueries += 1;
};

// 每個請求共享預算與統計，但不共享主／子代理的 messages state。
export const createStockMiddleware = (metrics, tools) => {
  const budget = createMiddleware({
    name: "StockCallBudgetAndMetrics",
    wrapModelCall: async (request, handler) => {
      if (metrics.attempts >= STOCK_AGENT_LIMITS.modelAttempts) {
        throw stockAgentLimitError("股票 Agent 已達模型呼叫上限");
      }
      metrics.attempts += 1;
      const response = await handler(request);
      metrics.modelCalls += 1;
      // 結構化輸出回傳 state update，原始 AIMessage（含 usage）在 messages 內，最後一則可能是框架合成訊息。
      const usage = response.usage_metadata ?? response.messages?.findLast((message) => message.getType?.() === "ai" && message.usage_metadata)?.usage_metadata;
      if (usage) {
        metrics.usageReported = true;
        metrics.inputTokens += usage.input_tokens ?? 0;
        metrics.outputTokens += usage.output_tokens ?? 0;
        metrics.totalTokens += usage.total_tokens ?? 0;
      }
      return response;
    },
    wrapToolCall: async (request, handler) => {
      reserveStockToolAttempt(metrics);
      if (tools.some((item) => item.name === request.toolCall?.name)) reserveStockMcpQuery(metrics);
      return handler(request);
    },
  });

  const retryOptions = {
    maxRetries: 1,
    initialDelayMs: 1000,
    maxDelayMs: 8000,
    backoffFactor: 2,
    jitter: true,
    retryOn: isRetryableStockError,
    onFailure: "error",
  };
  // 第一個 wrapper 在外層：retry 的每次嘗試都必須經過內層 budget。
  return [
    modelRetryMiddleware(retryOptions),
    toolRetryMiddleware({ ...retryOptions, tools: tools.map((item) => item.name) }),
    budget,
  ];
};

export const notifyStockObservability = async (callback, metrics) => {
  if (typeof callback !== "function") return;
  try {
    await callback(metrics);
  } catch (error) {
    console.error("[Stock Agent Observability Error]", error);
  }
};