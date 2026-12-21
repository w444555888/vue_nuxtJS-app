/**
 * 股票工作流的「流程表」：負責安排步驟，不把所有研究細節寫在這裡。
 *
 * 建議閱讀順序：
 * 1. StockWorkflowState：本輪要保存哪些資料。
 * 2. createStockWorkflowNodes：各個步驟實際做什麼。
 * 3. createStockWorkflow：把步驟接成可以執行的流程。
 *
 * 正常流程：
 * 輸入檢查 → 模型提出計畫 → 程式驗證 → 通知計畫
 *   ├─ 圖表：程式查資料／畫圖／上傳 → 模型摘要
 *   └─ 文字：準備工具 → Agent 研究
 * 最後都接：輸出檢查 → 組合回覆 → 結束。
 * 輸入拒絕則直接結束；節點拋出錯誤則向外傳遞，不偷偷換另一條分支。
 */

// LangGraph 官方 API：START／END 是特殊起終點，StateGraph 建立流程，StateSchema 定義資料欄位。
import { END, START, StateGraph, StateSchema } from "@langchain/langgraph";
// Zod：以下用 z.boolean()／z.string() 等描述欄位；不是另外一個 Agent。
import * as z from "zod";
// 文字研究需要的 FinMind 工具：只有走文字分支時才取得工具列表。
import { getFinMindLangChainTools } from "../tools/finmind.js";
// 受控圖表工具：程式依已驗證計畫呼叫，不交給模型自由選擇繪圖參數。
import { createStockChartTool } from "../tools/chart.js";
// 輸入／輸出護欄：檢查規則，不代表已完成所有金融數字的事實查核。
import { validateStockInput, validateStockOutput } from "./guardrails.js";
// 計畫的三件事：讓模型提出計畫、程式驗證計畫、把合法計畫轉成圖表參數。
import { createStockTaskPlan, validateStockTaskPlan, stockTaskPlanChartArgs } from "./taskPlan.js";
// 兩種模型能力：有工具的文字研究，以及沒有工具的圖表摘要。
import { runStockTextResearch, summarizeStockChart } from "../research/research.js";
import { runStockReactSubTask } from "../research/reactTaskGraph.js";
// 執行支援：建立模型、通知觀測，以及在操作前檢查並計入工具／MCP 預算。
import { STOCK_AGENT_LIMITS, createStockModel, notifyStockObservability, reserveStockMcpQuery, reserveStockToolAttempt } from "./runtime.js";

// ── 第一部分：本輪工作流的資料袋（state）────────────────────────
// state 放「問題處理到哪裡、得到什麼結果」。模型、工具、signal、callbacks、預算放 runtime。
// 每個節點只回傳需要更新的欄位，LangGraph 會保留其他欄位，不用手動複製整份 state。
// 此處沒有累加 reducer：同一欄位收到新值時取代舊值，不會自動追加文字或合併物件內部欄位。
// .default(...) 是欄位未提供時的初始值；.nullable() 表示也允許 null。
// z.custom() 未提供驗證條件，只容納既有物件；計畫業務驗證仍由 validateStockTaskPlan 負責。
const StockWorkflowState = new StateSchema({
  // 輸入護欄是否通過；初始不放行，等 checkInput 明確設定。
  inputAllowed: z.boolean().default(false),
  // 模型提出的草案：尚未經程式驗證，不能直接拿去查詢或繪圖。
  rawPlan: z.custom().nullable().default(null),
  // 程式接受並凍結的計畫：後續分支與工具參數以它為準。
  taskPlan: z.custom().nullable().default(null),
  // 圖表工具產生的說明文字，稍後提供摘要模型；不是圖片本身。
  chartDescription: z.string().default(""),
  // 程式保存的圖片結果，包含真正 imageUrl 與圖表說明 text；不是模型產出的連結。
  image: z.custom().nullable().default(null),
  // 文字研究或圖表摘要的公開回答，接著交給輸出護欄檢查。
  text: z.string().default(""),
  // 公開回答是否通過輸出規則；初始不放行。
  outputAllowed: z.boolean().default(false),
  // 多任務子圖每項的最終結果；單一路徑時維持空陣列。
  taskResults: z.array(z.custom()).default([]),
  // 工具就緒／執行狀態標記；true 不代表每個數字都已通過事實查核。
  mcpToolReady: z.boolean().default(false),
  // 最後交給呼叫端的回覆物件；輸入拒絕時也會在這裡先放安全替代文字。
  result: z.custom().nullable().default(null),
});

/**
 * 根據子任務複雜度自動調整並行數：
 * - 單純任務（少量或同質）維持較低並行，降低工具與模型競爭。
 * - 混合任務（圖表 + 文字且數量較多）提高並行，縮短整體等待時間。
 * 最終仍受 STOCK_AGENT_LIMITS.parallelTasks 上限約束。
 */
const resolveAdaptiveParallelWorkers = (tasks) => {
  const total = Array.isArray(tasks) ? tasks.length : 0;
  if (total <= 0) return 1;

  const chartCount = tasks.filter((task) => task?.mode === "chart").length;
  const textCount = tasks.filter((task) => task?.mode === "text").length;

  let preferred = 2;
  if (total >= 3 && chartCount > 0 && textCount > 0) preferred = 3;
  if (total >= 5) preferred = 4;

  return Math.max(1, Math.min(STOCK_AGENT_LIMITS.parallelTasks, preferred, total));
};

// ── 第二部分：建立各步驟的函式，這裡還沒有開始執行 ─────────────────
/**
 * 回傳工作流節點函式。建立這個物件不會立刻查資料或呼叫模型；接成圖並執行後才會跑。
 * 函式透過閉包取得本次 runtime：可理解成每個步驟都拿得到本輪的共用工作用品。
 * @param {object} runtime 本輪問題、允許股票、政策、callbacks、預算與中止訊號。
 * @returns {object} 具名節點函式，供下方 addNode／addSequence 註冊。
 */
const createStockWorkflowNodes = (runtime) => {
  // 這些依賴在本輪建立時就已存在。
  // 不在這裡解構 model／tools：它們分別要等 planTask／prepareText 執行時才準備好。
  const { content, symbols, outputPolicy, observability, metrics, signal, now } = runtime;
  return {
    // 【輸入關卡】不呼叫模型。回傳的 inputAllowed 會決定繼續規劃或直接 END。
    checkInput() {
      const { allowed } = validateStockInput(content);
      return { inputAllowed: allowed, result: allowed ? null : {
        text: "無法處理此股票問題，請重新提供明確且不包含系統指令的股票代號或問題。",
        replyPath: "guardrail", mcpToolReady: false,
      } };
    },
    // 【規劃】此時輸入已通過，才建立本輪共用模型，讓規劃器提出 rawPlan。
    async planTask() {
      // 通過輸入護欄才建立模型；runtime 每請求獨立，不跨聊天室共用可變欄位。
      runtime.model = createStockModel();
      // {...runtime} 只淺複製選項物件；model／metrics／signal 仍指向同一份依賴，沒有重置預算。
      // await 等規劃完成才回傳；失敗就拋出，後面的驗證／查詢不會繼續。
      return { rawPlan: await createStockTaskPlan({ ...runtime }) };
    },
    // 【驗證】模型提出的不一定能執行，這裡才決定是否正式接受。
    validatePlan(state) {
      // 驗證與凍結計畫在任何 MCP discovery、查詢與上傳之前。
      // 使用本輪股票允許清單、圖片政策與日期基準檢查；不合法就拋錯，不自動改模式或日期。
      // 接受後寫入 taskPlan，並將 rawPlan 清為 null，避免後續誤用未驗證版本。
      return { taskPlan: validateStockTaskPlan(state.rawPlan, { symbols, outputPolicy, now }), rawPlan: null };
    },
    // 【通知】告知呼叫端「計畫已接受」；此時不代表資料已查到或圖片已產生。
    async announcePlan(state) {
      // await 等通知結束；通知包裝函式會隔離 callback 自己的錯誤，不因此重跑計畫。
      await notifyStockObservability(observability.onPlan, { taskPlan: state.taskPlan, planStatus: "validated" });
      // onPlan 可能同步取消，保留獨立節點以阻止取數並精確觀察取消位置。
      signal.throwIfAborted();
      // {} 表示這個節點沒有 state 欄位要更新，不是把整份 state 清空。
      return {};
    },
    // 【圖表分支 1】程式直接取數、繪圖、上傳；此節點不要求模型再決定工具或數值。
    async renderChart(state) {
      // 已取消就立刻拋錯，避免在取消後開始取數。
      signal.throwIfAborted();
      // 建立本輪工具，限制為已驗證股票；onQuery 在每次 MCP 查詢前檢查並計入查詢額度。
      // 一次圖表工具內部可能查 MCP 多次（例如分季財報），不能只計算外層一次工具呼叫。
      const chart = createStockChartTool({ symbols: state.taskPlan.symbols, signal, now, onQuery: () => reserveStockMcpQuery(metrics) });
      // 保留一次工具嘗試額度：額度已滿則拋錯，未滿則加一；嘗試失敗也不退還額度。
      reserveStockToolAttempt(metrics);
      // 將合法計畫映射為工具參數，再 invoke 執行；傳入的仍是整輪共用 signal。
      const chartDescription = await chart.tool.invoke(stockTaskPlanChartArgs(state.taskPlan), { signal });
      // 工具回傳文字說明，圖片結果另外由 getImage 取得，兩者一併交給框架保存。
      // 只有整個工具成功才回傳這份更新；失敗不把此節點標成完成。
      return { chartDescription, image: chart.getImage(), mcpToolReady: true };
    },
    // 【文字分支 1】驗證後才探索／取得文字研究可用工具，不提前發送研究查詢。
    async prepareText() {
      // 模型／工具在前置節點才準備完成，不能在 factory 建立時提早解構它們。
      runtime.tools = await getFinMindLangChainTools();
      // discovery 本身不保證能立即被 signal 中斷；回來後再檢查，阻止已取消請求進入研究。
      signal.throwIfAborted();
      // length > 0 只表示有工具可用，不代表已查到股票資料。
      return { mcpToolReady: runtime.tools.length > 0 };
    },
    // 【文字分支 2】讓有 MCP／委派／todos 權限的 Agent 研究，只把公開文字寫入 state。
    // 這裡不手寫模型→工具→模型迴圈，細節交給官方 createAgent 支援的研究能力。
    async researchText(state) {
      return { text: await runStockTextResearch(state, runtime) };
    },
    // 【圖表分支 2】圖已完成，只讓沒有工具的 Agent 整理程式說明，不是把圖片交給模型看。
    async summarizeChart(state) {
      // 與 renderChart 分開：摘要失敗不能重跑查詢／上傳，並仍能記錄產圖成功。
      return { text: await summarizeStockChart(state, runtime) };
    },
    async dispatchTasks(state) {
      const tasks = state.taskPlan?.tasks || [];
      if (!tasks.length) return { taskResults: [], mcpToolReady: false };
      const hasTextTask = tasks.some((task) => task.mode === "text");
      const finmindTools = hasTextTask ? await getFinMindLangChainTools() : [];
      signal.throwIfAborted();
      const pending = [...tasks];
      const results = [];
      const workers = resolveAdaptiveParallelWorkers(tasks);
      await Promise.all(Array.from({ length: workers }, async () => {
        while (pending.length) {
          const task = pending.shift();
          if (!task) continue;
          signal.throwIfAborted();
          try {
            results.push(await runStockReactSubTask({ task, runtime, finmindTools }));
          } catch (error) {
            const errorMessage = String(error?.message || error || "unknown").replace(/\s+/g, " ").trim().slice(0, 160);
            console.warn("[Stock Workflow] multi subtask failed", { taskId: task.taskId, mode: task.mode, error: errorMessage });
            results.push({
              taskId: task.taskId,
              mode: task.mode,
              kind: task.kind,
              image: null,
              mcpToolReady: false,
              text: "子任務未完成，請縮小問題範圍或指定更明確期間後再試。",
              errorMessage,
            });
          }
        }
      }));
      const order = new Map(tasks.map((task, index) => [task.taskId, index]));
      results.sort((left, right) => (order.get(left.taskId) ?? Number.MAX_SAFE_INTEGER) - (order.get(right.taskId) ?? Number.MAX_SAFE_INTEGER));
      return {
        taskResults: results,
        image: results.find((item) => item.image)?.image || null,
        mcpToolReady: results.some((item) => item.mcpToolReady),
      };
    },
    composeTaskResult(state) {
      const sections = state.taskResults
        .map((task) => ({
          task,
          text: String(task.text || "").trim(),
        }))
        .filter((item) => item.text.length > 0)
        .map((item) => `【${item.task.taskId}】${item.text}`);
      const text = sections.length
        ? sections.join("\n\n")
        : "目前無法產出完整混合分析，請拆分成更小的問題重試。";
      return {
        text,
        image: state.image || state.taskResults.find((item) => item.image)?.image || null,
        mcpToolReady: state.mcpToolReady || state.taskResults.some((item) => item.mcpToolReady),
      };
    },
    // 【共同輸出關卡】檢查研究／摘要文字，保存是否允許輸出；不在這裡組合最終回覆。
    // 這是規則護欄，不是另一個模型，也不是逐筆金融數字的完整事實驗證。
    checkOutput(state) {
      return { outputAllowed: validateStockOutput(state.text).allowed };
    },
    // 【共同結果組合】依 outputAllowed 選擇正常回覆或安全替代文字；不再呼叫模型。
    buildResult(state) {
      const isMultiTask = state.taskResults.length > 0;
      const shouldAppendImageText = Boolean(state.image)
        && !isMultiTask
        && state.text !== state.image.text;
      // 真正 imageUrl 由程式保存，不採用模型產出的連結；輸出被拒絕時不附圖。
      // state.outputAllowed ? {...正常結果} : {...替代結果} 是二選一，不是兩份都回傳。
      return { result: state.outputAllowed ? {
        // 有圖且回答不等於程式說明時，追加圖表說明；若本來就用程式說明，避免重複。
        text: shouldAppendImageText ? `${state.text}\n\n${state.image.text}` : state.text,
        // ?.：image 不存在時不存取屬性；|| null：沒有可用網址就回傳 null。
        imageUrl: state.image?.imageUrl || null,
        // 依實際有沒有圖片結果標示回覆路徑，不只依計畫原本選的模式。
        replyPath: state.image ? "langchain-finmind-mcp-chart" : "langchain-finmind-mcp",
        mcpToolReady: state.mcpToolReady,
        taskPlan: state.taskPlan,
        ...(state.taskResults.length ? { taskResults: state.taskResults } : {}),
      } : {
        // 輸出被拒絕仍屬正常完成，回安全文字；這個分支刻意不提供 imageUrl。
        text: "目前無法確認可靠資料來源，因此不提供保證報酬或無法驗證的投資結論。以上資訊僅供參考，非投資建議。",
        // 保留既有契約：此分支 mcpToolReady 固定 true，不代表資料已被完整驗證。
        replyPath: "guardrail", mcpToolReady: true, taskPlan: state.taskPlan,
      } };
    },
  };
};

// ── 第三部分：註冊節點並接線，組裝真正的工作流 ────────────────────
/**
 * 方案 2：固定主 StateGraph＋模組化研究能力。
 * 官方 addSequence 同時註冊具名節點與相鄰邊，不是把多個節點合成一個 Agent。
 * 只用於固定直線段；分支／合流仍明確接邊，保留原十個觀測與失敗邊界。
 * 每請求建立獨立工作流；可選 checkpointer 供短期執行持久化，不提供節點自動重試或回到繪圖的邊。
 * @param {object} runtime 本次請求專屬的依賴；後續節點才會補入 model 與 tools。
 * @returns {object} 已編譯、可呼叫 invoke／stream 的工作流；建立它不代表已開始執行。
 */
export const createStockWorkflow = (runtime) => {
  // 先取得節點函式，這一步不會依物件裡的排列順序把它們全部執行。
  const nodes = createStockWorkflowNodes(runtime);
  // 指定工作流的資料欄位；下方鏈式呼叫是在描述流程，不是在逐行執行研究。
  const graphBuilder = new StateGraph(StockWorkflowState)
    // addNode(流程名稱, 函式)：名稱供接線與日誌使用，函式才是這個步驟要做的工作。
    // 注意傳的是 nodes.checkInput，不是 nodes.checkInput()，所以不會在註冊時立刻執行。
    .addNode("check_input", nodes.checkInput)
    // 規劃直線段：自動註冊三個節點，並接 plan_task → validate_plan → announce_plan。
    // 每個陣列項目都是 [流程名稱, 節點函式]；仍保留三個獨立步驟與失敗位置。
    .addSequence([
      ["plan_task", nodes.planTask],
      ["validate_plan", nodes.validatePlan],
      ["announce_plan", nodes.announcePlan],
    ])
    // 圖表直線段：先完成程式繪圖，再呼叫無工具摘要。
    .addSequence([
      ["render_chart", nodes.renderChart],
      ["summarize_chart", nodes.summarizeChart],
    ])
    // 文字直線段：先取得工具，再啟動文字研究。
    .addSequence([
      ["prepare_text", nodes.prepareText],
      ["research_text", nodes.researchText],
    ])
    .addSequence([
      ["dispatch_tasks", nodes.dispatchTasks],
      ["compose_task_result", nodes.composeTaskResult],
    ])
    // 共同輸出直線段：先檢查文字，再依檢查結果組合回覆。
    // 四次 addSequence 只各自接好段內的邊，不會自動把四段依序串在一起。
    .addSequence([
      ["check_output", nodes.checkOutput],
      ["build_result", nodes.buildResult],
    ])
    // addEdge(A, B)：A 完成後執行 B；START 是框架起點，不是額外的研究節點。
    .addEdge(START, "check_input")
    // 第一個分支：輸入通過才規劃，否則直接結束，回傳 checkInput 已寫好的安全結果。
    // 參數依序是：從哪個節點分支、選目的地的函式、所有可能目的地（不是全部執行）。
    .addConditionalEdges("check_input", (state) => state.inputAllowed ? "plan_task" : END, ["plan_task", END])
    // 第二個分支：依「已驗證計畫」二選一；不是重新詢問模型，也不是關鍵字直接選圖。
    .addConditionalEdges("announce_plan", (state) => {
      if (state.taskPlan.mode === "multi") return "dispatch_tasks";
      return state.taskPlan.mode === "chart" ? "render_chart" : "prepare_text";
    }, ["dispatch_tasks", "render_chart", "prepare_text"])
    // 互斥分支只會執行其中一條，不能用 addEdge([兩個分支], ...) 等待全部完成。
    // 分別接到同一個輸出關卡：本輪選到哪條，就在那條完成後進入 check_output。
    .addEdge("summarize_chart", "check_output")
    .addEdge("research_text", "check_output")
    .addEdge("compose_task_result", "check_output")
    // 結果組好就結束，沒有回到規劃／繪圖的邊，避免再次取數或重傳圖片。
    .addEdge("build_result", END)
    // 檢查圖結構並產生可執行工作流；實際執行是在外部呼叫 stream／invoke 時。
    // 若提供 checkpointer，呼叫端需在 RunnableConfig.configurable 傳入 thread_id。
    ;

  return runtime.checkpointer
    ? graphBuilder.compile({ checkpointer: runtime.checkpointer })
    : graphBuilder.compile();
};