import assert from "node:assert/strict";
import { mock, test, after } from "node:test";

let listCalls = 0;
let connections = 0;
let shouldFail = true;
let responseError = false;
let callArguments;
const allowedNames = [
  "query_dataset", "list_datasets", "get_stock_info", "query_trading_daily_report",
  "get_pricing", "query_endpoint", "download_storage_object",
  "download_financial_report", "get_data_quality",
];
const client = {
  listTools: async () => {
    listCalls += 1;
    if (shouldFail) throw new Error("discovery failed");
    return { tools: [...allowedNames, "unknown_write_tool"].map((name) => ({
      name, description: name,
      inputSchema: { type: "object", properties: { data_id: { type: "string" } }, required: ["data_id"] },
    })) };
  },
  callTool: async (...args) => {
    callArguments = args;
    return { content: [{ type: "text", text: responseError ? "HTTP 503 service unavailable" : "FinMind close=100" }], isError: responseError };
  },
};
mock.module("../mcp/client.js", { namedExports: { getMCPClient: async () => { connections += 1; return client; } } });
const { getFinMindLangChainTools } = await import("../src/ai/stock/tools/finmind.js");
const { isRetryableStockError } = await import("../src/ai/stock/workflow/runtime.js");
after(() => mock.restoreAll());

test("真實 MCP adapter：初始化失敗可恢復、並發共享、只暴露九個允許工具、保留 schema 和取消訊號", async () => {
  await assert.rejects(getFinMindLangChainTools(), /discovery failed/);
  shouldFail = false;
  const all = await Promise.all(Array.from({ length: 10 }, () => getFinMindLangChainTools()));
  assert.equal(connections, 2);
  assert.equal(listCalls, 2);
  assert.ok(all.every((tools) => tools === all[0]));
  assert.deepEqual(all[0].map((item) => item.name), allowedNames);
  const query = all[0][0];
  await assert.rejects(query.invoke({}), /schema/);
  const signal = new AbortController().signal;
  const result = await query.invoke({ data_id: "2330" }, { signal });
  assert.match(JSON.stringify(result), /close=100/);
  assert.deepEqual(callArguments[0], { name: "query_dataset", arguments: { data_id: "2330" } });
  assert.equal(callArguments[2].signal, signal);
  responseError = true;
  await assert.rejects(query.invoke({ data_id: "2330" }), (error) => {
    assert.equal(error.name, "ToolException");
    assert.equal(isRetryableStockError(error), true);
    return true;
  });
});