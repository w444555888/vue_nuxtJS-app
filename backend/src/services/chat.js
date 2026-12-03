import prisma from "../prisma.js";
import logger from "../utils/logger.js";
import { assertRoomMembership } from "./chatRag/access.js";
import { scheduleRoomMessageIndex } from "./chatRag/indexer.js";

const createError = (message, status = 400) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

const parseReplyMessageId = (replyToMessageId) => {
  if (replyToMessageId === undefined || replyToMessageId === null || replyToMessageId === "") {
    return null;
  }

  const parsed = Number(replyToMessageId);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw createError("回覆目標無效parseReplyMessageId", 400);
  }

  return parsed;
};

export const getUserRooms = async (userId) => {
  const rooms = await prisma.chatRoom.findMany({
    where: {
      members: {
        some: {
          userId,
        },
      },
    },
    include: {
      creator: {
        select: { id: true, username: true, avatar: true },
      },
      _count: {
        select: { messages: true, members: true },
      },
      members: {
        select: {
          user: {
            select: { id: true, username: true, avatar: true },
          },
        },
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  return rooms.map((room) => ({
    id: room.id,
    name: room.name,
    description: room.description,
    creatorId: room.creatorId,
    creator: room.creator,
    memberCount: room._count.members,
    messageCount: room._count.messages,
    members: room.members.map((member) => member.user),
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  }));
};

export const createRoom = async (userId, name, description) => {
  return prisma.chatRoom.create({
    data: {
      name,
      description,
      creatorId: userId,
      members: {
        create: {
          userId,
        },
      },
    },
    include: {
      creator: {
        select: { id: true, username: true, avatar: true },
      },
      members: {
        select: {
          user: {
            select: { id: true, username: true, avatar: true },
          },
        },
      },
    },
  });
};

export const deleteRoom = async (userId, roomId) => {
  const room = await prisma.chatRoom.findUnique({
    where: { id: roomId },
    include: {
      members: {
        select: { userId: true },
      },
    },
  });

  if (!room) {
    throw createError("聊天室不存在", 404);
  }

  if (room.creatorId !== userId) {
    throw createError("只有房主才能刪除群組", 403);
  }

  const deletedRoom = await prisma.chatRoom.delete({
    where: { id: roomId },
  });

  return {
    ...deletedRoom,
    memberUserIds: room.members.map((member) => member.userId),
  };
};

export const updateRoom = async (userId, roomId, name, description) => {
  const room = await prisma.chatRoom.findUnique({
    where: { id: roomId },
  });

  if (!room) {
    throw createError("聊天室不存在", 404);
  }

  if (room.creatorId !== userId) {
    throw createError("只有房主才能編輯群組", 403);
  }

  return prisma.chatRoom.update({
    where: { id: roomId },
    data: {
      ...(name && { name }),
      ...(description !== undefined && { description }),
    },
    include: {
      creator: {
        select: { id: true, username: true, avatar: true },
      },
      members: {
        select: {
          user: {
            select: { id: true, username: true, avatar: true },
          },
        },
      },
    },
  });
};

export const inviteFriendsToRoom = async (inviterId, roomId, friendIds) => {
  // 先確認聊天室存在，且邀請者是房間成員。
  const [room, inviterMembership] = await Promise.all([
    prisma.chatRoom.findUnique({
      where: { id: roomId },
    }),
    prisma.chatRoomMember.findUnique({
      where: {
        userId_roomId: {
          userId: inviterId,
          roomId,
        },
      },
    }),
  ]);

  if (!room) {
    throw createError("聊天室不存在", 404);
  }

  if (!inviterMembership) {
    throw createError("你不是此聊天室的成員，無法邀請好友", 403);
  }

  // 標準化邀請名單：轉整數、去重、過濾無效值與自己。
  const normalizedFriendIds = [...new Set(friendIds
    .map((id) => parseInt(id, 10))
    .filter((id) => Number.isInteger(id) && id > 0 && id !== inviterId))];

  if (normalizedFriendIds.length === 0) {
    throw createError("沒有可邀請的有效好友 ID", 400);
  }
  
  // 平行查三件事：使用者存在、好友關係成立、是否已在房間。
  const [friends, friendRelations, existingMembers] = await Promise.all([
    prisma.user.findMany({
      where: {
        id: { in: normalizedFriendIds },
      },
      select: { id: true },
    }),
    prisma.friend.findMany({
      where: {
        OR: [
          { userId1: inviterId, userId2: { in: normalizedFriendIds } },
          { userId2: inviterId, userId1: { in: normalizedFriendIds } },
        ],
      },
      select: {
        userId1: true,
        userId2: true,
      },
    }),
    prisma.chatRoomMember.findMany({
      where: {
        roomId,
        userId: { in: normalizedFriendIds },
      },
      select: { userId: true },
    }),
  ]);

  if (friends.length !== normalizedFriendIds.length) {
    throw createError("部分好友不存在", 404);
  }

  // 從好友關係中取出「真的和 inviter 是好友」的對方 ID。
  const validFriendIdSet = new Set(
    friendRelations.map((relation) =>
      relation.userId1 === inviterId ? relation.userId2 : relation.userId1
    )
  );

  const nonFriendIds = normalizedFriendIds.filter((id) => !validFriendIdSet.has(id));
  if (nonFriendIds.length > 0) {
    throw createError("部分使用者不是你的好友，無法邀請", 403);
  }

  // 排除已在群組中的人，只保留可邀請名單。
  const existingMemberIdSet = new Set(existingMembers.map((member) => member.userId));
  const invitableFriendIds = normalizedFriendIds.filter((id) => !existingMemberIdSet.has(id));

  if (invitableFriendIds.length === 0) {
    throw createError("選擇的好友都已經在群組中", 400);
  }

  // 對每位可邀請者做 upsert：已存在就重設 pending，不存在就建立。
  return prisma.$transaction(
    invitableFriendIds.map((inviteeId) =>
      prisma.chatRoomInvite.upsert({
        where: {
          roomId_inviteeId: {
            roomId,
            inviteeId,
          },
        },
        update: {
          inviterId,
          status: "pending",
          respondedAt: null,
        },
        create: {
          roomId,
          inviterId,
          inviteeId,
          status: "pending",
        },
        include: {
          inviter: {
            select: { id: true, username: true, avatar: true },
          },
          invitee: {
            select: { id: true, username: true, avatar: true },
          },
          room: {
            select: { id: true, name: true, description: true },
          },
        },
      })
    )
  );
};

export const getPendingRoomInvites = async (userId) => {
  return prisma.chatRoomInvite.findMany({
    where: {
      inviteeId: userId,
      status: "pending",
    },
    include: {
      room: {
        select: {
          id: true,
          name: true,
          description: true,
          creatorId: true,
          creator: {
            select: { id: true, username: true, avatar: true },
          },
        },
      },
      inviter: {
        select: { id: true, username: true, avatar: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });
};

export const acceptRoomInvite = async (userId, inviteId) => {
  return prisma.$transaction(async (tx) => {
    const invite = await tx.chatRoomInvite.findUnique({
      where: { id: inviteId },
      include: {
        room: {
          select: {
            id: true,
            name: true,
            description: true,
            creatorId: true,
            creator: {
              select: { id: true, username: true, avatar: true },
            },
          },
        },
        inviter: {
          select: { id: true, username: true, avatar: true },
        },
      },
    });

    if (!invite) {
      throw createError("邀請不存在", 404);
    }

    if (invite.inviteeId !== userId) {
      throw createError("無權限處理此邀請", 403);
    }

    if (invite.status !== "pending") {
      throw createError("此邀請已被處理", 400);
    }

    await tx.chatRoomMember.upsert({
      where: {
        userId_roomId: {
          userId,
          roomId: invite.roomId,
        },
      },
      update: {},
      create: {
        userId,
        roomId: invite.roomId,
      },
    });

    const updatedInvite = await tx.chatRoomInvite.update({
      where: { id: inviteId },
      data: {
        status: "accepted",
        respondedAt: new Date(),
      },
      include: {
        room: {
          select: {
            id: true,
            name: true,
            description: true,
            creatorId: true,
            creator: {
              select: { id: true, username: true, avatar: true },
            },
          },
        },
        inviter: {
          select: { id: true, username: true, avatar: true },
        },
      },
    });

    return updatedInvite;
  });
};

export const rejectRoomInvite = async (userId, inviteId) => {
  const invite = await prisma.chatRoomInvite.findUnique({
    where: { id: inviteId },
    include: {
      room: {
        select: { id: true, name: true },
      },
      inviter: {
        select: { id: true, username: true, avatar: true },
      },
    },
  });

  if (!invite) {
    throw createError("邀請不存在", 404);
  }

  if (invite.inviteeId !== userId) {
    throw createError("無權限處理此邀請", 403);
  }

  if (invite.status !== "pending") {
    throw createError("此邀請已被處理", 400);
  }

  return prisma.chatRoomInvite.update({
    where: { id: inviteId },
    data: {
      status: "rejected",
      respondedAt: new Date(),
    },
    include: {
      room: {
        select: { id: true, name: true },
      },
      inviter: {
        select: { id: true, username: true, avatar: true },
      },
    },
  });
};

export const sendRoomMessage = async (userId, roomId, content, imageUrl, replyToMessageId) => {
  if ((!content || !content.trim()) && !imageUrl) {
    throw createError("消息內容和圖片不能同時為空", 400);
  }

  const parsedReplyToMessageId = parseReplyMessageId(replyToMessageId);

  const member = await prisma.chatRoomMember.findUnique({
    where: {
      userId_roomId: {
        userId,
        roomId,
      },
    },
  });

  if (!member) {
    throw createError("你不是此聊天室的成員", 403);
  }

  if (parsedReplyToMessageId) {
    const repliedMessage = await prisma.message.findUnique({
      where: { id: parsedReplyToMessageId },
      select: { id: true, roomId: true },
    });

    if (!repliedMessage || repliedMessage.roomId !== roomId) {
      throw createError("被回覆消息不存在或不在此聊天室", 400);
    }
  }

  const message = await prisma.message.create({
    data: {
      content: content ? content.trim() : "",
      imageUrl: imageUrl || null,
      userId,
      roomId,
      replyToMessageId: parsedReplyToMessageId,
    },
    include: {
      user: {
        select: { id: true, username: true, avatar: true },
      },
      replyToMessage: {
        select: {
          id: true,
          content: true,
          imageUrl: true,
          user: {
            select: { id: true, username: true },
          },
        },
      },
    },
  });
  scheduleRoomMessageIndex(message.id);
  return message;
};

export const getRoomMessages = async (userId, roomId) => {
  await assertRoomMembership(userId, roomId);

  return prisma.message.findMany({
    where: { roomId },
    include: {
      user: {
        select: { id: true, username: true, avatar: true },
      },
      replyToMessage: {
        select: {
          id: true,
          content: true,
          imageUrl: true,
          user: {
            select: { id: true, username: true },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
};

export const getRoomMessageContext = async (userId, roomId, messageId, contextSize = 25) => {
  await assertRoomMembership(userId, roomId);

  if (!Number.isInteger(messageId) || messageId <= 0) {
    throw createError("消息不存在", 404);
  }

  const include = {
    user: {
      select: { id: true, username: true, avatar: true },
    },
    replyToMessage: {
      select: {
        id: true,
        content: true,
        imageUrl: true,
        user: {
          select: { id: true, username: true },
        },
      },
    },
  };

  const target = await prisma.message.findFirst({
    where: { id: messageId, roomId },
    include,
  });

  if (!target) {
    throw createError("消息不存在", 404);
  }

  const [olderMessages, newerMessages] = await Promise.all([
    prisma.message.findMany({
      where: {
        roomId,
        OR: [
          { createdAt: { lt: target.createdAt } },
          { createdAt: target.createdAt, id: { lt: target.id } },
        ],
      },
      include,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: contextSize,
    }),
    prisma.message.findMany({
      where: {
        roomId,
        OR: [
          { createdAt: { gt: target.createdAt } },
          { createdAt: target.createdAt, id: { gt: target.id } },
        ],
      },
      include,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: contextSize,
    }),
  ]);

  return [...olderMessages.reverse(), target, ...newerMessages];
};

export const updateRoomMessage = async (userId, roomId, messageId, content) => {
  if (!content || !content.trim()) {
    throw createError("消息內容不能為空", 400);
  }

  const message = await prisma.message.findUnique({
    where: { id: messageId },
  });

  if (!message) {
    throw createError("消息不存在", 404);
  }

  if (message.userId !== userId) {
    throw createError("只能編輯自己的消息", 403);
  }

  if (message.roomId !== roomId) {
    throw createError("消息不在此聊天室", 400);
  }

  const updatedMessage = await prisma.message.update({
    where: { id: messageId },
    data: {
      content: content.trim(),
    },
    include: {
      user: {
        select: { id: true, username: true, avatar: true },
      },
    },
  });
  scheduleRoomMessageIndex(updatedMessage.id);
  return updatedMessage;
};

export const deleteRoomMessage = async (userId, roomId, messageId) => {
  const message = await prisma.message.findUnique({
    where: { id: messageId },
  });

  if (!message) {
    throw createError("消息不存在", 404);
  }

  if (message.userId !== userId) {
    throw createError("只能刪除自己的消息", 403);
  }

  if (message.roomId !== roomId) {
    throw createError("消息不在此聊天室", 400);
  }

  const deletedMessage = await prisma.message.delete({
    where: { id: messageId },
  });
  scheduleRoomMessageIndex(deletedMessage.id);
  return deletedMessage;
};

export const getPrivateConversations = async (userId) => {
  // 獲取所有對話（按最新消息排序，只取最近一條消息作代表）
  const conversations = await prisma.privateMessage.findMany({
    where: {
      OR: [{ senderId: userId }, { receiverId: userId }],
    },
    select: {
      id: true,
      content: true,
      createdAt: true,
      isRead: true,
      senderId: true,
      receiverId: true,
      sender: {
        select: { id: true, username: true, avatar: true, email: true },
      },
      receiver: {
        select: { id: true, username: true, avatar: true, email: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const conversationMap = new Map();

  conversations.forEach((msg) => {
    const friendId = msg.senderId === userId ? msg.receiverId : msg.senderId;
    const friend = msg.senderId === userId ? msg.receiver : msg.sender;
    const key = `conv_${Math.min(userId, friendId)}_${Math.max(userId, friendId)}`;

    if (!conversationMap.has(key)) {
      conversationMap.set(key, {
        friendId,
        friend,
        lastMessage: msg.content,
        lastMessageTime: msg.createdAt,
        unreadCount: msg.senderId !== userId && !msg.isRead ? 1 : 0,
      });
      return; // 只取該對話的最新消息
    }

    // 計算未讀消息數 (只在首次迭代時計算，因為已排序)
    const conv = conversationMap.get(key);
    if (msg.senderId !== userId && !msg.isRead) {
      conv.unreadCount += 1;
    }
  });

  return Array.from(conversationMap.values());
};

export const getPrivateMessages = async (userId, friendId) => {
  const friend = await prisma.user.findUnique({
    where: { id: friendId },
    select: { id: true, username: true, avatar: true, email: true },
  });

  if (!friend) {
    throw createError("好友不存在", 404);
  }

  const messages = await prisma.privateMessage.findMany({
    where: {
      OR: [
        { senderId: userId, receiverId: friendId },
        { senderId: friendId, receiverId: userId },
      ],
    },
    include: {
      sender: {
        select: { id: true, username: true, avatar: true },
      },
      receiver: {
        select: { id: true, username: true, avatar: true },
      },
      replyToMessage: {
        select: {
          id: true,
          content: true,
          imageUrl: true,
          sender: {
            select: { id: true, username: true },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });

  await prisma.privateMessage.updateMany({
    where: {
      senderId: friendId,
      receiverId: userId,
      isRead: false,
    },
    data: { isRead: true },
  });

  return { friend, messages };
};

export const sendPrivateMessage = async (userId, friendId, content, imageUrl, replyToMessageId) => {
  if ((!content || !content.trim()) && !imageUrl) {
    throw createError("消息內容和圖片不能同時為空", 400);
  }

  const parsedReplyToMessageId = parseReplyMessageId(replyToMessageId);

  const isFriend = await prisma.friend.findFirst({
    where: {
      OR: [
        { userId1: userId, userId2: friendId },
        { userId1: friendId, userId2: userId },
      ],
    },
  });

  if (!isFriend) {
    throw createError("該用戶不是你的好友", 403);
  }

  if (parsedReplyToMessageId) {
    const repliedMessage = await prisma.privateMessage.findUnique({
      where: { id: parsedReplyToMessageId },
      select: { id: true, senderId: true, receiverId: true },
    });

    if (!repliedMessage) {
      throw createError("被回覆消息不存在", 400);
    }

    const isSameConversation =
      (repliedMessage.senderId === userId && repliedMessage.receiverId === friendId) ||
      (repliedMessage.senderId === friendId && repliedMessage.receiverId === userId);

    if (!isSameConversation) {
      throw createError("被回覆消息不屬於此對話", 400);
    }
  }

  return prisma.privateMessage.create({
    data: {
      content: content ? content.trim() : "",
      imageUrl: imageUrl || null,
      senderId: userId,
      receiverId: friendId,
      isRead: false,
      replyToMessageId: parsedReplyToMessageId,
    },
    include: {
      sender: {
        select: { id: true, username: true, avatar: true },
      },
      receiver: {
        select: { id: true, username: true, avatar: true },
      },
      replyToMessage: {
        select: {
          id: true,
          content: true,
          imageUrl: true,
          sender: {
            select: { id: true, username: true },
          },
        },
      },
    },
  });
};

export const updatePrivateMessage = async (userId, friendId, messageId, content) => {
  if (!content || !content.trim()) {
    throw createError("消息內容不能為空", 400);
  }

  const message = await prisma.privateMessage.findUnique({
    where: { id: messageId },
  });

  if (!message) {
    throw createError("消息不存在", 404);
  }

  const friendIdNum = Number(friendId);
  const isSameConversation =
    (message.senderId === userId && message.receiverId === friendIdNum) ||
    (message.senderId === friendIdNum && message.receiverId === userId);

  if (!isSameConversation) {
    throw createError("消息不屬於此對話", 400);
  }

  if (message.senderId !== userId) {
    throw createError("只能編輯自己發送的消息", 403);
  }

  return prisma.privateMessage.update({
    where: { id: messageId },
    data: {
      content: content.trim(),
    },
    include: {
      sender: {
        select: { id: true, username: true, avatar: true },
      },
      receiver: {
        select: { id: true, username: true, avatar: true },
      },
    },
  });
};

export const deletePrivateMessage = async (userId, friendId, messageId) => {
  const message = await prisma.privateMessage.findUnique({
    where: { id: messageId },
  });

  if (!message) {
    throw createError("消息不存在", 404);
  }

  const friendIdNum = Number(friendId);
  const isSameConversation =
    (message.senderId === userId && message.receiverId === friendIdNum) ||
    (message.senderId === friendIdNum && message.receiverId === userId);

  if (!isSameConversation) {
    throw createError("消息不屬於此對話", 400);
  }

  if (message.senderId !== userId) {
    throw createError("只能刪除自己發送的消息", 403);
  }

  return prisma.privateMessage.delete({
    where: { id: messageId },
  });
};

export const markPrivateMessagesRead = async (userId, friendId) => {
  return prisma.privateMessage.updateMany({
    where: {
      senderId: friendId,
      receiverId: userId,
      isRead: false,
    },
    data: { isRead: true },
  });
};

// ==================== 媒體上傳功能 ====================

const MEDIA_UPLOAD_LIMITS = {
  directUploadMaxBytes: 6 * 1024 * 1024, // 6MB
  chunkUploadMaxBytes: 4 * 1024 * 1024, // 4MB
  mergedUploadMaxBytes: 50 * 1024 * 1024, // 50MB
};

/**
 * 統一的媒體上傳處理函數
 * 支持三種模式：分片上傳、合併分片、直接上傳小文件
 */
export const handleMediaUpload = async (
  userId,
  uploadData,
  fileBuffer
) => {
  const { uploadId, chunkIndex, totalChunks, fileName } = uploadData;
  const { saveChunk, mergeChunks, cleanupChunks } = await import("../utils/chunkUpload.js");
  const { uploadImageBuffer } = await import("../utils/cloudinary.js");

  try {
    // === 模式 1: 分片上傳 =====
    if (uploadId && chunkIndex !== undefined) {
      if (!fileBuffer) {
        throw createError("未選擇分片文件", 400);
      }

      if (fileBuffer.length > MEDIA_UPLOAD_LIMITS.chunkUploadMaxBytes) {
        throw createError("單個分片不可超過 4MB", 413);
      }

      saveChunk(uploadId, parseInt(chunkIndex, 10), fileBuffer);

      return {
        success: true,
        data: {
          uploadId,
          chunkIndex: parseInt(chunkIndex, 10),
        },
        message: "分片上傳成功",
      };
    }

    // ==== 模式 2: 合併分片並上傳 =====
    if (uploadId && totalChunks && chunkIndex === undefined && !fileBuffer) {
      const mergedBuffer = mergeChunks(uploadId, parseInt(totalChunks, 10));

      if (mergedBuffer.length > MEDIA_UPLOAD_LIMITS.mergedUploadMaxBytes) {
        throw createError("媒體檔案不可超過 50MB", 413);
      }

      const uploadResult = await uploadImageBuffer(mergedBuffer, {
        public_id: `chat_${userId}_${uploadId}`,
        overwrite: false,
      });

      // 上傳成功後清理分片
      cleanupChunks(uploadId);

      const mediaUrl = uploadResult.secure_url;
      return {
        success: true,
        data: { mediaUrl },
        message: "合併分片媒體上傳成功",
      };
    }

    // ===== 模式 3: 直接上傳小文件 =====
    if (!uploadId && chunkIndex === undefined) {
      if (!fileBuffer) {
        throw createError("未選擇媒體文件", 400);
      }

      if (fileBuffer.length > MEDIA_UPLOAD_LIMITS.directUploadMaxBytes) {
        throw createError("檔案超過 6MB，請改用分片上傳", 413);
      }

      const uploadResult = await uploadImageBuffer(fileBuffer, {
        public_id: `chat_${userId}_${Date.now()}`,
        overwrite: false,
      });

      const mediaUrl = uploadResult.secure_url;
      return {
        success: true,
        data: { mediaUrl },
        message: "小文件媒體上傳成功",
      };
    }

    // 參數不正確
    throw createError("參數不正確", 400);
  } catch (error) {
    // 清理分片（失敗時也要清）
    try {
      if (uploadId) {
        const { cleanupChunks: cleanup } = await import("../utils/chunkUpload.js");
        cleanup(uploadId);
      }
    } catch (cleanupError) {
      logger.error("清理分片失敗", {
        error: cleanupError?.message,
        stack: cleanupError?.stack,
      });
    }

    if (error?.code === "SELF_SIGNED_CERT_IN_CHAIN") {
      throw createError(
        "媒體上傳 TLS 驗證失敗（SELF_SIGNED_CERT_IN_CHAIN）。若處於公司網路/代理環境，請設置 CLOUDINARY_CA_CERT_PATH 指向代理 CA 憑證；僅開發環境可暫用 CLOUDINARY_ALLOW_SELF_SIGNED=true。",
        502
      );
    }

    throw error;
  }
};
