import { containsFuzzyStockIntent, containsStockSymbol } from "./intent.js";

const STOCK_SESSION_END_REGEX = /^(結束|結束對話|結束股票對話|停止|停止股票對話|先這樣|不用了|bye|end|stop|quit)$/i;
const STOCK_SESSION_RESET_REGEX = /^(重置|重置對話|重置股票對話|清除股票對話|reset)$/i;

export const isStockSessionEndMessage = (content) => STOCK_SESSION_END_REGEX.test(String(content || "").trim());
export const isStockSessionResetMessage = (content) => STOCK_SESSION_RESET_REGEX.test(String(content || "").trim());

/**
 * 觸發判定不直接讀取會話儲存，避免綁定特定層（L1/L2）。
 * - 第二參數可直接傳 boolean（建議新用法）。
 * - 舊呼叫若傳 roomId 字串，會視為無活躍會話，仍保持相容。
 */
export const shouldTriggerStockAi = (content, roomIdOrHasActiveSession = null, hasActiveSessionOverride = null) => {
  const text = String(content || "").trim();
  if (!text) return false;

  const hasActiveSession = typeof hasActiveSessionOverride === "boolean"
    ? hasActiveSessionOverride
    : typeof roomIdOrHasActiveSession === "boolean"
    ? roomIdOrHasActiveSession
    : false;
  if (isStockSessionEndMessage(text) || isStockSessionResetMessage(text)) {
    return hasActiveSession;
  }
  if (hasActiveSession) return true;

  return containsStockSymbol(text) || containsFuzzyStockIntent(text);
};
