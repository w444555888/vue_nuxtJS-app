# 股票 AI：目錄與閱讀導航

股票模組採用「固定主 LangGraph 工作流＋LangChain 研究 Agent」。本次只依功能整理一層資料夾，不增加抽象層，不改模型、節點路由、工具權限、重試或回覆契約。

## 先看哪裡？

1. [agent.js](agent.js)：主入口，準備本輪預算與取消訊號，再啟動工作流。
2. [workflow/workflow.js](workflow/workflow.js)：流程表，定義 state、十個具名節點與分支。已附完整白話註解。
3. [workflow/taskPlan.js](workflow/taskPlan.js)：模型如何提出計畫，程式如何驗證與凍結計畫。
4. [research/research.js](research/research.js)：有工具的文字研究、無工具的圖表摘要。
5. 依閱讀需要，再看子研究、圖表、預算與觀測。

以上是導航順序，不是必須一次讀完；可一次只看一支檔案。

## 目錄責任

| 位置 | 白話用途 | 主要檔案 |
| --- | --- | --- |
| 根目錄 | 從哪裡進入、對外提供什麼 | [response.js](response.js)、[agent.js](agent.js)、[index.js](index.js) |
| workflow | 整輪怎麼跑、能做多少工作 | [主工作流](workflow/workflow.js)、[任務計畫](workflow/taskPlan.js)、[護欄](workflow/guardrails.js)、[執行依賴](workflow/runtime.js)、[觀測](workflow/observability.js) |
| research | 模型如何研究與整理答案 | [主研究／摘要](research/research.js)、[子研究委派](research/delegation.js)、[提示詞](research/prompt.js) |
| charts | MCP 資料如何變成可靠的圖表輸入與圖片 | [股價／成交量圖](charts/chart.js)、[財務圖](charts/financialChart.js)、[財務計算](charts/financialData.js)、[MCP 查詢／解析](charts/mcpData.js) |
| conversation | 何時觸發、如何延續追問 | [意圖](conversation/intent.js)、[觸發](conversation/trigger.js)、[Session](conversation/session.js) |
| tools | 哪些工具可以被執行 | [FinMind adapter](tools/finmind.js)、[受控圖表工具](tools/chart.js) |

## 三個容易混淆的邊界

- **workflow 是主控流程，不是另一種模型。** LangGraph 管順序與 state，LangChain 的 `createAgent()` 管內層模型／工具迴圈。
- **charts 是繪圖能力，tools 是工具入口。** 圖表工具接收已驗證參數後呼叫圖表模組；不讓模型提供數值陣列、任意程式或圖片網址。
- **conversation 是近期對話機制，不是工作流 checkpoint。** Session 管觸發與追問，工作流仍沒有持久化或中斷後恢復。

## 保持不變的公開入口

- 外部仍可透過 [index.js](index.js) 使用原本的股票模組匯出。
- [response.js](response.js) 仍是文字／圖片政策與回覆格式的統一入口。
- [agent.js](agent.js) 仍匯出 `runStockAgent`，並轉匯出 `createStockDelegationTool`，避免內部搬移改變原公開介面。
- MCP Client 仍由後端的 [MCP 連線模組](../../../mcp/client.js) 管理；聊天室資料庫與 Socket 副作用仍由 [應用層橋接](../../services/groupStockAi.js) 負責。

## 進一步閱讀

- [架構入門與流程圖](../../../docs/stock-ai/STOCK_AI_ARCHITECTURE_OVERVIEW.md)
- [Agent 詳細契約](../../../docs/stock-ai/LANGCHAIN_AGENT.md)
- [後端 AI 全貌](../../../docs/stock-ai/CURRENT_BACKEND_AI_ARCHITECTURE.md)

離線驗證使用 backend 的 `test:stock-agent` 腳本，另可加入客服與 RAG 索引測試。離線替身驗證不代表 Gemini、FinMind 或 Cloudinary 的真實外部服務已驗證。