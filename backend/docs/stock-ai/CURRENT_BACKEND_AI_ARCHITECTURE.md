# 後端 AI 現況架構

> 本文件描述目前程式實際執行方式，不代表尚未實作的目標架構。盤點範圍包括 `backend/src/`、`backend/mcp/`、股票 AI 評估測試與後端套件設定。

## 1. 一頁總覽

目前後端有三條 AI 功能路徑：

1. **群組股票 AI**：Socket 訊息觸發 → 股票意圖與 Session 判斷 → 統一回覆入口與圖片政策 → Gemini 結構化規劃 → 程式驗證 → 文字研究或程式直接繪圖＋無工具摘要 → Bot 文字與可選圖片存檔、Socket 推送。圖表資料只查 FinMind MCP，不另走直接 HTTP API。
2. **AI 客服**：已登入使用者呼叫 HTTP API → 客服模組 → Gemini SDK 共用核心 → API 回傳客服文字。
3. **Chat RAG**：HTTP 搜尋請求 → 登入與聊天室成員驗證 → 問題向量化 → PostgreSQL pgvector 檢索 → 回答模型 → 回傳答案與原始訊息來源。

股票路徑使用 MCP；客服與 Chat RAG 不使用 MCP。股票 Agent 使用 LangChain/LangGraph 執行流程，Chat RAG 使用 LangChain 模型與 embeddings。尚未接入 Fine-tuning、Mastra、Langfuse、Promptfoo。

## 2. 目前目錄與責任

```text
backend/
├─ mcp/
│  ├─ client.js                      FinMind MCP stdio Client；共用首次連線與失敗恢復
│  └─ observability.js               MCP 工具日誌、請求關聯與敏感資訊遮蔽
├─ scripts/
│  └─ chatRag/                       回填、pgvector 檢查與手動 API smoke test
├─ src/
│  ├─ index.js                       Express/HTTP/Socket.IO 啟動、路由掛載、預熱 MCP
│  ├─ socket.js                      Socket.IO事件與聊天訊息處理；呼叫群組股票橋接
│  ├─ routes/
│  │  └─ ai.js                       POST /api/ai/chat：認證、解析要求、回傳客服結果
│  ├─ services/
│  │  ├─ groupStockAi.js             Socket與股票 Agent的應用層橋接；Bot/Prisma/Socket
│  │  └─ chatRag/
│  │     ├─ access.js               聊天室成員權限
│  │     ├─ indexer.js              訊息向量索引生命週期與資料庫寫入
│  │     ├─ search.js               權限、向量檢索與回答流程整合
│  │     └─ README.md               RAG 設定與維護命令
│  ├─ ai/
│  │  ├─ index.js                    AI模組 barrel export（目前非主要呼叫入口）
│  │  ├─ core/
│  │  │  └─ gemini.js                Gemini client、回應解析、暫時錯誤重試、Token與延遲 callback
│  │  ├─ customerService/
│  │  │  ├─ index.js                客服輸入驗證、Gemini呼叫與日誌
│  │  │  ├─ prompt.js               客服提示詞
│  │  │  └─ fallback.js             客服替代回覆文案
│  │  ├─ chatRag/
│  │  │  ├─ embeddings.js           LangChain 訊息/問題向量模型
│  │  │  └─ model.js                LangChain RAG 回答模型
│  │  └─ stock/
│  │     ├─ index.js                 股票模組匯出
│  │     ├─ response.js              唯一回覆入口與文字／圖片政策
│  │     ├─ agent.js                 精簡主入口、每請求共享預算與 signal
│  │     ├─ workflow/
│  │     │  ├─ workflow.js           具名節點、固定 StateGraph、官方 addSequence 與分支
│  │     │  ├─ taskPlan.js           結構化計畫 schema、規劃器與跨欄位業務驗證
│  │     │  ├─ guardrails.js         股票輸入/輸出規則
│  │     │  ├─ runtime.js            模型、重試 middleware、共享預算與統計
│  │     │  └─ observability.js      官方串流、輕量開始 callback、快照與通知
│  │     ├─ research/
│  │     │  ├─ research.js           文字研究與無工具圖表摘要（createAgent）
│  │     │  ├─ delegation.js         按需隔離子研究、並行與總任務上限
│  │     │  └─ prompt.js             股票查詢規則與歷史對話組裝
│  │     ├─ charts/
│  │     │  ├─ chart.js              日價／成交量整理、日期驗證、K 線／獨立量能 SVG 與 Cloudinary
│  │     │  ├─ financialChart.js     分季查詢、日期驗證、固定財務面板與上傳
│  │     │  ├─ financialData.js      財務資料整理、成長率／獲利率／現金流計算
│  │     │  └─ mcpData.js            共用 MCP 查詢、表格解析、欄位與股票／日期驗證
│  │     ├─ conversation/
│  │     │  ├─ intent.js             股票關鍵字、4碼股票代號判斷
│  │     │  ├─ trigger.js            觸發、結束與重置規則
│  │     │  └─ session.js            程序內房間股票追問狀態
│  │     └─ tools/
│  │        ├─ finmind.js            MCP Client 轉為 LangChain 工具；九個官方工具允許清單
│  │        └─ chart.js              render_stock_chart，限允許標的、明確日期與固定類別
│  └─ utils/
│     └─ logger.js                   Winston日誌（AI程式透過此記錄器記錄）
└─ test/
  ├─ stock-ai.eval.test.js          股票規則回歸測試
  ├─ stock-agent.test.js            兩階段 Agent 執行的離線測試
  ├─ stock-task-plan.test.js        結構化計畫與業務驗證測試
  ├─ finmind-langchain.test.js      MCP adapter 離線測試
  ├─ mcp-client.test.js             首次並行連線、失敗恢復與快取
  ├─ mcp-observability.test.js      日誌遮蔽、截短與請求關聯
  ├─ stock-mcp-data.test.js         MCP 資料解析、截斷拒絕與查詢驗證
  ├─ stock-financial-chart.test.js  財務計算、圖表與聊天室整合
  ├─ customer-service.test.js       客服與共用核心整合測試
  └─ chat-rag-indexer.test.js       RAG 索引生命週期離線測試
```

一般業務的 `auth.js`、`chat.js`、`friends.js`、`profile.js` 等仍留在 `services/`。這些是應用服務，不是 AI副本。AI相關的 `services/groupStockAi.js` 目前也保留，因為它執行聊天室應用整合，不等於 Agent邏輯。

### 股票目錄導覽

股票根目錄為 backend 下的 src/ai/stock，保留匯出、統一回覆與 Agent 入口；五個功能資料夾是 `workflow/`（工作流、計畫、護欄、執行與觀測）、`research/`（研究、委派與提示詞）、`charts/`（圖表與資料）、`conversation/`（意圖、觸發與 Session）及 `tools/`（工具介面，位置不變）。本文這五個資料夾的簡寫均相對於股票根目錄。建議由 [Agent 主入口](../../src/ai/stock/agent.js) 讀到 [主工作流](../../src/ai/stock/workflow/workflow.js)，再依節點追讀。

## 3. 群組股票 AI實際流程

```mermaid
sequenceDiagram
    participant UI as 前端聊天室
    participant Socket as src/socket.js
    participant Bridge as services/groupStockAi.js
    participant Rules as src/ai/stock/conversation/（intent.js、trigger.js、session.js）
    participant Entry as src/ai/stock/response.js
    participant Agent as src/ai/stock/agent.js / workflow/workflow.js / research/research.js
    participant Plan as src/ai/stock/workflow/taskPlan.js
    participant Gemini as src/ai/stock/workflow/runtime.js / ChatGoogle
    participant Tool as src/ai/stock/tools/finmind.js
    participant Chart as tools/chart.js / charts/ 圖表模組
    participant MCP as mcp/client.js / uvx finmind-mcp
    participant DB as Prisma / PostgreSQL
    participant Media as Cloudinary

    UI->>Socket: send_message
    Socket->>DB: 保存使用者訊息
    Socket-->>UI: receive_message（使用者訊息）
    Socket->>Bridge: triggerGroupStockAiReply（背景呼叫）
    Bridge->>Rules: 判斷意圖、代號、Session、控制指令
    Bridge->>UI: stock_ai_status: thinking
    Bridge->>Entry: 所有股票問題與允許標的
    Entry->>Agent: 問題、歷史、文字／圖片政策
    Agent->>Agent: 建立共用預算／120 秒 signal
    Agent->>Plan: 建立規劃器，傳入共用預算與 signal
    Plan->>Gemini: createAgent + toolStrategy（無執行工具）
    Gemini-->>Plan: structuredResponse
    Plan->>Plan: Zod + 跨欄位／圖片政策／日期驗證
    alt 計畫非法或違反圖片政策
      Plan-->>Agent: 拒絕，不修復、不探索 MCP／查詢／上傳
      Agent-->>Bridge: 錯誤與既有 Fallback
    else 計畫通過
      Plan-->>Agent: taskPlan
      Agent-->>Bridge: onPlan → STOCK_TASK_PLAN（roomId/requestId）
      alt taskPlan.mode = chart
        Agent->>Chart: 程式直接 invoke render_stock_chart 一次
        Chart->>MCP: 取得 Client 並查詢原始資料（財報按季）
        MCP-->>Chart: FinMind 表格
        Chart->>Chart: 解析驗證、財務計算、ECharts SVG SSR
        Chart->>Media: 上傳 SVG 並保存真正 imageUrl
        Chart-->>Agent: 程式圖表說明（非圖片網址）
        Agent->>Gemini: 圖表說明＋計畫，摘要工具列表為空
        Gemini-->>Agent: 最終文字，不再查詢／上傳
      else taskPlan.mode = text
        Agent->>Tool: 驗證後才探索／取得九個 MCP 工具
        Tool->>MCP: getMCPClient / loadMcpTools
        Agent->>Gemini: 計畫＋MCP／委派／todos，無 chart 工具
        loop 文字研究工具迴圈（可含隔離子研究）
          Gemini-->>Agent: 工具與參數
          Agent->>Tool: 執行 MCP 工具
          Tool->>MCP: client.callTool
          MCP-->>Agent: 查詢結果
          Agent->>Gemini: 工具結果
        end
        Gemini-->>Agent: 最終文字
      end
      Agent->>Agent: 輸出護欄、附加工具保存的圖片結果
      Agent-->>Entry: text、可選 imageUrl、taskPlan、replyPath、mcpToolReady
      Entry-->>Bridge: 統一結果、dataSource、outputMode
    end
    Bridge->>DB: 建立/加入 Bot並儲存文字與 imageUrl
    Bridge-->>UI: receive_message（Bot文字/圖片）
    Bridge-->>UI: stock_ai_status: idle
```

實際行為：

- Socket先保存並廣播使用者訊息，再不等待股票 AI完成就發出背景呼叫；Socket ack不會等待模型結果。
- Trigger在沒有股票 Session時，依4碼代號或關鍵字判斷；有效 Session存在時可直接追問。
- `結束`、`重置`等命令只在有效 Session時處理。
- 股票採已實作的兩階段架構：規劃器使用 `createAgent()`＋`toolStrategy(STOCK_TASK_PLAN_SCHEMA, { handleError: false })` 取得 `structuredResponse`，沒有 MCP、委派、todos 或繪圖執行權；程式驗證通過後才進入執行分支。
- 群組橋接建立/尋找 Bot使用者、加入聊天室、將 AI回答寫入 `message`，並沿用既有 `receive_message` Socket事件格式。
- 所有股票問題均經 [統一回覆入口](../../src/ai/stock/response.js) 進入 Agent，沒有關鍵字強制圖表分流。純文字／PDF／下載的圖片政策優先；不允許圖卻提出 chart 計畫時拒絕，不自動改模式。
- 計畫欄位為 `mode=text|chart`、`symbols`、`kind=kline|volume|financial|null`、`metrics`、`startDate`、`endDate`、`reasonCode`。指標 enum 為 `price`／`volume`／`revenue`／`income`／`margins`／`balance`，代表固定指標群組，不是任意逐欄選圖；財務群組沿用既有口徑。原因 enum 為 `explicit-chart`／`time-series`／`single-value`／`definition`／`text-only`／`research`／`needs-clarification`，chart 限前兩者。
- Zod strict schema 與跨欄位規則檢查允許的四碼股票、重複值、日期成對／真實性／順序／未來日期、模式與種類／指標相容性及期間上限。text 的 kind 必須為 null；chart 必須有標的、種類與日期。通過前不探索 MCP、不查詢、不上傳；非法計畫不自動 repair 或改日期。格式與業務驗證不保證語意理解正確。
- chart 由程式直接 invoke 一次 `render_stock_chart`，後續摘要 Agent 無任何工具權，不重複選圖、query 或 upload；text 才保留原 MCP／委派／todos，不提供 chart 工具。子研究仍具獨立 messages，只把摘要傳回主代理。
- 模型將自然語言期間換成明確日期；圖表直接接收 `startDate`／`endDate`，只做驗證、不重新解析自然語言。K 線與獨立成交量限單檔、最多 366 日；財務限兩檔、最多 24 個月，包含營收、季損益、獲利率及資產負債／單季現金流。
- 已有追蹤股票而單問「成交量／量能」時，提示規劃器選 `kind=volume`、`metrics=[volume]`，未指定期間採近一個月；K 線預設近三個月、財務近 12 個月。這些是規劃提示，不是驗證器補日期。工具從 MCP `Trading_Volume` 繪每日柱狀圖，單位為股；單日查值、定義及純文字要求規劃 text。
- 繪圖工具自行透過 MCP 查資料，模型不傳入數值陣列、JS、任意 ECharts options 或圖片 URL。財報按季查、最多兩個查詢並行，避開 MCP 500 列截斷；缺值不補零。
- 每輪最多嘗試一次繪圖，SVG 上傳 Cloudinary，沿用 `imageUrl` 存檔與推送。已成功產圖而模型最後回空白時使用程式說明，不重查或重傳；其餘失敗走既有診斷與 Fallback。
- 規劃、執行、摘要與主／子代理共用 24 次模型嘗試、30 次工具嘗試、64 次 MCP 呼叫（含繪圖內部查詢）及 120 秒 signal；直接 chart 執行也計入 `toolAttempts`。MCP discovery 在驗證後，不保證探索本身能被 signal 中斷；服務啟動預熱與連線快取仍保留。
- 每輪增加獨立規劃呼叫；chart 通常仍為兩次模型呼叫（規劃＋摘要），text 比之前多一次，重試與文字研究 loop 另計。Token 包含規劃 usage；結構化回傳從 `messages` 找原始 AIMessage usage，沒有回報的用量不推算。
- `taskPlan` 隨結果回傳，驗證後透過 `onPlan` 寫入 `STOCK_TASK_PLAN`，附 `roomId`／`requestId`；`LLM_METRIC` 包含 `phase`、`planStatus`、`executionStatus`、`taskPlan` 及既有呼叫／token 指標。計畫只記欄位與 enum 決策碼，不記自由推理。`MCP_TOOL`、`LLM_METRIC`、`LLM_FLOW` 沿用請求關聯。
- `LLM_FLOW` 保留 `chartGenerated`、`outputMode`、`dataSource=finmind-mcp`。`outputMode=agent-choice|text-only` 是圖片政策；agent-choice 只是允許規劃，不代表最終 chart，最終看 `taskPlan.mode`。`replyPath` 維持有圖 `langchain-finmind-mcp-chart`、文字 `langchain-finmind-mcp` 及既有 guardrail／fallback。
- 外層改用明確的 LangGraph `StateGraph` 工作流，內層規劃／文字研究／子研究／圖表摘要仍用 `createAgent()`。`@langchain/langgraph` 固定 1.7.5 並宣告直接依賴；前端、資料庫與 Socket 契約不變。
- 主節點為 `check_input → plan_task → validate_plan → announce_plan`；chart 走 `render_chart → summarize_chart`，text 走 `prepare_text → research_text`，共同接 `check_output → build_result`。每請求獨立 state，只保存資料結果；模型、工具、signal、callbacks 與預算物件是執行依賴。無 checkpointer、恢復、節點自動重試或重回繪圖的邊。
- 原有 phase／計畫及執行狀態由外層 `.stream()` 與輕量開始 callback 推導：`updates` 提供已完成節點，`values` 提供框架合併後的完整 state，不自行合併節點輸出。開始 callback 使用 `awaitHandlers=true`，記錄 `LLM_METRIC.workflowNode` 的當前／失敗節點，並保留節點輸入作為取消時的錯誤快照備援；`workflowNodes` 只記已完成節點。輸出護欄與結果組合完成後才通知成功，護欄替代文字仍屬正常完成。
- 採方案 2：[Agent 主入口](../../src/ai/stock/agent.js) 僅建立依賴並進入工作流；`workflow/workflow.js` 用官方 `addSequence()` 簡化四段直線註冊與接邊，保留原十個節點與條件分支。`research/research.js` 明確分離文字研究／圖表摘要，`research/delegation.js` 管子研究，`workflow/observability.js` 管串流通知。規劃仍用 `createAgent + toolStrategy`，主／子研究及摘要仍用 `createAgent`，不手寫 Agent loop，也未新增 tasks／Send。

## 4. AI客服實際流程

```text
前端客服 UI
  -> POST /api/ai/chat
  -> verifyToken
  -> src/routes/ai.js
  -> src/ai/customerService/index.js（prompt.js / fallback.js）
  -> src/ai/core/gemini.js 的 generateAiText
  -> Gemini API
  -> successResponse / errorResponse
```

客服服務檢查訊息非空且不超過 1000 字元，與前端上限一致。固定 Prompt 位於 `prompt.js`，客服文案位於 `fallback.js`。共用 `generateAiText()` 負責模型呼叫與重試，`parseGeminiError()` 統一解析錯誤；客服決定替代文案與回傳格式。客服不呼叫 MCP、不使用股票 Session，目前也不把前端顯示的歷史訊息送給模型。

### Chat RAG 的分層

`routes/chat.js` → `services/chatRag/search.js` → `ai/chatRag/embeddings.js` / `model.js`。成員驗證、同一 roomId 的 pgvector 查詢與訊息索引留在 services；模型初始化與向量格式驗證留在 ai。回填與 smoke test 腳本位於 `scripts/chatRag/`，從 backend 目錄以 `node scripts/chatRag/<腳本>.js` 執行；smoke test 會呼叫真實 API。

## 5. Agent、模型與 MCP責任邊界

| 元件 | 現在負責 | 不負責 |
|---|---|---|
| `src/services/groupStockAi.js` | 聊天室 Bot、Prisma讀寫、Socket狀態與訊息事件、股票流程協調/Fallback | 不建立 MCP Client，也不定義 Gemini SDK本身 |
| `src/ai/stock/response.js` | 唯一回覆入口、文字／圖片政策與回傳資料來源 | 不按圖表關鍵字繞過 Agent |
| `src/ai/stock/agent.js` | 主入口、建立每請求預算／signal，保留公開匯出 | 不實作節點、研究或串流細節，不存取 Prisma/Socket |
| `src/ai/stock/workflow/workflow.js` | StateSchema、具名節點、固定順序與分支、圖表副作用及最終 result | 不手寫模型／工具迴圈，不重試整個繪圖節點 |
| `src/ai/stock/research/research.js` | 明確分離 MCP 文字研究與無工具圖表摘要，以 createAgent 執行 | 不選擇模式、改計畫或產生圖片網址 |
| `src/ai/stock/research/delegation.js` | 隔離子研究、批次額度、摘要與部分失敗狀態 | 不接收主歷史，不給子代理再委派權限 |
| `src/ai/stock/workflow/observability.js` | 官方 stream／輕量 callback、快照、用量與成功／錯誤通知 | 不路由、不手動合併 state、不取代原始錯誤 |
| `src/ai/stock/workflow/taskPlan.js` | 結構化規劃、Zod 與跨欄位業務驗證、轉換圖表參數 | 不執行 MCP／繪圖／委派，不自動修復非法計畫 |
| `src/ai/stock/tools/chart.js` | 限制工具參數／標的、單次繪圖、保存真正圖片結果 | 不接受模型數值、JS、任意 options 或圖片 URL |
| `src/ai/stock/charts/chart.js` / `charts/financialChart.js` | 明確日期驗證、查詢排程、固定 ECharts SVG 與 Cloudinary 上傳 | 不解析自然語言或呼叫 Gemini，也不讀寫聊天室資料庫 |
| `src/ai/stock/charts/mcpData.js` / `charts/financialData.js` | 原始 MCP 資料解析驗證／財務計算 | 不使用模型答案作為圖表數值 |
| `src/ai/core/gemini.js` | 單例 Gemini Client、文字抽取、暫時錯誤重試、Token與延遲 callback | 不處理聊天資料庫或客服HTTP回應 |
| `src/ai/stock/tools/finmind.js` | `loadMcpTools()` adapter 與九個官方工具允許清單；下載工具可寫 MCP 快取 | 不自行啟動另一個 FinMind服務 |
| `backend/mcp/client.js` | MCP Client、stdio transport、`uvx finmind-mcp`啟動、Token環境映射與部分日誌遮罩 | 不管理 UI/Socket |
| `backend/mcp/observability.js` | MCP 呼叫日誌、請求關聯、敏感資訊遮蔽與內容截短 | 不改變工具原始結果或取代原始錯誤 |
| `src/ai/customerService/index.js` | 客服輸入檢查、共用生成入口、客服指標與替代回覆整合 | 不查股票或呼叫 MCP |
| `src/ai/customerService/prompt.js` / `fallback.js` | 客服知識、規則與錯誤文案 | 不解析 SDK 錯誤結構或執行重試 |
| `src/ai/chatRag/` | Embedding 與回答模型介面 | 不處理聊天室權限或資料庫 |
| `src/services/chatRag/` | 權限、索引、向量檢索與回填 | 不定義模型 client |

## 6. 狀態與資料生命週期

- 股票 Session存在 `conversation/session.js` 的程序內 `Map`，TTL 15分鐘，最多保留4輪問答，每輪問題/回答各截短至600字；另保存多股票比較標的供後續追問。
- 因 Session是記憶體狀態，後端重啟會清除；多個 Node/PM2 instances不會共享狀態，也沒有資料庫持久化。
- 股票 Bot訊息使用 Prisma持久化到聊天室訊息資料表；Session本身不持久化。
- `mcp/client.js`使用模組變數單例連線，共用首次連線 promise 避免並行啟動多個子程序，失敗可再次連線；`src/index.js`在 HTTP服務啟動後預熱 MCP，失敗會記錄錯誤。
- 使用者 Socket訊息與Bot回覆的即時事件仍由聊天室前端既有事件處理，不要求前端知道模型/MCP細節。

## 7. 已使用套件與外部服務

- `@google/genai`：客服的 Gemini 模型 API。
- `langchain`：股票規劃器、`toolStrategy` 結構化輸出、Agent、工具、任務清單與重試 middleware；schema 沿用既有 Zod。
- `@langchain/langgraph`：股票外層 `StateGraph`、明確節點與條件路由，版本固定 1.7.5。
- `@langchain/google`：股票與 Chat RAG 的 ChatGoogle 模型。
- `@langchain/google-genai`：Chat RAG 的 GoogleGenerativeAIEmbeddings。
- `@langchain/mcp-adapters`：FinMind MCP 工具轉換。
- `@modelcontextprotocol/sdk`：MCP Client與stdio transport。
- `uvx finmind-mcp`：Python發行的 FinMind官方 MCP子程序，由 `mcp/client.js` 啟動。
- `express`、JWT認證與專案 response handler：客服 HTTP入口。
- `socket.io`：群組聊天室即時事件。
- `@prisma/client`：Bot使用者、房間會員與訊息存取。
- `cloudinary`：儲存 K 線、獨立成交量與財務 SVG 圖片並回傳可由前端載入的安全圖片 URL；沿用聊天室既有設定。
- `echarts`：後端 SVG SSR 繪製 K 線、技術均線、獨立成交量與財務面板，不需瀏覽器 DOM 或 Canvas。
- `bcryptjs`、`crypto`：建立 Bot帳號密碼雜湊與隨機密碼。
- `winston`：服務日誌與AI執行指標。

LangGraph 現為明確的直接依賴，內層 LangChain Agent 也使用同版本執行能力；pgvector 透過 PostgreSQL SQL 使用，不需要另裝 JavaScript 向量 client。未接入 LlamaIndex、Mastra、Promptfoo 或 Langfuse。

## 8. 評估測試現況

`npm run eval:stock-ai`執行 `node --test test/stock-ai.eval.test.js`。題目涵蓋意圖判斷、股票代號解析、觸發、Prompt規則與最近問答脈絡；不呼叫 Gemini或 FinMind，因此不產生模型/API流量費用。

股票離線測試包含新增的 `test/stock-task-plan.test.js`、兩階段 Agent／middleware、繪圖工具、MCP 連線／日誌／資料解析、財務計算與圖片存檔推送，可用 `npm run test:stock-agent` 執行。ECharts 實際產生 SVG，模型、MCP 與 Cloudinary 使用替身；日期檢查涵蓋缺漏、無效日期、台灣時區、未來日期與上限。客服與 RAG 索引也有離線測試。離線測試不等於外部服務端到端驗證，也不保證自然語言規劃語意正確。

## 9. 現況限制與注意事項

1. **Guardrails屬簡單字串規則**：輸入只比對少量注入字樣、空內容與長度；輸出只檢查空字串與特定保證獲利用語。不是完整 Prompt Injection偵測，也沒有驗證每個數字/來源是否真的來自工具。
2. **Prompt要求不是全面的程式保證**：圖表路徑會解析並驗證 MCP 欄位、股票及日期，再自行計算；一般模型文字回答仍未逐一核對每個數字與來源，不應混為同一驗證強度。
3. **用量指標的限制**：目前成功回應會記錄Token與耗時；若某次失敗請求後重試，該失敗嘗試的Token用量不一定能取得或納入統計，因此日誌不是精算帳單。
4. **Session不適用多實例共享**：PM2 cluster/多副本部署時可能發生同一房間各自看到不同 Session。
5. **Chat RAG 需啟用與維護索引**：需要 pgvector migration 與 `CHAT_RAG_ENABLED`；目前限群聊文字，索引排程為單程序記憶體狀態。
6. **沒有 Fine-tuning 或集中 LLMOps 平台**：股票使用 LangChain Agent；指標寫 Winston 日誌，沒有集中成本儀表板或 Prompt 版本平台。
7. **外部股票資料依賴 FinMind MCP可用性與模型工具呼叫**：MCP連不上或模型故障時會回Fallback文字，不會提供離線股價資料。
8. **圖表依賴模型規劃、FinMind 與 Cloudinary**：計畫合法不代表正確理解需求；沒有 Token、權限或圖片儲存設定也可能無法完成。K 線與成交量最多 366 日、財務最多 24 個月；SVG 由程式直接繪製，不是後續模型選工具或生成圖片，也不代表投資建議。

## 10. 重要環境設定

- `GOOGLE_API_KEY`：Gemini API金鑰。
- `GEMINI_MODEL`：模型名稱；預設 `gemini-3.1-flash-lite`。
- `FINMIND_TOKEN`：FinMind MCP使用的Token。
- `FINMIND_API_TOKEN`：相容舊環境變數；啟動 MCP時映射為 `FINMIND_TOKEN`。
- `FINMIND_MCP_COMMAND`：選用，覆寫預設 `uvx`執行命令。
- `UV_SYSTEM_CERTS`：選用；本專案預設使用 `1`，支援 Windows企業憑證環境。

## 11. 現況結論

目前是「**業務服務與 AI 能力分層，AI 依功能分類**」：客服使用 Gemini SDK 共用核心，Chat RAG 使用 LangChain 模型與 pgvector，股票使用結構化規劃＋驗證後受控執行。三者能力分別放在 `ai/customerService`、`ai/chatRag`、`ai/stock`；聊天室權限、資料庫與 Socket 留在 services。股票新增 taskPlan 與觀測欄位，不改既有圖片政策／replyPath、前端、資料庫或 Socket 契約。
