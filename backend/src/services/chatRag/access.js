import prisma from "../../prisma.js";

const createError = (message, status = 400) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

/** 確認使用者目前仍是指定群組聊天室的成員。 */
export const assertRoomMembership = async (userId, roomId) => {
  if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(roomId) || roomId <= 0) {
    throw createError("使用者或聊天室 ID 無效", 400);
  }

  const membership = await prisma.chatRoomMember.findUnique({
    where: {
      userId_roomId: {
        userId,
        roomId,
      },
    },
    select: { id: true },
  });

  if (!membership) {
    throw createError("你不是此聊天室的成員", 403);
  }

  return membership;
};
