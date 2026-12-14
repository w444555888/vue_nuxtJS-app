# Chat RAG 維護與手動驗證

以下命令都從 backend 目錄執行，dotenv 會載入該目錄的環境設定。這些不是正式服務入口，也不是離線回歸測試。

| 腳本 | 用途與影響 |
|---|---|
| `checkPgVector.js` | 連線資料庫，唯讀檢查 pgvector 可用性與權限 |
| `backfillRoom.js` | 預設只查資料庫並預覽；加 `--apply` 才呼叫 embedding API 與寫入索引 |
| `embeddingSmokeTest.js` | 呼叫真實 Gemini embedding API，使用 API 額度 |
| `smokeTest.js` | 呼叫真實 Gemini 回答 API，使用 API 額度 |

```sh
node scripts/chatRag/checkPgVector.js
node scripts/chatRag/backfillRoom.js --room-id 12 --limit 5
node scripts/chatRag/backfillRoom.js --room-id 12 --limit 5 --apply
node scripts/chatRag/embeddingSmokeTest.js
node scripts/chatRag/smokeTest.js
```

回填需先套用 Chat RAG migration、設定 `CHAT_RAG_ENABLED=true` 與有效的 `GOOGLE_API_KEY`。只在確認目標資料庫與 API 額度後執行 `--apply` 或 smoke test。

正式服務仍在 `src/services/chatRag/`；模型介面位於 `src/ai/chatRag/`。