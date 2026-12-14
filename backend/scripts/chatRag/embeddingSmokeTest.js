import "dotenv/config";
import { CHAT_RAG_EMBEDDING_DIMENSIONS, getChatRagEmbeddings } from "../../src/ai/chatRag/embeddings.js";

try {
  const vector = await getChatRagEmbeddings().embedQuery("測試群組聊天室語意搜尋");
  if (vector.length !== CHAT_RAG_EMBEDDING_DIMENSIONS || vector.some((value) => !Number.isFinite(value))) {
    throw new Error("Gemini embedding 向量格式不符預期");
  }
  console.log(`Gemini embedding 測試成功（${vector.length} 維）。`);
} catch (error) {
  console.error("Gemini embedding 測試失敗：", error.message);
  process.exitCode = 1;
}