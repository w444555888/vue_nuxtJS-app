import crypto from "crypto";
import { InMemoryStore, MemorySaver } from "@langchain/langgraph-checkpoint";

/**
 * 記憶體架構（兩層）：
 * 1) 短期（checkpointer）: LangGraph 執行中的 thread 狀態。
 * 2) 長期（store）: 聊天室股票會話（symbol、history）。
 *
 * 為何保留 memory/postgres 雙 driver：
 * - memory：本機開發、單元測試、DB 暫時不可用時仍可運作。
 * - postgres：正式環境持久化，程序重啟後資料不丟失。
 *
 * 目前可透過 env 在「穩定性」與「持久化」之間切換，並在初始化失敗時自動回退，
 * 避免 DB 異常造成服務完全不可用。
 */

// ---- Runtime switches ----
// Checkpointer: 負責 LangGraph 短期執行狀態（thread checkpoint）。
const CHECKPOINTER_ENABLED = process.env.STOCK_LANGGRAPH_CHECKPOINTER !== "off";
// Store: 負責聊天室股票會話（跨同一程序多次請求可讀寫）。
const STORE_ENABLED = process.env.STOCK_LANGGRAPH_STORE !== "off";
// 可選 memory/postgres，預設 memory。
// 建議：正式環境用 postgres；本機快速開發可用 memory。
const CHECKPOINTER_DRIVER = String(process.env.STOCK_LANGGRAPH_CHECKPOINTER_DRIVER || "memory").toLowerCase();
// 可選 memory/postgres，預設 memory。
// 建議：正式環境用 postgres；本機快速開發可用 memory。
const STORE_DRIVER = String(process.env.STOCK_LANGGRAPH_STORE_DRIVER || "memory").toLowerCase();
// Postgres checkpointer 連線字串（直接沿用 Prisma 的 DATABASE_URL）。
const CHECKPOINTER_DATABASE_URL = process.env.DATABASE_URL || "";
// 可選 schema，未提供時使用套件預設 schema。
const CHECKPOINTER_SCHEMA = process.env.STOCK_LANGGRAPH_CHECKPOINTER_SCHEMA || undefined;
// 可選 store schema，未提供時使用套件預設 schema。
const STORE_SCHEMA = process.env.STOCK_LANGGRAPH_STORE_SCHEMA || undefined;

// ---- Store key/TTL settings ----
// LangGraph Store namespace：以 stock/room-session/v1 區分資料域與版本。
const ROOM_SESSION_NAMESPACE = ["stock", "room-session", "v1"];
// 防止使用者輸入的 roomId  prototype pollution 的保留字。
const RESERVED_IDS = new Set(["__proto__", "constructor", "prototype"]);
// 股票聊天室會話 TTL：15 分鐘。
const STOCK_SESSION_TTL_MS = 15 * 60 * 1000;
// 最多保留最近 4 組問答。
const STOCK_SESSION_HISTORY_LIMIT = 4;
// 單輪問答字串上限，避免快取與 store 膨脹。
const STOCK_SESSION_TURN_MAX_LENGTH = 600;

// L1 快取：同一程序內的聊天室股票會話熱資料。
const roomSessionCache = new Map();

// singleton promise：確保同一程序只初始化一次 memory runtime。
let memoryRuntimePromise = null;

const compactText = (value) => String(value || "")
  .replace(/\s+/g, " ")
  .trim()
  .slice(0, STOCK_SESSION_TURN_MAX_LENGTH);

/**
 * 建立 LangGraph checkpointer。
 * - disabled: 回傳 null
 * - postgres: 使用 PostgresSaver + setup()
 * - other/default: 使用 MemorySaver（僅程序內，重啟即失效）
 */
const createCheckpointer = async () => {
  if (!CHECKPOINTER_ENABLED) return null;

  if (CHECKPOINTER_DRIVER === "postgres") {
    if (!CHECKPOINTER_DATABASE_URL.trim()) {
      throw new Error("缺少 DATABASE_URL，無法啟用 Postgres checkpointer");
    }
    const { PostgresSaver } = await import("@langchain/langgraph-checkpoint-postgres");
    const saver = PostgresSaver.fromConnString(CHECKPOINTER_DATABASE_URL, {
      ...(CHECKPOINTER_SCHEMA ? { schema: CHECKPOINTER_SCHEMA } : {}),
    });
    await saver.setup();
    return saver;
  }

  return new MemorySaver();
};

/**
 * 建立 LangGraph Store（長期會話資料）。
 * - disabled: 回傳 null
 * - postgres: 使用 PostgresStore + setup()
 * - other/default: 使用 InMemoryStore（僅程序內，重啟即失效）
 */
const createStore = async () => {
  if (!STORE_ENABLED) return null;

  if (STORE_DRIVER === "postgres") {
    if (!CHECKPOINTER_DATABASE_URL.trim()) {
      throw new Error("缺少 DATABASE_URL，無法啟用 Postgres store");
    }
    const { PostgresStore } = await import("@langchain/langgraph-checkpoint-postgres/store");
    const persistentStore = PostgresStore.fromConnString(CHECKPOINTER_DATABASE_URL, {
      ...(STORE_SCHEMA ? { schema: STORE_SCHEMA } : {}),
    });
    await persistentStore.setup();
    return persistentStore;
  }

  return new InMemoryStore();
};

/**
 * 建立整體 memory runtime（checkpointer + store）。
 * 任一元件初始化失敗時，分別回退到記憶體實作，避免服務中斷。
 *
 * 設計意圖：
 * - checkpointer/store 都不是「啟動必須成功」的硬依賴。
 * - 任何一邊失敗，另一邊仍可繼續提供能力。
 */
const createMemoryRuntime = async () => {
  let checkpointer = null;
  let store = null;

  try {
    checkpointer = await createCheckpointer();
  } catch (error) {
    console.warn("[Stock LangGraph Memory] checkpointer 初始化失敗，回退 MemorySaver", error?.message || error);
    checkpointer = CHECKPOINTER_ENABLED ? new MemorySaver() : null;
  }

  try {
    store = await createStore();
  } catch (error) {
    console.warn("[Stock LangGraph Memory] store 初始化失敗，回退 InMemoryStore", error?.message || error);
    store = STORE_ENABLED ? new InMemoryStore() : null;
  }

  return {
    checkpointer,
    store,
    checkpointerEnabled: Boolean(checkpointer),
    storeEnabled: Boolean(store),
  };
};

/**
 * 將任意字串清洗成可用於 key/thread id 的安全片段。
 */
const sanitizeIdPart = (value, { maxLength = 80 } = {}) => String(value || "")
  .trim()
  .replace(/[^a-zA-Z0-9_-]/g, "_")
  .replace(/_+/g, "_")
  .replace(/^_+|_+$/g, "")
  .slice(0, maxLength);

/**
 * 避免空值與保留字，必要時回退 fallback。
 */
const ensureSafeId = (value, fallback = "stock") => {
  const normalized = sanitizeIdPart(value, { maxLength: 120 });
  if (!normalized || RESERVED_IDS.has(normalized)) return fallback;
  return normalized;
};

/**
 * 統一會話資料形狀並清洗欄位：
 * - trackedSymbol/trackedSymbols
 * - updatedAt（轉 ISO）
 * - history（過濾空值並裁切最近 N 筆）
 */
const normalizeRoomSession = (session) => {
  if (!session || typeof session !== "object") return null;
  const trackedSymbol = session.trackedSymbol ? String(session.trackedSymbol) : null;
  const trackedSymbols = Array.isArray(session.trackedSymbols)
    ? [...new Set(session.trackedSymbols.map((item) => String(item)).filter(Boolean))]
    : trackedSymbol ? [trackedSymbol] : [];
  const updatedAt = String(session.updatedAt || "");
  const updatedAtMs = Date.parse(updatedAt);
  const history = Array.isArray(session.history)
    ? session.history
      .map((turn) => ({
        question: compactText(turn?.question),
        reply: compactText(turn?.reply),
      }))
      .filter((turn) => turn.question && turn.reply)
      .slice(-STOCK_SESSION_HISTORY_LIMIT)
    : [];
  return {
    trackedSymbol,
    trackedSymbols,
    updatedAt: Number.isFinite(updatedAtMs) ? new Date(updatedAtMs).toISOString() : new Date(0).toISOString(),
    history,
  };
};

// roomId 對應到單一 store key。
const roomStoreKey = (roomId) => `room_${ensureSafeId(roomId, "unknown_room")}`;

const clearRoomStockSessionCache = (roomId) => {
  roomSessionCache.delete(roomStoreKey(roomId));
};

const cacheStockRoomSession = (roomId, session) => {
  const normalized = normalizeRoomSession(session);
  if (!normalized) {
    clearRoomStockSessionCache(roomId);
    return null;
  }
  roomSessionCache.set(roomStoreKey(roomId), normalized);
  return normalized;
};

const getCachedStockRoomSession = (roomId) => {
  const session = roomSessionCache.get(roomStoreKey(roomId)) || null;
  if (!session) return null;
  const updatedAtMs = Date.parse(session.updatedAt || "");
  if (!Number.isFinite(updatedAtMs) || Date.now() - updatedAtMs > STOCK_SESSION_TTL_MS) {
    clearRoomStockSessionCache(roomId);
    return null;
  }
  return session;
};

/**
 * 建立/正規化 stock thread id。
 * 優先使用外部傳入 threadId，否則以 room/symbol/request 組合。
 */
export const buildStockThreadId = ({ threadId, roomId, requestId, effectiveSymbol } = {}) => {
  if (threadId) return ensureSafeId(threadId, `stock_${crypto.randomUUID()}`);
  const room = ensureSafeId(roomId, "room");
  const symbol = ensureSafeId(effectiveSymbol, "nosymbol");
  const req = ensureSafeId(requestId, crypto.randomUUID());
  return `stock_${room}_${symbol}_${req}`;
};

/**
 * 取得 singleton memory runtime。
 */
export const getStockLangGraphMemory = async () => {
  if (!memoryRuntimePromise) memoryRuntimePromise = createMemoryRuntime();
  return memoryRuntimePromise;
};

const getRuntimeStore = async () => {
  const runtime = await getStockLangGraphMemory();
  return runtime.store || null;
};

// 相容匯出：原本由 conversation/session.js 提供的 L1 快取介面。
export const clearRoomStockSession = (roomId) => {
  clearRoomStockSessionCache(roomId);
};

// 相容匯出：將 L2 讀出的完整會話快照回填至 L1。
export const cacheRoomStockSession = (roomId, session) => {
  cacheStockRoomSession(roomId, session);
};

// 相容匯出：讀取 L1 快取會話。
export const getRoomStockSession = (roomId) => getCachedStockRoomSession(roomId);

// 相容匯出：更新 L1 快取會話。
export const setRoomStockSession = (roomId, trackedSymbol, turn = null) => {
  const previousSession = getCachedStockRoomSession(roomId);
  const isSameSymbol = previousSession?.trackedSymbol === trackedSymbol;
  const history = isSameSymbol && Array.isArray(previousSession?.history)
    ? previousSession.history.slice(-STOCK_SESSION_HISTORY_LIMIT)
    : [];

  const question = compactText(turn?.question);
  const reply = compactText(turn?.reply);
  if (question && reply) history.push({ question, reply });

  cacheStockRoomSession(roomId, {
    trackedSymbol: trackedSymbol || null,
    trackedSymbols: Array.isArray(turn?.symbols) && turn.symbols.length
      ? [...new Set(turn.symbols)]
      : isSameSymbol
      ? previousSession?.trackedSymbols || [trackedSymbol]
      : [trackedSymbol].filter(Boolean),
    updatedAt: new Date().toISOString(),
    history: history.slice(-STOCK_SESSION_HISTORY_LIMIT),
  });
};

/**
 * 讀取房間股票會話：
 * - 無 store: 回傳 null
 * - 有值但過期: 清除後回傳 null
 */
export const loadStockRoomSessionFromStore = async (roomId) => {
  const cachedSession = getCachedStockRoomSession(roomId);
  if (cachedSession) return cachedSession;

  const store = await getRuntimeStore();
  if (!store) return null;
  const item = await store.get(ROOM_SESSION_NAMESPACE, roomStoreKey(roomId));
  const session = normalizeRoomSession(item?.value);
  if (!session) return null;
  const updatedAtMs = Date.parse(session.updatedAt || "");
  if (!Number.isFinite(updatedAtMs) || Date.now() - updatedAtMs > STOCK_SESSION_TTL_MS) {
    await clearStockRoomSessionFromStore(roomId);
    return null;
  }
  cacheStockRoomSession(roomId, session);
  return session;
};

/**
 * 儲存房間股票會話（先 normalize 再 put）。
 */
export const saveStockRoomSessionToStore = async (roomId, session) => {
  const value = normalizeRoomSession(session);
  if (!value) return;
  cacheStockRoomSession(roomId, value);

  const store = await getRuntimeStore();
  if (!store) return;
  await store.put(ROOM_SESSION_NAMESPACE, roomStoreKey(roomId), value);
};

/**
 * 清除房間股票會話。
 * 優先呼叫 delete；若底層實作不支援 delete，回退為 put null。
 */
export const clearStockRoomSessionFromStore = async (roomId) => {
  clearRoomStockSessionCache(roomId);
  const store = await getRuntimeStore();
  if (!store) return;
  try {
    await store.delete(ROOM_SESSION_NAMESPACE, roomStoreKey(roomId));
  } catch {
    // 後備策略：若實作不支援 delete，改以 put null 表示清空。
    await store.put(ROOM_SESSION_NAMESPACE, roomStoreKey(roomId), null);
  }
};
