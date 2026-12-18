import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { containsFuzzyStockIntent, extractSymbols } from "../src/ai/stock/conversation/intent.js";
import { buildStockFollowupPrompt } from "../src/ai/stock/research/prompt.js";
import { shouldTriggerStockAi } from "../src/ai/stock/conversation/trigger.js";
import {
  normalizeFinMindPriceRows,
  normalizeFinMindVolumeRows,
  renderCandlestickSvg,
  renderVolumeSvg,
  validateStockChartRange,
} from "../src/ai/stock/charts/chart.js";

// 固定題庫：不呼叫外部模型或 FinMind，驗證股票 AI 的觸發規則與 Prompt 護欄。
const intentCases = [
  ["查 2330 今天收盤價", true],
  ["台積電的營收年增率", true],
  ["外資今天買超哪些股票", true],
  ["0050 的殖利率是多少", true],
  ["大盤今天走勢如何", true],
  ["EPS 與本益比", true],
  ["stock quote for 2330", true],
  ["請問聊天室怎麼建立", false],
  ["明天晚上要吃什麼", false],
];

for (const [question, expected] of intentCases) {
  test(`股票意圖：${question}`, () => {
    assert.equal(containsFuzzyStockIntent(question), expected);
  });
}

const symbolCases = [
  ["2330 收盤價", ["2330"]],
  ["請比較 0050 與 2317", ["0050", "2317"]],
  ["股票代號 1101", ["1101"]],
  ["沒有股票代號", []],
];

for (const [question, expected] of symbolCases) {
  test(`股票代號解析：${question}`, () => {
    assert.deepEqual(extractSymbols(question), expected);
  });
}

test("Prompt 要求使用 FinMind 工具與資料來源", () => {
  const prompt = buildStockFollowupPrompt("2330 收盤價", "2330");
  assert.match(prompt, /FinMind 官方 MCP 工具/);
  assert.match(prompt, /資料來源 FinMind/);
  assert.match(prompt, /查詢資料日期/);
});

test("Prompt 禁止杜撰數字", () => {
  const prompt = buildStockFollowupPrompt("2330 收盤價", "2330");
  assert.match(prompt, /不要杜撰數字/);
});

test("Prompt 固定要求投資免責聲明", () => {
  const prompt = buildStockFollowupPrompt("2330 可以買嗎", "2330");
  assert.match(prompt, /以上資訊僅供參考，非投資建議/);
});

test("Prompt 帶入股票代號作為 data_id", () => {
  const prompt = buildStockFollowupPrompt("查股價", "2330");
  assert.match(prompt, /data_id：2330/);
});

test("未提供股票代號時 Prompt 明確標示未知", () => {
  const prompt = buildStockFollowupPrompt("今天大盤如何", null);
  assert.match(prompt, /目前追蹤股票代號：未知/);
  assert.match(prompt, /本輪個股查詢 data_id：尚未提供/);
});

test("股票代號可觸發比較問題", () => {
  assert.equal(shouldTriggerStockAi("請比較 2330 和 2317", "eval-room-compare"), true);
});

test("K 線圖直接驗證日期、台灣時區與一年上限，不重新解析自然語言", () => {
  const now = new Date("2026-11-27T12:00:00.000Z");
  const range = { startDate: "2026-08-01", endDate: "2026-08-31" };
  assert.deepEqual(validateStockChartRange(range, now), range);
  const taiwanToday = { startDate: "2026-01-02", endDate: "2026-01-02" };
  assert.deepEqual(validateStockChartRange(taiwanToday, new Date("2026-01-01T18:00:00.000Z")), taiwanToday);
  assert.doesNotThrow(() => validateStockChartRange({ startDate: "2025-11-27", endDate: "2026-11-27" }, now));
  assert.throws(() => validateStockChartRange({ startDate: "2025-11-26", endDate: "2026-11-27" }, now), /最多支援一年/);
  assert.throws(() => validateStockChartRange({ startDate: "2026-11-27", endDate: "2026-11-28" }, now), /今天/);
  for (const invalid of [
    {}, { content: "近三個月" }, { startDate: null, endDate: "2026-01-01" },
    { startDate: "2025-02-29", endDate: "2025-03-01" },
    { startDate: "2026-2-01", endDate: "2026-03-01" },
    { startDate: "2026-03-02", endDate: "2026-03-01" },
  ]) assert.throws(() => validateStockChartRange(invalid, now), /日期區間無效/);
  assert.doesNotThrow(() => validateStockChartRange({ startDate: "2024-02-29", endDate: "2024-03-01" }, now));
});

test("整理 MCP 資料列的日價欄位並依日期排序", () => {
  const rows = normalizeFinMindPriceRows([
    { date: "2026-01-02", stock_id: "2330", open: 101, max: 105, min: 99, close: 104, Trading_Volume: 1200 },
    { date: "2026-01-01", stock_id: "2330", open: 100, max: 102, min: 98, close: 101, Trading_Volume: 900 },
  ]);

  assert.deepEqual(rows, [
    { date: "2026-01-01", open: 100, high: 102, low: 98, close: 101, volume: 900 },
    { date: "2026-01-02", open: 101, high: 105, low: 99, close: 104, volume: 1200 },
  ]);
});

test("日價缺值、零價格、不合法 OHLC 或負成交量不會被畫成 K 棒", () => {
  const valid = { date: "2026-01-02", open: 101, max: 105, min: 99, close: 104, Trading_Volume: 1200 };
  for (const invalid of [{ open: null }, { close: "" }, { open: 0 }, { open: -1 }, { max: 100 }, { min: 102 }, { Trading_Volume: -1 }, { date: "2026-02-30" }]) {
    assert.throws(() => normalizeFinMindPriceRows([{ ...valid, ...invalid }]), /沒有回傳/);
  }
  assert.throws(() => normalizeFinMindPriceRows([]), /沒有回傳/);
  assert.throws(() => normalizeFinMindPriceRows("| date | open |"), /JSON 陣列/);
});

test("K 線圖可輸出含均線與成交量的 SVG", () => {
  const svg = renderCandlestickSvg({
    symbol: "2330",
    startDate: "2026-01-01",
    endDate: "2026-01-02",
    rows: [
      { date: "2026-01-01", open: 100, high: 102, low: 98, close: 101, volume: 900 },
      { date: "2026-01-02", open: 101, high: 105, low: 99, close: 104, volume: 1200 },
    ],
  });

  assert.match(svg, /<svg/);
  assert.match(svg, /MA5/);
  assert.match(svg, /MA20/);
  assert.match(svg, /成交量/);
  assert.match(svg, /2026-01-01/);
});

test("獨立成交量按日期排序，保留零量，不依賴價格或誤用成交金額", () => {
  assert.deepEqual(normalizeFinMindVolumeRows([
    { date: "2026-01-02", open: null, Trading_Volume: "261,241", Trading_money: 999999 },
    { date: "2026-01-01", Trading_Volume: 0 },
    { date: "2026-01-03", Trading_Volume: null, Trading_money: 123 },
    { date: "2026-01-04", Trading_Volume: -1 },
    { date: "2026-02-30", Trading_Volume: 100 },
  ]), [{ date: "2026-01-01", volume: 0 }, { date: "2026-01-02", volume: 261241 }]);
  assert.throws(() => normalizeFinMindVolumeRows([]), /沒有回傳/);
  assert.throws(() => normalizeFinMindVolumeRows("表格文字"), /JSON 陣列/);
  for (const volume of [undefined, null, "", "--", -1, Infinity]) {
    assert.throws(() => normalizeFinMindVolumeRows([{ date: "2026-01-01", Trading_Volume: volume }]), /沒有回傳/);
  }
});

test("獨立成交量輸出 SVG、股數單位及日期，不混入 K 線或均線", () => {
  const svg = renderVolumeSvg({
    symbol: "8155", startDate: "2026-12-01", endDate: "2026-12-15",
    rows: [{ date: "2026-12-14", volume: 507161 }, { date: "2026-12-15", volume: 261241 }],
  });
  assert.match(svg, /<svg/);
  assert.match(svg, /8155 每日成交量/);
  assert.match(svg, /成交量（股）/);
  assert.match(svg, /2026-12-01/);
  assert.doesNotMatch(svg, /日 K 線|MA5|MA20/);
  assert.throws(() => renderVolumeSvg({ rows: [] }), /沒有成交量/);
});

test("Prompt 保留近期對話脈絡", () => {
  const prompt = buildStockFollowupPrompt("那成交量呢", "2330", [
    { question: "2330 收盤價", reply: "請參考 FinMind" },
  ]);

  assert.match(prompt, /第 1 輪問題：2330 收盤價/);
  assert.match(prompt, /第 1 輪回答摘要：請參考 FinMind/);
});