/**
 * 本檔案為「程序內快取層（L1）」：
 * - 目的：減少同一聊天室連續訊息時的 DB/Store 往返。
 * - 特性：資料只在記憶體，程序重啟即清空。
 *
 * 與 langgraphMemory.js 的關係：
 * - langgraphMemory.js 是「持久層（L2）」，可用 PostgresStore 落地。
 * - groupStockAi 目前採 L1 優先，L1 miss 才讀 L2，再回寫 L2。
 *
 * 因此目前仍需保留本檔案；若未來改成「完全只用 L2」，
 * 需同步調整 groupStockAi.js 與 trigger.js 的呼叫路徑。
 */

const STOCK_SESSION_TTL_MS = 15 * 60 * 1000;
const STOCK_SESSION_HISTORY_LIMIT = 4;
const STOCK_SESSION_TURN_MAX_LENGTH = 600;
const roomStockSessions = new Map();

const getRoomSessionKey = (roomId) => String(roomId);
const compactText = (value) => String(value || "").replace(/\s+/g, " ").trim().slice(0, STOCK_SESSION_TURN_MAX_LENGTH);

export const clearRoomStockSession = (roomId) => {
  roomStockSessions.delete(getRoomSessionKey(roomId));
};

export const getRoomStockSession = (roomId) => {
  const session = roomStockSessions.get(getRoomSessionKey(roomId)) || null;
  if (!session) return null;

  const updatedAtMs = Date.parse(session.updatedAt || "");
  if (!Number.isFinite(updatedAtMs) || Date.now() - updatedAtMs > STOCK_SESSION_TTL_MS) {
    clearRoomStockSession(roomId);
    return null;
  }
  return session;
};

export const setRoomStockSession = (roomId, trackedSymbol, turn = null) => {
  const previousSession = getRoomStockSession(roomId);
  const isSameSymbol = previousSession?.trackedSymbol === trackedSymbol;
  const history = isSameSymbol && Array.isArray(previousSession?.history)
    ? previousSession.history.slice(-STOCK_SESSION_HISTORY_LIMIT)
    : [];

  const question = compactText(turn?.question);
  const reply = compactText(turn?.reply);
  if (question && reply) history.push({ question, reply });

  roomStockSessions.set(getRoomSessionKey(roomId), {
    trackedSymbol: trackedSymbol || null,
    trackedSymbols: Array.isArray(turn?.symbols) && turn.symbols.length
      ? [...new Set(turn.symbols)]
      : isSameSymbol ? previousSession.trackedSymbols || [trackedSymbol] : [trackedSymbol].filter(Boolean),
    updatedAt: new Date().toISOString(),
    history: history.slice(-STOCK_SESSION_HISTORY_LIMIT),
  });
};
