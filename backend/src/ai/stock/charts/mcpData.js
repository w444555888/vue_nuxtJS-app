import { getMCPClient } from "../../../../mcp/client.js";

const DATASET_COLUMNS = {
  TaiwanStockPrice: ["date", "stock_id", "open", "max", "min", "close", "Trading_Volume"],
  TaiwanStockMonthRevenue: ["date", "stock_id", "revenue", "revenue_year", "revenue_month"],
  TaiwanStockFinancialStatements: ["date", "stock_id", "type", "value"],
  TaiwanStockBalanceSheet: ["date", "stock_id", "type", "value"],
  TaiwanStockCashFlowsStatement: ["date", "stock_id", "type", "value"],
};

export const isIsoDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const splitRow = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "")
  .split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));

/** MCP 資料只在這裡解析：模型回答絕不作為繪圖數值來源。 */
export const parseFinMindMcpRows = (result, requiredColumns) => {
  if (result?.isError) throw new Error("FinMind MCP 查詢失敗或權限不足");
  const text = (result?.content || []).filter((item) => item?.type === "text").map((item) => item.text).join("\n");
  if (/截斷|truncat|僅顯示前|only (?:the )?first/i.test(text)) throw new Error("FinMind MCP 資料截斷，請縮小期間");
  let rows;
  if (Array.isArray(result?.structuredContent?.data)) {
    rows = result.structuredContent.data;
  } else {
    const lines = text.split(/\r?\n/);
    const headerIndex = lines.findIndex((line) => line.trim().startsWith("|")
      && requiredColumns.every((column) => splitRow(line).includes(column)));
    if (headerIndex < 0) throw new Error("FinMind MCP 沒有可用表格或必要欄位");
    const headers = splitRow(lines[headerIndex]);
    if (new Set(headers).size !== headers.length) throw new Error("FinMind MCP 表格欄名重複");
    rows = [];
    for (const line of lines.slice(headerIndex + 1)) {
      if (!line.trim().startsWith("|")) {
        if (rows.length) break;
        continue;
      }
      const cells = splitRow(line);
      if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
      if (cells.length !== headers.length) throw new Error("FinMind MCP 表格欄位不完整");
      rows.push(Object.fromEntries(headers.map((header, index) => [header, cells[index]])));
    }
  }
  if (rows.length >= 500) throw new Error("FinMind MCP 資料可能達到 500 列上限，請縮小期間");
  if (rows.some((row) => !row || typeof row !== "object" || !requiredColumns.every((column) => Object.hasOwn(row, column)))) {
    throw new Error("FinMind MCP 資料欄位不完整");
  }
  return rows;
};

/** 僅允許固定資料集及查詢參數；統一驗證股票、期間、取消訊號與 MCP 查詢預算。 */
export const queryFinMindChartDataset = async ({ dataset, data_id, start_date, end_date }, { signal, onQuery } = {}) => {
  const columns = Object.hasOwn(DATASET_COLUMNS, dataset) ? DATASET_COLUMNS[dataset] : null;
  if (!columns || typeof data_id !== "string" || !/^\d{4}$/.test(data_id)
    || !isIsoDate(start_date) || !isIsoDate(end_date) || start_date > end_date) throw new Error("FinMind MCP 圖表查詢參數不正確");
  const requestSignal = signal || AbortSignal.timeout(120_000);
  requestSignal.throwIfAborted();
  const client = await getMCPClient();
  requestSignal.throwIfAborted();
  onQuery?.();
  const result = await client.callTool({ name: "query_dataset", arguments: { dataset, data_id, start_date, end_date } }, undefined, { signal: requestSignal });
  requestSignal.throwIfAborted();
  const rows = parseFinMindMcpRows(result, columns);
  if (rows.some((row) => String(row.stock_id) !== data_id || !isIsoDate(row.date) || row.date < start_date || row.date > end_date)) {
    throw new Error("FinMind MCP 股票或日期範圍不符");
  }
  return rows;
};