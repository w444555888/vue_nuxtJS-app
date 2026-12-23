import crypto from "crypto";
import bcrypt from "bcryptjs";
import prisma from "../prisma.js";
import logger from "../utils/logger.js";
import { scheduleRoomMessageIndex } from "./chatRag/indexer.js";
import { GEMINI_MODEL, isTransientGeminiOverload } from "../ai/core/gemini.js";
import { extractSymbols } from "../ai/stock/conversation/intent.js";
import {
  isStockSessionEndMessage,
  isStockSessionResetMessage,
  shouldTriggerStockAi,
} from "../ai/stock/conversation/trigger.js";
import { createStockResponse } from "../ai/stock/response.js";
import {
  buildStockThreadId,
  cacheRoomStockSession,
  clearRoomStockSession,
  clearStockRoomSessionFromStore,
  getRoomStockSession,
  loadStockRoomSessionFromStore,
  saveStockRoomSessionToStore,
  setRoomStockSession,
} from "../ai/stock/memory/langgraphMemory.js";
import { withFinMindMcpLogContext } from "../../mcp/observability.js";

// 股票 AI 協調層：判斷觸發時機、呼叫 Gemini/FinMind，並將 Bot 回覆寫入與推送至聊天室。
const BOT_EMAIL = process.env.STOCK_BOT_EMAIL || "stock-bot@chat.local";
const BOT_USERNAME_BASE = process.env.STOCK_BOT_USERNAME || "StockBot";

/** 取得或建立用於發送股票回覆的 Bot 帳號。 */
const ensureBotUser = async () => {
  const existingByEmail = await prisma.user.findUnique({
    where: { email: BOT_EMAIL },
  });

  if (existingByEmail) {
    return existingByEmail;
  }

  const passwordHash = await bcrypt.hash(crypto.randomUUID(), 10);

  for (let i = 0; i < 5; i += 1) {
    const candidateUsername = i === 0 ? BOT_USERNAME_BASE : `${BOT_USERNAME_BASE}${i}`;

    try {
      return await prisma.user.create({
        data: {
          email: BOT_EMAIL,
          username: candidateUsername,
          password: passwordHash,
          avatar: null,
        },
      });
    } catch (error) {
      if (error?.code === "P2002") {
        continue;
      }
      throw error;
    }
  }

  throw new Error("無法建立 AI Bot 帳號");
};

/** 確保股票 Bot 已加入指定聊天室。 */
const ensureBotRoomMembership = async (botUserId, roomId) => {
  await prisma.chatRoomMember.upsert({
    where: {
      userId_roomId: {
        userId: botUserId,
        roomId,
      },
    },
    update: {},
    create: {
      userId: botUserId,
      roomId,
    },
  });
};

/** 將股票 Bot 回覆儲存為聊天室訊息。 */
const saveBotMessage = async (botUserId, roomId, content, imageUrl = null) => {
  const botMessage = await prisma.message.create({
    data: {
      content,
      imageUrl,
      userId: botUserId,
      roomId,
    },
    include: {
      user: {
        select: { id: true, username: true, avatar: true },
      },
    },
  });
  scheduleRoomMessageIndex(botMessage.id);
  return botMessage;
};

/** 透過 Socket.IO 將 Bot 訊息即時推送至聊天室。 */
const emitBotMessage = (io, roomId, botMessage) => {
  io.to(`room_${roomId}`).emit("receive_message", {
    id: botMessage.id,
    seq: botMessage.id,
    roomId,
    content: botMessage.content,
    imageUrl: botMessage.imageUrl,
    userId: botMessage.user.id,
    username: botMessage.user.username,
    avatar: botMessage.user.avatar,
    createdAt: botMessage.createdAt,
    eventType: "message_created",
  });
};

const parseSessionTime = (session) => {
  const timestamp = Date.parse(session?.updatedAt || "");
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
};

const resolveAuthoritativeSession = ({ storeSession, memorySession }) => {
  if (storeSession && memorySession) {
    return parseSessionTime(storeSession) >= parseSessionTime(memorySession)
      ? storeSession
      : memorySession;
  }
  return storeSession || memorySession || null;
};

/** 處理群組股票訊息並建立、儲存及推送 Bot 回覆。 */
export const triggerGroupStockAiReply = async ({ roomId, content, io }) => {
  let stockAiStatusStarted = false;

  try {
    let activeSessionFromStore = null;
    let storeLoadFailed = false;
    try {
      activeSessionFromStore = await loadStockRoomSessionFromStore(roomId);
      if (activeSessionFromStore) {
        cacheRoomStockSession(roomId, activeSessionFromStore);
      }
    } catch (error) {
      storeLoadFailed = true;
      logger.warn("讀取 LangGraph Store 會話失敗，改用記憶體快取", {
        roomId,
        error: error?.message,
      });
    }

    const activeSessionFromMemory = getRoomStockSession(roomId);
    const activeSession = storeLoadFailed
      ? activeSessionFromMemory
      : resolveAuthoritativeSession({
          storeSession: activeSessionFromStore,
          memorySession: activeSessionFromMemory,
        });

    if (activeSession) {
      cacheRoomStockSession(roomId, activeSession);
    }

    if (!shouldTriggerStockAi(content, Boolean(activeSession))) {
      return;
    }

    const hasActiveSession = Boolean(activeSession);
    const isEndMessage = isStockSessionEndMessage(content);

    // 本次訊息只解析一次；未指定股票時，主要股票沿用聊天室狀態。
    const messageSymbols = extractSymbols(content);
    const messagePrimarySymbol = messageSymbols[0] || null;
    const primarySymbol = messagePrimarySymbol || activeSession?.trackedSymbol || null;

    // 查詢清單優先使用本次指定的股票，其次沿用清單，最後以主要股票作為備援。
    let querySymbols = [];
    if (messageSymbols.length > 0) {
      querySymbols = messageSymbols;
    } else if (activeSession?.trackedSymbols) {
      querySymbols = activeSession.trackedSymbols;
    } else if (primarySymbol) {
      querySymbols = [primarySymbol];
    }

    const relevantHistory = activeSession?.trackedSymbol === primarySymbol
      ? activeSession.history
      : [];

    const botUser = await ensureBotUser();
    await ensureBotRoomMembership(botUser.id, roomId);

    // 處理重置命令
    if (isStockSessionResetMessage(content)) {
      clearRoomStockSession(roomId);
      try {
        await clearStockRoomSessionFromStore(roomId);
      } catch (error) {
        logger.warn("清除 LangGraph Store 會話失敗", { roomId, error: error?.message });
      }
      const resetMessage = await saveBotMessage(
        botUser.id,
        roomId,
        "已重置股票對話狀態。若要重新查詢，請輸入台股代號（例如 2330）。"
      );
      emitBotMessage(io, roomId, resetMessage);
      return;
    }

    // 處理結束命令 - 只在有活躍會話時觸發
    if (isEndMessage && hasActiveSession) {
      clearRoomStockSession(roomId);
      try {
        await clearStockRoomSessionFromStore(roomId);
      } catch (error) {
        logger.warn("清除 LangGraph Store 會話失敗", { roomId, error: error?.message });
      }
      const endMessage = await saveBotMessage(
        botUser.id,
        roomId,
        `已結束 ${activeSession?.trackedSymbol || "股票"} 的查詢對話。若有其他查詢需求，請直接輸入股票代號。`
      );
      emitBotMessage(io, roomId, endMessage);
      return;
    }

    // 本次未指定股票且沒有活躍會話時，提示輸入代號。
    if (!messagePrimarySymbol && !hasActiveSession && !isEndMessage) {
      const guidanceMessage = await saveBotMessage(
        botUser.id,
        roomId,
        "看起來你想查股票資訊，請提供 4 碼台股代號，例如：2330、0050、2317。"
      );
      emitBotMessage(io, roomId, guidanceMessage);
      return;
    }

    let aiText = "";
    let replyPath = "gemini-finmind-mcp";
    const aiStartedAt = Date.now();
    const requestId = crypto.randomUUID();
    const threadId = buildStockThreadId({ roomId, requestId, effectiveSymbol: primarySymbol });
    let mcpToolReady = false;
    let aiImageUrl = null;
    let outputMode = null;

    try {
      // 只在實際開始 Gemini／FinMind 查詢時顯示狀態，避免一般提示訊息產生無意義動畫。
      io.to(`room_${roomId}`).emit("stock_ai_status", {
        roomId,
        status: "thinking",
        message: "股票 AI 正在透過 FinMind MCP 查詢資料，並整理文字或圖表…",
      });
      stockAiStatusStarted = true;

      const agentResult = await withFinMindMcpLogContext({ roomId, requestId }, () => createStockResponse({
          content,
          effectiveSymbol: primarySymbol,
          symbols: querySymbols,
          history: relevantHistory,
          threadId,
          roomId,
          requestId,
          observability: {
            onPlan: (plan) => {
              logger.info(`STOCK_TASK_PLAN ${JSON.stringify({ roomId, requestId, ...plan })}`);
            },
            onSuccess: (metrics) => {
              logger.info(`LLM_METRIC ${JSON.stringify({
                event: "stock_ai_completed",
                model: GEMINI_MODEL,
                roomId,
                requestId,
                stockSymbol: primarySymbol,
                ...metrics,
              })}`);
            },
            onError: (metrics) => {
              logger.error(`LLM_METRIC ${JSON.stringify({
                event: "stock_ai_failed",
                model: GEMINI_MODEL,
                roomId,
                requestId,
                stockSymbol: primarySymbol,
                ...metrics,
              })}`);
            },
          },
        }));

      aiText = agentResult.text;
      aiImageUrl = agentResult.imageUrl || null;
      replyPath = agentResult.replyPath;
      mcpToolReady = agentResult.mcpToolReady;
      outputMode = agentResult.outputMode;
    } catch (aiError) {
      logger.error("群組股票 AI 回覆失敗", {
        message: aiError?.message || String(aiError),
        name: aiError?.name,
        code: aiError?.code || aiError?.status,
        stack: aiError?.stack,
      });
      replyPath = "fallback";
      mcpToolReady = aiError?.mcpToolReady === true;
      aiText = aiError?.name === "StockTaskPlanError"
        ? "無法確認有效的股票查詢計畫，請明確提供股票代號、查詢內容與日期範圍後再試。"
        : aiError?.name === "StockAgentResponseError"
        ? "模型未完成資料整理，暫時無法提供可靠的分析回答。請指定財報年度、季度或縮小比較範圍後再試。"
        : isTransientGeminiOverload(aiError)
        ? "目前 AI 服務請求量較高，請稍後再試一次。"
        : "目前無法取得股票資料，請稍後重試。";
    }

    if (!aiText) {
      replyPath = "fallback";
      aiText = "目前無法取得股票資料，請稍後重試。";
    }

    logger.info(`LLM_FLOW ${JSON.stringify({
      event: "stock_ai_reply",
      requestId,
      model: GEMINI_MODEL,
      roomId,
      stockSymbol: primarySymbol,
      chartGenerated: Boolean(aiImageUrl),
      outputMode,
      dataSource: "finmind-mcp",
      replyPath,
      mcpToolReady,
      totalLatencyMs: Date.now() - aiStartedAt,
    })}`);

    setRoomStockSession(roomId, primarySymbol, {
      question: content,
      reply: aiText,
      symbols: querySymbols,
    });
    const freshSession = getRoomStockSession(roomId);
    if (freshSession) {
      try {
        await saveStockRoomSessionToStore(roomId, freshSession);
        cacheRoomStockSession(roomId, freshSession);
      } catch (error) {
        logger.warn("寫入 LangGraph Store 會話失敗，暫用記憶體快取", {
          roomId,
          error: error?.message,
        });
      }
    }

    logger.info("GROUP_STOCK_AI 回覆路徑", {
      roomId,
      symbol: primarySymbol,
      replyPath,
    });

    const botMessage = await saveBotMessage(botUser.id, roomId, aiText, aiImageUrl);
    emitBotMessage(io, roomId, botMessage);
  } catch (error) {
    logger.error("群組股票 AI 自動回覆失敗", {
      error: error?.message,
      stack: error?.stack,
    });
  } finally {
    if (stockAiStatusStarted) {
      io.to(`room_${roomId}`).emit("stock_ai_status", {
        roomId,
        status: "idle",
      });
    }
  }
};
