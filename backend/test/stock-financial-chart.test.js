import assert from "node:assert/strict";
import { beforeEach, after, mock, test } from "node:test";
import {
  financialNumber, buildRevenueRows, buildIncomeRows,
  pivotFinancialRows, buildCashRows,
} from "../src/ai/stock/charts/financialData.js";
import { extractSymbols } from "../src/ai/stock/conversation/intent.js";
import { clearRoomStockSession, getRoomStockSession, setRoomStockSession } from "../src/ai/stock/memory/langgraphMemory.js";

const calls = [];
const uploads = [];
const infoLogs = [];
let agentError;
let toolScript;
let uploadScript;
let active = 0;
let maxActive = 0;
const table = (rows) => ({ structuredContent: { data: rows } });
const financial = (date, type, value, stock_id = "2330") => ({ date, stock_id, type, value });
const fiscal = (year, month, revenue, stock_id = "2330") => ({
  date: `${year + (month === 12 ? 1 : 0)}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}-01`,
  stock_id, revenue_year: year, revenue_month: month, revenue,
});

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("不可直接查詢 HTTP API"); };
mock.module("../mcp/client.js", { namedExports: { getMCPClient: async () => ({ callTool: async ({ name, arguments: args }, _schema, options) => {
  assert.equal(name, "query_dataset");
  calls.push([args, options]);
  active += 1;
  maxActive = Math.max(maxActive, active);
  try {
    await new Promise((resolve) => setImmediate(resolve));
    return await toolScript(args);
  }
  finally { active -= 1; }
} }) } });
mock.module("../src/utils/cloudinary.js", { namedExports: { uploadImageBuffer: async (...args) => {
  uploads.push(args);
  return uploadScript(...args);
} } });
mock.module("../src/utils/logger.js", { defaultExport: { info(message) { infoLogs.push(message); }, error() {}, debug() {}, warn() {} } });
const {
  validateFinancialRange, financialQuarters,
  buildFinancialChartOption, renderFinancialSvg, createFinMindFinancialChart: createFinancialChart,
} = await import("../src/ai/stock/charts/financialChart.js");
const { createFinMindStockChart } = await import("../src/ai/stock/charts/chart.js");

const ALL = ["revenue", "income", "margins", "balance"];
// 圖表單元測試直接指定指標；正式流程由 Agent 的工具參數提供，不再用關鍵字路由。
const createFinMindFinancialChart = (options) => createFinancialChart({
  categories: ALL, startDate: "2025-01-01", endDate: "2025-12-31", now: new Date("2026-01-02"), ...options,
});
const fixture = ({ dataset, data_id, start_date, end_date }) => {
  if (dataset === "TaiwanStockPrice") return table([
    { date: "2025-01-02", stock_id: data_id, open: 100, max: 105, min: 99, close: 104, Trading_Volume: 1200 },
  ]);
  if (dataset === "TaiwanStockMonthRevenue") return table([
    fiscal(2024, 1, 100, data_id), fiscal(2024, 12, 150, data_id),
    fiscal(2025, 1, 200, data_id), fiscal(2025, 2, 220, data_id),
  ].filter((row) => row.date >= start_date && row.date <= end_date));
  return table(financialQuarters(start_date, end_date).flatMap((date) => {
    const q = Number(date.slice(5, 7)) / 3;
    const types = dataset === "TaiwanStockFinancialStatements" ? {
      Revenue: q * 1e9, GrossProfit: q * 6e8, OperatingIncome: q * 4e8, IncomeAfterTaxes: q * 3e8, EPS: q * 2,
    } : dataset === "TaiwanStockBalanceSheet" ? { TotalAssets: 10e9, Liabilities: 4e9, Equity: 6e9 }
      : { CashFlowsFromOperatingActivities: q * 5e8, CashProvidedByInvestingActivities: q * -2e8, CashFlowsProvidedFromFinancingActivities: q * -1e8 };
    return Object.entries(types).map(([type, value]) => financial(date, type, value, data_id));
  }));
};

beforeEach(() => {
  calls.length = 0; uploads.length = 0; active = 0; maxActive = 0;
  infoLogs.length = 0; agentError = null;
  toolScript = fixture;
  uploadScript = () => ({ secure_url: "https://example.test/financial.svg" });
});
after(() => { globalThis.fetch = originalFetch; mock.restoreAll(); });

test("財務數字接受逗號、科學記號、括號負值，缺值不變零", () => {
  assert.equal(financialNumber("1,234.50"), 1234.5);
  assert.equal(financialNumber("1.28352e+11"), 128352000000);
  assert.equal(financialNumber("(123)"), -123);
  for (const value of ["", " ", "--", "NaN", "Infinity", undefined, null]) assert.equal(financialNumber(value), null);
  assert.equal(financialNumber("0"), 0);
});

test("月營收按營收月份而非公告日期，跨年 MoM 及 YoY 可超過 100%", () => {
  const rows = buildRevenueRows([fiscal(2024, 1, 100), fiscal(2024, 12, 200), fiscal(2025, 1, 400)], "2330", "2025-01-01", "2025-02-28");
  assert.deepEqual(rows[0], { period: "2025-01", revenue: 400, yoy: 300, mom: 100 });
  assert.deepEqual(rows[1], { period: "2025-02", revenue: null, yoy: null, mom: null });
});

test("月營收零基期、缺去年同月與衝突版本不製造假成長率", () => {
  const rows = buildRevenueRows([fiscal(2024, 12, 0), fiscal(2025, 1, 100)], "2330", "2025-01-01", "2025-01-31");
  assert.equal(rows[0].mom, null); assert.equal(rows[0].yoy, null);
  assert.throws(() => buildRevenueRows([fiscal(2025, 1, 100), fiscal(2025, 1, 200)], "2330", "2025-01-01", "2025-01-31"), /衝突/);
  assert.throws(() => buildRevenueRows([fiscal(2025, 1, 100, "2454")], "2330", "2025-01-01", "2025-01-31"), /代號不符/);
});

test("損益表已是單季，不再次差分；獲利率及 EPS 單位獨立", () => {
  const records = ["03-31", "06-30"].flatMap((date) => Object.entries({ Revenue: 1000, GrossProfit: 600, OperatingIncome: 400, IncomeAfterTaxes: 300, EPS: 2.37 })
    .map(([type, value]) => financial(`2025-${date}`, type, value)));
  const rows = buildIncomeRows(records, "2330");
  assert.equal(rows[1].revenue, 1000); assert.equal(rows[1].eps, 2.37);
  assert.equal(rows[1].grossMargin, 60); assert.equal(rows[1].operatingMargin, 40); assert.equal(rows[1].netMargin, 30);
  assert.equal(buildIncomeRows([financial("2025-03-31", "Revenue", 0)], "2330")[0].grossMargin, null);
});

test("資產總額不包含 _per 比率，權益不誤用損益歸屬母公司業主", () => {
  const rows = pivotFinancialRows([
    financial("2025-03-31", "TotalAssets", 100), financial("2025-03-31", "TotalAssets_per", 999),
    financial("2025-03-31", "EquityAttributableToOwnersOfParent", 777),
  ], "2330");
  assert.equal(rows[0].assets, 100); assert.equal(rows[0].equity, null);
  assert.throws(() => pivotFinancialRows([financial("2025-03-31", "Revenue", 1, "2454")], "2330"), /代號不符/);
});

test("現金流 YTD 轉單季，負值保留、缺前季留空、跨年 Q1 不扣上年", () => {
  const records = [
    financial("2024-12-31", "CashFlowsFromOperatingActivities", 9999),
    financial("2025-03-31", "CashFlowsFromOperatingActivities", 100),
    financial("2025-06-30", "CashFlowsFromOperatingActivities", 250),
    financial("2025-06-30", "CashFlowsProvidedFromFinancingActivities", -60),
    financial("2025-03-31", "CashFlowsProvidedFromFinancingActivities", -20),
    financial("2025-12-31", "CashFlowsFromOperatingActivities", 800),
  ];
  const rows = buildCashRows(records, "2330");
  assert.equal(rows[0].operatingCash, null);
  assert.equal(rows[1].operatingCash, 100);
  assert.equal(rows[2].operatingCash, 150); assert.equal(rows[2].financingCash, -40);
  assert.equal(rows[3].operatingCash, null);
});

test("財務日期直接驗證、台灣時區與 24 月邊界，不補日期或裁切未來區間", () => {
  const now = new Date("2026-01-01T18:00:00Z");
  const range = { startDate: "2024-02-01", endDate: "2026-01-02" };
  assert.deepEqual(validateFinancialRange(range, now), range);
  assert.throws(() => validateFinancialRange({ ...range, startDate: "2024-01-31" }, now), /24/);
  assert.doesNotThrow(() => validateFinancialRange({ startDate: "2024-02-29", endDate: "2024-03-01" }, now));
  for (const invalid of [
    {}, { content: "2025 年財報" }, { startDate: null, endDate: "2025-03-01" },
    { startDate: "2025-02-30", endDate: "2025-03-31" },
    { startDate: "2025-02-29", endDate: "2025-03-31" },
    { startDate: "2025-2-01", endDate: "2025-03-31" },
  ]) assert.throws(() => validateFinancialRange(invalid, now), /有效/);
  assert.throws(() => validateFinancialRange({ startDate: "2026-01-01", endDate: "2026-12-31" }, now), /今天/);
  assert.throws(() => validateFinancialRange({ startDate: "2025-05-01", endDate: "2025-04-01" }, now), /起訖/);
  assert.deepEqual(financialQuarters("2025-02-01", "2025-10-01"), ["2025-03-31", "2025-06-30", "2025-09-30"]);
});

test("年份、日期不當股票，斜線及多股票代號正常，會話保留比較標的", () => {
  assert.deepEqual(extractSymbols("2025 年 2330 和 2454 財報"), ["2330", "2454"]);
  assert.deepEqual(extractSymbols("2330/2454"), ["2330", "2454"]);
  assert.deepEqual(extractSymbols("2025-01-01 至 2025-12-31 2330"), ["2330"]);
  assert.deepEqual(extractSymbols("2024至2025年2330"), ["2330"]);
  const room = "financial-session-test";
  setRoomStockSession(room, "2330", { question: "比較", reply: "好了", symbols: ["2330", "2454"] });
  setRoomStockSession(room, "2330", { question: "財報", reply: "圖表" });
  assert.deepEqual(getRoomStockSession(room).trackedSymbols, ["2330", "2454"]);
  setRoomStockSession(room, "1101", { question: "換股", reply: "好了" });
  assert.deepEqual(getRoomStockSession(room).trackedSymbols, ["1101"]);
  clearRoomStockSession(room);
});

test("八個獨立面板：金額、EPS、百分比各自獨立，缺值與負值保留", () => {
  const company = { symbol: "2330", revenue: [{ period: "2025-01", revenue: 1e9, yoy: 120, mom: null }],
    income: [{ period: "2025 Q1", revenue: 1e9, operatingIncome: 2e8, eps: 3, grossMargin: 60, operatingMargin: 20, netMargin: 10 }],
    balance: [{ period: "2025 Q1", assets: 1e9, liabilities: 3e8, equity: 7e8 }],
    cash: [{ period: "2025 Q1", operatingCash: 1e8, investingCash: -1e8, financingCash: null }],
  };
  const data = { companies: [company], categories: ALL, startDate: "2025-01-01", endDate: "2025-12-31" };
  const { option } = buildFinancialChartOption(data);
  assert.equal(option.grid.length, 8);
  assert.equal(option.yAxis.length, 8);
  assert.equal(option.series.find((item) => item.name === "2330 EPS").data[0], 3);
  assert.equal(option.series[0].data[0], 10);
  assert.equal(option.series[1].data[0], 120);
  assert.equal(option.series[2].data[0], null);
  assert.ok(option.series.every((item) => !item.stack));
  assert.equal(option.series.find((item) => item.name === "2330 投資").data[0], -1);
  assert.match(renderFinancialSvg(data), /<svg/);
});

test("四類圖表離線端到端：MCP、至多雙並行、26次分季查詢、SVG 上傳", async () => {
  toolScript = (args) => {
    const records = fixture(args).structuredContent.data;
    if (!records.length) return table([]);
    const columns = Object.keys(records[0]);
    return { content: [{ type: "text", text: [
      `| ${columns.join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`,
      ...records.map((record) => `| ${columns.map((column) => record[column]).join(" | ")} |`),
    ].join("\n") }] };
  };
  const result = await createFinMindFinancialChart({ symbols: ["2330", "2454"] });
  assert.equal(result.replyPath, "finmind-financial-chart");
  assert.equal(result.imageUrl, "https://example.test/financial.svg");
  assert.equal(calls.length, 26); assert.equal(maxActive, 2);
  assert.ok(calls.every(([, options]) => options.signal instanceof AbortSignal));
  assert.equal(new Set(calls.map(([, options]) => options.signal)).size, 1);
  assert.equal(result.dataSource, "finmind-mcp");
  assert.equal(result.mcpToolReady, true);
  assert.match(uploads[0][0].toString(), /<svg/);
  assert.match(uploads[0][0].toString(), /2454/);
  assert.equal(uploads[0][1].format, "svg");
  assert.match(result.text, /單季/); assert.match(result.text, /留空/);
  assert.ok(calls.filter(([args]) => args.dataset !== "TaiwanStockMonthRevenue")
    .every(([args]) => args.start_date === args.end_date));
});

test("半年報與缺季不得當單季，仍可顯示其他有效指標並標記缺漏", async () => {
  toolScript = (args) => {
    const result = fixture(args);
    return args.dataset === "TaiwanStockFinancialStatements"
      ? table(result.structuredContent.data.filter((row) => /06-30|12-31/.test(row.date))) : result;
  };
  const result = await createFinMindFinancialChart({ symbols: ["2330"] });
  assert.match(result.text, /可能為半年報/);
  assert.match(result.text, /損益表/);
});

test("全無資料與圖片上傳失敗不回傳假圖表", async () => {
  toolScript = () => ({ isError: true });
  await assert.rejects(createFinMindFinancialChart({ symbols: ["2330"], categories: ["revenue"] }), /沒有足夠/);
  assert.equal(uploads.length, 0);
  toolScript = fixture;
  uploadScript = () => ({});
  await assert.rejects(createFinMindFinancialChart({ symbols: ["2330"], categories: ["revenue"] }), /未回傳網址/);
});

test("超過雙股票與無效期間在連線查詢前拒絕", async () => {
  await assert.rejects(createFinMindFinancialChart({ symbols: ["2330", "2454", "1101"] }), /1 至 2/);
  await assert.rejects(createFinMindFinancialChart({ symbols: ["2330"], startDate: "2023-01-01" }), /24/);
  await assert.rejects(createFinMindFinancialChart({ symbols: ["2330"], startDate: undefined }), /有效/);
  await assert.rejects(createFinMindFinancialChart({ symbols: ["2330"], startDate: "2025-02-30" }), /有效/);
  await assert.rejects(createFinMindFinancialChart({ symbols: ["2330"], endDate: "2026-01-03" }), /今天/);
  await assert.rejects(createFinMindFinancialChart({ symbols: ["2330"], endDate: "2024-12-31" }), /起訖/);
  assert.equal(calls.length, 0);
  assert.equal(uploads.length, 0);
});

test("歷史年度最後一月查到次月公告，仍按營收月份繪圖", async () => {
  toolScript = () => table([fiscal(2024, 12, 100), fiscal(2025, 11, 150), fiscal(2025, 12, 200)]);
  await createFinMindFinancialChart({ symbols: ["2330"], categories: ["revenue"], now: new Date("2026-02-02") });
  assert.equal(calls[0][0].end_date, "2026-01-31");
  assert.match(uploads[0][0].toString(), /2025-12/);
});

test("雙股票跨三個西元年度的 24 月區間仍受查詢預算控制", async () => {
  const result = await createFinMindFinancialChart({ symbols: ["2330", "2454"], startDate: "2024-12-01", endDate: "2026-11-30", now: new Date("2026-12-15") });
  assert.ok(calls.length <= 56);
  assert.equal(result.replyPath, "finmind-financial-chart");
});

test("取消訊號中止查詢，不繼續繪圖上傳", async () => {
  const controller = new AbortController();
  const mockedTimeout = mock.method(AbortSignal, "timeout", () => controller.signal);
  toolScript = () => { controller.abort(new Error("test deadline")); controller.signal.throwIfAborted(); };
  try {
    await assert.rejects(createFinMindFinancialChart({ symbols: ["2330"] }), /test deadline/);
    assert.equal(uploads.length, 0);
  } finally { mockedTimeout.mock.restore(); }
});

const saved = [];
const agentCalls = [];
mock.module("../src/prisma.js", { defaultExport: {
  user: { findUnique: async () => ({ id: 7 }) },
  chatRoomMember: { upsert: async () => ({}) },
  message: { create: async ({ data }) => {
    saved.push(data);
    return { ...data, id: saved.length, user: { id: 7, username: "StockBot" }, createdAt: new Date().toISOString() };
  } },
} });
mock.module("../src/services/chatRag/indexer.js", { namedExports: { scheduleRoomMessageIndex() {} } });
mock.module("../src/ai/core/gemini.js", { namedExports: { GEMINI_MODEL: "offline", isTransientGeminiOverload: () => false } });
mock.module("../src/ai/stock/agent.js", { namedExports: { runStockAgent: async (args) => {
  agentCalls.push(args);
  if (agentError) throw agentError;
  // 這裡只測聊天室呼叫統一入口與觀測橋接；真正規劃／工具迴圈在 stock-agent.test.js 驗證。
  await args.observability.onPlan({ planStatus: "validated", taskPlan: { mode: args.outputPolicy.allowChart ? "chart" : "text", symbols: args.symbols } });
  if (!args.outputPolicy.allowChart) return { text: "離線純文字", replyPath: "offline", mcpToolReady: true };
  return createFinMindFinancialChart({ symbols: args.symbols, categories: /YoY/.test(args.content) ? ["revenue"] : ALL });
} } });
const { triggerGroupStockAiReply } = await import("../src/services/groupStockAi.js");
const { createStockResponse } = await import("../src/ai/stock/response.js");

test("聊天室統一呼叫 Agent，儲存 imageUrl、推送狀態、繼承雙股票追問", async () => {
  saved.length = 0; agentCalls.length = 0;
  const events = [];
  const io = { to: () => ({ emit: (name, data) => events.push({ name, data }) }) };
  const roomId = "financial-integration";
  await triggerGroupStockAiReply({ roomId, content: "2330 和 2454 2025 年財報圖表", io });
  assert.equal(saved[0].imageUrl, "https://example.test/financial.svg");
  assert.equal(agentCalls.length, 1);
  assert.ok(calls.every(([args]) => args.dataset !== "TaiwanStockPrice"));
  assert.deepEqual(getRoomStockSession(roomId).trackedSymbols, ["2330", "2454"]);
  calls.length = 0;
  await triggerGroupStockAiReply({ roomId, content: "同時給我財報", io });
  assert.deepEqual([...new Set(calls.map(([args]) => args.data_id))], ["2330", "2454"]);
  assert.ok(events.some(({ name, data }) => name === "receive_message" && data.imageUrl));
  assert.equal(events.at(-1).data.status, "idle");
  await triggerGroupStockAiReply({ roomId, content: "不用圖只要文字財報", io });
  assert.equal(agentCalls.length, 3);
  assert.equal(agentCalls.at(-1).outputPolicy.allowChart, false);
  assert.equal(saved.at(-1).imageUrl, null);
  clearRoomStockSession(roomId);
});

test("聊天室整合：月營收問題沿用 Agent 圖表結果（Agent 替身）", async () => {
  saved.length = 0; agentCalls.length = 0;
  toolScript = () => table([fiscal(2024, 1, 100), fiscal(2025, 1, 200)]);
  const events = [];
  const io = { to: () => ({ emit: (name, data) => events.push({ name, data }) }) };
  const roomId = "financial-original-repro";
  try {
    await triggerGroupStockAiReply({ roomId, content: "2330 近一年月營收 YoY MoM", io });
    assert.equal(agentCalls.length, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0].dataset, "TaiwanStockMonthRevenue");
    assert.equal(saved[0].imageUrl, "https://example.test/financial.svg");
    assert.ok(events.some(({ name, data }) => name === "receive_message" && data.imageUrl === saved[0].imageUrl));
    assert.equal(events.at(-1).data.status, "idle");
  } finally { clearRoomStockSession(roomId); }
});

test("聊天室將已驗證計畫記錄為 STOCK_TASK_PLAN，與回覆共用 requestId", async () => {
  const roomId = "task-plan-observability";
  const io = { to: () => ({ emit() {} }) };
  try {
    await triggerGroupStockAiReply({ roomId, content: "2330 EPS 是什麼，只要文字", io });
    const plan = JSON.parse(infoLogs.find((line) => line.startsWith("STOCK_TASK_PLAN ")).slice("STOCK_TASK_PLAN ".length));
    const flow = JSON.parse(infoLogs.find((line) => line.startsWith("LLM_FLOW ")).slice("LLM_FLOW ".length));
    assert.equal(plan.roomId, roomId);
    assert.equal(plan.requestId, flow.requestId);
    assert.equal(plan.planStatus, "validated");
    assert.equal(plan.taskPlan.mode, "text");
    assert.deepEqual(plan.taskPlan.symbols, ["2330"]);
    assert.equal(calls.length, 0);
  } finally { clearRoomStockSession(roomId); }
});

test("聊天室計畫驗證失敗提示補充查詢，不假稱資料查詢或圖表已完成", async () => {
  const roomId = "task-plan-invalid";
  const events = [];
  const io = { to: () => ({ emit: (name, data) => events.push({ name, data }) }) };
  agentError = Object.assign(new Error("invalid plan"), { name: "StockTaskPlanError" });
  try {
    await triggerGroupStockAiReply({ roomId, content: "2330 K線", io });
    const reply = events.find(({ name }) => name === "receive_message").data;
    assert.match(reply.content, /無法確認有效的股票查詢計畫/);
    assert.equal(reply.imageUrl, null);
    assert.equal(events.at(-1).data.status, "idle");
    assert.equal(calls.length, 0);
    assert.equal(uploads.length, 0);
  } finally { clearRoomStockSession(roomId); }
});

test("K 線離線端到端走 MCP，沿用 SVG 上傳，不直接查 HTTP", async () => {
  const result = await createFinMindStockChart({ symbol: "2330", startDate: "2025-01-01", endDate: "2025-01-03", now: new Date("2026-01-02") });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].dataset, "TaiwanStockPrice");
  assert.equal(result.dataSource, "finmind-mcp");
  assert.equal(result.mcpToolReady, true);
  assert.match(uploads[0][0].toString(), /<svg/);
  assert.equal(result.imageUrl, "https://example.test/financial.svg");
});

test("K 線缺日期、無效日期、倒序、未來或超長期間在 MCP 查詢與上傳前拒絕", async () => {
  for (const range of [
    {}, { startDate: "2025-02-30", endDate: "2025-03-01" },
    { startDate: "2025-03-02", endDate: "2025-03-01" },
    { startDate: "2026-01-02", endDate: "2026-01-03" },
    { startDate: "2024-01-01", endDate: "2025-12-31" },
  ]) {
    await assert.rejects(createFinMindStockChart({ symbol: "2330", ...range, now: new Date("2026-01-02") }), /日期|一年/);
  }
  assert.equal(calls.length, 0);
  assert.equal(uploads.length, 0);
});

test("分季查詢仍補前季基期，資產負債不多查前季", async () => {
  const range = { startDate: "2025-04-01", endDate: "2025-06-30" };
  await createFinMindFinancialChart({ symbols: ["2330"], ...range });
  const params = new Map([...calls].reverse().map(([args]) => [args.dataset, args]));
  assert.equal(params.get("TaiwanStockFinancialStatements").start_date, "2025-03-31");
  assert.equal(params.get("TaiwanStockCashFlowsStatement").start_date, "2025-03-31");
  assert.equal(params.get("TaiwanStockBalanceSheet").start_date, "2025-06-30");
  assert.doesNotMatch((await createFinMindFinancialChart({ symbols: ["2330"], categories: ["income"], ...range })).text, /可能為半年報/);
});

test("統一輸出政策只禁止圖片，不替 Agent 選擇圖表種類", async () => {
  agentCalls.length = 0;
  const observability = { onPlan: async () => {} };
  for (const content of ["純文字2330財報", "2330不要畫圖", "不用圖", "只用文字", "下載2330年報PDF"]) {
    const result = await createStockResponse({ content, effectiveSymbol: "2330", symbols: ["2330"], observability });
    assert.equal(agentCalls.at(-1).outputPolicy.allowChart, false);
    assert.equal(result.outputMode, "text-only");
    assert.equal(result.imageUrl, null);
  }
  for (const content of ["2330 K 線圖", "2330 近一年月營收 YoY MoM", "什麼是 EPS", "2330 收盤價"]) {
    const result = await createStockResponse({ content, effectiveSymbol: "2330", symbols: ["2330"], observability });
    assert.equal(agentCalls.at(-1).outputPolicy.allowChart, true);
    assert.equal(result.outputMode, "agent-choice");
  }
});