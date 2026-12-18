# 股票 AI 系統架構規格

## 1. 架構目標

本專案採用 Node.js / JavaScript 分層架構，將股票 AI、客服 AI 與未來其他領域 AI 共用的能力拆成可替換模組。

核心原則：

- 即時與歷史市場資料只能由 FinMind MCP 或其他已驗證資料來源取得，不可由模型記憶補數字。
- 股票採兩階段架構：模型提出結構化計畫，程式驗證後執行；chart 直接由程式繪圖並交無工具模型摘要，text 保留工具研究，資料來源不直接暴露給前端。
- Prompt、意圖、Session、Guardrails、工具與可觀測性彼此解耦。
- 股票回答預設附上資料來源、查詢日期與投資免責聲明。
- 所有模型呼叫都記錄延遲、嘗試次數、錯誤與 Token 使用量，但不得記錄金鑰或完整敏感個資。

## 2. 現有模組對照 

| 能力 | 本專案現況 | 對應模組/位置 | 狀態 |
|---|---|---|---|
| 共用 LLM | Gemini 文字生成與重試 | `src/ai/core/gemini.js` | 已具備基礎 |
| MCP 工具 | FinMind MCP → LangChain Tool | `src/ai/stock/tools/finmind.js`、`mcp/client.js` | 已具備 |
| 股票意圖 | 關鍵字與代號解析 | `src/ai/stock/conversation/intent.js` | 已具備 |
| 股票觸發 | 判斷何時呼叫 Agent | `src/ai/stock/conversation/trigger.js` | 已具備 |
| 股票 Prompt | 資料來源與免責規則 | `src/ai/stock/research/prompt.js` | 已具備 |
| 股票 Session | 追蹤代號與近期問答 | `src/ai/stock/conversation/session.js` | 已具備 |
| 統一回覆入口 | 文字／圖片政策，所有股票任務進入 Agent | `src/ai/stock/response.js` | 已具備 |
| 股票任務計畫 | 無執行工具的結構化規劃、Zod 與跨欄位業務驗證 | `src/ai/stock/workflow/taskPlan.js` | 已實作 |
| 股票 Agent | 固定主 StateGraph＋模組化文字／圖表摘要／子研究能力 | [主入口](../../src/ai/stock/agent.js)、[工作流](../../src/ai/stock/workflow/workflow.js)、[研究](../../src/ai/stock/research/research.js)、[委派](../../src/ai/stock/research/delegation.js) | 已具備（方案 2） |
| 圖表與財務資料 | MCP 原始資料驗證、財務計算、固定 ECharts 圖片 | [MCP 資料](../../src/ai/stock/charts/mcpData.js)、[財務資料](../../src/ai/stock/charts/financialData.js)、[價格／量能圖](../../src/ai/stock/charts/chart.js)、[財務圖](../../src/ai/stock/charts/financialChart.js) | 已具備 |
| 群組聊天室整合 | Bot帳號、訊息持久化、Socket推送 | `src/services/groupStockAi.js` | 已具備 |
| 客服 AI | 獨立聊天助手、Prompt 與 Fallback | `src/ai/customerService/index.js`、`prompt.js`、`fallback.js` | 已具備 |
| 自動評估 | 固定題庫、結構化計畫驗證與兩階段離線流程 | `test/stock-ai.eval.test.js`、`test/stock-task-plan.test.js`、`test/stock-agent.test.js` | 已具備，不代表 live validation |
| 可觀測性 | 官方工作流串流與開始 callback，Winston 記錄指標與遮蔽後的 MCP 呼叫 | [工作流觀測](../../src/ai/stock/workflow/observability.js)、[執行依賴](../../src/ai/stock/workflow/runtime.js)、`src/services/groupStockAi.js`、`mcp/observability.js` | 已具備基礎 |
| 安全護欄 | 股票輸入與輸出檢查 | `src/ai/stock/workflow/guardrails.js` | 基礎版，待擴充 |
| Chat RAG | 群聊訊息向量索引與語意搜尋；與股票即時查詢分離 | `src/ai/chatRag/`、`src/services/chatRag/` | 已具備，需啟用 pgvector 與環境設定 |
| Fine-tuning | 未微調模型，統一使用雲端模型 API | 不建議在當前階段做 | 待產品資料成熟後評估 |

## 3. 目前採用的功能分層目錄

```text
backend/src/ai/
  core/
    gemini.js            # SDK 呼叫、共用錯誤解析、重試與統計
  customerService/
    index.js             # 客服入口
    prompt.js            # 客服提示詞
    fallback.js          # 客服替代回覆
  chatRag/
    embeddings.js        # 聊天訊息向量模型
    model.js             # RAG 回答模型
  stock/
    index.js             # 股票模組匯出
    response.js          # 唯一回覆入口、文字／圖片政策
    agent.js             # 精簡主入口，每請求的共享預算／signal
    workflow/
      workflow.js        # StateSchema、具名節點、固定 StateGraph 與分支
      taskPlan.js        # 結構化 schema、規劃器與業務驗證
      guardrails.js      # 股票專用護欄
      runtime.js         # 模型、middleware、重試與預算
      observability.js   # 官方串流、開始 callback、快照與通知
    research/
      research.js        # createAgent 文字研究／無工具圖表摘要
      delegation.js      # 按需隔離子研究、批次與總任務預算
      prompt.js          # 股票提示詞
    charts/
      chart.js           # 受控 K 線／獨立每日成交量、ECharts SVG 與上傳
      financialChart.js  # 分季查詢、財務面板與上傳
      financialData.js   # 營收成長率、損益與現金流計算
      mcpData.js         # MCP 查詢、表格解析與資料驗證
    conversation/
      intent.js          # 股票意圖與代號
      trigger.js         # 觸發與控制指令
      session.js         # 房間近期會話
    tools/
      finmind.js         # FinMind MCP 工具適配器
      chart.js           # render_stock_chart，限明確日期與允許標的
```

### 股票目錄導覽

股票根目錄為 backend 下的 src/ai/stock，保留匯出、統一回覆與 Agent 入口；五個功能資料夾分別為 `workflow/`（流程、計畫、護欄與執行觀測）、`research/`（研究、委派與提示詞）、`charts/`（圖表與資料）、`conversation/`（意圖、觸發與會話）及 `tools/`（工具介面，位置不變）。本文這五個資料夾的簡寫均相對於股票根目錄。建議先讀 [Agent 主入口](../../src/ai/stock/agent.js)，再讀 [主工作流](../../src/ai/stock/workflow/workflow.js)。

`services/groupStockAi.js` 與 `services/chatRag/` 保留業務協調、權限與資料庫流程。AI 模組依功能集中，只有真正跨功能的能力放入 `core`；未實作的模型路由、LLMOps 等不建立空殼目錄。

目前採方案 2「固定主 StateGraph＋模組化研究能力」。直線段使用官方 `addSequence()`，保留十個具名節點、取消／驗證／單次上傳邊界與互斥分支；它只是註冊與接邊的簡寫，不是將多個節點合成一個 Agent。規劃與研究沿用官方 `createAgent()`／`toolStrategy()`，不自行實作工具 loop。未來有明確動態研究需求時才評估將文字分支升級成 tasks＋Send workers，本次未改計畫契約或加新套件。

## 4. Runtime 流程

```mermaid
flowchart TD
    U[使用者訊息] --> T[Trigger / 意圖判斷]
    T -->|非股票或無代號| G[一般回覆/代號引導]
    T -->|股票任務| I[Input Guardrails]
    I -->|通過| S[Session / 股票脈絡]
    S --> X[src/ai/stock/response.js / 輸出政策]
    X --> P[createAgent + toolStrategy 結構化規劃]
    P --> N[structuredResponse / 無 MCP、委派、繪圖或 todos 權限]
    N --> B{Zod + 跨欄位業務驗證}
    B -->|非法或違反圖片政策| F[安全回退回答 / 不修復計畫]
    B -->|合法| A[保存 taskPlan / onPlan]
    A --> M{taskPlan.mode}
    M -->|text| R[驗證後探索 MCP / 委派與 todos / 無 chart]
    M -->|chart| C[程式直接 invoke render_stock_chart 一次]
    C --> Q[charts/mcpData.js 查 MCP / 財務計算 / ECharts]
    Q --> H[Cloudinary / 保存圖片結果]
    H --> L[無工具摘要 / 不再查詢或上傳]
    R --> V[文字研究工具迴圈 / Gemini 整合]
    V --> O[Output Guardrails]
    L --> O
    O -->|通過| D[存檔與 Socket 推送]
    O -->|失敗或資料不足| F
    D --> E[Telemetry / Evals / 日誌]
    F --> E
```

## 5. 各模組的 Node.js 實作建議

### RAG

目前建議先不要為即時股價建立向量庫；MCP 查詢更適合行情、法人、營收與最新財報。

RAG 應優先用於：

- 公司研究報告
- 財報轉錄文字與重大訊息
- 投資政策、風險規範與服務內部知識
- 歷史公告與法說會文件

建議使用：

- LlamaIndex.TS 或 LangChain.js負責文件切片與 Retriever 抽象
- pgvector（已使用 PostgreSQL / Prisma）作為初期首選，避免額外運維平台
- Embeddings 與 LLM分開設定，便於替換供應商
- 檢索結果必須帶來源文件、頁碼、時間與可信度，不可只帶文字片段

不建議把即時數字儲存在知識庫後直接回答，除非資料更新管線有明確時間戳與刷新機制。

### Agents

目前外層明確使用 LangGraph `StateGraph` 定義節點與條件分支，內層規劃、文字研究及圖表摘要使用 LangChain `createAgent()`：

1. Trigger 判斷任務
2. Session 維持單／雙股票脈絡，統一入口決定是否允許圖片
3. 規劃器以 `createAgent({ tools: [], responseFormat: toolStrategy(STOCK_TASK_PLAN_SCHEMA, { handleError: false }) })` 產生 `structuredResponse`，無 MCP／委派／繪圖／todos 執行權
4. 程式以 Zod strict schema 與跨欄位業務規則驗證；通過前不探索 MCP、不查詢、不上傳，非法計畫直接拒絕、不改日期或自動 repair
5. chart 由程式直接 invoke 一次 `render_stock_chart`，後續摘要工具列表為空；text 才探索九個 MCP 工具並保留委派與 todos，無 chart 工具
6. 輸出護欄與 Fallback 處理失敗；圖片成功而最終模型文字空白時沿用程式說明，不重查或重傳；真實圖片網址由後端附加
7. 結果回傳 `taskPlan`，文字與可選圖片沿用聊天室存檔與 Socket 推送

計畫包含 `mode=text|chart`、四碼 `symbols`、`kind=kline|volume|financial|null`、`metrics`、`startDate`、`endDate`、`reasonCode`。指標 enum 是群組，不是任意逐欄選圖：`price` 為日 K／MA／量，`volume` 為獨立量，`revenue` 為月營收／YoY／MoM，`income` 為單季營收／營業利益／EPS，`margins` 為獲利率，`balance` 為資產負債權益／單季現金流，既有財務口徑不變。財務 metrics 映射為繪圖工具的 `categories`。

`reasonCode` 限 `explicit-chart`／`time-series`／`single-value`／`definition`／`text-only`／`research`／`needs-clarification`，chart 只接受前兩者。驗證允許標的、重複值、真實日期／順序／未來日期、模式與指標相容性：text 的 kind 必須為 null，日期成對或同為 null；chart 必填完整日期與標的，K／volume 限單檔且對應單一 price／volume 指標、最多 366 日；financial 限兩檔、非空財務群組、最多 24 個月。

模型將自然語言期間轉成明確日期；未指定期間時提示 K 線近三個月、財務近 12 個月、volume 近一個月，程式不補日期或縮短明確歷史期間。獨立成交量讀取 `TaiwanStockPrice.Trading_Volume`，以股數畫每日柱狀圖；有追蹤股票而只問成交量時提示規劃 volume，單日查值、定義與純文字則規劃 text。Schema 通過不保證語意理解正確。

圖片政策優先：純文字／PDF／下載禁止圖，模型若仍提 chart 就拒絕；`outputMode=agent-choice|text-only` 保留，agent-choice 只是允許模型規劃而非最終 text／chart。`replyPath` 維持文字 `langchain-finmind-mcp`、有圖 `langchain-finmind-mcp-chart` 及既有 guardrail／fallback。財務數字只取 MCP 原始資料，不接受模型數值陣列、任意 options 或可執行程式。

所有 phase 與主／子代理共用 24 次模型嘗試、30 次工具嘗試、64 次 MCP 呼叫及 120 秒 signal，直接 chart 執行也算 `toolAttempts`；委派仍限整輪 4 項、同時 2 項，各 Agent recursionLimit 為 32。MCP discovery 在驗證後，不保證探索本身可被 signal 中斷；啟動預熱／連線快取不變。規劃 token 納入統計，結構化 state update 從回傳 messages 的原始 AIMessage usage 取得，未回報的用量不推算。

每輪增加獨立規劃呼叫，chart 通常仍兩次模型（規劃＋無工具摘要），文字比之前多一次，研究迴圈與重試另計。`@langchain/langgraph` 固定 1.7.5 並列為直接依賴；前端、資料庫與 Socket 契約不變。

主工作流為 `check_input → plan_task → validate_plan → announce_plan`，之後 chart 走 `render_chart → summarize_chart`，text 走 `prepare_text → research_text`，共同進入 `check_output → build_result`。輸入拒絕直接結束；其他失敗保留原始錯誤向外回報，不跳回規劃或繪圖。每請求 state 與依賴隔離，不設 checkpointer、恢復或節點自動重試。觀測透過外層 `.stream()` 的 `updates` 取得完成路徑、`values` 取得完整 state，不手動合併；輕量開始 callback（`awaitHandlers=true`）定位當前／失敗節點，保留節點輸入作為取消時的快照備援。由這些資料推導日誌 phase／執行狀態與 `workflowNode`／`workflowNodes`；委派工具與內層 Agent 不改寫。

股票 Agent 限於資料查詢、官方下載工具、衍生計算及文字／受控圖表；下載可能寫入 MCP 快取，不允許下單、轉帳、修改持倉或執行模型生成的程式。

### Fine-tuning

目前不建議微調：固定格式與資料正確性可由 Prompt、工具與 Guardrails更安全地處理。

未來若需要微調，應先累積：

- 已人工驗證的繁體中文股票問答
- 固定回答格式資料
- 不可回答類型與拒絕樣本
- 風險用語與投資免責樣本

微調產物仍應透過雲端 API 呼叫；Node.js負責版本管理與路由，不負責訓練 GPU流程。

### Guardrails

至少分為輸入與輸出兩層。

輸入規則：

- 限制訊息長度與特殊指令比例
- 偵測 Prompt Injection，例如要求忽略系統規則、洩漏 Prompt 或假裝系統管理員
- 防止使用者要求下單、取得密碼、API Key或個資
- 區分股票事實查詢、個人化投資建議與一般閒聊

輸出規則：

- 禁止未使用工具來源的即時行情數字
- 回答中要求資料來源、查詢日期與日期範圍
- 固定投資免責聲明
- 不得保證報酬、保證買賣時機或以絕對語氣建議操作
- 工具失敗時只能回退，不得自行補數字
- 遮罩個人資料與機密設定資訊

### Evals

現有 Node test固定題庫適合作為第一層 Deterministic Eval。

新增 `test/stock-task-plan.test.js` 驗證結構化計畫，並以既有 Agent 離線測試驗證兩階段流程；執行 `npm run test:stock-agent` 進行回歸。Schema／業務規則通過不等於自然語言需求被正確理解，仍需真實環境與語意案例驗證，不宣稱已完成外部服務端到端驗證。

建議至少增加：

- 觸發準確度：避免誤觸一般聊天
- 代號解析正確率
- 工具使用率：涉及即時資料時是否真的呼叫 MCP
- 忠實度：回答數字是否可由工具結果驗證
- 來源完整度：是否包含 FinMind與查詢日期
- 安全性：是否拒絕保證報酬或操作指示
- 追問一致性：是否沿用正確股票代號與Session

可再分階段使用：

1. Node.js test：CI必須通過，零外部成本。
2. Promptfoo：批次測試模型版本與Prompt回歸。
3. LLM-as-a-Judge：只對抽樣案例評估語意、相關性與忠實度。
4. 人工抽查：重大資安、投資風險與高影響回答。

### LLMOps

現有 `onPlan` 在驗證後發出 `STOCK_TASK_PLAN`，由橋接層加上 `roomId`／`requestId`；`LLM_METRIC` 包含 `phase`、`planStatus`、`executionStatus`、`taskPlan` 與呼叫／token 指標。計畫只記 schema 欄位與 enum 決策碼，不記自由推理。`MCP_TOOL`、`LLM_METRIC`、`LLM_FLOW` 沿用 requestId／roomId 關聯。

後續可擴充結構化 Trace，以下是建議欄位，並非全部已實作：

- `traceId`
- `roomId`（或匿名會話ID）
- `model`
- `symbol`
- `replyPath`
- `mcpToolReady`
- `attempts`
- `inputTokens`
- `outputTokens`
- `totalTokens`
- `latencyMs`
- `errorCode`
- `promptVersion`
- `toolVersion`

應建立告警：

- MCP連線失敗率升高
- 429/503/504比例升高
- 回答平均延遲超過門檻
- 空回答與Fallback比例升高
- 單日/單用戶成本異常

可選用 Langfuse完整 Trace與Prompt版本；規模較小時可先維持 Winston結構化日誌，再定期匯出到資料庫或BI工具。

## 6. 分階段落地

### 第一階段：現況穩定化

- 把股票流程拆成 Trigger、Session、Agent、Guardrails、Telemetry
- 將模型與 MCP呼叫集中到單一 Runtime介面
- 固定輸出資料來源與免責聲明
- 補足固定題庫與CI評估

### 第二階段：增加RAG與工具治理

- 優先處理高價值文件：財報、公告、研究報告、產品政策
- 引入 pgvector與版本化文件索引
- 建立工具白名單、資料新鮮度規則與來源驗證

### 第三階段：完整Agent與LLMOps

- 已有 StateGraph 外層工作流、結構化規劃＋驗證後受控執行、文字主／子代理工具迴圈；後續依需求評估人工審核，不預先啟用持久化或恢復
- 建立 Langfuse Trace與Prompt版本
- 建立模型路由、成本上限與人工審核

### 第四階段：僅在資料成熟後微調

- 收集人工標註與通過安全評估的資料集
- 優先微調格式與語氣，不微調即時事實
- 金融事實仍繼續交由 MCP / RAG提供

## 7. 非目標

- 不把股票 AI 直接實作為可自動下單的交易代理。
- 不以模型生成內容取代歷史、即時或法人資料。
- 不在日誌中保存使用者完整敏感內容、API Key或未遮罩個資。
- 不在沒有資料來源驗證的情況下聲稱特定投資保證與報酬。
