import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "../../prisma.js";
import logger from "../../utils/logger.js";
import { getChatRagEmbeddings } from "./embeddings.js";


// 待處理：此訊息有尚未接手的索引要求；每輪開始時移除，新要求到來時再加入。
const pendingIndexMessageIds = new Set();
// 處理中：此訊息已有處理者，避免同一 ID 重複開工；整個處理流程結束時移除。
const activeIndexMessageIds = new Set();

const hashContent = (content) => createHash("sha256").update(content, "utf8").digest("hex");

export const syncRoomMessageEmbedding = async (messageId) => {
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    select: { id: true, roomId: true, content: true },
  });

  // 索引資料清理，避免空白訊息留下過時向量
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


const processPendingMessageIndex = async (messageId) => {
  activeIndexMessageIds.add(messageId);
  try {
    while (pendingIndexMessageIds.has(messageId)) {
      pendingIndexMessageIds.delete(messageId);
      try {
        await syncRoomMessageEmbedding(messageId);
      } catch (error) {
        logger.warn("RAG 訊息索引失敗", { messageId, error: error.message });
      }
    }
  } finally {
    activeIndexMessageIds.delete(messageId);
  }
};

/**
 * 索引要求入口：先記錄待處理要求，該訊息尚無處理者時才啟動。
 * 不等待索引完成；同一程序內，不同訊息可並行，同一訊息同時只由一個處理者負責。
 * 同一訊息處理期間收到的新要求會合併，由原處理者在下一輪重新檢查最新內容。
 * 待處理標記僅存在記憶體，程序重啟後會消失。
 * 索引失敗不會在此自動重試，需再次觸發索引或另行回填。
 */
export const scheduleRoomMessageIndex = (messageId) => {
  if (process.env.CHAT_RAG_ENABLED !== "true") return;
  if (!Number.isInteger(messageId) || messageId <= 0) return;

  pendingIndexMessageIds.add(messageId);
  if (activeIndexMessageIds.has(messageId)) return;

  // 啟動非同步工作但不 await
  void processPendingMessageIndex(messageId);
};
