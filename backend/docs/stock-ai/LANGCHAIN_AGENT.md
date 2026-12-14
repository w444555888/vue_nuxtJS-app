# 股票 AI：LangChain 主代理與 FinMind 子研究

## 目錄

- `src/ai/stock/agent.js`：主／子 Agent 編排。
- `src/ai/stock/runtime.js`：模型、重試 middleware、預算與統計。
- `src/ai/stock/tools/finmind.js`：FinMind 唯讀 MCP adapter。
- `src/ai/stock/guardrails.js`：股票專用輸入／輸出規則。
- `src/services/groupStockAi.js`：群聊業務整合，維持原位置。

## 範圍

- 只調整股票文字分析：`stock/agent.js` 不再呼叫共用的 `generateAiText()`。
- 客服、聊天室 RAG、原本的 Gemini core 維持不變。
- 股票觸發、聊天室隔離的近期會話、輸入／輸出護欄保留。
- K 線圖仍使用既有確定性流程，直接查 MCP 後產圖，不需要 LLM Agent。

## 執行流程

1. 股票輸入護欄。
2. `ChatGoogle` 使用既有 `GEMINI_MODEL`、`GOOGLE_API_KEY`；`maxRetries: 0`。
3. `loadMcpTools()` 將現有 MCP Client 的工具描述轉成 LangChain tools，僅允許四個 FinMind 唯讀工具。
4. `createAgent()`：簡單問題直接使用 MCP；複雜工作可使用 `todoListMiddleware()` 的 `write_todos` 規劃。
5. 主代理可呼叫 Zod schema 定義的 `delegate_stock_research`。每批 1–2 個獨立子任務以 `Promise.allSettled()` 並行執行。
6. 每個子任務建立全新 Agent，只收到指定股票、研究內容與當日日期，不接收主代理 messages、近期歷史或 todos；不能再委派。
7. 主代理只取得每個子任務最多 2500 字摘要與成功／失敗狀態，不取得子代理完整 messages。
8. 主代理整合回答，執行輸出護欄，保留 `{ text, replyPath, mcpToolReady }` 回傳介面。文字代理的 replyPath 為 `langchain-finmind-mcp`。

`todoListMiddleware` 只負責規劃狀態，不會自動建立子代理。真正委派由自訂工具完成。簡單問題是否委派、複雜工作如何拆分由模型決定，不保證每次都使用。

## 重試與預算

- `modelRetryMiddleware`：單次模型操作最多重試一次，只重試明確的暫時 HTTP／網路錯誤，失敗向外拋出。
- `toolRetryMiddleware`：只套用到允許的 FinMind 唯讀 MCP 工具，不重試委派或任務清單，以免重跑整批研究。
- 使用 middleware 的 exponential backoff 與 jitter；不宣稱與舊 Gemini core 的 Full Jitter 實作相同。
- 每請求主／子代理共用全域預算：24 次模型嘗試、30 次工具嘗試、總共 4 個子任務，最多 2 個子任務同時執行。
- Agent 執行階段共用 120 秒取消訊號，各 Agent recursionLimit 為 32；MCP 啟動／工具探索在執行期限之前。
- MCP adapter 1.x 相容既有 `@modelcontextprotocol/sdk` Client；不直接升到要求不同 Client 介面的 2.x。
- MCP 工具／連線描述可快取；對話與任務狀態不跨請求快取。

## 可觀測性

保留原本 groupStockAi 的 onSuccess／onError 回呼，監控例外不取代原始執行結果。

- `attempts`：主／子代理的模型總嘗試次數，包含失敗重試，不是整個 Agent 重跑次數。
- `modelCalls`：成功的模型回應數。
- `toolAttempts`：工具總嘗試次數，含 MCP、任務清單、委派工具及 MCP 重試。
- `delegatedTasks`：已啟動的子任務數量。
- token 為主／子代理成功回應中 provider 已回報 usage 的加總；完全沒有 usage 時回傳 null。失敗請求未回報的 token 不可推算。

## 驗證

執行 `npm run test:stock-agent`。測試使用真實 LangChain Agent／middleware／tool loop，模擬模型與 MCP，不使用外部 API。

真實環境需另外驗證 Gemini 模型的 tool-calling 權限、FinMind token、uvx 與網路。工具結果是未受信任資料，不能覆寫系統規則；prompt 護欄不是完整安全沙箱。