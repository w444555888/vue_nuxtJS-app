import assert from "node:assert/strict";
import { after, beforeEach, describe, mock, test } from "node:test";

// 替換 SDK，不使用真實 API Key，也不連外。
const originalApiKey = process.env.GOOGLE_API_KEY;
const generateContent = mock.fn();
let clientCount = 0;
let failInitialization = false;
mock.module("@google/genai", {
  namedExports: {
    GoogleGenAI: class {
      constructor({ apiKey }) {
        clientCount += 1;
        assert.equal(apiKey, "test-key");
        if (failInitialization) throw new Error("Initialization failed");
        this.models = { generateContent };
      }
    },
  },
});
const { extractGeminiText, getGeminiClient, isTransientGeminiOverload, generateAiText } =
  await import("../src/ai/core/gemini.js");

after(() => {
  if (originalApiKey === undefined) delete process.env.GOOGLE_API_KEY;
  else process.env.GOOGLE_API_KEY = originalApiKey;
  mock.restoreAll();
});

describe("Gemini core：離線回歸測試", { concurrency: false }, () => {
  beforeEach(() => {
    generateContent.mock.resetCalls();
    generateContent.mock.mockImplementation(async () => ({ text: " 回答 " }));
  });

  test("缺少 Key／初始化失敗可恢復；並行請求共用一個 Client", async () => {
    delete process.env.GOOGLE_API_KEY;
    await assert.rejects(getGeminiClient(), /GOOGLE_API_KEY/);
    assert.equal(clientCount, 0);
    process.env.GOOGLE_API_KEY = "test-key";
    failInitialization = true;
    await assert.rejects(getGeminiClient(), /Initialization failed/);
    failInitialization = false;
    const before = clientCount;
    const clients = await Promise.all(Array.from({ length: 10 }, () => getGeminiClient()));
    assert.equal(clientCount, before + 1);
    assert(clients.every((client) => client === clients[0]));
  });

  test("排除 Thought Part，不回退到可能含 thought 的 text 欄位", () => {
    assert.equal(extractGeminiText({
      text: "不應使用這個欄位",
      candidates: [{ content: { parts: [
        { thought: true, text: "thought summary" },
        { text: " 答案 " },
        { inlineData: {} },
      ] } }],
    }), "答案");
    assert.equal(extractGeminiText({
      text: "thought summary",
      candidates: [{ content: { parts: [{ thought: true, text: "thought summary" }] } }],
    }), "");
    assert.equal(extractGeminiText({ text: " 回答 " }), "回答");
    assert.equal(extractGeminiText(null), "");
  });

  test("解析 HTTP／JSON／response.data／狀態名稱，並同時檢查 message", () => {
    for (const error of [
      { status: 408 }, { statusCode: 502 }, { response: { status: 503 } },
      { response: { data: { error: { code: 429 } } } },
      { message: JSON.stringify({ error: { code: 504, status: "DEADLINE_EXCEEDED" } }) },
      { status: "UNAVAILABLE" },
      { code: "OTHER_ERROR", message: "high demand" },
    ]) assert.equal(isTransientGeminiOverload(error), true);
    assert.equal(isTransientGeminiOverload({ status: 401, message: "invalid key" }), false);
    assert.equal(isTransientGeminiOverload({ code: 14, message: "unknown" }), false);
  });

  test("第一次成功回報 attempts=1 與正確 token 數量", async () => {
    generateContent.mock.mockImplementation(async () => ({
      text: " 回答 ", usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 3, totalTokenCount: 3 },
    }));
    const onSuccess = mock.fn();
    assert.equal(await generateAiText("問題", {}, { onSuccess }), "回答");
    assert.equal(generateContent.mock.callCount(), 1);
    const metrics = onSuccess.mock.calls[0].arguments[0];
    assert.equal(metrics.attempts, 1);
    assert.equal(metrics.inputTokens, 0);
    assert.equal(metrics.outputTokens, 3);
  });

  test("暫時錯誤最多重試一次，成功回報 attempts=2", async () => {
    const random = mock.method(Math, "random", () => 0);
    try {
      let calls = 0;
      generateContent.mock.mockImplementation(async () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error("busy"), { status: 503 });
        return { text: "回答" };
      });
      const onSuccess = mock.fn();
      assert.equal(await generateAiText("問題", {}, { onSuccess }), "回答");
      assert.equal(generateContent.mock.callCount(), 2);
      assert.equal(onSuccess.mock.calls[0].arguments[0].attempts, 2);
    } finally { random.mock.restore(); }
  });

  test("持續暫時錯誤最多兩次，失敗回報解析後 HTTP 狀態", async () => {
    const random = mock.method(Math, "random", () => 0);
    try {
      const error = Object.assign(new Error("busy"), { response: { status: 502 } });
      generateContent.mock.mockImplementation(async () => { throw error; });
      const onError = mock.fn();
      await assert.rejects(generateAiText("問題", {}, { onError }), (actual) => actual === error);
      assert.equal(generateContent.mock.callCount(), 2);
      assert.equal(onError.mock.calls[0].arguments[0].attempts, 2);
      assert.equal(onError.mock.calls[0].arguments[0].httpStatus, 502);
    } finally { random.mock.restore(); }
  });

  test("同步／非同步成功監控錯誤不會觸發 API 重試", async () => {
    const log = mock.method(console, "error", () => {});
    try {
      for (const onSuccess of [
        () => { throw Object.assign(new Error("metrics failed"), { status: 503 }); },
        async () => { throw new Error("async metrics failed"); },
      ]) assert.equal(await generateAiText("問題", {}, { onSuccess }), "回答");
      assert.equal(generateContent.mock.callCount(), 2);
      assert.equal(log.mock.callCount(), 2);
    } finally { log.mock.restore(); }
  });

  test("錯誤監控失敗不覆蓋原始 API 錯誤", async () => {
    const log = mock.method(console, "error", () => {});
    try {
      const error = Object.assign(new Error("invalid key"), { status: 401 });
      generateContent.mock.mockImplementation(async () => { throw error; });
      await assert.rejects(generateAiText("問題", {}, {
        onError: async () => { throw new Error("metrics failed"); },
      }), (actual) => actual === error);
      assert.equal(generateContent.mock.callCount(), 1);
    } finally { log.mock.restore(); }
  });

  test("回應解析失敗不會重新呼叫 API", async () => {
    generateContent.mock.mockImplementation(async () => ({
      get text() { throw Object.assign(new Error("parse failed"), { status: 503 }); },
    }));
    await assert.rejects(generateAiText("問題"), /parse failed/);
    assert.equal(generateContent.mock.callCount(), 1);
  });
});