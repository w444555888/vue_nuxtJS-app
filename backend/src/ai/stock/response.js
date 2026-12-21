import { runStockAgent } from "./agent.js";

/** 解析圖片輸出政策：只限制是否允許圖表，不負責選擇圖表種類。 */
const resolveStockResponsePolicy = (content) => {
  const text = String(content || "").replace(/\s+/g, "");
  const textOnly = /純文字|只要文字|只用文字|文字就好|不要(?:畫)?圖|不用(?:畫)?圖|不需要(?:畫)?圖|PDF|下載|年報檔/i.test(text);
  return { allowChart: !textOnly, mode: textOnly ? "text-only" : "agent-choice" };
};

/**
 * 股票 AI 統一回覆入口：套用圖片輸出政策，委派 Agent 進行任務規劃、驗證與執行，並統一回傳格式。
 * 股票選擇與 Session 備援由呼叫端完成，本函式只接收並轉交。
 *
 * @param {object} options - 選項
 * @param {string} options.content - 使用者的股票問題
 * @param {string | null} options.effectiveSymbol - 本次採用的主要股票代號；呼叫端優先取本次訊息第一筆，否則沿用 Session，無代號時為 null
 * @param {string[]} [options.symbols] - 本次允許處理的股票清單；呼叫端優先取本次訊息，否則沿用 Session 或以主要股票作為備援；未傳入時由 Agent 以主要股票建立清單
 * @param {object[]} [options.history] - 呼叫端提供、與本次主要股票相關的近期問答；未傳入時由 Agent 使用空陣列
 * @param {object} [options.observability] - 觀測回呼，記錄任務計畫、執行成功與失敗
 * @param {Date} [options.now] - 日期驗證使用的基準時間，可供測試指定；未傳入時由 Agent 使用目前時間
 */
export const createStockResponse = async ({ content, effectiveSymbol, symbols, history, observability, now, threadId, roomId, requestId }) => {
  const outputPolicy = resolveStockResponsePolicy(content);
  const result = await runStockAgent({
    content,
    effectiveSymbol,
    symbols,
    history,
    observability,
    now,
    outputPolicy,
    threadId,
    roomId,
    requestId,
  });
  return {
    ...result,
    imageUrl: outputPolicy.allowChart ? result.imageUrl || null : null,
    dataSource: "finmind-mcp",
    outputMode: outputPolicy.mode,
  };
};