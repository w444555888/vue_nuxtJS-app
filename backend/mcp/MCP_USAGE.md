# FinMind MCP 使用說明

## 架構

本專案使用 FinMind 官方 `finmind-mcp`，由 LangChain 股票 Agent 搭配 Gemini 模型，透過 MCP stdio 連線呼叫工具。

聊天室訊息
-> `src/socket.js`
-> `src/services/groupStockAi.js`（應用層協調、Bot帳號、資料庫、Socket推送）
-> `src/ai/stock/conversation/trigger.js`（觸發股票 Agent）
-> `src/ai/stock/memory/langgraphMemory.js`（房間 Session快取與L2 store）
-> `src/ai/stock/response.js`（唯一回覆入口、文字／圖片輸出政策）
-> `src/ai/stock/agent.js`（精簡主入口，建立每請求預算與 signal）
-> `src/ai/stock/workflow/workflow.js`（固定 StateGraph＋具名節點，直線段使用官方 addSequence）
-> `src/ai/stock/workflow/taskPlan.js`（無執行工具的結構化規劃 → Zod＋跨欄位業務驗證）
-> 驗證通過後：text 走 `tools/finmind.js`／委派／todos；chart 由程式直接 invoke `render_stock_chart` 一次
-> `mcp/client.js` → FinMind 官方 `uvx finmind-mcp` → FinMind API
-> text 工具迴圈整合；chart 則只做無工具摘要，不再查詢／上傳
-> 回到 `groupStockAi.js` 存檔並透過 Socket推送

### 股票目錄導覽

股票根目錄為 backend 下的 src/ai/stock，保留 [模組匯出](../src/ai/stock/index.js)、[統一回覆](../src/ai/stock/response.js) 與 [Agent 主入口](../src/ai/stock/agent.js)；五個功能資料夾為 `workflow/`（流程、計畫、護欄、執行與觀測）、`research/`（研究、委派與提示詞）、`charts/`（圖表與資料）、`conversation/`（意圖與觸發）及 `tools/`（工具介面，位置不變），Session 快取與 L2 store 位於 `memory/langgraphMemory.js`。本文這五個資料夾的簡寫均相對於股票根目錄。建議先讀 [Agent 主入口](../src/ai/stock/agent.js)，再讀 [主工作流](../src/ai/stock/workflow/workflow.js)。

### K 線圖

群組內輸入例如「幫我畫 2330 近三個月 K 線圖」，一律先產生結構化計畫，通過驗證後由程式直接執行受控繪圖工具：

[聊天室橋接](../src/services/groupStockAi.js) → [統一回覆入口](../src/ai/stock/response.js) → [Agent 主入口](../src/ai/stock/agent.js) → `workflow/workflow.js` → `render_stock_chart`（`tools/chart.js`）→ `charts/chart.js` → `charts/mcpData.js` → 官方 MCP `query_dataset(TaiwanStockPrice)` → ECharts SVG SSR → Cloudinary → `message.imageUrl` → Socket 聊天室。

規劃器依提示將日期轉成明確起訖日，未指定期間時採近三個月；K 線最多 366 日、只接受單檔四碼股票與 `metrics=[price]`。程式直接傳遞計畫的 `startDate`／`endDate`，僅驗證真實日期、起訖順序、台灣當日及上限，不重新解析自然語言、不自行補日期或裁切區間。ECharts 固定畫日 K、MA5／MA20 及成交量。模型不產生圖片像素、可執行程式碼或任意 ECharts 設定。圖表使用既有聊天室 Cloudinary 設定。

### 獨立成交量圖

「8155 近一個月成交量圖」或已有股票 Session 時追問「成交量／量能」，提示規劃器選 `mode=chart`、`kind=volume`、`metrics=[volume]`，驗證後由程式執行，不是後續模型再選工具。未指定期間採近一個月，有明確期間則照該期間；不是關鍵字直接繞過規劃與驗證。

工具透過 MCP `TaiwanStockPrice.Trading_Volume` 查原始成交股數，固定產生獨立每日柱狀圖，不要求使用者改問 K 線。單位為「股」，不使用成交金額、不誤標為張；有效零成交量保留，缺值不補零，也不因 OHLC 缺值丟棄有效量能。與 K 線同樣限單檔四碼股票、最多 366 日，沿用 ECharts SVG → Cloudinary → 聊天室圖片。

「今天成交量多少」「成交量是什麼」或明確純文字需求仍可只回文字；K 線既有成交量副圖也保留。

### 統一輸出入口與受控工具

- [統一回覆入口](../src/ai/stock/response.js) 是唯一回覆入口，所有股票問題均呼叫 `runStockAgent()`，不再以財務／畫圖關鍵字直接繞過模型。
- 規劃器使用 `createAgent({ tools: [], responseFormat: toolStrategy(STOCK_TASK_PLAN_SCHEMA, { handleError: false }) })` 生成 `structuredResponse`，沒有 MCP、委派、繪圖或 todos 執行權。程式再次以 Zod strict schema 與跨欄位業務規則驗證，通過前不探索 MCP、不查詢、不上傳。
- 「純文字／只要文字／不要畫圖」及 PDF／下載需求的圖片政策優先；模型仍提 chart 時拒絕，不自動改模式、改日期或 repair 非法計畫。
- 計畫欄位為 `mode=text|chart`、四碼 `symbols`、`kind=kline|volume|financial|null`、`metrics`、`startDate`、`endDate`、`reasonCode`。指標 enum 為 `price`／`volume`／`revenue`／`income`／`margins`／`balance`，代表固定群組，不支援任意逐欄選圖；財務群組映射為工具 `categories`。
- `reasonCode` enum 為 `explicit-chart`／`time-series`／`single-value`／`definition`／`text-only`／`research`／`needs-clarification`，chart 只接受前兩者。驗證允許標的、重複值、日期成對／真實性／順序／未來日期，以及模式與種類／指標／期間上限。text 的 kind 必須為 null；chart 必填標的、種類與完整日期。Schema 通過不保證正確理解需求。
- text 執行 Agent 保留九個官方 MCP 工具、委派研究及任務清單，不提供 chart；子 Agent 只提供原有 MCP 工具，不負責繪圖。chart 則由程式直接 invoke 一次 `render_stock_chart`，後續摘要工具列表為空，不重複選圖、query 或 upload。
- `render_stock_chart` 只接受 `kind`（`kline`／`volume`／`financial`）、`symbols`、`startDate`、`endDate`、`categories`，拒絕資料陣列、URL、程式碼及任意 options；只能使用本輪明確指定或 Session 追蹤的股票。
- 模型在規劃階段選種類／指標群組／期間，程式只執行驗證後計畫，工具自行透過 MCP 查資料、計算與繪製，不需要模型先查一次再抄寫數據。圖表數字不取自模型文字，也不接受模型改寫的數值。
- 每輪最多嘗試一次繪圖（成功或失敗均不再上傳第二張）。繪圖節點將工具保存的圖片結果放進本輪 graph state；模型只取得程式產生的說明，真正 `imageUrl` 由後端附加，不依賴模型輸出的連結。
- 最終輸出為 `text` 與可選的 `imageUrl`，沿用既有儲存／推送。圖片成功但模型最終文字空白時，使用已驗證圖表的程式說明，不重查或重傳；未產圖的空白回答仍回報原診斷錯誤。
- 回傳新增 `taskPlan`；保留 `outputMode=agent-choice|text-only`，agent-choice 只是允許模型規劃，不代表最終 chart，最終看 `taskPlan.mode`。`replyPath` 維持有圖 `langchain-finmind-mcp-chart`、文字 `langchain-finmind-mcp` 與既有 guardrail／fallback。
- 外層改為 LangGraph `StateGraph`，`@langchain/langgraph` 明確列為直接依賴並固定 1.7.5；內層規劃／研究／摘要仍使用 `createAgent()`。每請求獨立 state 與共享預算，無 checkpointer、恢復、節點自動重試或重回繪圖的邊，避免重複副作用；前端、資料庫、Socket 不變。
- 工作流依序為 `check_input → plan_task → validate_plan → announce_plan`，之後圖表走 `render_chart → summarize_chart`，文字走 `prepare_text → research_text`，最後共用 `check_output → build_result`。委派研究仍由原工具按需執行，不自動分派所有股票。
- 方案 2 保留固定主工作流，官方 `addSequence()` 只簡化直線段的註冊與接邊、不合併節點；分支仍使用 `addConditionalEdges()`。`research/research.js` 明確分離文字研究與無工具圖表摘要，`research/delegation.js` 管隔離子研究，`workflow/observability.js` 管官方串流／開始 callback 與通知；內層仍使用 `createAgent()`，未加入 tasks／Send 或整節點重試。

### 財務圖表（四類）

規劃器選擇財務指標群組並通過驗證後，由程式直接呼叫固定規格繪圖流程，不讀取 AI 回答中的數字：

`render_stock_chart` → `charts/financialChart.js` → `charts/mcpData.js` → FinMind MCP `query_dataset` → `charts/financialData.js` → ECharts SVG SSR → Cloudinary。

所有圖表資料只透過官方 MCP，不再有直接 HTTP JSON API 分支。MCP 表格解析、結構化回應支援、欄位與股票／日期驗證集中在 `charts/mcpData.js`；財務計算留在 `charts/financialData.js`，ECharts 排版留在圖表模組。

| 查詢範例 | 圖表內容 |
| --- | --- |
| 2330 2025 年月營收 YoY MoM | 月營收柱狀圖＋獨立的 YoY／MoM 折線圖 |
| 2330 2025 年季度營收、營業利益、EPS | 三個獨立柱狀圖，不混用金額與每股元座標 |
| 2330 2025 年毛利率、營益率、淨利率 | 三種百分比折線，同一百分比座標 |
| 2330 2025 年資產負債權益與現金流 | 季末資產／負債／權益分組柱狀圖＋獨立的單季現金流分組柱狀圖 |
| 2330 和 2454 2025 年財報 | 四類全部顯示，整合為八面板單張圖片，比較兩家公司 |

- 未指定期間時提示規劃器採近 12 個月，上限為一段 24 個月的區間；可查歷史年度，不限最近兩年。「2025 年」、「2025 Q2」、「2025 年前三季」、「2025 Q1-Q3」、「近兩年」等語意由模型換成明確日期，再由後端驗證；完整季度才繪季報。自然語言解析屬模型規劃，不是關鍵字路由或後端補日期，不修改明確歷史期間。
- 最多同時比較兩檔四碼股票，沿用房間 15 分鐘 Session；比較後追問「同時給我財報」會保留兩檔。明確輸入新的單檔代號則切換標的。明確的年度／日期不當成股票代號；沒有標記的四位數仍視為股票代號，請以「2025 年」指定年度。
- 「財報」提示四類全選：`revenue`（月營收／YoY／MoM）、`income`（單季營收／營業利益／EPS）、`margins`（三種獲利率）、`balance`（資產負債權益／單季現金流），不是任意逐欄選圖。「只要文字／不用圖」必須規劃 text，PDF／下載不進入財務圖表流程。每次輸出一張 SVG 圖片，前端及資料庫不用新增欄位。
- 每輪增加獨立規劃呼叫；chart 通常仍兩次模型（規劃＋無工具摘要），文字比之前多一次，研究 loop 與重試另計。繪圖內部查詢與計算不呼叫模型；查詢最多兩個並行，長格式財報按季拆查並補必要前季，避免 MCP 500 列截斷。兩檔完整年度四類圖表通常是 26 次 MCP 查詢。
- 規劃、執行、摘要與主／子 Agent 共用 24 次模型嘗試、30 次工具嘗試、64 次 MCP 呼叫與 120 秒 signal，直接 chart 執行也算 `toolAttempts`；繪圖內部查詢計入 `mcpQueries`，不能繞過預算。委派仍限整輪 4 項、同時 2 項，各 Agent recursionLimit 為 32。繪圖不自動重試，原有 MCP 暫時錯誤重試維持不變。
- MCP discovery 在計畫驗證後，不保證探索本身能被 signal 中斷；啟動預熱與連線快取保留。Token 含規劃 usage；結構化 state update 從回傳 messages 的原始 AIMessage usage 取得，未回報的用量不推算。

**單位與計算口徑**（依 [FinMind 官方基本面文件](https://finmind.github.io/tutor/TaiwanMarket/Fundamental/)）：

1. `TaiwanStockMonthRevenue`：`revenue` 為元，顯示為新台幣億元。以 `revenue_year`／`revenue_month` 對齊，**不能使用公告 `date` 當營收月份**。歷史年度查詢會延伸到次月以包含最後一月公告；YoY／MoM 用原始營收計算，缺基期或基期非正值留空，不限制合法成長幅度。
2. `TaiwanStockFinancialStatements`：`value` 為元，金額已是**單季值，不再差分**；EPS 為元／股，不換算金額也不跨季相加。只公告半年報的公司可能以半年合計列在 Q2／Q4；若缺前一季損益表，保守留空並警告，不把半年值標成單季。獲利率以毛利／營業利益／本期淨利除以營收，營收非正或缺值時留空。金融業科目可能不適用。
3. `TaiwanStockBalanceSheet`：季末餘額為元；只取總資產、總負債、總權益，不使用 `_per` 比率欄位，也不把三者相加堆疊。實測總額欄位為 `TotalAssets`、`Liabilities`、`Equity`。
4. `TaiwanStockCashFlowsStatement`：為**年初至該季累計值**，Q1 原值、其餘同年度相鄰季相減；缺前季累計時留空，負流量保留。營業／投資／籌資欄位包含 `CashFlowsFromOperatingActivities`、`CashProvidedByInvestingActivities`、`CashFlowsProvidedFromFinancingActivities`。

空缺不補零；MCP 工具錯誤、表格缺欄、截斷、無權限、無資料、代號或期間不符均不作為完整資料使用。每筆紀錄均驗證必要欄位與查詢範圍。部分資料可用時繪製可用指標並回傳缺漏警告；全無可用數據時不產生圖片。原始資料、計算正確性仍應以官方公告交叉核對；圖片附資料來源、期間、單位及投資免責聲明。

離線測試包含新增的 `test/stock-task-plan.test.js`、兩階段 Agent 執行及既有四類圖表、營收公告月／營收月差異、跨年及缺值、現金流 YTD 差分、半年報、雙股票追問、取消訊號與聊天室圖片存檔／推送，可用 `npm run test:stock-agent` 執行。模型、FinMind 與 Cloudinary 使用替身；真實模型規劃與外部服務仍須另外驗證。

**只有文字回答時的判讀**：先確認圖片政策、驗證後 `taskPlan.mode` 及 `LLM_METRIC` 的階段／計畫／執行狀態，不再檢查「後續模型是否選用 chart 工具」。`LLM_FLOW.replyPath=langchain-finmind-mcp-chart`、`chartGenerated=true` 表示已有圖片；文字為 `langchain-finmind-mcp`。若明確要求圖表卻無圖，可能是規劃語意不符、計畫被拒絕或 MCP／Cloudinary 執行失敗，不能只檢查前端。

`groupStockAi.js` 是應用層協調器，不放置模型實作。它負責股票 Bot帳號、聊天室會員與訊息資料庫，以及 `receive_message`／`stock_ai_status` 即時推送。

`src/ai/stock/conversation/intent.js` 集中管理股票意圖與 4 碼代號；`conversation/trigger.js` 管理觸發與結束／重置指令；`memory/langgraphMemory.js` 管理 15 分鐘 Session快取、最近 4 輪問答摘要與 L2 store；`research/prompt.js` 管理共用規則與歷史 Prompt；[Agent 主入口](../src/ai/stock/agent.js) 負責進入流程，流程、研究、委派及串流觀測分別放在 `workflow/workflow.js`、`research/research.js`、`research/delegation.js`、`workflow/observability.js`。

`mcp/client.js` 以 `uvx finmind-mcp` 啟動官方 MCP，保留既有 FinMind Token映射與 stdio連線生命週期。

`src/ai/stock/tools/finmind.js` 在 text 計畫驗證後，透過 `@langchain/mcp-adapters` 的 `loadMcpTools()` 將既有 MCP Client 轉成 LangChain 工具；文字研究模型選擇 MCP 工具與參數，Agent 執行並整合結果。chart 不經這個模型工具 loop，而由程式直接查 MCP 與繪圖。

模型與 AI 執行能力放在 `src/ai/`，業務權限、資料庫與聊天室副作用留在 `src/services/`。`src/services/groupStockAi.js` 是 Socket 呼叫的應用層橋接，負責聊天室 Bot、資料庫訊息與事件推送。客服 API 直接呼叫 `src/ai/customerService/index.js`；Chat RAG 的權限與檢索流程留在 `src/services/chatRag/`，模型介面位於 `src/ai/chatRag/`。

## 環境變數

在後端環境設定下列其中一個 Token：

- `FINMIND_TOKEN`：官方 MCP 建議名稱。
- `FINMIND_API_TOKEN`：相容既有設定，啟動時自動映射。

Token 僅傳入後端官方 MCP 子程序，不交給模型或前端。沒有另外的圖表 API Token 設定。

選用設定：

- `FINMIND_MCP_COMMAND`：覆寫 `uvx` 指令完整路徑。
- `UV_SYSTEM_CERTS=1`：Windows 公司憑證／自簽憑證網路環境下載套件時使用系統憑證。

## MCP 工具回應日誌

`mcp/observability.js` 在原始 `client.callTool()` 層記錄 `MCP_TOOL` JSON 日誌，涵蓋主 Agent、子 Agent 及繪圖工具內部的 MCP 查詢。與 `LLM_METRIC`、`LLM_FLOW` 使用相同的 `requestId` 和 `roomId` 關聯；每次工具嘗試另有 `callId`。

不再產生 `FINMIND_API` 日誌；`LLM_FLOW.dataSource` 統一為 `finmind-mcp`，另記錄 `outputMode`（`text-only`／`agent-choice`）及 `chartGenerated`。`LLM_METRIC.mcpQueries` 包含繪圖內部查詢。

驗證成功後 `onPlan` 寫入 `STOCK_TASK_PLAN`，內容含 `roomId`／`requestId`、`taskPlan` 與 `planStatus`；`LLM_METRIC` 另含 `phase`、`planStatus`、`executionStatus`、`taskPlan`。phase 為 planning／validation／execution／response／completed；計畫為 pending／validated／rejected；執行為 not-started／chart-running／chart-succeeded／chart-failed／text-running／text-completed／text-failed。計畫只記 schema 欄位及 enum 原因，不記自由推理，非法原始計畫不寫入 taskPlan；這不改變既有 MCP 結果預覽政策。

階段與狀態由外層 `.stream()` 與輕量開始 callback 推導，不手動維護 phase 旗標或合併節點輸出。`values` 提供完整 state，`updates` 提供 `workflowNodes` 的已完成節點路徑；開始 callback（`awaitHandlers=true`）記錄 `LLM_METRIC.workflowNode` 的當前／失敗節點，並保留框架提供的節點輸入，避免取消早於下一筆 `values` 時遺失已驗證計畫或工具就緒資訊。圖表完成後摘要失敗仍記 `chart-succeeded`，但整體透過 `onError` 回報 response 階段失敗。

- `finmind_tool_started`：工具名稱與已遮蔽的參數預覽。
- `finmind_tool_completed`：耗時、`isError`、內容區塊數、文字長度、可選的原始結果預覽。
- `finmind_tool_failed`：MCP／傳輸／協定呼叫拋出錯誤；保留原始錯誤交給 adapter。

開發環境預設記錄回傳內容；正式環境預設關閉內容，只保留結構與狀態。可用 `FINMIND_MCP_LOG_CONTENT=1` 明確啟用，或 `0` 關閉。`FINMIND_MCP_LOG_MAX_CHARS` 控制每份預覽上限，預設 8000 字串單位，最大 32000；`truncated` 表示內容已截短，不影響交給 Agent 的完整資料。

token、密碼等已遮蔽，圖片／音訊 base64 與資源 blob 不寫入。文字仍可能包含財報、路徑或其他資料，正式環境啟用前應評估日誌存取權限、容量與保留期限。

查看 `logs/all.log` 中的 `MCP_TOOL`，再以同一 `requestId` 對照模型紀錄。`isError=false` 只代表工具沒有宣告錯誤，不保證表格有資料；請查看 `resultPreview` 中的工具說明與資料。沒有 completed／failed 紀錄可能代表呼叫仍在進行或程序中断，不能直接判定 MCP 沒回傳。

圖表上傳沿用聊天媒體的 Cloudinary設定：`CLOUDINARY_URL` 或 `CLOUDINARY_CLOUD_NAME`、`CLOUDINARY_API_KEY`、`CLOUDINARY_API_SECRET`。

## 安裝與驗證

請先安裝 `uv`，並確保重新啟動後端服務的終端機能執行 `uvx`。首次查詢會由 `uvx` 下載並快取 `finmind-mcp`。

### 提供其他開發者的首次設定

`uvx` 是電腦層級的工具，不應提交個人電腦的執行檔路徑到 Git。每位開發者在 clone 專案後，依作業系統安裝一次即可：

**Windows PowerShell**

```powershell
winget install --id astral-sh.uv -e --accept-package-agreements --accept-source-agreements
```

**macOS／Linux**

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

安裝後關閉並重新開啟終端機，確認：

```bash
uvx --version
```

接著設定自己的 `FINMIND_TOKEN` 與 Gemini API Key，並執行 `npm install`、`npm run dev`。第一次使用股票 AI 時，`uvx finmind-mcp` 會自動下載並快取官方 MCP 套件。

除非電腦的 PATH 確實無法辨識 `uvx`，否則不要設定 `FINMIND_MCP_COMMAND`。如果必須設定，該值只能寫在個人未提交的 `.env`，不可使用或提交其他人的 Windows 路徑。

官方文件：

- https://finmind.github.io/tutor/ai/Mcp/
- https://ai.google.dev/gemini-api/docs/function-calling
