# AI 模組分層

## 目錄責任

| 目錄 | 責任 |
|---|---|
| `core/` | 跨功能的 Gemini 設定、SDK 呼叫、錯誤解析、重試與統計 |
| `customerService/` | 客服入口、提示詞與客服專用替代文案 |
| `chatRag/` | 聊天訊息 Embedding 與回答模型 |
| `stock/` | 股票 Agent、runtime、提示詞、護欄、會話、圖表與 FinMind 工具 |

`routes` 負責 HTTP 契約與認證；`services` 負責業務權限、資料庫與應用流程；`ai` 負責模型與 AI 執行能力。

- 客服：`routes/ai.js` → `ai/customerService/index.js` → `ai/core/gemini.js`。
- Chat RAG：`routes/chat.js` → `services/chatRag/search.js` → `ai/chatRag/`；索引與成員權限仍留在 services。
- 股票：Socket → `services/groupStockAi.js` → `ai/stock/`；FinMind MCP 連線管理仍在 `backend/mcp/client.js`。

只有真正跨功能的能力放到 core。股票專用工具與護欄不放在頂層共用目錄；客服使用 SDK、RAG 使用模型介面、股票使用 Agent，不強制統一成同一種框架。

## 結構重整範圍

客服由原單檔拆成 `index.js`、`prompt.js`、`fallback.js`。股票工具與護欄收進 stock。Chat RAG 模型介面放在 ai，權限、索引與檢索保持在 services；人工維護與 API 驗證腳本移至 `backend/scripts/chatRag/`，執行命令改為 `node scripts/chatRag/<腳本>.js`（backend 目錄）。

重整不改提示詞、模型、重試規則、SQL、API 回傳或資料庫結構。

## 離線驗證（backend 目錄）

```sh
node --experimental-test-module-mocks --test test/customer-service.test.js test/stock-agent.test.js test/finmind-langchain.test.js test/stock-ai.eval.test.js test/chat-rag-indexer.test.js
```

測試替換外部模型與 MCP，不代表真實 API 或部署環境已驗證。