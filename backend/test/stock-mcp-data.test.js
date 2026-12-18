import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";

let calls = [];
let script;
mock.module("../mcp/client.js", { namedExports: { getMCPClient: async () => ({ callTool: async (...args) => {
  calls.push(args);
  return script(...args);
} }) } });
const { parseFinMindMcpRows, queryFinMindChartDataset } = await import("../src/ai/stock/charts/mcpData.js");
const params = { dataset: "TaiwanStockBalanceSheet", data_id: "2330", start_date: "2025-03-31", end_date: "2025-03-31" };
const row = { date: "2025-03-31", stock_id: "2330", type: "TotalAssets", value: 100 };
const columns = ["date", "stock_id", "type", "value"];
beforeEach(() => {
  calls = [];
  script = () => ({ structuredContent: { data: [row] } });
});
after(() => mock.restoreAll());

test("原始 MCP Markdown 表格可包含索引、不同欄位順序及對齊分隔線", () => {
  const rows = parseFinMindMcpRows({ content: [{ type: "text", text: [
    "TaiwanStockBalanceSheet", "| | value | type | stock_id | date |",
    "| --- | ---: | :--- | --- | --- |", "| 0 | 1,000 | TotalAssets | 2330 | 2025-03-31 |",
  ].join("\n") }] }, columns);
  assert.equal(rows[0].value, "1,000");
  assert.equal(rows[0].stock_id, "2330");
});

test("跳脫直線符號不分欄，與數值無關的文字欄也保留原樣", () => {
  const rows = parseFinMindMcpRows({ content: [{ type: "text", text: "| value | name |\n| --- | --- |\n| 100 | A\\|B |" }] }, ["value"]);
  assert.equal(rows[0].name, "A|B");
});

test("統一驗證 structuredContent 的每一列，不只第一列；空陣列可回傳", () => {
  assert.deepEqual(parseFinMindMcpRows({ structuredContent: { data: [] } }, columns), []);
  assert.throws(() => parseFinMindMcpRows({ structuredContent: { data: [row, { value: 1 }] } }, columns), /欄位不完整/);
});

test("工具錯誤、無表格、缺欄、重複欄名、截斷與 500 列不可當作可靠資料", () => {
  for (const result of [
    { isError: true }, { content: [{ type: "text", text: "權限不足" }] },
    { content: [{ type: "text", text: "truncated to first 100 rows" }] },
    { content: [{ type: "text", text: "| value |\n| --- |\n| 1 | 2 |" }] },
    { content: [{ type: "text", text: "| value | value |\n| --- | --- |\n| 1 | 2 |" }] },
    { structuredContent: { data: Array.from({ length: 500 }, () => ({ value: 1 })) } },
  ]) assert.throws(() => parseFinMindMcpRows(result, ["value"]));
});

test("受控圖表只呼叫 query_dataset，保留參數及取消訊號，不向模型索取數值", async () => {
  const controller = new AbortController();
  let queries = 0;
  const rows = await queryFinMindChartDataset(params, { signal: controller.signal, onQuery: () => { queries += 1; } });
  assert.deepEqual(rows, [row]);
  assert.deepEqual(calls[0][0], { name: "query_dataset", arguments: params });
  assert.equal(calls[0][2].signal, controller.signal);
  assert.equal(queries, 1);
});

test("無效資料集、代號與日期於 MCP 呼叫前拒絕", async () => {
  for (const invalid of [{ dataset: "constructor" }, { dataset: "TaiwanStockInfo" }, { data_id: "wrong" }, { start_date: "2025-02-30" }, { end_date: "2025-99-99" }, { start_date: "2025-04-01" }]) {
    await assert.rejects(queryFinMindChartDataset({ ...params, ...invalid }), /參數/);
  }
  assert.equal(calls.length, 0);
});

test("錯誤股票、無效日期與超出範圍資料無法進入 ECharts", async () => {
  for (const invalid of [{ stock_id: "2454" }, { date: "2025-03-30" }, { date: "2025-04-01" }, { date: "2025-02-30" }]) {
    script = () => ({ structuredContent: { data: [{ ...row, ...invalid }] } });
    await assert.rejects(queryFinMindChartDataset(params), /範圍不符/);
  }
});

test("已取消或預算耗盡的查詢不執行 MCP，也不自動重試", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await assert.rejects(queryFinMindChartDataset(params, { signal: controller.signal }), /cancelled/);
  await assert.rejects(queryFinMindChartDataset(params, { onQuery: () => { throw new Error("budget exceeded"); } }), /budget exceeded/);
  assert.equal(calls.length, 0);
  script = () => { throw new Error("transport failed"); };
  await assert.rejects(queryFinMindChartDataset(params), /transport failed/);
  assert.equal(calls.length, 1);
});

test("同一取消訊號可中止兩個已送出的 MCP 查詢", async () => {
  const controller = new AbortController();
  script = (_args, _schema, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const pending = [queryFinMindChartDataset(params, { signal: controller.signal }), queryFinMindChartDataset(params, { signal: controller.signal })];
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  controller.abort(new Error("shared deadline"));
  const results = await Promise.allSettled(pending);
  assert.ok(results.every((result) => result.status === "rejected" && result.reason.message === "shared deadline"));
});