import { tool } from "langchain";
import * as z from "zod";
import { createFinMindStockChart } from "../charts/chart.js";
import { createFinMindFinancialChart } from "../charts/financialChart.js";

/** 每輪獨立的繪圖工具。不接受資料列、程式碼、URL 或任意 ECharts option。 */
export const createStockChartTool = ({ symbols, signal, onQuery, now = new Date() }) => {
  let image;
  let attempted = false;
  const allowedSymbols = new Set(symbols);
  const renderTool = tool(async ({ kind, symbols: selected, startDate, endDate, categories }) => {
    if (attempted) return "本輪已嘗試產生圖表，不再重複查詢或上傳；請依先前結果回答。";
    if (selected.some((symbol) => !allowedSymbols.has(symbol))) throw new Error("繪圖標的必須是本輪使用者提供或目前追蹤的股票");
    if (kind !== "financial" && selected.length !== 1) throw new Error("K 線／成交量圖只接受一檔股票");
    if (kind === "financial" && !categories?.length) throw new Error("財務圖表必須選擇至少一種指標類別");
    // 無論後續是否成功，同一輪只允許一次繪圖，避免模型重試造成重複副作用。
    attempted = true;
    const options = { startDate, endDate, now, signal, onQuery };
    image = kind === "financial"
      ? await createFinMindFinancialChart({ ...options, symbols: selected, categories })
      : await createFinMindStockChart({ ...options, kind, symbol: selected[0] });
    // 模型只取得程式產生的說明，不負責組裝或重寫圖片網址。
    return `圖表已產生，系統會隨最終回答附圖，勿自行編造圖片連結。\n${image.text}`;
  }, {
    name: "render_stock_chart",
    description: "根據 FinMind MCP 原始資料產生 ECharts 圖片。需要 K 線、獨立每日成交量、月營收、YoY/MoM、EPS、獲利率、資產負債或現金流圖表時使用；成交量／量能走勢用 kind=volume，不必要求使用者改問 K 線。工具自行查 MCP、驗證及計算，不需先重複 query_dataset。禁止傳數值、程式碼或圖片網址。K 線與成交量最多一年且單檔，財務最多24個月且兩檔；本輪最多一張。",
    schema: z.object({
      kind: z.enum(["kline", "volume", "financial"]).describe("kline日K含成交量副圖；volume獨立每日成交量（股）；financial財務圖表"),
      symbols: z.array(z.string().regex(/^\d{4}$/)).min(1).max(2).refine((items) => new Set(items).size === items.length, "不可重複代號"),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("顯示起日；月營收 YoY/MoM 基期由工具自動補查"),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("顯示迄日，不可晚於今天"),
      categories: z.array(z.enum(["revenue", "income", "margins", "balance"])).max(4).optional()
        .describe("financial必填；revenue月營收及成長率、income季損益EPS、margins獲利率、balance資產負債及現金流；財報四類全選"),
    }).strict(),
  });
  return { tool: renderTool, getImage: () => image };
};