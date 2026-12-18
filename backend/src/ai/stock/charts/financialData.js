import dayjs from "dayjs";

// 口徑來源：https://finmind.github.io/tutor/TaiwanMarket/Fundamental/
// revenue/value 為新台幣元；損益表已是單季值，現金流則是年初至今累計。
export const FINANCIAL_DATASETS = Object.freeze({
  revenue: "TaiwanStockMonthRevenue",
  income: "TaiwanStockFinancialStatements",
  balance: "TaiwanStockBalanceSheet",
  cash: "TaiwanStockCashFlowsStatement",
});

export const financialNumber = (value) => {
  if (value === null || value === undefined || !String(value).trim()) return null;
  const text = String(value).trim().replaceAll(",", "");
  const number = Number(/^\(.*\)$/.test(text) ? `-${text.slice(1, -1)}` : text);
  return Number.isFinite(number) ? number : null;
};

const monthKeys = (startDate, endDate) => {
  const keys = [];
  for (let date = dayjs(startDate).startOf("month"); !date.isAfter(dayjs(endDate), "month"); date = date.add(1, "month")) keys.push(date.format("YYYY-MM"));
  return keys;
};

const ratioGrowth = (current, base) => current === null || base === null || base <= 0 ? null : (current - base) / base * 100;

export const buildRevenueRows = (records, symbol, startDate, endDate) => {
  const map = new Map();
  for (const record of records) {
    if (String(record.stock_id) !== symbol) throw new Error("FinMind 回傳股票代號不符");
    const year = Number(record.revenue_year);
    const month = Number(record.revenue_month);
    if (!Number.isInteger(year) || year < 1990 || !Number.isInteger(month) || month < 1 || month > 12) continue;
    const key = `${year}-${String(month).padStart(2, "0")}`;
    const revenue = financialNumber(record.revenue);
    if (map.has(key) && map.get(key) !== revenue) throw new Error("同月份營收有衝突，無法確定資料版本");
    map.set(key, revenue);
  }
  return monthKeys(startDate, endDate).map((period) => {
    const revenue = map.get(period) ?? null;
    return {
      period, revenue,
      yoy: ratioGrowth(revenue, map.get(dayjs(`${period}-01`).subtract(1, "year").format("YYYY-MM")) ?? null),
      mom: ratioGrowth(revenue, map.get(dayjs(`${period}-01`).subtract(1, "month").format("YYYY-MM")) ?? null),
    };
  });
};

const aliases = {
  revenue: ["Revenue"], grossProfit: ["GrossProfit"], operatingIncome: ["OperatingIncome"],
  netIncome: ["IncomeAfterTaxes"], eps: ["EPS"], assets: ["TotalAssets", "Assets"],
  liabilities: ["Liabilities", "TotalLiabilities"], equity: ["Equity", "TotalEquity"],
  operatingCash: ["CashFlowsFromOperatingActivities"],
  investingCash: ["CashProvidedByInvestingActivities", "CashFlowsFromInvestingActivities"],
  financingCash: ["CashFlowsProvidedFromFinancingActivities", "CashProvidedByFinancingActivities", "CashFlowsFromFinancingActivities"],
};

export const pivotFinancialRows = (records, symbol) => {
  const map = new Map();
  for (const record of records) {
    if (String(record.stock_id) !== symbol) throw new Error("FinMind 回傳股票代號不符");
    const date = String(record.date);
    if (!/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(date)) continue;
    if (!map.has(date)) map.set(date, {});
    const values = map.get(date);
    if (Object.hasOwn(values, record.type) && values[record.type] !== financialNumber(record.value)) throw new Error("同季財報有衝突資料");
    values[record.type] = financialNumber(record.value);
  }
  return [...map].sort(([a], [b]) => a.localeCompare(b)).map(([date, values]) => ({
    date, period: `${date.slice(0, 4)} Q${Number(date.slice(5, 7)) / 3}`,
    ...Object.fromEntries(Object.entries(aliases).map(([field, names]) => [field, names.map((name) => values[name]).find((value) => value !== null && value !== undefined) ?? null])),
  }));
};

export const buildIncomeRows = (records, symbol) => pivotFinancialRows(records, symbol).map((row) => ({
  ...row,
  grossMargin: row.revenue > 0 && row.grossProfit !== null ? row.grossProfit / row.revenue * 100 : null,
  operatingMargin: row.revenue > 0 && row.operatingIncome !== null ? row.operatingIncome / row.revenue * 100 : null,
  netMargin: row.revenue > 0 && row.netIncome !== null ? row.netIncome / row.revenue * 100 : null,
}));

/** 現金流以同年度相鄰累計相減；缺上一季時留空，不把半年累計冒充單季。 */
export const buildCashRows = (records, symbol) => {
  const rows = pivotFinancialRows(records, symbol);
  const dates = new Map(rows.map((row) => [row.date, row]));
  return rows.map((row) => {
    const quarter = Number(row.date.slice(5, 7)) / 3;
    const previousDate = dayjs(row.date).startOf("month").subtract(3, "month").endOf("month").format("YYYY-MM-DD");
    const previous = dates.get(previousDate);
    return { ...row, ...Object.fromEntries(["operatingCash", "investingCash", "financingCash"].map((field) => [
      field, quarter === 1 ? row[field] : row[field] !== null && previous?.[field] != null ? row[field] - previous[field] : null,
    ])) };
  });
};