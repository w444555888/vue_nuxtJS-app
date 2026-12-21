// 組裝固定的股票 StateGraph，包含護欄、規劃、驗證、文字／圖表分支與結果組合。
// 此處呼叫 factory 只建立可執行的工作流，不會立即呼叫模型或查詢 MCP。
import { createStockWorkflow } from "./workflow/workflow.js";

// 執行工作流並消費官方串流，記錄完成路徑／失敗位置，通知 callbacks 並回傳結果。
import { runObservedStockWorkflow } from "./workflow/observability.js";

// LIMITS 是整輪工作上限；createStockMetrics 建立本輪實際使用量與 Token 統計。
import { STOCK_AGENT_LIMITS, createStockMetrics } from "./workflow/runtime.js";
import { buildStockThreadId, getStockLangGraphMemory } from "./memory/langgraphMemory.js";

// 轉匯出原本位於本檔案的委派工具 factory，讓既有呼叫端與測試不必修改匯入路徑。
// 這行不執行子研究，也不建立本檔案可直接使用的區域變數；主入口不在此呼叫它。
export { createStockDelegationTool } from "./research/delegation.js";

/**
 * 股票 Agent 主入口，只負責「準備本輪依賴 → 建立工作流 → 執行並觀測」。
 *
 * 職責分工：workflow/workflow.js 控制順序／分支，workflow/taskPlan.js 規劃／驗證，
 * research/research.js 執行文字研究／圖表摘要，workflow/observability.js 處理串流與通知。
 * 內層模型／工具迴圈交給官方 createAgent；本入口不分析股票、不查 MCP、不選圖。
 * 股票代號與近期歷史由呼叫端提供，本入口不解析代號、不自行讀取 Session 或資料庫。
 *
 * @param {object} options 本次股票問題與執行選項。
 * @param {string} options.content 使用者本輪的股票問題，交由工作流先檢查輸入護欄。
 * @param {string|null} options.effectiveSymbol 呼叫端決定的主要股票代號，例如 "2330"。
 * @param {string[]} [options.symbols] 本輪允許的股票清單，可包含比較標的。
 *   未提供時使用 [effectiveSymbol].filter(Boolean)：有主要股票則建立單筆清單，
 *   沒有則為空清單。filter(Boolean) 只移除 falsy 值，不驗證或解析股票代號。
 * @param {object[]} [options.history=[]] 呼叫端提供的近期問答；未提供代表沒有歷史。
 * @param {object} [options.observability={}] 可選的觀測 callbacks，不是模型提示詞。
 * @param {Function} [options.observability.onPlan] 計畫驗證通過後通知；尚未開始取數。
 * @param {Function} [options.observability.onSuccess] 輸出檢查與結果組合完成後通知；
 *   輸出護欄替代文字也屬正常完成，但輸入直接被拒絕時不通知成功。
 * @param {Function} [options.observability.onError] 執行失敗時通知進度、用量與錯誤資訊。
 * @param {object} [options.outputPolicy] 圖片輸出政策；未提供時為 { allowChart: false }。
 * @param {boolean} options.outputPolicy.allowChart 是否允許圖表，不代表一定要畫圖。
 *   正常呼叫端會先判斷政策再傳入；直接呼叫本入口且未傳政策時，預設禁止圖片。
 * @param {Date} [options.now] 規劃與日期驗證的業務基準時間，預設為本次呼叫時的日期；
 *   測試可指定固定日期。它不是計算實際執行耗時的開始時間。
 * @returns {Promise<object>} 工作流已組合的回覆，正常情況包含 text、imageUrl、
 *   replyPath、mcpToolReady 與 taskPlan；輸入拒絕時可能沒有完整計畫／圖片欄位。
 *   圖片網址由程式保存的結果取得，不採用模型生成的網址。
 * @throws {Error} 工作流失敗時讓原始錯誤向外傳遞，不在此吞掉或改成成功回覆。
 *
 * 注意：參數預設值只在欄位為 undefined 時生效，傳入 null 不會套用預設值。
 */
export const runStockAgent = async ({
  content,
  effectiveSymbol,
  symbols = [effectiveSymbol].filter(Boolean),
  history = [],
  observability = {},
  outputPolicy = { allowChart: false },
  now = new Date(),
  threadId,
  roomId,
  requestId,
}) => {
  // 1. 記錄真實開始時間，供觀測模組計算 latencyMs；即使測試指定 now，耗時仍用真實時間。
  const startedAt = Date.now();

  // 2. 每次呼叫建立新的計數物件，不跨聊天室／請求共用。
  // 本輪規劃、主／子研究、圖表與摘要都使用同一物件，避免各自重置額度繞過整輪限制。
  // 記錄模型／工具嘗試、MCP 查詢、委派任務與 Token；預算檢查在後續操作中執行。
  const metrics = createStockMetrics();

  // 3. 建立整輪共用的中止訊號，目前 timeoutMs 為 120 秒；後續階段不重新計時。
  // 這是合作式取消：支援 signal 或主動檢查的操作才會中止，不是強制殺掉所有底層工作。
  const signal = AbortSignal.timeout(STOCK_AGENT_LIMITS.timeoutMs);

  const memory = await getStockLangGraphMemory();
  const resolvedThreadId = buildStockThreadId({ threadId, roomId, requestId, effectiveSymbol });

  // 4. 將問題、政策與共用依賴交給工作流；此時只組裝／編譯，尚未開始研究。
  // 模型在輸入通過後才建立，文字工具在計畫驗證後才取得，避免無效請求提前連線。
  // metrics、signal 是執行依賴，不放進 graph state；state 只保存計畫與執行結果等資料。
  const workflow = createStockWorkflow({
    content,
    effectiveSymbol,
    symbols,
    history,
    observability,
    outputPolicy,
    now,
    metrics,
    signal,
    checkpointer: memory.checkpointer,
  });

  // 5. 真正執行工作流，觀察進度並回傳最終 result；觀測 callbacks 失敗不取代研究結果。
  // async 函式直接回傳 Promise 仍會等待其完成，失敗也會向外傳遞；此處不需要多加 await。
  // 本入口不再組合文字／圖片、不重跑工作流，也不攔截原始錯誤。
  return runObservedStockWorkflow(workflow, {
    signal,
    observability,
    metrics,
    startedAt,
    threadId: resolvedThreadId,
  });
};