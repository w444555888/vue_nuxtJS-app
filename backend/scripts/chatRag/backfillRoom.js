import "dotenv/config";
import { Prisma } from "@prisma/client";
import prisma from "../../src/prisma.js";
import { syncRoomMessageEmbedding } from "../../src/services/chatRag/indexer.js";

const readFlag = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
};

const roomId = Number(readFlag("--room-id"));
const limit = Number(readFlag("--limit") || 25);
const apply = process.argv.includes("--apply");

if (!Number.isInteger(roomId) || roomId <= 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
  console.error("用法：node scripts/chatRag/backfillRoom.js --room-id <ID> [--limit 1-100] [--apply]");
  process.exitCode = 1;
} else {
  try {
    const messages = await prisma.$queryRaw(Prisma.sql`
      SELECT m."id"
      FROM "Message" AS m
      LEFT JOIN "ChatMessageEmbedding" AS e ON e."messageId" = m."id"
      WHERE m."roomId" = ${roomId}
        AND m."content" <> ''
        AND e."messageId" IS NULL
      ORDER BY m."id" ASC
      LIMIT ${limit}
    `);

    if (!apply) {
      console.log(`預覽完成：聊天室 ${roomId} 有 ${messages.length} 則待索引訊息（最多檢查 ${limit} 則）。未傳送任何訊息至 Gemini。`);
    } else {
      let indexed = 0;
      for (const [index, message] of messages.entries()) {
        if (await syncRoomMessageEmbedding(message.id)) indexed += 1;
        if (index < messages.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      console.log(`回填完成：聊天室 ${roomId} 本次新增 ${indexed} 則向量索引。`);
    }
  } catch (error) {
    console.error("回填失敗：", error.message);
    if (error.message.includes("ChatMessageEmbedding")) {
      console.error("請先在目標資料庫套用 chat RAG migration。");
    }
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}