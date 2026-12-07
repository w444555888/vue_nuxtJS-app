import assert from "node:assert/strict";
import { after, beforeEach, describe, mock, test } from "node:test";

// 僅測正式索引器的排程與一致性行為；替換資料庫、Embedding 和日誌，不連外。
const originalEnabled = process.env.CHAT_RAG_ENABLED;
let messages;
let storedIndexes;
const findUnique = mock.fn();
const queryRaw = mock.fn();
const executeRaw = mock.fn();
const embedDocuments = mock.fn();
const warn = mock.fn();

mock.module(new URL("../src/prisma.js", import.meta.url).href, {
  defaultExport: { message: { findUnique }, $queryRaw: queryRaw, $executeRaw: executeRaw },
});
mock.module(new URL("../src/services/chatRag/embeddings.js", import.meta.url).href, {
  namedExports: { getChatRagEmbeddings: () => ({ embedDocuments }) },
});
mock.module(new URL("../src/utils/logger.js", import.meta.url).href, { defaultExport: { warn } });
const { scheduleRoomMessageIndex } = await import("../src/services/chatRag/indexer.js");

// 讓已排程的 Promise 工作完成；不使用計時睡眠，也不呼叫真正的 Gemini。
const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

after(() => {
  if (originalEnabled === undefined) delete process.env.CHAT_RAG_ENABLED;
  else process.env.CHAT_RAG_ENABLED = originalEnabled;
  mock.restoreAll();
});

describe("群聊 RAG 索引排程：不連外", { concurrency: false, timeout: 5000 }, () => {
  beforeEach(() => {
    process.env.CHAT_RAG_ENABLED = "true";
    messages = new Map([
      [101, { id: 101, roomId: 10, content: "帶筆電" }],
      [102, { id: 102, roomId: 10, content: "帶充電器" }],
    ]);
    storedIndexes = new Map();
    for (const fn of [findUnique, queryRaw, executeRaw, embedDocuments, warn]) fn.mock.resetCalls();
    findUnique.mock.mockImplementation(async ({ where }) => {
      const message = messages.get(where.id);
      return message ? { ...message } : null;
    });
    queryRaw.mock.mockImplementation(async sql => {
      const existing = storedIndexes.get(sql.values[0]);
      return existing ? [existing] : [];
    });
    executeRaw.mock.mockImplementation(async sql => {
      if (sql.text.includes("DELETE FROM")) storedIndexes.delete(sql.values[0]);
      else storedIndexes.set(sql.values[0], { roomId: sql.values[1], contentHash: sql.values[2] });
      return 1;
    });
    embedDocuments.mock.mockImplementation(async () => [[0.1, 0.2]]);
    warn.mock.mockImplementation(() => {});
  });

  test("第一次要求直接啟動；完成後相同內容不重算向量", async () => {
    assert.equal(scheduleRoomMessageIndex(101), undefined);
    await settle();
    assert.equal(embedDocuments.mock.callCount(), 1);
    assert(storedIndexes.has(101));
    scheduleRoomMessageIndex(101);
    await settle();
    assert.equal(embedDocuments.mock.callCount(), 1);
  });

  test("同一 ID 處理中收到多個要求：合併，不同時重複呼叫 Embedding", async () => {
    const gate = deferred();
    embedDocuments.mock.mockImplementation(async () => gate.promise);
    scheduleRoomMessageIndex(101);
    await settle();
    for (let i = 0; i < 3; i++) scheduleRoomMessageIndex(101);
    assert.equal(embedDocuments.mock.callCount(), 1);
    gate.resolve([[0.1, 0.2]]);
    await settle();
    assert.equal(findUnique.mock.callCount(), 3); // 本輪讀兩次，加上後續一輪查內容。
    assert.equal(embedDocuments.mock.callCount(), 1); // 內容未變，後續一輪跳過重算。
  });

  test("Embedding 等待期間被修改：丟棄舊向量，下一輪處理最新文字", async () => {
    const gate = deferred();
    embedDocuments.mock.mockImplementation(async ([content]) =>
      content === "帶筆電" ? gate.promise : [[0.3, 0.4]]);
    scheduleRoomMessageIndex(101);
    await settle();
    messages.get(101).content = "帶投影機";
    scheduleRoomMessageIndex(101);
    gate.resolve([[0.1, 0.2]]);
    await settle();
    assert.deepEqual(embedDocuments.mock.calls.map(call => call.arguments[0]), [["帶筆電"], ["帶投影機"]]);
    assert.equal(executeRaw.mock.callCount(), 1);
    assert.equal(executeRaw.mock.calls[0].arguments[0].values[3], "[0.3,0.4]");
  });

  test("不同訊息可以並行，不被誤當成全域逐筆佇列", async () => {
    const gate = deferred();
    embedDocuments.mock.mockImplementation(async () => gate.promise);
    scheduleRoomMessageIndex(101);
    scheduleRoomMessageIndex(102);
    await settle();
    assert.equal(embedDocuments.mock.callCount(), 2);
    gate.resolve([[0.1, 0.2]]);
    await settle();
    assert.equal(storedIndexes.size, 2);
  });

  test("索引失敗不無限重試，解除處理標記後可由新要求再啟動", async () => {
    embedDocuments.mock.mockImplementation(async () => { throw new Error("模擬 Embedding 失敗"); });
    scheduleRoomMessageIndex(101);
    await settle();
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(embedDocuments.mock.callCount(), 1);
    embedDocuments.mock.mockImplementation(async () => [[0.1, 0.2]]);
    scheduleRoomMessageIndex(101);
    await settle();
    assert.equal(embedDocuments.mock.callCount(), 2);
    assert(storedIndexes.has(101));
  });

  test("等待期間被刪除：重新檢查並清理，不存舊向量", async () => {
    const gate = deferred();
    embedDocuments.mock.mockImplementation(async () => gate.promise);
    scheduleRoomMessageIndex(101);
    await settle();
    messages.delete(101);
    gate.resolve([[0.1, 0.2]]);
    await settle();
    assert.equal(embedDocuments.mock.callCount(), 1);
    assert.equal(executeRaw.mock.callCount(), 1);
    assert.match(executeRaw.mock.calls[0].arguments[0].text, /DELETE FROM/);
    assert(!storedIndexes.has(101));
  });

  test("停用 RAG 或無效 ID：不啟動索引", async () => {
    process.env.CHAT_RAG_ENABLED = "false";
    scheduleRoomMessageIndex(101);
    process.env.CHAT_RAG_ENABLED = "true";
    for (const id of [0, -1, 1.5, "101", null]) scheduleRoomMessageIndex(id);
    await settle();
    assert.equal(findUnique.mock.callCount(), 0);
    assert.equal(embedDocuments.mock.callCount(), 0);
  });
});