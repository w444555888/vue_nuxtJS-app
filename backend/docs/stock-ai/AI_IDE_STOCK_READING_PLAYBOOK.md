# Stock AI 遞迴讀碼指引（給其他 AI IDE）

## 目的
這份文件用來指示 AI IDE 以「從目前檔案開始，遇到函數就追到定義檔，再追其相依」的方式，快速建立可驗證的閱讀路徑。

## 重要背景（本次重構後）
- Session 已整併到 memory 模組。
- 不再使用舊的 conversation/session.js。
- 會話快取（L1）與 store（L2）都由同一檔管理。

## 專案根目錄
- backend

## 核心入口與主線檔案
- [src/services/groupStockAi.js](../../src/services/groupStockAi.js)
- [src/ai/stock/response.js](../../src/ai/stock/response.js)
- [src/ai/stock/agent.js](../../src/ai/stock/agent.js)

## 工作流與規劃
- [src/ai/stock/workflow/workflow.js](../../src/ai/stock/workflow/workflow.js)
- [src/ai/stock/workflow/taskPlan.js](../../src/ai/stock/workflow/taskPlan.js)
- [src/ai/stock/workflow/runtime.js](../../src/ai/stock/workflow/runtime.js)
- [src/ai/stock/workflow/guardrails.js](../../src/ai/stock/workflow/guardrails.js)
- [src/ai/stock/workflow/observability.js](../../src/ai/stock/workflow/observability.js)

## 研究與委派
- [src/ai/stock/research/research.js](../../src/ai/stock/research/research.js)
- [src/ai/stock/research/delegation.js](../../src/ai/stock/research/delegation.js)
- [src/ai/stock/research/prompt.js](../../src/ai/stock/research/prompt.js)

## 圖表與資料
- [src/ai/stock/charts/chart.js](../../src/ai/stock/charts/chart.js)
- [src/ai/stock/charts/financialChart.js](../../src/ai/stock/charts/financialChart.js)
- [src/ai/stock/charts/financialData.js](../../src/ai/stock/charts/financialData.js)
- [src/ai/stock/charts/mcpData.js](../../src/ai/stock/charts/mcpData.js)

## 觸發與會話
- [src/ai/stock/conversation/intent.js](../../src/ai/stock/conversation/intent.js)
- [src/ai/stock/conversation/trigger.js](../../src/ai/stock/conversation/trigger.js)
- [src/ai/stock/memory/langgraphMemory.js](../../src/ai/stock/memory/langgraphMemory.js)

## 工具層與 MCP
- [src/ai/stock/tools/finmind.js](../../src/ai/stock/tools/finmind.js)
- [src/ai/stock/tools/chart.js](../../src/ai/stock/tools/chart.js)
- [mcp/client.js](../../mcp/client.js)
- [mcp/observability.js](../../mcp/observability.js)

## 對外匯出
- [src/ai/stock/index.js](../../src/ai/stock/index.js)

---

## 請 AI IDE 執行的閱讀演算法

### Step 1：從目前檔案開始
1. 先讀目前開啟檔案的完整內容。
2. 如果有使用者選取函數，先以該函數為起點。
3. 先輸出此函數的「輸入參數、輸出、主要副作用、早退條件」。

### Step 2：建立本檔呼叫清單
1. 列出本函數呼叫到的所有函數。
2. 對每個函數先判斷：
	- 本檔定義
	- 同資料夾檔案匯入
	- 跨模組匯入
	- 第三方套件

### Step 3：遞迴追 import 與定義
1. 若是本專案匯入函數，開啟其來源檔案。
2. 找到該函數定義後，輸出：
	- 函數責任（一句話）
	- 關鍵驗證與 guard
	- 失敗時行為
	- 回傳資料結構
3. 若該函數又呼叫本專案函數，繼續遞迴。

### Step 4：繪製最小可用呼叫圖
1. 以文字樹狀圖輸出呼叫關係。
2. 每個節點標註檔名與責任。
3. 對外部服務呼叫點加上標記（Prisma、MCP、Cloudinary、Socket）。

### Step 5：收斂與停止條件
符合以下任一條件即可停止遞迴：
1. 進入第三方套件內部實作。
2. 遇到純工具函數且無關流程決策。
3. 已覆蓋主流程：觸發、規劃、驗證、執行、落庫、推送、觀測。

---

## 必要規則（避免走舊路）
1. 不要追舊路徑 conversation/session.js。
2. 凡是 Session 相關狀態，統一從 [src/ai/stock/memory/langgraphMemory.js](../../src/ai/stock/memory/langgraphMemory.js) 解讀。
3. 服務層入口以 [src/services/groupStockAi.js](../../src/services/groupStockAi.js) 為主。
4. 公開 API 以 [src/ai/stock/index.js](../../src/ai/stock/index.js) 為準。

---

## 建議先讀的 8 檔（最短理解路線）
1. [src/services/groupStockAi.js](../../src/services/groupStockAi.js)
2. [src/ai/stock/response.js](../../src/ai/stock/response.js)
3. [src/ai/stock/agent.js](../../src/ai/stock/agent.js)
4. [src/ai/stock/workflow/workflow.js](../../src/ai/stock/workflow/workflow.js)
5. [src/ai/stock/workflow/taskPlan.js](../../src/ai/stock/workflow/taskPlan.js)
6. [src/ai/stock/research/research.js](../../src/ai/stock/research/research.js)
7. [src/ai/stock/charts/chart.js](../../src/ai/stock/charts/chart.js)
8. [src/ai/stock/memory/langgraphMemory.js](../../src/ai/stock/memory/langgraphMemory.js)

---

## 可直接貼給 AI IDE 的任務敘述
你現在是此專案的程式閱讀助理。
請從我目前開啟的檔案與函數開始，逐步解析完整呼叫鏈。
規則如下：
1. 先解釋目前函數的輸入、輸出、分支、早退條件。
2. 列出此函數呼叫的本專案函數，逐一追到定義檔。
3. 每追到一個函數，都要說明它在流程中的責任、驗證、錯誤處理、回傳資料。
4. 只追本專案程式碼；第三方套件只說用途不深入內部。
5. 看到 Session 一律以 memory/langgraphMemory.js 為準，不使用舊 session 檔。
6. 每一輪輸出都附上「下一步要讀哪個函數/檔案」與理由。
7. 最後給我一份主流程呼叫圖與風險點清單。

---

## 輸出格式要求（給 AI IDE）
1. 本輪解析函數
- 檔案
- 函數
- 角色

2. 主要邏輯
- 觸發條件
- 分支條件
- 副作用（DB、Socket、MCP、上傳、log）

3. 呼叫鏈（本輪）
- 呼叫 A -> 定義位置 -> 作用
- 呼叫 B -> 定義位置 -> 作用

4. 下一步
- 下一個要追的函數
- 為何優先

5. 目前已確認的事實
- 3 到 8 條，避免猜測
