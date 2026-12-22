import "dotenv/config";
import express from "express";
import cors from "cors";
import http from "http";
import cookieParser from "cookie-parser";
import { Server as SocketIO } from "socket.io";
import jwt from "jsonwebtoken";
import morgan from "morgan";
import logger from "./utils/logger.js";
import performanceMiddleware from "./middleware/performance.js";
import socketHandler from "./socket.js";
import authRoutes from "./routes/auth.js";
import chatRoutes from "./routes/chat.js";
import friendsRoutes from "./routes/friends.js";
import profileRoutes from "./routes/profile.js";
import aiRoutes from "./routes/ai.js";
import { getMCPClient } from "../mcp/client.js";

const app = express();
const server = http.createServer(app);
const corsOrigin = process.env.CORS_ORIGIN || "http://localhost:3000";

const normalizedOrigins = corsOrigin.split(",").map((origin) => origin.trim()).filter(Boolean);
const corsOriginValue = normalizedOrigins.length === 1 ? normalizedOrigins[0] : normalizedOrigins;

// Socket.IO 與 HTTP 共用同一個 server，會自動從 polling 升級到 WebSocket。
const io = new SocketIO(server, {
  cors: {
    origin: corsOriginValue,
    methods: ["GET", "POST"],
    credentials: true,
  },
  // 連線狀態恢復2分鐘，若斷線超過2分鐘則視為新連線，無法恢復斷線期間的事件。
  connectionStateRecovery: {
    maxDisconnectionDuration: 2 * 60 * 1000,
    skipMiddlewares: false,
  },
});

app.set("io", io);

io.engine.on("connection_error", (err) => {
  const headers = err.req?.headers || {};
  const safeHeaders = {
    ...headers,
    authorization: headers.authorization ? "[redacted]" : undefined,
    cookie: headers.cookie ? "[redacted]" : undefined,
  };

  logger.error(`[WS 連線異常] ${err.message} (code: ${err.code})`, {
    url: err.req?.url,
    ip: err.req?.socket?.remoteAddress,
    transport: err.req?._query?.transport,
    context: err.context,
    headers: safeHeaders,
  });
});

// 使用 Morgan - HTTP Request Logger 
app.use(morgan(':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent" - :response-time ms'));

// 使用 winston-logger-perf 性能監控 
app.use(performanceMiddleware);

app.use(express.json());
app.use(cookieParser());
app.use(cors({
  origin: corsOriginValue,
  credentials: true,
}));

app.use("/api/auth", authRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/friends", friendsRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/ai", aiRoutes);

io.use((socket, next) => {
  try {
    const createUnauthorizedError = (message, code) => {
      const error = new Error(message);
      error.data = { code };
      return error;
    };

    const authToken = socket.handshake.auth?.token;
    const headerToken = socket.handshake.headers?.authorization?.split(" ")[1];
    const token = authToken || headerToken;

    if (!token) {
      return next(createUnauthorizedError("未授權：ws 缺少 token", "WS_AUTH_MISSING_TOKEN"));
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    socket.user = {
      id: decoded.id,
      username: decoded.username,
    };
    // 將使用者資訊存入 socket.data，(連線恢復時，Socket.IO 會恢復 socket.data)
    socket.data.userId = decoded.id;
    socket.data.username = decoded.username;
    return next();
  } catch (error) {
    return next(createUnauthorizedError("未授權：ws token 無效或已過期", "WS_AUTH_INVALID_TOKEN"));
  }
});

socketHandler(io);

app.get("/", (req, res) => {
  res.json({ message: "聊天伺服器執行中..." });
});

app.use((err, req, res, next) => {
  logger.error("API 錯誤", {
    message: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
  });
  res.status(500).json({ error: "伺服器錯誤" });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  logger.info("聊天服務器已啟動", {
    address: `http://localhost:${PORT}`,
    websocket: `ws://localhost:${PORT}`,
    environment: process.env.NODE_ENV || 'development'
  });

  // 提前啟動 FinMind MCP 子程序，避免第一次股票查詢時使用者需等待 uvx 下載安裝套件。
  getMCPClient().catch((error) => {
    logger.error(`FinMind MCP 預熱失敗：${error?.message || String(error)}`);
  });
});
