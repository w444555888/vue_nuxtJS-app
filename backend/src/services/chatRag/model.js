import { ChatGoogle } from "@langchain/google/node";
import { GEMINI_MODEL } from "../../ai/core/gemini.js";

let chatModel;

export const getChatRagModel = () => {
  const apiKey = process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error("缺少 GOOGLE_API_KEY，請在後端環境變數中設定 Google AI Studio API key");
  }

  if (!chatModel) {
    chatModel = new ChatGoogle({
      model: GEMINI_MODEL,
      apiKey,
      maxRetries: 2,
    });
  }

  return chatModel;
};

export const invokeChatRagModel = async (input) => {
  const response = await getChatRagModel().invoke(input);
  return response.text.trim();
};
