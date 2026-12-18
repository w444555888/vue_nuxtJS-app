# 股票 AI：結構化規劃與受控執行

## 目錄

- `src/ai/stock/agent.js`：精簡主入口，建立每請求的共享預算／signal，保留原公開匯出。
- `src/ai/stock/workflow/workflow.js`：StateSchema、具名節點與固定 StateGraph，直線段用官方 `addSequence()`。
- `src/ai/stock/research/research.js`：文字研究與無工具圖表摘要，內層使用官方 `createAgent()`。
- `src/ai/stock/research/delegation.js`：按需委派隔離子研究，保留並行／總任務預算。
- `src/ai/stock/workflow/observability.js`：消費官方串流、開始 callback、快照與既有成功／失敗通知。
- `src/ai/stock/research/prompt.js`：共用研究規則與歷史對話提示詞，不取代程式驗證。
- `src/ai/stock/workflow/taskPlan.js`：結構化任務計畫、Zod 與跨欄位業務驗證。
- `src/ai/stock/response.js`：唯一回覆入口與文字／圖片政策。
- `src/ai/stock/workflow/runtime.js`：模型、重試 middleware、預算與統計。
- `src/ai/stock/tools/finmind.js`：FinMind MCP adapter 與九個官方工具允許清單。
- `src/ai/stock/tools/chart.js`：由程式直接執行的受控 `render_stock_chart` 工具，不提供給模型選用。
- `src/ai/stock/charts/chart.js` / `charts/financialChart.js`：固定 K 線／獨立成交量／財務圖表、ECharts SVG SSR 與 Cloudinary 上傳。
- `src/ai/stock/charts/mcpData.js` / `charts/financialData.js`：MCP 查詢與解析／財務計算。
- `mcp/observability.js`：MCP 呼叫日誌、請求關聯與敏感資訊遮蔽。
- `src/ai/stock/workflow/guardrails.js`：股票專用輸入／輸出規則。
- `src/services/groupStockAi.js`：群聊業務整合，維持原位置。

股票根目錄為 backend 下的 src/ai/stock，保留 [模組匯出](../../src/ai/stock/index.js)、[統一回覆](../../src/ai/stock/response.js) 與 [Agent 主入口](../../src/ai/stock/agent.js)；五個功能資料夾為 `workflow/`（流程與執行治理）、`research/`（研究與提示詞）、`charts/`（圖表資料與繪製）、`conversation/`（意圖、觸發與 Session）及 `tools/`（工具介面，位置不變）。本文這五個資料夾的簡寫均相對於股票根目錄。建議閱讀順序為 [Agent 主入口](../../src/ai/stock/agent.js) → [主工作流](../../src/ai/stock/workflow/workflow.js)，再依分支追讀。

## 範圍

- 股票文字與圖表統一進入 [統一回覆入口](../../src/ai/stock/response.js) → [股票 Agent](../../src/ai/stock/agent.js)，不呼叫共用的 `generateAiText()`。
- 客服、聊天室 RAG、原本的 Gemini core 維持不變。
- 股票觸發、聊天室隔離的近期會話、輸入／輸出護欄保留。
- 採兩階段架構：模型先提出結構化計畫，程式驗證後執行；不是由後續工具 loop 決定是否畫圖。
- 純文字／PDF／下載的圖片政策優先；即使模型提出 chart 計畫也拒絕，不自動改成 text。
- 外層明確使用 LangGraph `StateGraph` 管理順序與分支，內層規劃／文字研究／摘要仍使用 LangChain `createAgent()`；`@langchain/langgraph` 明確列為直接依賴，固定 1.7.5。前端、資料庫及 Socket 契約不變。

## 執行流程

1. [統一回覆入口](../../src/ai/stock/response.js) 決定是否允許圖片，進入 Agent 的股票輸入護欄。
2. `ChatGoogle` 使用既有 `GEMINI_MODEL`、`GOOGLE_API_KEY`；`maxRetries: 0`。
3. 規劃器以 `createAgent({ tools: [], responseFormat: toolStrategy(STOCK_TASK_PLAN_SCHEMA, { handleError: false }) })` 產生 `structuredResponse`。只持有結構化輸出能力，沒有 MCP、委派、todos 或繪圖工具權限。
4. 程式重新以 Zod 與跨欄位業務規則驗證計畫；通過前不探索 MCP 工具、不查詢、不上傳。非法計畫直接拒絕，不改日期、不自動 repair。
5. 通過後保存 `taskPlan`，呼叫 `onPlan({ taskPlan, planStatus: "validated" })`。
6. **chart**：程式將計畫轉成參數，直接 `invoke` 一次 `render_stock_chart`。工具自行查 MCP、驗證與計算資料、產生 SVG 並上傳；後續摘要 Agent 的工具列表為空，不再選圖、查詢或上傳。
7. **text**：驗證後才透過 `loadMcpTools()` 探索／取得九個允許的官方工具，保留 `delegate_stock_research` 與 `todoListMiddleware()`，不提供 chart 工具。下載工具可能寫入 MCP 本機快取，不宣稱全部無副作用。
8. 文字研究每批可委派 1–2 項獨立任務，以 `Promise.allSettled()` 並行執行。子 Agent 只收到指定股票、任務與當日日期，不接收主代理 messages、歷史或 todos；不能再委派或繪圖。主代理只取得各項最多 2500 字摘要與成功／失敗狀態。
9. 整理文字並執行輸出護欄；繪圖節點將工具保存的圖片結果放入本輪 state，後端附加真實 `imageUrl`，回傳 `taskPlan`。圖片成功而最終模型文字空白時使用既有程式圖表說明，不重查或重傳。

### 外層工作流節點

採方案 2「固定主 StateGraph＋模組化研究能力」。節點實作集中於具名函式，圖組裝只呈現流程；文字研究與圖表摘要有各自明確的工具權限，不用一個模式判斷函式混合兩者。

本機固定版本 1.7.5 已確認存在官方 [`addSequence()`](https://reference.langchain.com/javascript/langchain-langgraph/index/StateGraph/addSequence)。它合併的是相鄰節點的註冊與接邊寫法，**不合併節點本身**；用於規劃段、chart 段、text 段與輸出段。`check_input` 保留 `addNode()`，分支保留 `addConditionalEdges()`，互斥合流保留各自 `addEdge()`。圖表／取消／驗證邊界仍是原十個節點，不加入整節點重試。

規劃的 `createAgent()`＋`toolStrategy()`、研究／摘要／子代理的 `createAgent()` 已使用官方高階 API，不另寫模型／工具迴圈。官方 [Custom workflow](https://docs.langchain.com/oss/javascript/langchain/multi-agent/custom-workflow) 支援普通函式與完整 Agent 混用。未來只有出現明確動態研究任務需求時，才評估將文字分支升級成 tasks＋Send workers；目前計畫不新增 tasks，也不預先建立空殼 worker 架構。

```mermaid
flowchart TD
	START --> check_input
	check_input -->|拒絕| END
	check_input -->|允許| plan_task
	plan_task --> validate_plan --> announce_plan
	announce_plan -->|chart| render_chart --> summarize_chart
	announce_plan -->|text| prepare_text --> research_text
	summarize_chart --> check_output
	research_text --> check_output
	check_output --> build_result --> END
```

- `plan_task` 才建立模型，輸入被拒絕不啟動模型或 MCP。`validate_plan` 只呼叫既有驗證器，保留凍結後的計畫物件。
- `announce_plan` 在驗證通過後呼叫 `onPlan`，取消請求不再進入取數分支。`prepare_text` 才探索 MCP 工具；`render_chart` 直接執行受控繪圖。
- State 只含本輪計畫、文字、圖片及護欄／工具就緒等資料；模型、工具、callbacks、共享預算與 signal 放在每請求的執行依賴，不放入 state。
- 每請求建立獨立 graph，沒有 checkpointer、恢復、節點自動重試或回到繪圖的邊；不因框架重試整個節點而重查／重傳。模型與 MCP 操作的既有 middleware 重試仍保留。
- 外層透過 `.stream()` 的 `updates` 記錄已完成節點、`values` 取得框架合併後的完整 state，不再使用自訂觀測器 class、runId 對照表或手動合併節點輸出。
- 輕量 `BaseCallbackHandler.fromMethods()` 只監聽外層節點開始，精確記錄執行中／失敗節點；設定 JavaScript 的 `awaitHandlers=true`，而非 `runInline`。取消可能早於下一筆 `values`，因此保留該節點由框架提供的完整輸入，作為錯誤日誌備援。觀測不參與路由；內層 Agent 與委派工具維持原有行為，不改用 `Send` 自動分派。
- `onSuccess` 在輸出檢查及結果組合完成後呼叫；代表流程已完成，仍可能回傳護欄替代文字，而非原模型回答。

每輪正常執行增加一個獨立規劃呼叫。圖表通常仍為兩次模型呼叫（規劃＋無工具摘要）；文字路徑比原本多一次規劃，後續工具 loop／委派仍可能增加呼叫與重試。

### 計畫欄位與驗證

| 欄位 | 契約 |
| --- | --- |
| `mode` | `text`／`chart`，與輸出政策 `outputMode` 不同 |
| `symbols` | 本輪允許的四碼股票，不可重複，schema 最多 8 檔；圖表另有限制 |
| `kind` | `kline`／`volume`／`financial`；text 必須為 null |
| `metrics` | 不重複的 enum 群組：`price`、`volume`、`revenue`、`income`、`margins`、`balance`；不是任意逐欄選圖 |
| `startDate`／`endDate` | 成對的明確 ISO 日期或同為 null；真實日期、起訖順序與 Asia/Taipei 當日檢查；chart 必填 |
| `reasonCode` | `explicit-chart`／`time-series`／`single-value`／`definition`／`text-only`／`research`／`needs-clarification`；chart 只接受前兩者，text 使用其餘代碼 |

`kline` 限單檔且 `metrics=[price]`（日 K、MA 與量）；`volume` 限單檔且 `metrics=[volume]`，兩者最多 366 日。`financial` 最多兩檔、24 個月，選非空財務群組並映射為工具的 `categories`：`revenue` 為月營收及 YoY／MoM、`income` 為單季營收／營業利益／EPS、`margins` 為三種獲利率、`balance` 為資產負債權益與單季現金流，既有財務口徑不變。

模型將自然語言轉為日期；規劃提示在未指定期間時採 K 線近三個月、財務近 12 個月、volume 近一個月，不覆寫明確歷史期間。`kind=volume` 使用 MCP `TaiwanStockPrice.Trading_Volume`，單位為股；已有追蹤股票而單問「成交量／量能」時提示規劃此圖，單日查值、定義及純文字要求則規劃 text。Schema 與業務驗證通過不保證模型已正確理解語意。

`outputMode=agent-choice|text-only` 契約保留；`agent-choice` 只表示允許模型規劃 text 或 chart，不是最終模式，最終看 `taskPlan.mode`。`replyPath` 維持文字 `langchain-finmind-mcp`、有圖 `langchain-finmind-mcp-chart`，以及既有 `guardrail`／橋接層 `fallback`；`dataSource=finmind-mcp` 不變。

`todoListMiddleware` 只負責規劃狀態，不會自動建立子代理。真正委派由自訂工具完成。簡單問題是否委派、複雜工作如何拆分由模型決定，不保證每次都使用。

## 重試與預算

- `modelRetryMiddleware`：單次模型操作最多重試一次，只重試明確的暫時 HTTP／網路錯誤，失敗向外拋出。
- `toolRetryMiddleware`：只套用到允許的官方 FinMind MCP 工具，不重試委派、任務清單或繪圖工具，以免重跑整批研究或重複上傳。每輪最多嘗試一次繪圖。
- 使用 middleware 的 exponential backoff 與 jitter；不宣稱與舊 Gemini core 的 Full Jitter 實作相同。
- 每請求規劃、執行、摘要及主／子代理共用預算：24 次模型嘗試、30 次工具嘗試、64 次 MCP 呼叫（含繪圖內部查詢）、總共 4 個子任務，最多 2 個子任務同時執行。程式直接執行 chart 也明確計入一次 `toolAttempts`。
- K 線與獨立成交量均限單檔、最多 366 日；財務限兩檔、最多 24 個月。財報按季查詢，最多兩個查詢並行，避免 MCP 500 列截斷；全部使用相同取消訊號與 MCP 預算。
- 規劃開始前建立共用 120 秒取消訊號，後續驗證、執行與摘要不重新計時，各 Agent recursionLimit 為 32。請求內 MCP discovery 在計畫驗證後；不保證工具探索本身可被 signal 中斷，與服務啟動預熱／既有連線快取須分開看。
- MCP adapter 1.x 相容既有 `@modelcontextprotocol/sdk` Client；不直接升到要求不同 Client 介面的 2.x。
- MCP 工具／連線描述可快取；對話與任務狀態不跨請求快取。

## 可觀測性

保留 groupStockAi 的 onSuccess／onError，另有 onPlan；監控例外不取代原始執行結果。

- `attempts`：含規劃、摘要與主／子代理的模型總嘗試次數，包含失敗重試，不是整個 Agent 重跑次數。
- `modelCalls`：成功的模型回應數。
- `toolAttempts`：工具總嘗試次數，含直接 chart 執行、MCP、任務清單、委派工具及 MCP 重試。
- `mcpQueries`：主／子代理及繪圖工具內部的 MCP 呼叫次數。
- `delegatedTasks`：已啟動的子任務數量。
- token 包含規劃器與後續主／子代理成功回應已回報的 usage。結構化輸出若回傳 state update，從回傳 `messages` 找原始 AIMessage usage，而非只看最後的框架合成訊息；完全沒有 usage 時為 null，不推算失敗用量。
- `onPlan` 在驗證通過後發出 `STOCK_TASK_PLAN`，由橋接層附 `roomId`／`requestId`。計畫只記錄 schema 欄位與 enum 決策碼，不記自由文字推理、思考過程或原始數值。
- `LLM_METRIC` 包含 `phase`、`planStatus`、`executionStatus`、`taskPlan`：phase 可為 planning／validation／execution／response／completed，計畫為 pending／validated／rejected，執行為 not-started／chart-running／chart-succeeded／chart-failed／text-running／text-completed／text-failed。驗證未通過時 `taskPlan` 為 null，不記錄非法原始計畫。
- `workflowNode` 來自開始 callback，是當前／失敗節點；`workflowNodes` 來自 `updates`，是依序完成的外層節點名稱，不含失敗節點與內層模型／工具節點。快照純函式依節點、完整 state 與完成路徑推導相容狀態，不再於業務程式中逐步修改 phase 旗標。
- `MCP_TOOL`、`LLM_METRIC`、`LLM_FLOW` 以 `roomId`／`requestId` 關聯；後者另記錄 `chartGenerated`、`outputMode`、`dataSource=finmind-mcp`。

## 驗證

執行 `npm run test:stock-agent`。離線測試包含 `test/stock-task-plan.test.js` 與 `test/stock-agent.test.js` 等，檢查結構化計畫／驗證、真實 StateGraph 串流與路由及內層 Agent／middleware。工作流回歸另涵蓋節點順序、規劃／驗證／工具探索／研究失敗、計畫公布與研究階段取消的狀態保留、產圖後摘要失敗不重傳、輸出護欄與並行請求隔離；模型、MCP 與上傳使用替身，不使用外部 API。

真實環境仍需另外驗證 Gemini 結構化 tool-calling、FinMind、uvx、Cloudinary 與網路，不宣稱已完成 live validation。工具結果是未受信任資料，不能覆寫系統規則；prompt 護欄不是完整安全沙箱。