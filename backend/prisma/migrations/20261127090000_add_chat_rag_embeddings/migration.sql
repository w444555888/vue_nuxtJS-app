CREATE EXTENSION IF NOT EXISTS "vector";

CREATE TABLE "ChatMessageEmbedding" (
    "messageId" INTEGER NOT NULL,
    "roomId" INTEGER NOT NULL,
    "contentHash" VARCHAR(64) NOT NULL,
    "embedding" vector(768) NOT NULL,
    "embeddedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatMessageEmbedding_pkey" PRIMARY KEY ("messageId"),
    CONSTRAINT "ChatMessageEmbedding_messageId_fkey"
        FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ChatMessageEmbedding_roomId_fkey"
        FOREIGN KEY ("roomId") REFERENCES "ChatRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ChatMessageEmbedding_roomId_idx" ON "ChatMessageEmbedding"("roomId");
