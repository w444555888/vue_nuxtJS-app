# FinMind MCP 使用說明

## 架構

本專案使用 FinMind 官方 `finmind-mcp`，由 LangChain 股票 Agent 搭配 Gemini 模型，透過 MCP stdio 連線呼叫工具。

聊天室訊息
-> `src/socket.js`
-> `src/services/groupStockAi.js`（應用層協調、Bot帳號、資料庫、Socket推送）
-> `src/ai/stock/trigger.js`（觸發股票 Agent）
-> `src/ai/stock/session.js`（房間 Session與追問脈絡）
-> `src/ai/stock/agent.js`（組合 Prompt、護欄、工具與模型）
-> `src/ai/stock/tools/finmind.js`
-> `mcp/client.js`
-> FinMind 官方 `uvx finmind-mcp`
-> FinMind API
-> `src/ai/stock/runtime.js`（模型與 middleware）
-> 回到 `groupStockAi.js` 存檔並透過 Socket推送

### K 線圖

群組內輸入例如「幫我畫 2330 近三個月 K 線圖」，會走圖表專用分支，不依賴 Gemini產生圖片：

`groupStockAi.js` -> `src/ai/stock/chart.js` -> MCP `query_dataset(TaiwanStockPrice)` -> 解析 FinMind Markdown OHLCV表格 -> ECharts SVG SSR繪製含 MA5/MA20與成交量的K線圖 -> Cloudinary -> `message.imageUrl` -> Socket聊天室。

日期預設近三個月，可指定日期區間，最多查詢一年。圖表使用既有聊天室 Cloudinary設定；若上傳失敗，Bot會回覆圖表服務設定提示。一般文字股票問答走 LangChain `createAgent()` + Gemini + `loadMcpTools()` 路徑。

`groupStockAi.js` 是應用層協調器，不放置模型實作。它負責股票 Bot帳號、聊天室會員與訊息資料庫，以及 `receive_message`／`stock_ai_status` 即時推送。

`src/ai/stock/intent.js` 集中管理股票意圖與 4 碼代號；`trigger.js` 管理觸發與結束／重置指令；`session.js` 管理 15 分鐘 Session與最近 4 輪問答摘要；`prompt.js` 管理查詢規則與Prompt；`agent.js`負責實際 Agent編排。

`mcp/client.js` 以 `uvx finmind-mcp` 啟動官方 MCP，保留既有 FinMind Token映射與 stdio連線生命週期。

`src/ai/stock/tools/finmind.js` 透過 `@langchain/mcp-adapters` 的 `loadMcpTools()` 將既有 MCP Client 轉成 LangChain 工具；模型選擇工具與參數，Agent 執行工具並整合結果。

模型與 AI 執行能力放在 `src/ai/`，業務權限、資料庫與聊天室副作用留在 `src/services/`。`src/services/groupStockAi.js` 是 Socket 呼叫的應用層橋接，負責聊天室 Bot、資料庫訊息與事件推送。客服 API 直接呼叫 `src/ai/customerService/index.js`；Chat RAG 的權限與檢索流程留在 `src/services/chatRag/`，模型介面位於 `src/ai/chatRag/`。

## 環境變數

在後端環境設定下列其中一個 Token：

- `FINMIND_TOKEN`：官方 MCP 建議名稱。
- `FINMIND_API_TOKEN`：相容既有設定，啟動時自動映射。

選用設定：

- `FINMIND_MCP_COMMAND`：覆寫 `uvx` 指令完整路徑。
- `UV_SYSTEM_CERTS=1`：Windows 公司憑證／自簽憑證網路環境下載套件時使用系統憑證。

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
