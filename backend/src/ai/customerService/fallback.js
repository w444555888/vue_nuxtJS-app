export const buildFallbackReply = (mainMessage, subMessage) => [mainMessage, subMessage || "若問題緊急，請聯絡技術客服：w444555888w@gmail.com"].join("\n");

// 只負責客服文案，錯誤結構由 Gemini 共用核心解析。
export const getCustomerServiceFallback = ({ httpStatus: status, codeName, message }) => {
  const errorText = `${codeName} ${message}`;
  if ([401, 403].includes(status) || /UNAUTHENTICATED|PERMISSION_DENIED|leaked/i.test(errorText)) {
    return buildFallbackReply("AI 客服目前暫時無法連線（模型金鑰需要更新），請稍後再試。");
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|Quota exceeded|rate-limits/i.test(errorText)) {
    return buildFallbackReply("AI 客服目前請求量已達上限，暫時無法立即回覆。", "請稍候約 1 分鐘後再試一次。");
  }
  if (status === 504 || /DEADLINE_EXCEEDED|timeout|超時/i.test(errorText)) {
    return buildFallbackReply("AI 客服處理時間過長，請稍後再試。", "建議嘗試以更簡潔的方式重新提問。");
  }
  if ([500, 503].includes(status)) {
    return buildFallbackReply("AI 客服服務目前維護中，暫時無法提供協助。", "請稍候片刻後再試一次。");
  }
  if (status === 400 && /INVALID_ARGUMENT|FAILED_PRECONDITION|格式錯誤|國家\/地區/i.test(errorText)) {
    return buildFallbackReply("AI 客服配置需要更新，服務暫時無法使用。");
  }
  return null;
};