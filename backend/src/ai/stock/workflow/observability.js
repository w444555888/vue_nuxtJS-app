import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import { STOCK_AGENT_LIMITS, getStockErrorStatus, notifyStockObservability } from "./runtime.js";

// 這是外層觀測白名單與日誌 phase，不是路由表；排除內層主／子 Agent 的同名事件。
const WORKFLOW_PHASES = Object.freeze({
  check_input: "planning",
  plan_task: "planning",
  validate_plan: "validation",
  announce_plan: "execution",
  render_chart: "execution",
  prepare_text: "execution",
  dispatch_tasks: "execution",
  research_text: "response",
  summarize_chart: "response",
  compose_task_result: "response",
  check_output: "response",
  build_result: "response",
});

/** 以框架提供的 state 與完成路徑生成日誌快照；不合併 state，也不是 checkpoint。 */
const stockWorkflowSnapshot = (node, state, completedNodes, failed = false) => {
  const taskPlan = state.taskPlan || null;
  const isMulti = taskPlan?.mode === "multi";
  const multiStarted = ["dispatch_tasks", "compose_task_result"].includes(node);
  const textStarted = ["prepare_text", "research_text"].includes(node);
  const executionStatus = isMulti
    ? completedNodes.includes("compose_task_result") ? "multi-completed"
      : multiStarted ? (failed ? "multi-failed" : "multi-running")
      : "not-started"
    : state.image ? "chart-succeeded"
    : node === "render_chart" ? (failed ? "chart-failed" : "chart-running")
    : completedNodes.includes("research_text") ? "text-completed"
    : textStarted ? (failed ? "text-failed" : "text-running")
    : "not-started";
  return {
    workflowNode: node,
    workflowNodes: [...completedNodes],
    phase: failed ? WORKFLOW_PHASES[node] : "completed",
    planStatus: taskPlan ? "validated" : failed ? "rejected" : "pending",
    executionStatus,
    taskPlan,
    mcpToolReady: Boolean(state.mcpToolReady),
  };
};

const stockWorkflowMetrics = (metrics, startedAt) => ({
  latencyMs: Date.now() - startedAt,
  attempts: metrics.attempts,
  modelCalls: metrics.modelCalls,
  toolAttempts: metrics.toolAttempts,
  mcpQueries: metrics.mcpQueries,
  delegatedTasks: metrics.delegatedTasks,
  inputTokens: metrics.usageReported ? metrics.inputTokens : null,
  outputTokens: metrics.usageReported ? metrics.outputTokens : null,
  totalTokens: metrics.usageReported ? metrics.totalTokens : null,
});

/**
 * 消費官方工作流串流並通知既有 callbacks；不參與路由、重試或業務結果組合。
 * updates 記完成路徑，values 取完整 state，開始 callback 只補精確失敗位置。
 * @returns {Promise<object>} 工作流已組合完成的 result，錯誤則原樣向外拋出
 */
export const runObservedStockWorkflow = async (workflow, { signal, observability, metrics, startedAt, threadId }) => {
  // 所有進度只存在本次呼叫，不跨請求共用，也不維護 runId 對照表。
  let currentNode = "plan_task";
  let currentState = {};
  let nodeInputState = null;
  const completedNodes = [];
  const startHandler = BaseCallbackHandler.fromMethods({
    handleChainStart(_chain, inputs, _runId, _parentRunId, tags, metadata) {
      const node = metadata?.langgraph_node;
      if (!Object.hasOwn(WORKFLOW_PHASES, node) || !tags?.includes(`graph:step:${metadata.langgraph_step}`)) return;
      currentNode = node;
      // 同步取消可能早於下一筆 values；保留框架已合併的完整節點輸入作錯誤備援。
      nodeInputState = inputs;
    },
  });
  // JavaScript API 是 awaitHandlers，不是 runInline；開始事件先記錄才能精確定位錯誤。
  startHandler.awaitHandlers = true;
  try {
    const streamConfig = {
      streamMode: ["updates", "values"],
      signal, callbacks: [startHandler], recursionLimit: STOCK_AGENT_LIMITS.recursionLimit,
      runName: "stock-workflow", tags: ["stock", "workflow"],
      ...(threadId ? { configurable: { thread_id: threadId } } : {}),
    };
    const stream = await workflow.stream({}, streamConfig);
    for await (const [mode, chunk] of stream) {
      if (mode === "values") {
        currentState = chunk;
      } else if (mode === "updates") {
        // 已完成事件不能用來判定「尚未完成便失敗」的當前節點。
        for (const node of Object.keys(chunk)) {
          if (Object.hasOwn(WORKFLOW_PHASES, node)) completedNodes.push(node);
        }
      }
    }
    // 輸入拒絕不通知成功；輸出護欄替代回覆則屬工作流正常完成。
    if (currentState.inputAllowed) await notifyStockObservability(observability.onSuccess, {
      ...stockWorkflowSnapshot(currentNode, currentState, completedNodes), ...stockWorkflowMetrics(metrics, startedAt),
    });
    return currentState.result;
  } catch (error) {
    const progress = stockWorkflowSnapshot(currentNode, nodeInputState ?? currentState, completedNodes, true);
    const mcpToolReady = progress.mcpToolReady || metrics.mcpQueries > 0;
    if (error instanceof Error) error.mcpToolReady = mcpToolReady;
    await notifyStockObservability(observability.onError, {
      ...progress, ...stockWorkflowMetrics(metrics, startedAt), mcpToolReady,
      responseDiagnostics: error?.name === "StockAgentResponseError" ? error.diagnostics : undefined,
      httpStatus: getStockErrorStatus(error),
      errorCode: error?.code ?? error?.name ?? null,
      errorMessage: error?.message || String(error),
    });
    throw error;
  }
};