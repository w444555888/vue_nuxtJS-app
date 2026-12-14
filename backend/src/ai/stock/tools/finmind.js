import { loadMcpTools } from "@langchain/mcp-adapters";
import { getMCPClient } from "../../../../mcp/client.js";

let toolsPromise;

// 快取工具描述與現有 MCP 連線，不快取任何使用者的對話或查詢結果。
export const getFinMindLangChainTools = async () => {
  if (!toolsPromise) {
    toolsPromise = (async () => {
      const tools = await loadMcpTools("finmind", await getMCPClient(), {
        prefixToolNameWithServerName: false,
        additionalToolNamePrefix: "",
      });
      const readOnlyNames = new Set([
        "query_dataset", "list_datasets", "get_stock_info", "query_trading_daily_report",
      ]);
      const readOnlyTools = tools.filter((item) => readOnlyNames.has(item.name));
      if (readOnlyTools.length === 0) throw new Error("FinMind MCP 未提供可用的唯讀查詢工具");
      return readOnlyTools;
    })().catch((error) => {
      toolsPromise = undefined;
      throw error;
    });
  }
  return toolsPromise;
};