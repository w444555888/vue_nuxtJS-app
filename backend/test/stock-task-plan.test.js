import assert from "node:assert/strict";
import test from "node:test";
import { validateStockTaskPlan, stockTaskPlanChartArgs, stockTaskToday } from "../src/ai/stock/workflow/taskPlan.js";

const options = { symbols: ["2330", "2454"], outputPolicy: { allowChart: true }, now: new Date("2026-01-01T18:00:00Z") };
const chart = { mode: "chart", symbols: ["2330"], kind: "volume", metrics: ["volume"], startDate: "2025-12-01", endDate: "2026-01-02", reasonCode: "time-series" };
const text = { mode: "text", symbols: ["2330"], kind: null, metrics: [], startDate: null, endDate: null, reasonCode: "definition" };
const rejects = (plan, context = options) => assert.throws(() => validateStockTaskPlan(plan, context), { name: "StockTaskPlanError", code: "INVALID_STOCK_TASK_PLAN" });

test("計畫驗證保留原始日期、不裁切、不補值，並凍結執行資料", () => {
  const plan = validateStockTaskPlan(chart, options);
  assert.deepEqual(plan, chart);
  assert.ok(Object.isFrozen(plan));
  assert.throws(() => { plan.symbols.push("1101"); });
  assert.throws(() => { plan.metrics[0] = "price"; });
  assert.deepEqual(stockTaskPlanChartArgs(plan), { kind: "volume", symbols: ["2330"], startDate: "2025-12-01", endDate: "2026-01-02" });
});

test("財務指標明確映射到受控工具 categories，可比較兩股", () => {
  const plan = validateStockTaskPlan({ ...chart, kind: "financial", symbols: ["2330", "2454"], metrics: ["income", "margins"] }, options);
  assert.deepEqual(stockTaskPlanChartArgs(plan).categories, ["income", "margins"]);
  assert.deepEqual(stockTaskPlanChartArgs(plan).symbols, ["2330", "2454"]);
});

test("拒絕未知模式、種類、指標、額外程式／數據／網址及自由文字理由", () => {
  for (const patch of [
    { mode: "image" }, { kind: "pie" }, { metrics: ["custom"] },
    { code: "process.exit()" }, { data: [99999] }, { imageUrl: "https://example.test/a.svg" },
    { reasonCode: "這裡是不應寫入日誌的自由推理" },
  ]) rejects({ ...chart, ...patch });
});

test("股票只能使用當輪允許清單，不得憑歷史增加或重複", () => {
  for (const symbols of [["1101"], ["2330", "2330"], ["2330", "2454"], []]) rejects({ ...chart, symbols });
  rejects({ ...text, symbols: ["1101"] });
});

test("模式、種類及指標必須一致，不接受悄悄改圖", () => {
  for (const patch of [
    { kind: null }, { metrics: [] }, { metrics: ["volume", "volume"] }, { metrics: ["price"] },
    { kind: "kline", metrics: ["volume"] }, { kind: "financial", metrics: ["volume"] },
    { reasonCode: "single-value" },
  ]) rejects({ ...chart, ...patch });
  rejects({ ...text, kind: "volume" });
  rejects({ ...text, reasonCode: "explicit-chart" });
  rejects({ ...text, reasonCode: "time-series" });
  assert.doesNotThrow(() => validateStockTaskPlan({ ...chart, kind: "kline", metrics: ["price"] }, options));
});

test("純文字政策優先於模型計畫，禁止偷偷轉圖", () => {
  const context = { ...options, outputPolicy: { allowChart: false } };
  rejects(chart, context);
  assert.deepEqual(validateStockTaskPlan(text, context), text);
});

test("拒絕缺日期、半套日期、無效日期、逆序與未來日期", () => {
  for (const patch of [
    { startDate: null }, { startDate: null, endDate: null }, { startDate: "2025-02-29" },
    { startDate: "2025-02-30" }, { startDate: "2026-1-01" },
    { startDate: "2026-01-02", endDate: "2026-01-01" }, { endDate: "2026-01-03" },
  ]) rejects({ ...chart, ...patch });
  rejects({ ...text, startDate: "2025-01-01" });
  rejects({ ...text, startDate: "2025-02-30", endDate: "2025-03-01" });
});

test("規劃與執行以台灣當日驗證，跨 UTC 日期仍可查今天", () => {
  assert.equal(stockTaskToday(options.now), "2026-01-02");
  assert.doesNotThrow(() => validateStockTaskPlan({ ...chart, startDate: "2026-01-02", endDate: "2026-01-02" }, options));
});

test("日線366日及財務24個月的邊界直接拒絕，不自行縮短", () => {
  const long = { ...chart, startDate: "2024-01-01" };
  rejects(long);
  rejects({ ...long, kind: "financial", metrics: ["revenue"] });
  assert.doesNotThrow(() => validateStockTaskPlan({ ...long, kind: "financial", metrics: ["revenue"], startDate: "2024-02-01" }, options));
});

test("一般文字或缺股票的澄清可不帶日期，不強制任何圖表", () => {
  assert.deepEqual(validateStockTaskPlan(text, options), text);
  const clarify = { ...text, symbols: [], reasonCode: "needs-clarification" };
  assert.deepEqual(validateStockTaskPlan(clarify, { ...options, symbols: [] }), clarify);
});