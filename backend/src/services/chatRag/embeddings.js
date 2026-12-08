import { GoogleGenerativeAIEmbeddings } from "@langchain/google-genai";

export const GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";
export const CHAT_RAG_EMBEDDING_DIMENSIONS = 768;
export const MAX_EMBEDDING_TEXT_CHARS = 1800;
export const prepareMessageForEmbedding = (content) =>
  typeof content === "string" ? content.trim().slice(0, MAX_EMBEDDING_TEXT_CHARS) : "";

let embeddings;

export const getChatRagEmbeddings = () => {
  if (!embeddings) {
    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      throw new Error("缺少 GOOGLE_API_KEY，請在後端環境變數中設定 Google AI Studio API key");
    }

    const sharedOptions = {
      apiKey,
      model: GEMINI_EMBEDDING_MODEL,
      outputDimensionality: CHAT_RAG_EMBEDDING_DIMENSIONS,
      maxConcurrency: 1,
      maxRetries: 2,
    };
    const documentEmbeddings = new GoogleGenerativeAIEmbeddings({
      ...sharedOptions,
      taskType: "RETRIEVAL_DOCUMENT",
    });
    const queryEmbeddings = new GoogleGenerativeAIEmbeddings({
      ...sharedOptions,
      taskType: "RETRIEVAL_QUERY",
    });

    embeddings = {
      async embedDocuments(documents) {
        if (!Array.isArray(documents) || documents.some((text) => typeof text !== "string")) {
          throw new TypeError("Embedding documents 必須是字串陣列");
        }
        if (documents.length === 0) return [];

        const preparedDocuments = documents.map(prepareMessageForEmbedding);
        const vectors = await documentEmbeddings.embedDocuments(preparedDocuments);
        if (
          !Array.isArray(vectors) ||
          vectors.length !== documents.length ||
          vectors.some(
            (vector) =>
              !Array.isArray(vector) ||
              vector.length !== CHAT_RAG_EMBEDDING_DIMENSIONS ||
              vector.some((value) => !Number.isFinite(value))
          )
        ) {
          throw new Error("Gemini 回傳的文件向量格式不符預期");
        }
        return vectors;
      },

      async embedQuery(query) {
        if (typeof query !== "string" || !query.trim()) {
          throw new TypeError("搜尋問題不可為空");
        }

        const vector = await queryEmbeddings.embedQuery(query);
        if (
          !Array.isArray(vector) ||
          vector.length !== CHAT_RAG_EMBEDDING_DIMENSIONS ||
          vector.some((value) => !Number.isFinite(value))
        ) {
          throw new Error("Gemini 回傳的查詢向量格式不符預期");
        }
        return vector;
      },
    };
  }
  return embeddings;
};
