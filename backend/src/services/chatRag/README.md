# Chat RAG

聊天室語意搜尋與回答服務。第一階段先限定「使用者目前有權限進入的單一群組聊天室」及純文字訊息；暫不索引私訊、圖片或附件。

## 建置順序

1. **權限邊界**：共用成員驗證位於 `access.js`；搜尋前確認使用者是該聊天室成員，所有向量檢索都必須帶 `roomId` 範圍，不可只靠模型提示詞隔離資料。
2. **檢索基礎**：確認 PostgreSQL 是否支援 `pgvector`，再決定向量欄位與索引方式。未確認前不建立資料庫 migration。
3. **索引生命週期**：新增訊息時索引、編輯時更新、刪除時移除，並提供既有訊息回填。
4. **搜尋服務**：把使用者問題向量化，在指定聊天室內找出相關訊息，回傳訊息 ID、作者與時間作為來源。
5. **回答服務**：把少量檢索結果交給 Gemini；要求回答引用來源，若無足夠內容就明確表示找不到。
6. **API 與介面**：提供經驗證的搜尋端點，並在群聊畫面加入搜尋視窗；仍需補上資料庫整合測試與實際部署驗證。

## 目錄分層

- `src/services/chatRag/`：聊天室權限、訊息索引、資料庫檢索與流程協調，只保留正式服務與本說明文件。
- `scripts/chatRag/`：歷史回填、pgvector 檢查與手動 API smoke test；從 backend 目錄執行。
- `src/ai/chatRag/`：Embedding 與回答模型介面，不處理聊天室成員資格或資料庫。
- `src/ai/core/gemini.js`：共用 Gemini 設定與 SDK 文字生成核心；Chat RAG 回答模型沿用其中的模型名稱。

## 目前已建立

- `src/ai/chatRag/model.js`：使用 LangChain `ChatGoogle`、現有 `GOOGLE_API_KEY` 與 `GEMINI_MODEL` 呼叫 Gemini。
- `src/ai/chatRag/embeddings.js`：以 `GoogleGenerativeAIEmbeddings` 呼叫 `gemini-embedding-001`，輸出 768 維向量；包裝 `embedDocuments()` / `embedQuery()` 並驗證向量格式。
- `access.js`：確認使用者是群聊成員。
- `indexer.js`：訊息新增／編輯／刪除後排入非同步索引佇列；失敗不阻擋聊天訊息。
- `search.js`：成員驗證後，限定同一 `roomId` 做 cosine 距離搜尋，答案附來源訊息。
- `scripts/chatRag/backfillRoom.js`：指定聊天室的歷史訊息回填，預設只預覽；加 `--apply` 才呼叫 embedding API。
- `scripts/chatRag/checkPgVector.js`：唯讀檢查目標資料庫的 pgvector 可用性與權限。
- `scripts/chatRag/embeddingSmokeTest.js` / `smokeTest.js`：手動驗證向量與回答 API，會連外並使用 API 額度。
- `POST /api/chat/rooms/:roomId/rag-search`：群聊語意搜尋 API，要求登入、成員資格及每位使用者每分鐘搜尋次數限制。
- `client/components/ChatRoom.vue`：群聊標題列的 AI 搜尋入口、答案及引用來源視窗；搜尋結果不會寫入聊天訊息。
- `client/composables/useChatService.ts`：前端搜尋 API 呼叫，請求逾時設為 60 秒。

## 啟用方式

1. 先確認部署目標資料庫，並套用 `backend/prisma/migrations/20261127090000_add_chat_rag_embeddings/migration.sql`。
2. 只有 migration 成功後，才在後端環境設定 `CHAT_RAG_ENABLED=true`；預設關閉。
3. 可用 `CHAT_RAG_SEARCH_LIMIT_PER_MINUTE` 調整單一後端程序內每位使用者的搜尋上限；預設每分鐘 10 次，最高 60 次。
4. 以 `node scripts/chatRag/backfillRoom.js --room-id <ID>` 預覽未索引訊息；確認後加 `--apply` 回填，每次最多 100 則。回填會呼叫 Gemini embedding API，預設每則間隔一秒以降低觸及 Free Tier 每分鐘請求上限的機率；同一 API 專案的其他請求仍可能共用額度，建議先以少量訊息測試。

索引佇列與搜尋速率限制目前都是單一後端程序的記憶體狀態；程序重啟時未完成工作不會保留，需透過回填補齊。Migration 已套用到目前 `backend/.env` 指向的資料庫；截至 2026-11-30，該資料庫中 520 則非空群聊文字訊息均已建立向量索引。其他部署環境仍須各自確認 migration 狀態及待索引資料。

## 一般 SQL 補資料與向量回填的差異

一般 SQL 補資料是把已知欄位的值直接 `INSERT` 或 `UPDATE` 到資料表；RAG 向量不是原始聊天資料中已經存在、只差寫入的一個欄位，而是要先把訊息文字交給 Gemini embedding API 計算，取得 768 維向量後，才能存進 `ChatMessageEmbedding`。因此只在 Prisma Studio 或 SQL 編輯器執行 `INSERT`，無法產生正確的語意向量；手動填入任意向量也不能用於有效搜尋。

正確流程是執行後端回填程式：程式從 PostgreSQL 讀取尚未索引的訊息、呼叫 Gemini 產生向量，再把向量與訊息 ID 寫入 `ChatMessageEmbedding`。不需要去 Gemini 網頁手動貼資料，也不需要在 SQL 編輯器手動新增向量列。

在 `backend` 目錄中，先預覽聊天室 12 的 5 則待索引訊息（不呼叫 Gemini）：

```sh
node scripts/chatRag/backfillRoom.js --room-id 12 --limit 5
```

確認預覽後，才加上 `--apply` 實際回填；這會將最多 5 則訊息文字送到 Gemini，並使用 API 額度：

```sh
node scripts/chatRag/backfillRoom.js --room-id 12 --limit 5 --apply
```

建議先用少量資料測試，再逐批增加數量。每次最多 100 則；可用 SQL 查詢待索引筆數，但向量本身應由回填程式產生，不要手動寫入。

## 隱私與安全

- API key 只能放在後端環境變數，不能送到前端。
- 不記錄完整聊天內容、提示詞或 Gemini 回答到一般應用日誌。
- 搜尋診斷日誌使用 `[CHAT_RAG_SEARCH]` 前綴，記錄聊天室索引數量、候選數、相似度門檻與耗時；不記錄問題文字或訊息內容，可在後端 console 或 `backend/logs/all.log` 查看。
- 使用者撤銷聊天室權限後，不能再從該聊天室取得檢索結果。
- 私訊需另外設計雙方可見範圍，第一階段不處理。
