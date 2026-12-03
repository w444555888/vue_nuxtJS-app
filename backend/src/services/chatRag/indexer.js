import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "../../prisma.js";
import logger from "../../utils/logger.js";
import { getChatRagEmbeddings } from "./embeddings.js";

const queuedMessageIds = new Set();
const processingMessageIds = new Set();

const hashContent = (content) => createHash("sha256").update(content, "utf8").digest("hex");

export const syncRoomMessageEmbedding = async (messageId) => {
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    select: { id: true, roomId: true, content: true },
  });

  if (!message || !message.content?.trim()) {
    await prisma.$executeRaw(Prisma.sql`
      DELETE FROM "ChatMessageEmbedding" WHERE "messageId" = ${messageId}
    `);
    return false;
  }

  const content = message.content.trim();
  const contentHash = hashContent(content);
  const existing = await prisma.$queryRaw(Prisma.sql`
    SELECT "contentHash", "roomId"
    FROM "ChatMessageEmbedding"
    WHERE "messageId" = ${messageId}
    LIMIT 1
  `);
  if (existing[0]?.contentHash === contentHash && existing[0]?.roomId === message.roomId) {
    return false;
  }

  const [vector] = await getChatRagEmbeddings().embedDocuments([content]);
  const latestMessage = await prisma.message.findUnique({
    where: { id: messageId },
    select: { roomId: true, content: true },
  });

  if (!latestMessage || latestMessage.roomId !== message.roomId || latestMessage.content.trim() !== content) {
    scheduleRoomMessageIndex(messageId);
    return false;
  }

  const vectorLiteral = `[${vector.join(",")}]`;
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO "ChatMessageEmbedding" ("messageId", "roomId", "contentHash", "embedding", "embeddedAt")
    VALUES (${messageId}, ${message.roomId}, ${contentHash}, ${vectorLiteral}::vector, CURRENT_TIMESTAMP)
    ON CONFLICT ("messageId") DO UPDATE SET
      "roomId" = EXCLUDED."roomId",
      "contentHash" = EXCLUDED."contentHash",
      "embedding" = EXCLUDED."embedding",
      "embeddedAt" = CURRENT_TIMESTAMP
  `);

  return true;
};

const processMessageIndex = async (messageId) => {
  if (processingMessageIds.has(messageId)) {
    queuedMessageIds.add(messageId);
    return;
  }

  processingMessageIds.add(messageId);
  try {
    do {
      queuedMessageIds.delete(messageId);
      try {
        await syncRoomMessageEmbedding(messageId);
      } catch (error) {
        logger.warn("RAG 訊息索引失敗", { messageId, error: error.message });
      }
    } while (queuedMessageIds.has(messageId));
  } finally {
    processingMessageIds.delete(messageId);
    if (queuedMessageIds.has(messageId)) {
      void processMessageIndex(messageId);
    }
  }
};

/** 排入記憶體工作佇列，不阻塞聊天室訊息 API；失敗可由回填工作補索引。 */
export const scheduleRoomMessageIndex = (messageId) => {
  if (process.env.CHAT_RAG_ENABLED !== "true") return;
  if (!Number.isInteger(messageId) || messageId <= 0) return;
  queuedMessageIds.add(messageId);
  if (!processingMessageIds.has(messageId)) {
    void processMessageIndex(messageId);
  }
};
