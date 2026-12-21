import { END, START, StateGraph, StateSchema } from "@langchain/langgraph";
import { createAgent as createReactAgent } from "langchain";
import * as z from "zod";
import { getFinMindLangChainTools } from "../tools/finmind.js";
import { createStockChartTool } from "../tools/chart.js";
import { createStockDelegationTool } from "./delegation.js";
import {
  STOCK_AGENT_LIMITS,
  createStockMiddleware,
  extractStockAgentText,
  reserveStockMcpQuery,
  reserveStockToolAttempt,
} from "../workflow/runtime.js";
import { stockTaskToday } from "../workflow/taskPlan.js";

const MAX_REACT_STEPS = 6;

const ReactSubtaskState = new StateSchema({
  step: z.number().default(0),
  done: z.boolean().default(false),
  decision: z.custom().nullable().default(null),
  observation: z.string().nullable().default(null),
  observations: z.array(z.string()).default([]),
  finalText: z.string().default(""),
  image: z.custom().nullable().default(null),
  mcpToolReady: z.boolean().default(false),
});

const TASK_DECISION_SCHEMA = z.object({
  decision: z.enum(["act", "final"]),
  actionName: z.string().nullable().optional(),
  actionInput: z.record(z.string(), z.unknown()).nullable().optional(),
  finalAnswer: z.string().nullable().optional(),
}).strict();

const toTaskFailureText = (message) => {
  const compact = String(message || "").replace(/\s+/g, " ").trim().slice(0, 120);
  return compact
    ? `子任務未完成：${compact}。請縮小問題範圍或指定更明確期間後再試。`
    : "子任務未完成，請縮小問題範圍或指定更明確期間後再試。";
};

const parseTaskDecision = (text) => {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const source = fenced?.[1] || raw;
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end < 0 || end <= start) {
    throw new Error("子任務 ReAct 決策缺少 JSON 物件");
  }
  const parsed = JSON.parse(source.slice(start, end + 1));
  const validated = TASK_DECISION_SCHEMA.safeParse(parsed);
  if (!validated.success) {
    throw new Error("子任務 ReAct 決策格式不符");
  }
  return validated.data;
};

const buildReasonPrompt = ({ task, toolNames, observations, now }) => {
  const observed = observations.length ? observations.map((item, index) => `${index + 1}. ${item}`).join("\n") : "無";
  return [
    "你是台股子任務執行器，遵循 ReAct：reason -> act -> observe -> reason。",
    `今天日期（台灣）：${stockTaskToday(now)}`,
    `子任務 ID：${task.taskId}`,
    `模式：${task.mode}`,
    `股票：${task.symbols.join("、") || "無"}`,
    `任務說明：${task.instruction}`,
    `可用工具：${toolNames.join("、") || "無"}`,
    "既有觀察：",
    observed,
    "請只輸出一個 JSON 物件，不要輸出其他文字。",
    "若需要呼叫工具，輸出：{\"decision\":\"act\",\"actionName\":\"工具名\",\"actionInput\":{...}}。",
    "若可直接結論，輸出：{\"decision\":\"final\",\"finalAnswer\":\"...\"}。",
  ].join("\n");
};

const createReactSubtaskGraph = ({ task, runtime, toolMap, toolNames, mcpToolNames, getTaskImage }) => {
  const reasonNode = async (state) => {
    runtime.signal.throwIfAborted();
    if (state.done || state.step >= MAX_REACT_STEPS) {
      const lastObservation = String(state.observations?.at(-1) || "").trim();
      return {
        done: true,
        finalText: state.finalText
          || lastObservation
          || "子任務已達步數上限，請縮小查詢範圍後再試。",
      };
    }
    const planner = createReactAgent({
      model: runtime.model,
      tools: [],
      systemPrompt: "你只負責下一步決策，不可杜撰資料，不可輸出程式碼。",
      middleware: createStockMiddleware(runtime.metrics, []),
    });
    const response = await planner.invoke({
      messages: [{ role: "user", content: buildReasonPrompt({ task, toolNames, observations: state.observations, now: runtime.now }) }],
    }, {
      signal: runtime.signal,
      recursionLimit: STOCK_AGENT_LIMITS.recursionLimit,
      runName: "stock-react-subtask-reason",
      tags: ["stock", "react-subtask", task.mode],
      metadata: { taskId: task.taskId },
    });
    const decisionText = extractStockAgentText(response);
    let decision;
    try {
      decision = parseTaskDecision(decisionText);
    } catch {
      // 容錯：模型若直接回公開文字而非 JSON 決策，視為最終答案，避免整個子任務失敗。
      return { done: true, finalText: decisionText };
    }
    if (decision.decision === "final") {
      return { done: true, decision, finalText: String(decision.finalAnswer || "").trim() };
    }
    return { decision };
  };

  const actNode = async (state) => {
    runtime.signal.throwIfAborted();
    if (state.done || state.decision?.decision !== "act") return {};
    const toolName = state.decision.actionName;
    if (!toolName || !toolMap.has(toolName)) {
      return { done: true, finalText: toTaskFailureText(`子任務選擇了不可用工具：${toolName || "<empty>"}`) };
    }
    const selectedTool = toolMap.get(toolName);
    reserveStockToolAttempt(runtime.metrics);
    if (mcpToolNames.has(toolName)) reserveStockMcpQuery(runtime.metrics);
    let output;
    try {
      output = await selectedTool.invoke(state.decision.actionInput || {}, { signal: runtime.signal });
    } catch (error) {
      return { done: true, finalText: toTaskFailureText(error?.message || error) };
    }
    const image = getTaskImage();
    return {
      mcpToolReady: state.mcpToolReady || mcpToolNames.has(toolName),
      image,
      observation: typeof output === "string" ? output : JSON.stringify(output),
    };
  };

  const observeNode = (state) => {
    if (!state.observation) return { step: state.step + 1 };
    return {
      step: state.step + 1,
      observations: [...state.observations, state.observation].slice(-8),
      observation: null,
    };
  };

  const finalizeNode = (state) => ({
    done: true,
    finalText: String(state.finalText || state.image?.text || state.observations.at(-1) || "子任務無法產生可用結果。")
      .trim(),
  });

  return new StateGraph(ReactSubtaskState)
    .addNode("reason", reasonNode)
    .addNode("act", actNode)
    .addNode("observe", observeNode)
    .addNode("finalize", finalizeNode)
    .addEdge(START, "reason")
    .addConditionalEdges("reason", (state) => state.done ? "finalize" : "act", ["finalize", "act"])
    .addEdge("act", "observe")
    .addEdge("observe", "reason")
    .addEdge("finalize", END)
    .compile();
};

const runWithSubtaskTools = async ({ task, runtime, finmindTools }) => {
  if (task.mode === "chart") {
    // chart 子任務使用已驗證計畫直接執行，避免再讓模型重複決策導致無謂失敗。
    const chart = createStockChartTool({
      symbols: task.symbols,
      signal: runtime.signal,
      now: runtime.now,
      onQuery: () => reserveStockMcpQuery(runtime.metrics),
    });
    reserveStockToolAttempt(runtime.metrics);
    let text;
    try {
      text = await chart.tool.invoke({
        kind: task.kind,
        symbols: [...task.symbols],
        startDate: task.startDate,
        endDate: task.endDate,
        ...(task.kind === "financial" ? { categories: [...task.metrics] } : {}),
      }, { signal: runtime.signal });
    } catch (error) {
      return {
        taskId: task.taskId,
        mode: task.mode,
        kind: task.kind,
        text: toTaskFailureText(error?.message || error),
        image: null,
        mcpToolReady: false,
      };
    }
    const image = chart.getImage() || null;
    return {
      taskId: task.taskId,
      mode: task.mode,
      kind: task.kind,
      text: String(text || image?.text || "").trim() || "圖表已產生。",
      image,
      mcpToolReady: Boolean(image),
    };
  }

  const delegation = createStockDelegationTool({
    model: runtime.model,
    tools: finmindTools,
    metrics: runtime.metrics,
    signal: runtime.signal,
    now: runtime.now,
  });
  const tools = [...finmindTools, delegation];
  const toolMap = new Map(tools.map((item) => [item.name, item]));
  const mcpToolNames = new Set(finmindTools.map((item) => item.name));
  const graph = createReactSubtaskGraph({
    task,
    runtime,
    toolMap,
    toolNames: tools.map((item) => item.name),
    mcpToolNames,
    getTaskImage: () => null,
  });
  const state = await graph.invoke({}, {
    signal: runtime.signal,
    recursionLimit: STOCK_AGENT_LIMITS.recursionLimit,
    runName: "stock-react-subtask",
    tags: ["stock", "subtask", "text"],
    metadata: { taskId: task.taskId },
  });
  return {
    taskId: task.taskId,
    mode: task.mode,
    kind: task.kind,
    text: state.finalText,
    image: null,
    mcpToolReady: state.mcpToolReady,
  };
};

export const runStockReactSubTask = async ({ task, runtime, finmindTools = null }) => {
  const sharedTools = finmindTools || await getFinMindLangChainTools();
  return runWithSubtaskTools({ task, runtime, finmindTools: sharedTools });
};
