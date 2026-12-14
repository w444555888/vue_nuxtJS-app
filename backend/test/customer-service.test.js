import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";

// 使用真實共用核心與客服邏輯，只替換 SDK 和日誌，避免連外與寫入檔案。
const originalApiKey = process.env.GOOGLE_API_KEY;
process.env.GOOGLE_API_KEY = "customer-service-test-key";
const generateContent = mock.fn();
const logger = { info: mock.fn(), error: mock.fn() };
mock.module("@google/genai", {
  namedExports: {
    GoogleGenAI: class {
      constructor() {
        this.models = { generateContent };
      }
    },
  },
});
mock.module("../src/utils/logger.js", { defaultExport: logger });
const { parseGeminiError } = await import("../src/ai/core/gemini.js");
const { getAiChatResponse } = await import("../src/ai/customerService/index.js");

beforeEach(() => {
  generateContent.mock.resetCalls();
  generateContent.mock.mockImplementation(async () => ({ text: " 客服回答 " }));
  logger.info.mock.resetCalls();
  logger.error.mock.resetCalls();
});

after(() => {
  if (originalApiKey === undefined) delete process.env.GOOGLE_API_KEY;
  else process.env.GOOGLE_API_KEY = originalApiKey;
  mock.restoreAll();
});

test("共用解析支援官方狀態與 JSON，官方狀態優先且不擴大舊規則", () => {
  const error = Object.assign(new Error(JSON.stringify({
    error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "quota" },
  })), { status: "401" });
  assert.deepEqual(parseGeminiError(error), {
    httpStatus: 401, codeName: "resource_exhausted", message: "quota",
  });
  assert.equal(parseGeminiError(new Error("plain error")).httpStatus, null);
  assert.equal(parseGeminiError({ statusCode: 503 }).httpStatus, null);
  assert.equal(parseGeminiError({ status: "503junk" }).httpStatus, null);
});

test("客服正常回答仍經過共用核心，保留回傳格式與成功指標", async () => {
  const result = await getAiChatResponse("如何建立群組？");
  assert.equal(result.message, "客服回答");
  assert.equal(result.stockData, null);
  assert(result.timestamp instanceof Date);
  assert.equal(generateContent.mock.callCount(), 1);
  const request = generateContent.mock.calls[0].arguments[0];
  assert.match(request.contents, /用戶問題：如何建立群組？/);
  const metrics = JSON.parse(logger.info.mock.calls[0].arguments[0].slice("LLM_METRIC ".length));
  assert.equal(metrics.feature, "customer_service");
  assert.equal(metrics.attempts, 1);
});

test("輸入驗證仍在客服層，不呼叫 SDK", async () => {
  for (const message of ["", "   ", null, "字".repeat(1001)]) {
    await assert.rejects(getAiChatResponse(message), (error) => error.status === 400);
  }
  assert.equal(generateContent.mock.callCount(), 0);
});

test("客服接受 1000 字元，拒絕 1001 字元並回傳一致文案", async () => {
  const result = await getAiChatResponse("字".repeat(1000));
  assert.equal(result.message, "客服回答");
  assert.equal(generateContent.mock.callCount(), 1);
  await assert.rejects(getAiChatResponse("字".repeat(1001)), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.message, "訊息長度不能超過 1000 個字元");
    return true;
  });
  assert.equal(generateContent.mock.callCount(), 1);
});

test("JSON 錯誤統一解析後提供客服替代文案與狀態日誌", async () => {
  const random = mock.method(Math, "random", () => 0);
  try {
    for (const [code, status, expected] of [
      [401, "UNAUTHENTICATED", /模型金鑰需要更新/],
      [429, "RESOURCE_EXHAUSTED", /請求量已達上限/],
      [504, "DEADLINE_EXCEEDED", /處理時間過長/],
      [503, "UNAVAILABLE", /服務目前維護中/],
      [400, "INVALID_ARGUMENT", /配置需要更新/],
    ]) {
      generateContent.mock.resetCalls();
      logger.error.mock.resetCalls();
      const error = new Error(JSON.stringify({ error: { code, status, message: "details" } }));
      generateContent.mock.mockImplementation(async () => { throw error; });
      const result = await getAiChatResponse("如何登入？");
      assert.match(result.message, expected);
      assert.equal(result.stockData, null);
      assert(result.timestamp instanceof Date);
      assert.equal(generateContent.mock.callCount(), [429, 504, 503].includes(code) ? 2 : 1);
      const metrics = JSON.parse(logger.error.mock.calls[0].arguments[0].slice("LLM_METRIC ".length));
      assert.equal(metrics.httpStatus, code);
      const log = logger.error.mock.calls.find((call) => call.arguments[0] === "Gemini 客服 API 錯誤");
      assert.equal(log.arguments[1].status, code);
    }
  } finally {
    random.mock.restore();
  }
});

test("JSON 狀態名稱也參與客服文案判斷", async () => {
  const error = new Error(JSON.stringify({
    error: { status: "PERMISSION_DENIED", message: "details" },
  }));
  generateContent.mock.mockImplementation(async () => { throw error; });
  assert.match((await getAiChatResponse("如何登入？")).message, /模型金鑰需要更新/);
});

test("未分類錯誤仍保留原始錯誤交給 API 路由", async () => {
  const error = new Error("Unexpected failure");
  generateContent.mock.mockImplementation(async () => { throw error; });
  await assert.rejects(getAiChatResponse("如何登入？"), (actual) => actual === error);
  assert.equal(generateContent.mock.callCount(), 1);
});