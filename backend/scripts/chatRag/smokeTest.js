import "dotenv/config";
import { invokeChatRagModel } from "../../src/ai/chatRag/model.js";

try {
  const answer = await invokeChatRagModel("請只回覆：Gemini LangChain 測試成功");
  if (!answer.includes("Gemini LangChain") || !answer.includes("成功")) {
    throw new Error("Gemini 有回應，但內容與預期不符");
  }
  console.log("Gemini LangChain API 測試成功。");
} catch (error) {
  console.error("Gemini LangChain API 測試失敗：", error.message);
  process.exitCode = 1;
}