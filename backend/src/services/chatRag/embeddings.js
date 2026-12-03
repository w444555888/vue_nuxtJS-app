import { Embeddings } from "@langchain/core/embeddings";
import { getGeminiClient } from "../../ai/core/gemini.js";

export const GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";
export const CHAT_RAG_EMBEDDING_DIMENSIONS = 768;
export const MAX_EMBEDDING_TEXT_CHARS = 1800;
const MAX_DOCUMENTS_PER_REQUEST = 100;

export const prepareMessageForEmbedding = (content) =>
  typeof content === "string" ? content.trim().slice(0, MAX_EMBEDDING_TEXT_CHARS) : "";

class GeminiChatEmbeddings extends Embeddings {
  constructor() {
    super({ maxConcurrency: 1, maxRetries: 2 });
  }

  async embedDocuments(documents) {
    if (!Array.isArray(documents) || documents.some((text) => typeof text !== "string")) {
      throw new TypeError("Embedding documents 必須是字串陣列");
    }

    const vectors = [];
    for (let offset = 0; offset < documents.length; offset += MAX_DOCUMENTS_PER_REQUEST) {
      const batch = documents.slice(offset, offset + MAX_DOCUMENTS_PER_REQUEST);
      if (batch.length === 0) continue;

      const response = await (await getGeminiClient()).models.embedContent({
        model: GEMINI_EMBEDDING_MODEL,
        contents: batch,
        config: {
          taskType: "RETRIEVAL_DOCUMENT",
          outputDimensionality: CHAT_RAG_EMBEDDING_DIMENSIONS,
        },
      });

      const batchVectors = response.embeddings?.map((embedding) => embedding.values);
      if (
        !batchVectors ||
        batchVectors.length !== batch.length ||
        batchVectors.some((vector) =>
          !Array.isArray(vector) ||
          vector.length !== CHAT_RAG_EMBEDDING_DIMENSIONS ||
          vector.some((value) => !Number.isFinite(value))
        )
      ) {
        throw new Error("Gemini 回傳的文件向量格式不符預期");
      }
      vectors.push(...batchVectors);
    }

    return vectors;
  }

  async embedQuery(query) {
    if (typeof query !== "string" || !query.trim()) {
      throw new TypeError("搜尋問題不可為空");
    }

    const response = await (await getGeminiClient()).models.embedContent({
      model: GEMINI_EMBEDDING_MODEL,
      contents: query,
      config: {
        taskType: "RETRIEVAL_QUERY",
        outputDimensionality: CHAT_RAG_EMBEDDING_DIMENSIONS,
      },
    });

    const vector = response.embeddings?.[0]?.values;
    if (
      !Array.isArray(vector) ||
      vector.length !== CHAT_RAG_EMBEDDING_DIMENSIONS ||
      vector.some((value) => !Number.isFinite(value))
    ) {
      throw new Error("Gemini 回傳的查詢向量格式不符預期");
    }
    return vector;
  }
}

let embeddings;

export const getChatRagEmbeddings = () => {
  if (!embeddings) {
    embeddings = new GeminiChatEmbeddings();
  }
  return embeddings;
};
