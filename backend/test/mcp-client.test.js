import assert from "node:assert/strict";
import { mock, test } from "node:test";

let created = 0;
let attempts = 0;
let release;
const gate = new Promise((resolve) => { release = resolve; });
class OfflineClient {
  constructor() { created += 1; }
  async connect() {
    if (++attempts === 1) throw new Error("offline first connection failure");
    await gate;
  }
  async callTool() { return { content: [] }; }
}
mock.module("@modelcontextprotocol/sdk/client/index.js", { namedExports: { Client: OfflineClient } });
mock.module("@modelcontextprotocol/sdk/client/stdio.js", { namedExports: { StdioClientTransport: class {} } });
mock.module("../src/utils/logger.js", { defaultExport: { info() {}, error() {}, debug() {} } });
const { getMCPClient } = await import("../mcp/client.js");

test("原始 MCP 連線失敗可恢復，並行首次呼叫共用子程序與完成後快取", async () => {
  try {
    await assert.rejects(getMCPClient(), /first connection failure/);
    const first = getMCPClient();
    const second = getMCPClient();
    release();
    const clients = await Promise.all([first, second]);
    assert.equal(created, 2);
    assert.equal(attempts, 2);
    assert.equal(clients[0], clients[1]);
    assert.equal(await getMCPClient(), clients[0]);
  } finally { mock.restoreAll(); }
});