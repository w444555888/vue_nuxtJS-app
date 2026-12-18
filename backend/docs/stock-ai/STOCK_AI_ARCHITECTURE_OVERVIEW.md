# 股票 AI 架構入門：框架、流程與責任分工

> 更新日期：2026-12-18。本文說明目前已實作的股票 AI，不是尚未實作的目標設計。

## 1. 一句話理解

**目前採方案 2：固定主 StateGraph＋模組化研究能力。外層用 LangGraph 控制流程，內層用 LangChain 建立 Agent，Gemini 負責理解與整理，FinMind MCP 提供資料，圖表由程式產生。**

設計原則是：**模型先規劃，程式驗證，再執行。**

不是把整件事交給一個 Agent 自由決定所有步驟，也不是每個節點都建立一個 Agent。

### 股票目錄與閱讀順序

逐檔閱讀導航見 [股票模組 README](../../src/ai/stock/README.md)。本次目錄分類不改變框架、節點或 Agent 權限。

股票根目錄為 backend 下的 src/ai/stock，保留 [模組匯出](../../src/ai/stock/index.js)、[統一回覆](../../src/ai/stock/response.js) 與 [Agent 主入口](../../src/ai/stock/agent.js)；五個功能資料夾為 `workflow/`（流程、計畫、護欄、執行與觀測）、`research/`（研究、委派與提示詞）、`charts/`（圖表與資料）、`conversation/`（意圖、觸發與 Session）及 `tools/`（工具介面，位置不變）。本文這五個資料夾的簡寫均相對於股票根目錄。建議先讀 [Agent 主入口](../../src/ai/stock/agent.js)，再讀 [主工作流](../../src/ai/stock/workflow/workflow.js)。

## 2. 用了哪些框架與技術？

下列版本是目前 [套件設定](../../package.json) 宣告的版本範圍；除固定版本外，不代表實際安裝版本一定等於下限。

| 技術 | 套件／版本宣告 | 現在負責什麼 |
| --- | --- | --- |
| LangGraph | `@langchain/langgraph`：固定 `1.7.5` | 工作流框架：state、節點順序、分支、執行串流 |
| LangChain | `langchain`：`^1.6.8` | Agent 框架：`createAgent()`、工具迴圈、結構化輸出、middleware |
| Google 模型整合 | `@langchain/google`：`^0.2.17` | 以 `ChatGoogle` 連接 Gemini；使用既有模型設定，不在流程中寫死模型型號 |
| MCP adapter | `@langchain/mcp-adapters`：`~1.1.3` | 把 FinMind MCP 工具轉成 LangChain 可使用的工具 |
| MCP SDK | `@modelcontextprotocol/sdk`：`^1.29.0` | MCP Client 與 stdio 通訊 |
| Zod | `zod`：`^4.6.7` | 計畫格式、工具參數與工作流 state schema |
| ECharts | `echarts`：`^6.1.0` | 固定規格的圖表，透過伺服器端渲染產生 SVG |
| Cloudinary | `cloudinary`：`^2.10.0` | 上傳程式產生的圖片，取得真正圖片網址 |
| Express／Socket.IO／Prisma | 現有後端技術 | HTTP、聊天室推送與訊息持久化，不負責 Agent 推理 |

注意：**Gemini 是模型；MCP 是通訊協定；FinMind 是資料來源。三者都不等於工作流框架。**

## 3. 整體呼叫鏈

1. 使用者在聊天室發送訊息，Socket 處理一般訊息存檔與推送。
2. [聊天室橋接](../../src/services/groupStockAi.js) 配合意圖、觸發與 Session 規則，決定是否進入股票 AI，並提供本輪允許股票與近期歷史。
3. [統一回覆入口](../../src/ai/stock/response.js) 決定圖片政策，例如「只要文字」或 PDF／下載需求不允許圖片；它不替模型選擇圖表種類，也不代表已實作 PDF 產生器。
4. [Agent 主入口](../../src/ai/stock/agent.js) 建立每請求的共享預算、中止訊號與工作流。
5. [工作流](../../src/ai/stock/workflow/workflow.js) 執行輸入護欄、規劃、驗證、文字／圖表分支與輸出護欄。
6. [觀測模組](../../src/ai/stock/workflow/observability.js) 消費框架串流，通知計畫、成功或錯誤狀態。
7. 結果回到聊天室橋接，由它儲存 Bot 文字／圖片，並透過 Socket 推送。

**AI 模組不直接管理聊天室會員、Bot 帳號或 Prisma／Socket；這些仍是應用層的責任。**

## 4. 外層 LangGraph 在做什麼？

外層是固定流程，負責決定下一個階段，並保存本輪計畫、文字與圖片等資料。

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

| 節點 | 責任 | 是否呼叫模型 |
| --- | --- | --- |
| `check_input` | 股票輸入護欄，拒絕時直接結束 | 否 |
| `plan_task` | 建立模型，提出結構化任務計畫 | 是 |
| `validate_plan` | 格式、股票、日期、模式與圖片政策等程式驗證 | 否 |
| `announce_plan` | 通知已驗證計畫；取消時阻止後續取數 | 否 |
| `render_chart` | 程式查資料、計算、畫圖與上傳 | 否 |
| `summarize_chart` | 只整理程式的圖表說明，不重新查資料 | 是 |
| `prepare_text` | 驗證後才取得允許的 FinMind 工具 | 否 |
| `research_text` | 工具研究，可按需使用任務清單與子研究 | 是 |
| `check_output` | 輸出護欄 | 否 |
| `build_result` | 組合文字、程式保存的圖片網址與計畫 | 否 |

上圖是正常控制流程；規劃或驗證失敗會拋出錯誤，不會偷偷轉成另一條分支。輸出護欄拒絕時仍會組合安全替代文字，但不附圖。

### 為什麼還有十個節點？

節點不是為了增加程式碼，而是保留可觀察的責任邊界。例如「圖已上傳，但摘要失敗」與「圖還沒產生就失敗」是兩件不同的事。

固定直線段已使用官方 [`addSequence()`](https://reference.langchain.com/javascript/langchain-langgraph/index/StateGraph/addSequence)，同時註冊具名節點並接相鄰邊。它**不合併節點本身**。

- `addNode()`：註冊個別節點，例如 `check_input`。
- `addSequence()`：簡化規劃段、圖表段、文字段與輸出段。
- `addConditionalEdges()`：依輸入護欄或已驗證模式選分支。
- `addEdge()`：接起分支與共同輸出段。

這些都是官方 Graph API；沒有另造一套自訂工作流語法。

## 5. 內層 LangChain 在做什麼？

### A. 任務規劃

[任務計畫模組](../../src/ai/stock/workflow/taskPlan.js) 使用 `createAgent()`＋`toolStrategy()`，取得框架的 `structuredResponse`，不手寫模型文字的 JSON 解析。

計畫包含 `mode`、`symbols`、`kind`、`metrics`、`startDate`、`endDate`、`reasonCode`。

規劃器沒有 MCP、繪圖、委派或 todos 執行工具；它只提出計畫。程式再驗證股票允許清單、日期與跨欄位規則，通過後凍結計畫。**格式合法不代表一定正確理解自然語言需求。**

### B. 文字研究

[研究模組](../../src/ai/stock/research/research.js) 的 `runStockTextResearch()` 使用官方 `createAgent()` 管理「模型選工具 → 執行工具 → 整理結果」的迴圈。

- 可使用允許的 FinMind MCP 工具。
- 複雜問題可使用 `todoListMiddleware()` 管理工作清單。
- 獨立問題可透過 [委派模組](../../src/ai/stock/research/delegation.js) 的 `delegate_stock_research` 交給子 Agent。
- 子 Agent 只有指定任務與自己的 messages，沒有主歷史，也不能再委派。
- 委派不是自動對所有股票展開；是否使用由主研究 Agent 按需決定。

### C. 圖表摘要

同一研究模組的 `summarizeStockChart()` 也使用 `createAgent()`，但 **`tools: []`**。

因為資料查詢與圖表已完成，它只讀取程式產生的說明文字。沒有再查 MCP、畫圖、上傳或委派的權限，也不是把圖片送給模型做視覺分析。

**兩種研究能力有不同權限，但模型／工具迴圈都交給官方 Agent，不自行重寫。**

## 6. MCP 與圖表資料層的位置

文字研究與受控圖表使用同一個 FinMind 官方 MCP，但路徑不同：

- **文字研究**：MCP adapter 將允許工具提供給 Agent，由模型選工具與參數。
- **受控圖表**：程式依已驗證計畫執行固定查詢，不讓模型提供數值陣列或任意繪圖設定。

目前開啟的 [圖表 MCP 資料模組](../../src/ai/stock/charts/mcpData.js) 位於受控圖表資料層，主要負責：

1. 限制可查資料集、股票代號與起訖日期。
2. 呼叫官方 MCP 的 `query_dataset`，沿用取消訊號與查詢預算。
3. 解析 `structuredContent.data` 或 Markdown 表格。
4. 拒絕工具錯誤、缺欄、截斷／達 500 列風險、錯誤股票與越界日期。
5. 回傳資料列，交給圖表／財務模組繼續驗證、計算與繪製。

**它不是 Agent，也不是替代 MCP Client；一般文字工具結果不保證全部經過它。**

圖表資料流為：受控工具 → MCP 查詢／解析 → 價格或財務資料整理 → ECharts SVG → Cloudinary → 程式保存圖片網址 → 無工具摘要 → 後端組合回覆。

## 7. 主要模組分工

| 模組 | 主要責任 |
| --- | --- |
| [Agent 主入口](../../src/ai/stock/agent.js) | 建立每請求依賴並進入工作流 |
| [工作流](../../src/ai/stock/workflow/workflow.js) | state、具名節點、順序與分支、最終 result |
| [任務計畫](../../src/ai/stock/workflow/taskPlan.js) | 結構化規劃與程式驗證 |
| [研究](../../src/ai/stock/research/research.js) | 文字工具研究、無工具圖表摘要 |
| [子研究](../../src/ai/stock/research/delegation.js) | 隔離委派、批次額度與摘要 |
| [執行依賴](../../src/ai/stock/workflow/runtime.js) | 模型、middleware、重試、預算與用量 |
| [觀測](../../src/ai/stock/workflow/observability.js) | stream、開始 callback、進度／錯誤快照 |
| [提示詞](../../src/ai/stock/research/prompt.js) | 共用研究規則與歷史對話組裝 |
| [圖表工具](../../src/ai/stock/tools/chart.js) | 單次受控繪圖與圖片結果保存 |
| [圖表 MCP 資料](../../src/ai/stock/charts/mcpData.js) | 查詢參數驗證、解析與股票／日期檢查 |

## 8. 安全、預算與觀測

- 每請求有自己的 state、模型／工具依賴與預算，不跨聊天室共用可變工作流資料。
- MCP Client 連線可共用，但不表示共用本輪計畫、messages 或預算。
- 規劃、主／子研究、圖表與摘要共用 120 秒中止訊號。
- 上限為模型嘗試 24 次、工具嘗試 30 次、MCP 查詢 64 次；委派整輪最多 4 項、同時最多 2 項。
- `recursionLimit=32` 是圖執行步數上限，不等於模型或工具呼叫次數。
- 模型與允許的 MCP 工具可透過 middleware 重試一次暫時錯誤；沒有重試整個圖表節點或整張工作流。
- 每輪最多嘗試一次繪圖；財務圖內部可能有多次 MCP 查詢，不是所有圖都只查一次。
- 圖片已完成但摘要沒有公開文字時可用程式說明；網路、401 或取消錯誤不會被此替代邏輯吞掉。
- `updates` 記已完成節點，`values` 取框架合併後完整 state；輕量開始 callback 補精確失敗位置，不自行合併 state。
- `onPlan`、`onSuccess`、`onError` 通知既有應用層；觀測故障不取代研究結果或原始錯誤。

## 9. 現在沒有做什麼？

- 沒有使用 `Send` 動態分派一張研究 tasks 清單。
- 沒有 checkpointer、工作流持久化或中斷後恢復；近期對話 Session 是另外的機制。
- 沒有讓模型自由生成 JavaScript、ECharts options 或圖片網址。
- 不是所有後端 AI 都共用這個股票 StateGraph；客服與 Chat RAG 是獨立路徑。

未來有明確需求時，才評估把文字研究分支升級成「正式 tasks 計畫＋Send workers＋整合」。目前維持方案 2，不預先加入複雜的動態分派架構。

## 10. 驗證與延伸閱讀

本次目錄分類後驗證：股票 121 項＋客服 7 項＋RAG 索引 7 項，共 **135 項選定離線測試通過**。相較前次 134 項，新增股票公開入口匯出相容性測試；另檢查 28 支 JavaScript 語法、相對匯入目標、文件連結、舊路徑殘留與差異格式。此次只搬移檔案、修正引用及補充閱讀導航，不改執行邏輯。外部模型、FinMind 與 Cloudinary 使用替身；不代表真實外部服務已驗證。

- [股票 Agent 詳細說明](LANGCHAIN_AGENT.md)
- [後端 AI 現況架構](CURRENT_BACKEND_AI_ARCHITECTURE.md)
- [股票系統架構規格](AI_ARCHITECTURE.md)
- [官方 Custom workflow](https://docs.langchain.com/oss/javascript/langchain/multi-agent/custom-workflow)
- [官方 addSequence API](https://reference.langchain.com/javascript/langchain-langgraph/index/StateGraph/addSequence)