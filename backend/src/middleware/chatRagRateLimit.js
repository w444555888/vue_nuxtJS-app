import { errorResponse } from "../utils/responseHandler.js";

const WINDOW_MS = 60 * 1000;
const configuredLimit = Number.parseInt(process.env.CHAT_RAG_SEARCH_LIMIT_PER_MINUTE || "", 10);
const MAX_REQUESTS = Number.isInteger(configuredLimit) && configuredLimit > 0
  ? Math.min(configuredLimit, 60)
  : 10;
const requestsByUser = new Map();

/** Limits expensive RAG searches per authenticated user and process. */
export const chatRagRateLimit = (req, res, next) => {
  const userId = req.user?.id;
  if (!Number.isInteger(userId) || userId <= 0) {
    return errorResponse(res, "請先登入", 401);
  }

  const now = Date.now();
  const currentWindow = requestsByUser.get(userId);
  if (!currentWindow || now - currentWindow.startedAt >= WINDOW_MS) {
    requestsByUser.set(userId, { startedAt: now, count: 1 });
    return next();
  }

  if (currentWindow.count >= MAX_REQUESTS) {
    const retryAfterSeconds = Math.ceil((WINDOW_MS - (now - currentWindow.startedAt)) / 1000);
    res.set("Retry-After", String(retryAfterSeconds));
    return errorResponse(res, "搜尋次數過多，請稍後再試", 429);
  }

  currentWindow.count += 1;
  return next();
};
