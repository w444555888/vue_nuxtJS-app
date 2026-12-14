# 後端 AI 現況架構

> 本文件描述目前程式實際執行方式，不代表尚未實作的目標架構。盤點範圍包括 `backend/src/`、`backend/mcp/`、股票 AI 評估測試與後端套件設定。

## 1. 一頁總覽

目前後端有三條 AI 功能路徑：

1. **群組股票 AI**：Socket 訊息觸發 → 股票意圖與 Session 判斷 → 一般查詢走 LangChain Stock Agent/Gemini/MCP；圖表請求走 FinMind MCP 日價查詢/後端 SVG 繪圖/Cloudinary → Bot 訊息寫入資料庫 → Socket 推送回聊天室。
2. **AI 客服**：已登入使用者呼叫 HTTP API → 客服模組 → Gemini SDK 共用核心 → API 回傳客服文字。
3. **Chat RAG**：HTTP 搜尋請求 → 登入與聊天室成員驗證 → 問題向量化 → PostgreSQL pgvector 檢索 → 回答模型 → 回傳答案與原始訊息來源。

股票路徑使用 MCP；客服與 Chat RAG 不使用 MCP。股票 Agent 使用 LangChain/LangGraph 執行流程，Chat RAG 使用 LangChain 模型與 embeddings。尚未接入 Fine-tuning、Mastra、Langfuse、Promptfoo。

## 2. 目前目錄與責任

```text
backend/
├─ mcp/
│  └─ client.js                      FinMind MCP stdio Client；啟動 uvx finmind-mcp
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
│  │  │  ├─ agent.js                 LangChain 主/子 Agent、任務清單與 MCP 工具
│  │  │  ├─ runtime.js               模型、重試 middleware、共享預算與統計
│  │  │  ├─ guardrails.js            股票輸入/輸出規則
│  │  │  ├─ tools/
│  │  │  │  └─ finmind.js            現有 MCP Client 轉為 LangChain 唯讀工具
│  │  │  ├─ chart.js                 K線圖意圖、FinMind日價Markdown解析、ECharts SVG SSR與Cloudinary上傳
│  │  │  ├─ intent.js                股票關鍵字、4碼股票代號判斷
│  │  │  ├─ trigger.js               觸發、結束與重置規則
│  │  │  ├─ session.js               程序內房間股票追問狀態
│  │  │  ├─ prompt.js                股票查詢規則與歷史對話組裝
│  │  │  └─ index.js                 股票模組匯出
│  └─ utils/
│     └─ logger.js                   Winston日誌（AI程式透過此記錄器記錄）
└─ test/
  ├─ stock-ai.eval.test.js          股票規則回歸測試
  ├─ stock-agent.test.js            真實 Agent loop 的離線測試
  ├─ finmind-langchain.test.js      MCP adapter 離線測試
  ├─ customer-service.test.js       客服與共用核心整合測試
  └─ chat-rag-indexer.test.js       RAG 索引生命週期離線測試
```

一般業務的 `auth.js`、`chat.js`、`friends.js`、`profile.js` 等仍留在 `services/`。這些是應用服務，不是 AI副本。AI相關的 `services/groupStockAi.js` 目前也保留，因為它執行聊天室應用整合，不等於 Agent邏輯。

## 3. 群組股票 AI實際流程

```mermaid
sequenceDiagram
    participant UI as 前端聊天室
    participant Socket as src/socket.js
    participant Bridge as services/groupStockAi.js
    participant Rules as ai/stock intent/trigger/session
    participant Agent as ai/stock/agent.js 或 chart.js
    participant Gemini as ai/stock/runtime.js / ChatGoogle
    participant Tool as ai/stock/tools/finmind.js
    participant MCP as mcp/client.js / uvx finmind-mcp
    participant DB as Prisma / PostgreSQL
    participant Media as Cloudinary

    UI->>Socket: send_message
    Socket->>DB: 保存使用者訊息
    Socket-->>UI: receive_message（使用者訊息）
    Socket->>Bridge: triggerGroupStockAiReply（背景呼叫）
    Bridge->>Rules: 判斷意圖、代號、Session、控制指令
    Bridge->>UI: stock_ai_status: thinking
    Bridge->>Agent: 一般股票問題或圖表請求
    alt 一般股票問答
    Agent->>Tool: 取得 FinMind LangChain Tools
    Tool->>MCP: getMCPClient / loadMcpTools
    Agent->>Gemini: Prompt + Tools
    Gemini-->>Agent: 工具呼叫要求
    Agent->>Tool: 執行工具
    Tool->>MCP: client.callTool
    MCP-->>Agent: FinMind查詢結果
    Agent->>Gemini: 工具結果
    Gemini-->>Agent: 最終回答
    Agent-->>Bridge: text、replyPath、mcpToolReady
    else K線圖請求
    Agent->>MCP: query_dataset(TaiwanStockPrice, data_id, 日期區間)
    MCP-->>Agent: FinMind Markdown OHLCV表格
    Agent->>Agent: 解析日價並用 ECharts SVG SSR繪製（K線、MA5/MA20、成交量）
    Agent->>Media: 上傳 SVG圖表並取得 secure_url
    Agent-->>Bridge: 說明文字、imageUrl
    end
    Bridge->>DB: 建立/加入 Bot並儲存文字與 imageUrl
    Bridge-->>UI: receive_message（Bot文字/圖片）
    Bridge-->>UI: stock_ai_status: idle
```

實際行為：

- Socket先保存並廣播使用者訊息，再不等待股票 AI完成就發出背景呼叫；Socket ack不會等待模型結果。
- Trigger在沒有股票 Session時，依4碼代號或關鍵字判斷；有效 Session存在時可直接追問。
- `結束`、`重置`等命令只在有效 Session時處理。
- 股票 Agent 使用 LangChain `createAgent()`；Gemini 選擇工具與參數，Agent 執行 FinMind MCP 工具。可選的子研究具獨立 messages，只把摘要傳回主代理；模型與工具重試由 middleware 處理。
- 群組橋接建立/尋找 Bot使用者、加入聊天室、將 AI回答寫入 `message`，並沿用既有 `receive_message` Socket事件格式。
- K線圖請求不經 Gemini文字生成：直接以 FinMind `query_dataset` 查詢 `TaiwanStockPrice`，解析回傳 Markdown表格後使用 ECharts SSR candlestick/line/bar series產生 SVG（日K、MA5/MA20、成交量），上傳 Cloudinary後透過既有 `imageUrl` 顯示；預設近三個月，最多一年。
- Agent成功/失敗 callback及群組橋接會寫入 Winston結構化字串/日誌，包含延遲、Token、重試次數、symbol、replyPath等欄位。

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
| `src/ai/stock/agent.js` | 股票問題安全檢查、組合 Prompt、取得工具、呼叫生成入口、檢查生成文字 | 不存取 Prisma/Socket，不管理 Bot使用者 |
| `src/ai/stock/chart.js` | 圖表意圖、日價查詢、FinMind Markdown解析、ECharts SVG SSR K線繪製、Cloudinary上傳 | 不呼叫 Gemini，也不讀寫聊天室資料庫 |
| `src/ai/core/gemini.js` | 單例 Gemini Client、文字抽取、暫時錯誤重試、Token與延遲 callback | 不處理聊天資料庫或客服HTTP回應 |
| `src/ai/stock/tools/finmind.js` | `loadMcpTools()` 唯讀 adapter | 不自行啟動另一個 FinMind服務 |
| `backend/mcp/client.js` | MCP Client、stdio transport、`uvx finmind-mcp`啟動、Token環境映射與部分日誌遮罩 | 不管理 UI/Socket |
| `src/ai/customerService/index.js` | 客服輸入檢查、共用生成入口、客服指標與替代回覆整合 | 不查股票或呼叫 MCP |
| `src/ai/customerService/prompt.js` / `fallback.js` | 客服知識、規則與錯誤文案 | 不解析 SDK 錯誤結構或執行重試 |
| `src/ai/chatRag/` | Embedding 與回答模型介面 | 不處理聊天室權限或資料庫 |
| `src/services/chatRag/` | 權限、索引、向量檢索與回填 | 不定義模型 client |

## 6. 狀態與資料生命週期

- 股票 Session存在 `session.js` 的程序內 `Map`，TTL 15分鐘，最多保留4輪問答，每輪問題/回答各截短至600字。
- 因 Session是記憶體狀態，後端重啟會清除；多個 Node/PM2 instances不會共享狀態，也沒有資料庫持久化。
- 股票 Bot訊息使用 Prisma持久化到聊天室訊息資料表；Session本身不持久化。
- `mcp/client.js`使用模組變數單例連線；`src/index.js`在 HTTP服務啟動後預熱MCP，失敗會記錄錯誤。
- 使用者 Socket訊息與Bot回覆的即時事件仍由聊天室前端既有事件處理，不要求前端知道模型/MCP細節。

## 7. 已使用套件與外部服務

- `@google/genai`：客服的 Gemini 模型 API。
- `langchain`：股票 Agent、工具、任務清單與重試 middleware。
- `@langchain/google`：股票與 Chat RAG 的 ChatGoogle 模型。
- `@langchain/google-genai`：Chat RAG 的 GoogleGenerativeAIEmbeddings。
- `@langchain/mcp-adapters`：FinMind MCP 工具轉換。
- `@modelcontextprotocol/sdk`：MCP Client與stdio transport。
- `uvx finmind-mcp`：Python發行的 FinMind官方 MCP子程序，由 `mcp/client.js` 啟動。
- `express`、JWT認證與專案 response handler：客服 HTTP入口。
- `socket.io`：群組聊天室即時事件。
- `@prisma/client`：Bot使用者、房間會員與訊息存取。
- `cloudinary`：儲存 K線 SVG圖表並回傳可由前端載入的安全圖片 URL；沿用聊天室既有 Cloudinary設定。
- `echarts`：後端 SVG SSR繪製K線、技術均線與成交量，不需瀏覽器 DOM或 Canvas。
- `bcryptjs`、`crypto`：建立 Bot帳號密碼雜湊與隨機密碼。
- `winston`：服務日誌與AI執行指標。

LangGraph 執行能力由 LangChain Agent 依賴提供；pgvector 透過 PostgreSQL SQL 使用，不需要另裝 JavaScript 向量 client。未接入 LlamaIndex、Mastra、Promptfoo 或 Langfuse。

## 8. 評估測試現況

`npm run eval:stock-ai`執行 `node --test test/stock-ai.eval.test.js`。題目涵蓋意圖判斷、股票代號解析、觸發、Prompt規則與最近問答脈絡；不呼叫 Gemini或 FinMind，因此不產生模型/API流量費用。

`npm run test:stock-agent` 另有真實 LangChain Agent/tool/middleware loop 的離線整合測試，模型與 MCP 使用替身。客服與 RAG 索引也有離線測試。這些不等於真實 Gemini、FinMind、資料庫、Cloudinary 的端到端驗證，也不保證回答數字正確。

## 9. 現況限制與注意事項

1. **Guardrails屬簡單字串規則**：輸入只比對少量注入字樣、空內容與長度；輸出只檢查空字串與特定保證獲利用語。不是完整 Prompt Injection偵測，也沒有驗證每個數字/來源是否真的來自工具。
2. **Prompt要求不是程式保證**：要求 FinMind、資料日期與免責聲明，但程式沒有結構化解析工具結果或強制驗證來源欄位。
3. **用量指標的限制**：目前成功回應會記錄Token與耗時；若某次失敗請求後重試，該失敗嘗試的Token用量不一定能取得或納入統計，因此日誌不是精算帳單。
4. **Session不適用多實例共享**：PM2 cluster/多副本部署時可能發生同一房間各自看到不同 Session。
5. **Chat RAG 需啟用與維護索引**：需要 pgvector migration 與 `CHAT_RAG_ENABLED`；目前限群聊文字，索引排程為單程序記憶體狀態。
6. **沒有 Fine-tuning 或集中 LLMOps 平台**：股票使用 LangChain Agent；指標寫 Winston 日誌，沒有集中成本儀表板或 Prompt 版本平台。
7. **外部股票資料依賴 FinMind MCP可用性與模型工具呼叫**：MCP連不上或模型故障時會回Fallback文字，不會提供離線股價資料。
8. **K線圖依賴 FinMind與Cloudinary**：沒有 FinMind Token或 Cloudinary設定時，圖表無法完成；範圍最多一年。SVG由後端繪製，不是 Gemini生成圖片，也不代表投資建議。

## 10. 重要環境設定

- `GOOGLE_API_KEY`：Gemini API金鑰。
- `GEMINI_MODEL`：模型名稱；預設 `gemini-3.1-flash-lite`。
- `FINMIND_TOKEN`：FinMind MCP使用的Token。
- `FINMIND_API_TOKEN`：相容舊環境變數；啟動 MCP時映射為 `FINMIND_TOKEN`。
- `FINMIND_MCP_COMMAND`：選用，覆寫預設 `uvx`執行命令。
- `UV_SYSTEM_CERTS`：選用；本專案預設使用 `1`，支援 Windows企業憑證環境。

## 11. 現況結論

目前是「**業務服務與 AI 能力分層，AI 依功能分類**」：客服使用 Gemini SDK 共用核心，Chat RAG 使用 LangChain 模型與 pgvector，股票使用 LangChain Agent + FinMind MCP。三者的模型與執行能力分別放在 `ai/customerService`、`ai/chatRag`、`ai/stock`；聊天室權限、資料庫與 Socket 整合留在 services。結構整理不改模型、提示詞、檢索 SQL 或 API 回傳契約。
