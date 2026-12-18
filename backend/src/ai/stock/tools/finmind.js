import { loadMcpTools } from "@langchain/mcp-adapters";
import { getMCPClient } from "../../../../mcp/client.js";

let toolsPromise;

// 快取工具描述與現有 MCP 連線，不快取任何使用者的對話或查詢結果。
export const getFinMindLangChainTools = async () => {
  if (!toolsPromise) {
    toolsPromise = (async () => {
      /*
       * MCP 官方規格（2025-06-18，工具探索，不是股票查詢結果）：
       * https://modelcontextprotocol.io/specification/2025-06-18/server/tools#listing-tools
       *
       * 1. getMCPClient() 取得已連線的 MCP 客戶端；loadMcpTools() 使用它探索 tools/list。
       * 2. MCP 傳輸層使用 JSON-RPC 2.0，成功回應的簡化結構為：
       *    { jsonrpc: "2.0", id: 1, result: { tools: [
       *      { name: "工具名稱", description: "用途說明", inputSchema: {
      *        type: "object", properties: { ...各參數的型別與說明 }, required: ["必填參數"]
       *      } }
       *    ], nextCursor: "有下一頁時才提供的游標" } }
       *    以上是格式示意，不是 FinMind 的實際工具參數；工具也可提供 title、outputSchema、annotations。
       * 3. SDK 的 client.listTools() 取得已解析的 result，即 { tools, nextCursor? }。
       *    本專案使用 adapter 1.x 的 loadMcpTools()，再轉成 DynamicStructuredTool[]：
       *    每項包含 name、description、schema，以及透過 MCP 執行工具的能力。
       *    inputSchema 是「輸入規則」，由官方提供；模型填的是符合規則的參數值，不是 schema 本身。
       * 4. 這裡只載入工具，不會查行情。之後 Agent 選工具並填參數，才執行 tools/call：
      *    params: { name: "工具名稱", arguments: { ...本次查詢參數 } }。
       *    tools/call 的成功回應 result 包含 content（文字／圖片／音訊／資源等內容區塊），
       *    也可有 structuredContent（JSON 物件）與 isError（工具執行是否失敗）。
       *    JSON-RPC 協定錯誤則使用外層 error，不是 result.isError。
       *    MCP 支援多種內容不代表 FinMind 每個工具都會回傳圖片；查詢格式要看個別工具。
       */
      const tools = await loadMcpTools("finmind", await getMCPClient(), {
        prefixToolNameWithServerName: false,
        additionalToolNamePrefix: "",
      });
      // 明確允許查詢與下載工具；下載會寫入 MCP 伺服器的本機快取，不代表無副作用。
      const allowedNames = new Set([
        "query_dataset", "list_datasets", "get_stock_info", "query_trading_daily_report",
        "get_pricing", "query_endpoint", "download_storage_object",
        "download_financial_report", "get_data_quality",
      ]);
      const allowedTools = tools.filter((item) => allowedNames.has(item.name));
      if (allowedTools.length === 0) throw new Error("FinMind MCP 未提供允許的工具");
      return allowedTools;
    })().catch((error) => {
      toolsPromise = undefined;
      throw error;
    });
  }
  return toolsPromise;
};