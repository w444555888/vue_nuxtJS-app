import { createAgent as createReactAgent, tool } from "langchain";
import * as z from "zod";
import { STOCK_AGENT_SYSTEM_PROMPT } from "./prompt.js";
import { stockTaskToday } from "../workflow/taskPlan.js";
import { STOCK_AGENT_LIMITS, createStockMiddleware, extractStockAgentText, stockAgentLimitError } from "../workflow/runtime.js";

/**
 * 建立「委派子代理研究」的工具；factory 本身不執行研究。
 * @param {object} options
 * @param {object} options.model - 用於子代理的模型
 * @param {Array} options.tools - 可用的 FinMind 工具列表，不包含委派工具
 * @param {object} options.metrics - 主／子代理共用的預算與指標
 * @param {AbortSignal} options.signal - 共用的中止訊號
 * @param {Date} [options.now] - 本輪研究日期
 * @returns {ReturnType<typeof tool>} LangChain 工具；執行後才回傳研究摘要的 JSON 字串
 *
 * 使用 ReAct Agent 執行隔離研究，不自行實作模型／工具迴圈。
 * 每批最多兩項並行、整輪最多四項；子代理無主歷史且不能再委派。
 */
export const createStockDelegationTool = ({ model, tools, metrics, signal, now = new Date() }) => {
  let activeTasks = 0;
  return tool(async ({ tasks }) => {
    if (activeTasks + tasks.length > STOCK_AGENT_LIMITS.parallelTasks ||
        metrics.delegatedTasks + tasks.length > STOCK_AGENT_LIMITS.delegatedTasks) {
      throw stockAgentLimitError("股票研究委派已達並行或總任務上限");
    }
    // 先保留整批額度，避免並行批次超限；失敗任務也算已接受的工作，不退還總預算。
    activeTasks += tasks.length;
    metrics.delegatedTasks += tasks.length;
    try {
      // 不傳入主代理的 messages、history、todos，也不設定 checkpointer。
      const results = await Promise.allSettled(tasks.map(async ({ task, symbol }) => {
        const worker = createReactAgent({
          model,
          tools,
          systemPrompt: `${STOCK_AGENT_SYSTEM_PROMPT}\n你是獨立研究員，無權再委派。只完成指定工作，回傳精簡結論、數字、資料日期、來源與限制；工具失敗不可假裝成功。摘要最多 2500 字。`,
          middleware: createStockMiddleware(metrics, tools),
        });
        const result = await worker.invoke({
          messages: [{ role: "user", content: `研究日期：${stockTaskToday(now)}\n股票代號：${symbol}\n指定任務：${task}` }],
        }, {
          // 共用主代理的中止訊號，不為每個子代理重新計時。
          signal,
          // 限制執行圖的步數，不是模型或工具的呼叫次數。
          recursionLimit: STOCK_AGENT_LIMITS.recursionLimit,
          // 以下資訊供 callbacks／LangSmith 追蹤使用，不會自動啟用追蹤或印出日誌。
          runName: "stock-research-worker", // 辨識這次子研究員的執行。
          tags: ["stock", "subagent"], // 依股票研究／子代理分類追蹤紀錄。
          metadata: { symbol }, // 記錄本項股票代號，不作為模型提示詞或查詢參數。
        });
        return { symbol, summary: extractStockAgentText(result).slice(0, 2500) };
      }));
      // allSettled 保留輸入順序；部分失敗只回報缺少資料，不杜撰替代數字。
      return JSON.stringify(results.map((result, index) => result.status === "fulfilled"
        ? { status: "success", ...result.value }
        : { status: "failed", symbol: tasks[index].symbol, summary: "子研究未完成，不可據此推測數字；請說明缺少可靠資料。" }));
    } finally {
      activeTasks -= tasks.length;
    }
  }, {
    name: "delegate_stock_research",
    description: "委派獨立 FinMind 股票研究，每批最多兩項並行，各自使用隔離上下文；回傳摘要而非完整工具歷史。僅用於可分離的複雜工作。",
    schema: z.object({
      tasks: z.array(z.object({
        symbol: z.string().regex(/^\d{4,6}$/).describe("本項研究的台股代號，例如 2330 或 0050"),
        task: z.string().min(1).max(1500).describe("完整研究問題，需包含日期範圍及指標；不可依賴主對話的省略語"),
      })).min(1).max(STOCK_AGENT_LIMITS.parallelTasks),
    }),
  });
};