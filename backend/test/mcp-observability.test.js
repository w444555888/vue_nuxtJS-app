import assert from "node:assert/strict";
import { test, beforeEach, afterEach } from "node:test";
import { attachFinMindMcpLogging, withFinMindMcpLogContext } from "../mcp/observability.js";

const envNames = ["NODE_ENV", "FINMIND_MCP_LOG_CONTENT", "FINMIND_MCP_LOG_MAX_CHARS", "FINMIND_TOKEN", "GOOGLE_API_KEY"];
let previousEnv;
beforeEach(() => {
  previousEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  process.env.NODE_ENV = "test";
  delete process.env.FINMIND_MCP_LOG_CONTENT;
  delete process.env.FINMIND_MCP_LOG_MAX_CHARS;
});
afterEach(() => {
  for (const [name, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const recordingLogger = () => {
  const records = [];
  const record = (level) => (message) => records.push({ level, ...JSON.parse(message.slice("MCP_TOOL ".length)) });
  return { records, logger: { info: record("info"), warn: record("warn"), error: record("error") } };
};

test("原始 MCP 結果與所有呼叫參數保持不變，日誌記錄財報內容並關聯請求", async () => {
  const { logger, records } = recordingLogger();
  const result = { content: [{ type: "text", text: "| date | Revenue |\n| 2026-09-30 | 100 |" }], isError: false };
  let received;
  const client = { callTool: async function (...args) { assert.equal(this, client); received = args; return result; } };
  attachFinMindMcpLogging(client, logger);
  const args = [{ name: "query_dataset", arguments: { dataset: "TaiwanStockFinancialStatements", data_id: "2330" } }, {}, { signal: new AbortController().signal }];
  const actual = await withFinMindMcpLogContext({ roomId: 18, requestId: "request-a" }, () => client.callTool(...args));
  assert.equal(actual, result);
  assert.deepEqual(received, args);
  assert.equal(records.length, 2);
  assert.equal(records[1].event, "finmind_tool_completed");
  assert.equal(records[1].requestId, "request-a");
  assert.equal(records[1].roomId, 18);
  assert.equal(records[0].callId, records[1].callId);
  assert.match(records[1].resultPreview.text, /Revenue/);
  assert.equal(records[1].isError, false);
});

test("token 遮蔽、預覽截短且略過二進位內容，不修改真正的工具結果", async () => {
  process.env.FINMIND_TOKEN = "private-finmind-token";
  process.env.GOOGLE_API_KEY = "private-google-key";
  process.env.FINMIND_MCP_LOG_MAX_CHARS = "160";
  const { logger, records } = recordingLogger();
  const result = { content: [
    { type: "image", data: "private-binary", mimeType: "image/png" },
    { type: "text", text: `private-finmind-token private-google-key ${"長文字".repeat(500)}` },
  ] };
  const client = attachFinMindMcpLogging({ callTool: async () => result }, logger);
  assert.equal(await client.callTool({ name: "test", arguments: { token: "other-secret" } }), result);
  const logs = JSON.stringify(records);
  for (const secret of ["private-finmind-token", "private-google-key", "private-binary", "other-secret"]) {
    assert.ok(!logs.includes(secret));
  }
  assert.equal(records[1].resultPreview.truncated, true);
  assert.ok(records[1].resultPreview.text.length <= 160);
  assert.equal(result.content[0].data, "private-binary");
});

test("工具宣告 isError 與空內容分開記錄，不把空內容當成功資料", async () => {
  const { logger, records } = recordingLogger();
  const client = attachFinMindMcpLogging({ callTool: async () => ({ content: [], isError: true }) }, logger);
  await client.callTool({ name: "query_dataset", arguments: {} });
  assert.equal(records[1].level, "warn");
  assert.equal(records[1].isError, true);
  assert.equal(records[1].contentCount, 0);
  assert.equal(records[1].textChars, 0);
});

test("傳輸錯誤保留原始物件；日誌失敗不重試工具，重複安裝不重複紀錄", async () => {
  const error = Object.assign(new Error("transport failed"), { code: "ECONNRESET" });
  const { logger, records } = recordingLogger();
  let calls = 0;
  const client = { callTool: async () => { calls += 1; throw error; } };
  attachFinMindMcpLogging(client, logger);
  attachFinMindMcpLogging(client, logger);
  await assert.rejects(client.callTool({ name: "query_dataset" }), (value) => value === error);
  assert.equal(calls, 1);
  assert.equal(records.length, 2);
  assert.equal(records[1].event, "finmind_tool_failed");
  assert.equal(records[1].errorCode, "ECONNRESET");
  const result = { content: [] };
  const throwingLogger = { info: () => { throw new Error("logger failed"); } };
  const successful = attachFinMindMcpLogging({ callTool: async () => result }, throwingLogger);
  assert.equal(await successful.callTool({ name: "query_dataset" }), result);
});

test("正式環境預設不記錄回傳內容，可明確開啟；結構化結果仍記錄存在狀態", async () => {
  process.env.NODE_ENV = "production";
  const { logger, records } = recordingLogger();
  const client = attachFinMindMcpLogging({ callTool: async () => ({ content: [], structuredContent: { revenue: 100 } }) }, logger);
  await client.callTool({ name: "query_dataset" });
  assert.equal(records[1].resultPreview, undefined);
  assert.equal(records[1].hasStructuredContent, true);
  process.env.FINMIND_MCP_LOG_CONTENT = "1";
  await client.callTool({ name: "query_dataset" });
  assert.match(records[3].resultPreview.text, /revenue/);
});

test("並行聊天室的 requestId 不混用，共用 MCP 客戶端仍保留各自 context", async () => {
  const { logger, records } = recordingLogger();
  const client = attachFinMindMcpLogging({ callTool: async () => { await Promise.resolve(); return { content: [] }; } }, logger);
  await Promise.all([18, 19].map((roomId) => withFinMindMcpLogContext({ roomId, requestId: `room-${roomId}` }, () => client.callTool({ name: "query_dataset" }))));
  const completed = records.filter((record) => record.event === "finmind_tool_completed");
  assert.equal(completed.length, 2);
  for (const record of completed) assert.equal(record.requestId, `room-${record.roomId}`);
});