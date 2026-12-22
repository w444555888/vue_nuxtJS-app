import { errorResponse } from "./responseHandler.js";

// 允許發送 Cookie 驗證請求的前端來源；多個網址以逗號分隔。
const trustedOrigins = new Set(
  (process.env.CORS_ORIGIN || "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);



/**
 * 防止 Cookie 型 CSRF。
 *
 * 套用在 auth 相關的敏感路由（註冊、登入、Refresh、登出），
 * 只允許受信任的前端來源呼叫。Access Token 使用 Authorization 標頭的
 * 其他業務路由通常不需要套用此 middleware。
 */
export const requireTrustedOrigin = (req, res, next) => {
  const origin = req.get("Origin");

  if (origin && trustedOrigins.has(origin)) {
    return next();
  }

  return errorResponse(res, "不允許的請求來源", 403);
};
