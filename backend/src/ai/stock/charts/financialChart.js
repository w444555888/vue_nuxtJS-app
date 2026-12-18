import * as echarts from "echarts";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { isIsoDate, queryFinMindChartDataset } from "./mcpData.js";
import { uploadImageBuffer } from "../../../utils/cloudinary.js";
import {
  FINANCIAL_DATASETS, buildRevenueRows,
  buildIncomeRows, buildCashRows, pivotFinancialRows,
} from "./financialData.js";

dayjs.extend(utc);
dayjs.extend(timezone);

const LABELS = { revenue: "月營收與成長率", income: "季度損益與 EPS", margins: "季度獲利率", balance: "資產負債與單季現金流" };
const COLORS = ["#60a5fa", "#34d399", "#fbbf24", "#c084fc", "#fb7185", "#22d3ee"];

/** Agent 提供明確日期；保留真實日期、台灣當日及 24 個月上限驗證。 */
export const validateFinancialRange = ({ startDate, endDate }, now = new Date()) => {
  if (!isIsoDate(startDate) || !isIsoDate(endDate)) throw new Error("請提供有效的 YYYY-MM-DD 日期");
  const today = dayjs(now).tz("Asia/Taipei").format("YYYY-MM-DD");
  if (startDate > endDate) throw new Error("財務圖表起訖日期不正確");
  if (endDate > today) throw new Error("財務圖表結束日期不可晚於今天");
  if (dayjs.utc(endDate).startOf("month").diff(dayjs.utc(startDate).startOf("month"), "month") >= 24) throw new Error("財務圖表最多支援 24 個月");
  return { startDate, endDate };
};

export const financialQuarters = (startDate, endDate) => {
  const dates = [];
  let month = dayjs(startDate).startOf("month");
  month = month.add(2 - month.month() % 3, "month").endOf("month");
  for (; !month.isAfter(dayjs(endDate).endOf("day")); month = month.startOf("month").add(3, "month").endOf("month")) dates.push(month.format("YYYY-MM-DD"));
  return dates;
};

const panelDefinitions = (categories) => {
  const panels = [];
  const add = (title, source, fields, unit, type = "bar") => panels.push({ title, source, fields, unit, type });
  if (categories.includes("revenue")) {
    add("月營收", "revenue", [["revenue", "營收"]], "新台幣億元");
    add("月營收成長率（YoY／MoM）", "revenue", [["yoy", "YoY"], ["mom", "MoM"]], "%", "line");
  }
  if (categories.includes("income")) {
    add("季營收（僅單季資料）", "income", [["revenue", "營收"]], "新台幣億元");
    add("季營業利益（僅單季資料）", "income", [["operatingIncome", "營業利益"]], "新台幣億元");
    add("季 EPS（不跨季相加）", "income", [["eps", "EPS"]], "元／股");
  }
  if (categories.includes("margins")) add("季度獲利率", "income", [["grossMargin", "毛利率"], ["operatingMargin", "營業利益率"], ["netMargin", "淨利率"]], "%", "line");
  if (categories.includes("balance")) {
    add("季末資產／負債／權益（分組、不重複堆疊）", "balance", [["assets", "資產"], ["liabilities", "負債"], ["equity", "權益"]], "新台幣億元");
    add("單季現金流（由同年度累計差分）", "cash", [["operatingCash", "營業"], ["investingCash", "投資"], ["financingCash", "籌資"]], "新台幣億元");
  }
  return panels;
};

/** 固定圖表規格，金額、每股元與百分比各自獨立座標，不接受模型產生 ECharts 設定。 */
export const buildFinancialChartOption = ({ companies, categories, startDate, endDate }) => {
  const panels = panelDefinitions(categories);
  const height = 130 + panels.length * 300;
  const option = {
    backgroundColor: "#0b1220", animation: false, color: COLORS,
    textStyle: { fontFamily: "Microsoft JhengHei, Noto Sans TC, sans-serif", color: "#d8e1ef" },
    title: [{ text: `${companies.map((company) => company.symbol).join(" / ")} 財務圖表`, left: 36, top: 20,
      textStyle: { color: "#f1f5f9", fontSize: 24 },
      subtext: `${startDate} — ${endDate}  |  FinMind  |  空缺表示資料未提供；非投資建議`, subtextStyle: { color: "#94a3b8" } }],
    grid: [], xAxis: [], yAxis: [], series: [], legend: [],
  };
  panels.forEach((panel, index) => {
    const top = 100 + index * 300;
    const periods = [...new Set(companies.flatMap((company) => company[panel.source].map((row) => row.period)))].sort();
    const names = [];
    option.title.push({ text: `${panel.title} · ${panel.unit}`, left: 36, top, textStyle: { color: "#d8e1ef", fontSize: 16 } });
    option.grid.push({ left: 105, right: 45, top: top + 65, height: 185 });
    option.xAxis.push({ type: "category", gridIndex: index, data: periods, axisLabel: { color: "#94a3b8", rotate: periods.length > 12 ? 35 : 0 } });
    option.yAxis.push({ type: "value", gridIndex: index, axisLabel: { color: "#94a3b8" }, splitLine: { lineStyle: { color: "#26344b" } } });
    companies.forEach((company) => {
      const byPeriod = new Map(company[panel.source].map((row) => [row.period, row]));
      panel.fields.forEach(([field, label]) => {
        const name = `${company.symbol} ${label}`;
        names.push(name);
        option.series.push({
          name, type: panel.type, xAxisIndex: index, yAxisIndex: index,
          connectNulls: false, showSymbol: true, symbolSize: 6, barMaxWidth: 24,
          data: periods.map((period) => {
            const value = byPeriod.get(period)?.[field];
            return value == null ? null : value / (panel.unit === "新台幣億元" ? 100_000_000 : 1);
          }),
        });
      });
    });
    option.legend.push({ data: names, left: 100, top: top + 29, textStyle: { color: "#b8c5d8", fontSize: 11 } });
  });
  return { option, height };
};

export const renderFinancialSvg = (data) => {
  const { option, height } = buildFinancialChartOption(data);
  const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 1400, height });
  try { chart.setOption(option); return chart.renderToSVGString({ useViewBox: true }); }
  finally { chart.dispose(); }
};

/** 受控工具指定指標，財報分季透過 MCP 查詢，與 Agent 共用取消訊號／預算。 */
export const createFinMindFinancialChart = async ({ symbols, startDate, endDate, categories, now = new Date(), signal = AbortSignal.timeout(120_000), onQuery }) => {
  if (!symbols?.length || symbols.length > 2 || symbols.some((symbol) => !/^\d{4}$/.test(symbol))) throw new Error("財務圖表請指定 1 至 2 個四碼股票代號");
  if (!categories?.length || categories.some((category) => !Object.hasOwn(LABELS, category))) throw new Error("未指定有效財務圖表種類");
  validateFinancialRange({ startDate, endDate }, now);
  const today = dayjs(now).tz("Asia/Taipei").format("YYYY-MM-DD");
  const warnings = new Set();
  const companies = symbols.map((symbol) => ({ symbol, revenue: [], income: [], balance: [], cash: [] }));
  const expectedQuarters = financialQuarters(startDate, endDate);
  const jobs = [];
  const addJob = (company, source, start, end) => jobs.push(async () => {
    try {
      signal.throwIfAborted();
      const rows = await queryFinMindChartDataset({
        dataset: FINANCIAL_DATASETS[source], data_id: company.symbol, start_date: start, end_date: end,
      }, { signal, onQuery });
      company[source].push(...rows);
    } catch (error) {
      if (signal.aborted || error?.name === "StockAgentLimitError") throw error;
      warnings.add(`${company.symbol} ${source === "revenue" ? "月營收" : FINANCIAL_DATASETS[source]} ${start}～${end} 查詢不完整（無資料、權限或查詢錯誤）`);
    }
  });
  for (const company of companies) {
    if (categories.includes("revenue")) {
      // 查詢日期是公告月份。歷史年度的 12 月營收要查到次年 1 月，顯示時仍以營收年月篩選。
      const nextMonthEnd = dayjs(endDate).add(1, "month").endOf("month").format("YYYY-MM-DD");
      addJob(company, "revenue", dayjs(startDate).subtract(13, "month").startOf("month").format("YYYY-MM-DD"), nextMonthEnd > today ? today : nextMonthEnd);
    }
    // 多查第一個顯示季度的前一季（Q1 不跨年），供半年報判別／現金流差分。
    // 長格式財報按季拆查，避免 MCP 500 列顯示上限；損益與現金流補必要前季。
    const first = expectedQuarters[0];
    const baselineStart = first && !first.endsWith("03-31")
      ? dayjs(first).startOf("month").subtract(3, "month").endOf("month").format("YYYY-MM-DD") : first;
    for (const quarter of first ? financialQuarters(baselineStart, endDate) : []) {
      if (categories.includes("income") || categories.includes("margins")) addJob(company, "income", quarter, quarter);
      if (categories.includes("balance")) {
        if (quarter >= startDate) addJob(company, "balance", quarter, quarter);
        addJob(company, "cash", quarter, quarter);
      }
    }
  }
  if (jobs.length > 64) throw new Error("財務 MCP 查詢數超過上限，請縮小期間");
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(2, jobs.length) }, async () => {
    while (cursor < jobs.length) await jobs[cursor++]();
  }));
  signal.throwIfAborted();
  for (const company of companies) {
    company.revenue = buildRevenueRows(company.revenue, company.symbol, startDate, endDate);
    const income = buildIncomeRows(company.income, company.symbol);
    const incomeDates = new Set(income.map((row) => row.date));
    for (const row of income) {
      const month = row.date.slice(5, 7);
      const previous = `${row.date.slice(0, 4)}-${month === "06" ? "03-31" : "09-30"}`;
      if ((month === "06" || month === "12") && !incomeDates.has(previous)) {
        // 半年報公司不可把半年數當單季；查詢缺季時也採保守留空。
        for (const field of ["revenue", "operatingIncome", "eps", "grossMargin", "operatingMargin", "netMargin"]) row[field] = null;
        if (row.date >= startDate) warnings.add(`${company.symbol} ${row.period} 缺前季損益表，可能為半年報，未繪製為單季`);
      }
    }
    for (const [source, rows] of [["income", income], ["balance", pivotFinancialRows(company.balance, company.symbol)], ["cash", buildCashRows(company.cash, company.symbol)]]) {
      const map = new Map(rows.map((row) => [row.date, row]));
      company[source] = expectedQuarters.map((date) => map.get(date) || { date, period: `${date.slice(0, 4)} Q${Number(date.slice(5, 7)) / 3}` });
    }
  }
  const panels = panelDefinitions(categories);
  let available = 0;
  for (const panel of panels) for (const company of companies) {
    const values = company[panel.source].flatMap((row) => panel.fields.map(([field]) => row[field]));
    available += values.filter((value) => value != null).length;
    if (!values.length || values.some((value) => value == null)) warnings.add(`${company.symbol} ${panel.title} 有缺值；圖中留空，不補零`);
  }
  if (!available) throw new Error("所選期間沒有足夠財務資料可繪圖，請調整期間或確認 FinMind 權限");
  const svg = renderFinancialSvg({ companies, categories, startDate, endDate });
  const upload = await uploadImageBuffer(Buffer.from(svg, "utf8"), {
    folder: "stock-charts", public_id: `financial-${symbols.join("-")}-${Date.now()}`, resource_type: "image", format: "svg",
  });
  if (!upload?.secure_url) throw new Error("財務圖表已產生，但圖片儲存服務未回傳網址");
  return {
    text: [
      `${symbols.join("、")} 財務圖表（${startDate} 至 ${endDate}）：${categories.map((category) => LABELS[category]).join("、")}。`,
      "金額：新台幣億元；EPS：元／股；成長率與獲利率：%。月營收按營收年月（非公告月）；YoY／MoM 由原始營收計算，基期缺漏或非正值時不計算。",
      "損益表為單季；EPS 不跨季相加；資產負債為季末餘額；現金流為同年度相鄰累計差分的單季數。金融業科目可能不同，不適用的指標留空。",
      "淨利率＝本期淨利／營收；最新月份或季報可能尚未公布。",
      ...[...warnings].map((warning) => `注意：${warning}。`),
      "資料來源：FinMind。以上資訊僅供參考，非投資建議。",
    ].join("\n"),
    imageUrl: upload.secure_url, replyPath: "finmind-financial-chart", dataSource: "finmind-mcp", mcpToolReady: true,
  };
};