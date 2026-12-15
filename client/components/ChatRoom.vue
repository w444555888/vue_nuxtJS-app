<template>
  <div class="room-detail">
    <!-- 聊天室頭部 -->
    <div class="chat-header">
      <div class="header-left">
        <h2 class="chat-title">{{ room.name }}</h2>
        <p class="chat-subtitle">{{ room.description }}</p>
      </div>
      <div class="header-right">
        <button type="button" class="btn-rag-search" title="搜尋這個群組的歷史訊息" @click="openRagSearch">
          AI 搜尋
        </button>
        <span class="member-count" @click="showMembersModal = true" title="點擊查看成員">
          <div class="members-avatars">
            <img 
              v-for="member in (room.members?.slice(0, 5) || [])" 
              :key="member.id"
              :src="member.avatar || `https://api.dicebear.com/9.x/pixel-art-neutral/svg?scale=50&seed=${member.username}`"
              :alt="member.username"
              class="member-avatar-small"
              :title="member.username"
            />
            <span v-if="(room.members?.length || 0) > 5" class="members-more">...</span>
          </div>
          {{ room.memberCount }} 人
        </span>
        <button @click="emit('invite')" class="btn-icon-small" title="邀請好友">
          +
        </button>
        <button @click="closeChat" class="btn-icon-small" title="關閉群組聊天">✕</button>
      </div>
    </div>

    <!-- 消息列表區域 -->
    <div class="messages-container" ref="messagesListRef">
      <div v-if="messages.length === 0" class="empty-messages">
        <p>暫無消息，開始對話吧！</p>
      </div>
      <div v-else class="messages-list">
        <div 
          v-for="msg in messages" 
          :key="msg.id" 
          :data-message-id="msg.id"
          :class="['message-item', { own: msg.userId === props.currentUserId }]"
          @contextmenu.prevent="(event) => showContextMenu(event, msg)"
        >
          <div class="message-avatar">
            <img :src="msg.avatar || `https://api.dicebear.com/9.x/pixel-art-neutral/svg?scale=50&seed=${msg.username}`" :alt="msg.username" />
          </div>
          <div class="message-content">
            <div class="message-header">
              <span class="message-author">{{ msg.username }}</span>
              <span class="message-time">{{ formatTime(msg.createdAt) }}</span>
            </div>
            <div class="message-text">
              <div v-if="msg.replyPreview" class="reply-preview">
                <span class="reply-author">回覆 {{ msg.replyPreview.senderName }}</span>
                <ChatMessageImage
                  v-if="msg.replyPreview.imageUrl"
                  :src="msg.replyPreview.imageUrl"
                  alt="回覆的圖片"
                  class="reply-media-thumb"
                  thumbnail
                />
                <span v-if="msg.replyPreview.content" class="reply-content">{{ truncateReplyContent(msg.replyPreview.content) }}</span>
              </div>
              <video
                v-if="msg.imageUrl && isVideoUrl(msg.imageUrl)"
                :src="toImageSrc(msg.imageUrl)"
                class="message-media"
                controls
                preload="metadata"
              />
              <ChatMessageImage v-else-if="msg.imageUrl" :src="msg.imageUrl" :alt="msg.content" class="message-media" />
              <div v-if="msg.content" class="message-text-content">{{ msg.content }}</div>
            </div>
          </div>
        </div>
      </div>
      <div v-if="isStockAiThinking" class="stock-ai-thinking" role="status" aria-live="polite">
        <div class="stock-ai-thinking-dots" aria-hidden="true">
          <span></span><span></span><span></span>
        </div>
        <span>{{ stockAiStatusMessage }}</span>
      </div>
    </div>

    <!-- 右鍵菜單 -->
    <div v-if="contextMenu.show" class="context-menu" :style="{ top: contextMenu.y + 'px', left: contextMenu.x + 'px' }">
      <div class="context-item" @click="startReply">回覆</div>
      <div v-if="contextMenu.message?.userId === props.currentUserId" class="context-item" @click="openEditModal">編輯</div>
      <div v-if="contextMenu.message?.userId === props.currentUserId" class="context-item danger" @click="deleteMessage">刪除</div>
    </div>

    <!-- 編輯消息模態框 -->
    <Modal 
      :show="showEditModal" 
      title="編輯消息"
      @update:show="(value) => showEditModal = value"
    >
      <textarea 
        v-model="editingContent"
        placeholder="輸入新的消息內容..."
        class="edit-textarea"
      ></textarea>
      <template #actions>
        <button @click="submitEdit" class="btn-primary">保存</button>
        <button @click="showEditModal = false" class="btn-secondary">取消</button>
      </template>
    </Modal>

    <!-- 成員列表模態框 -->
    <Modal 
      :show="showMembersModal" 
      :title="`群組成員 (${room.members?.length || 0})`"
      @update:show="(value) => showMembersModal = value"
    >
      <div v-if="!room.members || room.members.length === 0" class="empty-state">
        暫無成員
      </div>
      <div v-else class="members-list">
        <div v-for="member in room.members" :key="member.id" :class="['member-item', { 'is-creator': member.id === room.creatorId }]">
          <img 
            :src="member.avatar || `https://api.dicebear.com/9.x/pixel-art-neutral/svg?scale=50&seed=${member.username}`" 
            :alt="member.username"
            class="member-avatar"
          />
          <div class="member-info">
            <span class="member-name">{{ member.username }}</span>
            <div v-if="member.id === room.creatorId" class="creator-badge">
              <CrownOutlined />
              <span>房主</span>
            </div>
          </div>
        </div>
      </div>
      <template #actions>
        <button @click="showMembersModal = false" class="btn-secondary">關閉</button>
      </template>
    </Modal>

    <!-- 群組歷史訊息語意搜尋 -->
    <Modal
      class="rag-search-modal"
      :show="showRagSearchModal"
      title=" "
      @update:show="(value) => value ? showRagSearchModal = true : closeRagSearch()"
    >
      <div class="rag-search-content">
        <p class="rag-search-hint">
          搜尋範圍只包含「{{ room.name }}」中已建立索引的文字訊息。搜尋會使用 Gemini 額度。
        </p>
        <form class="rag-search-form" @submit.prevent="handleRagSearch">
          <label for="rag-search-question">你想找什麼？</label>
          <textarea
            id="rag-search-question"
            v-model="ragSearchQuestion"
            class="rag-search-textarea"
            maxlength="500"
            placeholder="例如：上次大家決定的會議時間是什麼？"
            :disabled="isRagSearching"
            required
          />
          <div class="rag-search-form-footer">
            <span>{{ ragSearchQuestion.length }}/500</span>
            <button
              type="submit"
              class="btn-primary"
              :disabled="isRagSearching || !ragSearchQuestion.trim()"
            >
              {{ isRagSearching ? '搜尋中…' : '開始搜尋' }}
            </button>
          </div>
        </form>

        <div v-if="isRagSearching" class="rag-search-loading" role="status" aria-live="polite">
          正在搜尋已索引訊息並整理答案，請稍候…
        </div>
        <p v-else-if="ragSearchError" class="rag-search-error" role="alert">
          {{ ragSearchError }}
        </p>
        <section v-else-if="ragSearchAnswer" class="rag-search-result" aria-live="polite">
          <h3>AI 整理的答案</h3>
          <p class="rag-search-answer">{{ ragSearchAnswer }}</p>
          <div v-if="ragSearchSources.length" class="rag-search-sources">
            <h4>參考訊息</h4>
            <article
              v-for="source in ragSearchSources"
              :key="source.messageId"
              class="rag-search-source"
            >
              <button
                type="button"
                class="rag-search-source-button"
                :aria-label="`跳到 ${source.username} 的訊息 ${source.messageId}`"
                @click="jumpToRagSource(source)"
              >
                <div class="rag-search-source-meta">
                  <strong>{{ source.username }}</strong>
                  <span>訊息 #{{ source.messageId }}</span>
                  <time>{{ formatTime(source.createdAt) }}</time>
                </div>
                <p>{{ source.content }}</p>
                <span class="rag-search-source-action">點擊查看原訊息</span>
              </button>
            </article>
          </div>
          <p v-else class="rag-search-no-sources">沒有可顯示的來源訊息。</p>
        </section>
      </div>
      <template #actions>
        <button type="button" class="btn-secondary" @click="closeRagSearch">關閉</button>
      </template>
    </Modal>

    <div v-if="replyTarget" class="reply-target-bar">
      <div class="reply-target-text">
        回覆 {{ replyTarget.username }}：{{ truncateReplyContent(replyTarget.content)}}
      </div>
      <ChatMessageImage
        v-if="replyTarget.imageUrl"
        :src="replyTarget.imageUrl"
        alt="準備回覆的圖片"
        class="reply-target-thumb"
        thumbnail
      />
      <button type="button" class="reply-cancel-btn" @click="cancelReply">取消</button>
    </div>

    <!-- 輸入框區域 -->
    <div class="chat-input-area">
      <div class="input-controls">
        <input
          ref="mediaInputRef"
          type="file"
          accept="image/*,video/*"
          class="file-input-hidden"
          @change="onMediaInputChange"
        />
        <button type="button" class="btn-icon-input" title="上傳圖片或影片" @click="openMediaPicker">
          <PictureOutlined />
        </button>
      </div>
      <input 
        v-model="inputMessage"
        type="text" 
        placeholder="輸入消息..."
        class="chat-input"
        @keyup.enter.exact.prevent="handleSendMessage" />
      <button @click="handleSendMessage" class="btn-send" :disabled="isUploading || isSending">
        {{ isUploading ? '上傳中...' : isSending ? '發送中...' : '發送' }}
      </button>
    </div>

    <!-- 媒體預覽 -->
    <div v-if="previewMedia" class="image-preview">
      <div class="preview-content">
        <video v-if="previewType === 'video'" :src="previewMedia" controls preload="metadata" />
        <img v-else :src="previewMedia" :alt="previewMedia" />
        <button @click="clearImagePreview" class="btn-clear-preview">✕</button>
      </div>
    </div>

    <!-- 上傳進度條 -->
    <div v-if="isUploading && uploadProgress >= 0" class="upload-progress-bar">
      <div class="progress-wrapper">
        <div class="progress-info">
          <span class="progress-text">上傳中...</span>
          <span class="progress-percent">{{ uploadProgress }}%</span>
        </div>
        <div class="progress-container">
          <div class="progress-fill" :style="{ width: uploadProgress + '%' }"></div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick, onMounted, onUnmounted, onUpdated, computed } from 'vue'
import { message } from 'ant-design-vue'
import { TeamOutlined, CrownOutlined, PictureOutlined } from '@antdv-next/icons'
import Modal from '~/components/Modal.vue'
import ChatMessageImage from '~/components/ChatMessageImage.vue'
import ConfirmModal from '~/components/ConfirmModal.vue'
import { useChatMediaInput } from '~/composables/useChatMediaInput'
import { useMessageContextMenu } from '~/composables/useMessageContextMenu'
import { CHAT_UPLOAD_LIMITS, useChatService } from '~/composables/useChatService'
import { useChatCache } from '~/composables/useChatCache'
import { useSocket } from '~/composables/useSocket'
import { useAuthStore } from '~/stores/auth'
import { useChatStore } from '~/stores/chat'
import {
  formatMessageTime as formatTime,
  isVideoUrl,
  toImageSrc,
  truncateReplyContent
} from '~/utils/chatMessageDisplay'
import { getLastMessageSeq, normalizeMessageSnapshot } from '~/utils/chatMessageSync'

interface Message {
  id: number
  seq?: number
  roomId?: number
  content: string
  imageUrl?: string
  replyToMessageId?: number | null
  replyPreview?: {
    id: number
    content: string
    imageUrl?: string | null
    senderId?: number
    senderName: string
  } | null
  userId: number
  username: string
  avatar: string
  createdAt: string
}

interface Room {
  id: number
  name: string
  description?: string
  memberCount: number
  creatorId?: number
  creator?: {
    id: number
    username: string
    avatar?: string
  }
  members?: Array<{
    id: number
    username: string
    avatar?: string
  }>
}

interface RagSearchSource {
  messageId: number
  username: string
  createdAt: string
  content: string
  similarity: number
}

const props = defineProps<{
  room: Room
  currentUserId: number
}>()

const emit = defineEmits<{
  invite: []
  close: []
  messageSent: []
}>()

const closeChat = () => {
  hideContextMenu()
  emit('close')
}

const chatStore = useChatStore()
const messages = computed<Message[]>(() => chatStore.getRoomMessages<Message>(props.room.id))
const inputMessage = ref('')
const messagesListRef = ref<HTMLElement | null>(null)
const isLoading = ref(false)
const isUploading = ref(false)
const isSending = ref(false)
const lastSendAt = ref(0)
const SEND_THROTTLE_MS = 500
const uploadProgress = ref(0)
const showEditModal = ref(false)
const editingContent = ref('')
const editingMessage = ref<Message | null>(null)
const showMembersModal = ref(false)
const showRagSearchModal = ref(false)
const ragSearchQuestion = ref('')
const ragSearchAnswer = ref('')
const ragSearchSources = ref<RagSearchSource[]>([])
const ragSearchError = ref('')
const isRagSearching = ref(false)
const ragSearchRequestId = ref(0)
let ragSourceHighlightTimer: ReturnType<typeof setTimeout> | null = null
let highlightedMessageElement: HTMLElement | null = null
const mediaInputRef = ref<HTMLInputElement | null>(null)
const {
  replyTarget,
  contextMenu,
  showContextMenu,
  hideContextMenu,
  startReply,
  cancelReply
} = useMessageContextMenu<Message>()

const {
  previewMedia,
  previewType,
  selectedFile,
  openMediaPicker,
  onMediaInputChange,
  clearImagePreview
} = useChatMediaInput({
  mediaInputRef,
  maxImageBytes: CHAT_UPLOAD_LIMITS.MAX_IMAGE_BYTES,
  maxVideoBytes: CHAT_UPLOAD_LIMITS.MAX_VIDEO_BYTES,
  onError: (errorMessage) => message.error(errorMessage)
})

const chatService = useChatService()
const chatCache = useChatCache()

const openRagSearch = () => {
  ragSearchRequestId.value += 1
  ragSearchQuestion.value = ''
  ragSearchAnswer.value = ''
  ragSearchSources.value = []
  ragSearchError.value = ''
  isRagSearching.value = false
  showRagSearchModal.value = true
}

const closeRagSearch = () => {
  ragSearchRequestId.value += 1
  showRagSearchModal.value = false
  isRagSearching.value = false
}

const handleRagSearch = async () => {
  const question = ragSearchQuestion.value.trim()
  if (!question || isRagSearching.value) return

  const roomId = props.room.id
  const requestId = ++ragSearchRequestId.value
  isRagSearching.value = true
  ragSearchError.value = ''
  ragSearchAnswer.value = ''
  ragSearchSources.value = []

  try {
    const result = await chatService.searchRoomMessages(roomId, question)
    if (requestId !== ragSearchRequestId.value || roomId !== props.room.id) return

    if (!result.success || !result.data) {
      ragSearchError.value = result.message || '搜尋失敗，請稍後再試。'
      return
    }

    ragSearchAnswer.value = result.data.answer || '目前沒有可用的回答。'
    ragSearchSources.value = Array.isArray(result.data.sources) ? result.data.sources : []
  } catch (error) {
    if (requestId !== ragSearchRequestId.value) return
    ragSearchError.value = (error as Error)?.message || '搜尋失敗，請稍後再試。'
  } finally {
    if (requestId === ragSearchRequestId.value) {
      isRagSearching.value = false
    }
  }
}

const jumpToRagSource = async (source: RagSearchSource) => {
  const messageId = Number(source.messageId)
  const roomId = Number(props.room.id)
  if (!Number.isInteger(messageId) || messageId <= 0) return

  closeRagSearch()

  if (!chatStore.hasRoomMessage(roomId, messageId)) {
    const result = await chatService.fetchRoomMessageContext(roomId, messageId)
    if (roomId !== Number(props.room.id)) return
    if (!result.success || !Array.isArray(result.data)) {
      message.error(result.message || '載入來源訊息失敗。')
      return
    }

    const mergedMessages = new Map<number, Message>()
    const allMessages = [...messages.value, ...result.data] as Message[]
    allMessages.forEach((item) => {
      const id = Number(item.id)
      if (Number.isInteger(id) && id > 0) {
        mergedMessages.set(id, item)
      }
    })
    applyRoomSnapshot([...mergedMessages.values()])
  }

  await nextTick()
  const target = messagesListRef.value?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`)
  if (!target) {
    message.info('找到了來源，但目前無法在聊天列表中定位。')
    return
  }

  target.scrollIntoView({ behavior: 'smooth', block: 'center' })

  if (ragSourceHighlightTimer) {
    clearTimeout(ragSourceHighlightTimer)
  }
  highlightedMessageElement?.classList.remove('rag-source-highlight')
  target.classList.add('rag-source-highlight')
  highlightedMessageElement = target
  ragSourceHighlightTimer = setTimeout(() => {
    highlightedMessageElement?.classList.remove('rag-source-highlight')
    highlightedMessageElement = null
    ragSourceHighlightTimer = null
  }, 2500)
}

const {
  initSocket,
  joinRoom,
  leaveRoom,
  sendMessage: socketSendMessage,
  updateMessage: socketUpdateMessage,
  deleteMessage: socketDeleteMessage,
  onReceiveMessage,
  onRoomMissedMessages,
  onMessageUpdated,
  onMessageDeleted,
  onStockAiStatus,
  onConnect,
  offReceiveMessage,
  offRoomMissedMessages,
  offMessageUpdated,
  offMessageDeleted,
  offStockAiStatus,
  offConnect
} = useSocket()
const authStore = useAuthStore()
let roomMessageListener: ((data: any) => void) | null = null
let roomMissedMessagesListener: ((data: any[]) => void) | null = null
let messageUpdatedListener: ((data: any) => void) | null = null
let messageDeletedListener: ((data: any) => void) | null = null
let stockAiStatusListener: ((data: any) => void) | null = null
let connectListener: ((recovered: boolean) => void) | null = null
let roomSyncPromise: Promise<void> | null = null
const joinedRoomId = ref<number | null>(null)
const isStockAiThinking = ref(false)
const stockAiStatusMessage = ref('股票 AI 正在查詢 FinMind 資料並整理回覆…')

const applyCreatedMessage = (data: any) => {
  if (data?.roomId !== props.room.id) {
    return
  }

  const messageId = Number(data?.id)
  if (!Number.isInteger(messageId)) {
    return
  }

  if (chatStore.hasRoomMessage(props.room.id, messageId)) {
    return
  }

  const newMessage: Message = {
    id: messageId,
    seq: Number(data?.seq || messageId),
    roomId: Number(data?.roomId || props.room.id),
    content: data.content,
    imageUrl: data.imageUrl,
    replyToMessageId: data.replyToMessageId || null,
    replyPreview: data.replyPreview || null,
    userId: data.userId,
    username: data.username,
    avatar: data.avatar,
    createdAt: data.createdAt || new Date().toISOString()
  }

  chatStore.addRoomMessage(props.room.id, newMessage)
  void chatCache.putRoomMessage(props.room.id, newMessage)
  nextTick(() => scrollToBottom())
}

const applyUpdatedMessage = (data: any) => {
  if (data?.roomId !== props.room.id) {
    return
  }

  const patch: Record<string, any> = {
    content: data.content
  }

  if (data.seq) {
    patch.seq = data.seq
  }

  const updated = chatStore.updateRoomMessage(props.room.id, data.id, patch)
  if (!updated) {
    return
  }

  void chatCache.updateRoomMessage(props.room.id, data.id, {
    content: data.content,
    seq: data.seq
  })
}

const applyDeletedMessage = (data: any) => {
  if (data?.roomId !== props.room.id) {
    return
  }

  const messageId = Number(data?.id)
  chatStore.removeRoomMessage(props.room.id, messageId)
  void chatCache.deleteRoomMessage(props.room.id, messageId)

  if (replyTarget.value?.id === messageId) {
    replyTarget.value = null
  }
}

// 加入 WS 房間，並告知後端目前游標以補回之後遺漏的新增訊息。
const joinRoomAndReplayMissedMessages = () => {
  if (!authStore.user?.id) {
    return
  }

  // Snapshot + WS：先用 lastSeq 對齊歷史缺口，再持續接收即時事件。
  joinRoom(authStore.user.id, props.room.id, getLastMessageSeq(messages.value))

  joinedRoomId.value = props.room.id
}

// 以後端 HTTP 快照校正本機資料後，再補快照與加入 WS 之間的新增訊息。
const syncRoomSnapshotAndJoin = () => {
  if (roomSyncPromise) {
    return roomSyncPromise
  }

  roomSyncPromise = (async () => {
    try {
      await loadMessages()
      joinRoomAndReplayMissedMessages()
    } finally {
      roomSyncPromise = null
    }
  })()

  return roomSyncPromise
}

const applyRoomSnapshot = (rawMessages: any[]) => {
  const normalizedMessages: Message[] = normalizeMessageSnapshot(rawMessages).map((item) => ({
    ...item,
    roomId: Number(item.roomId || props.room.id)
  }))

  chatStore.setRoomMessages(props.room.id, normalizedMessages)
  return normalizedMessages
}

// 加載消息
const loadMessages = async () => {
  try {
    isLoading.value = true

    const cachedMessages = await chatCache.getRoomMessages(props.room.id)

    if (cachedMessages.length > 0) {
      applyRoomSnapshot(cachedMessages)
      await nextTick()
      scrollToBottom()
    }

    const result = await chatService.fetchMessages(props.room.id)
    if (result.success) {
      const normalizedMessages = applyRoomSnapshot(result.data || [])
      void chatCache.upsertRoomMessages(props.room.id, normalizedMessages)
      // 自動滾動到最底部
      await nextTick()
      scrollToBottom()
    }
  } catch (error) {
    console.error('加載消息失敗:', error)
  } finally {
    isLoading.value = false
  }
}

// 發送消息（使用 WebSocket）
const handleSendMessage = async () => {
  if (isSending.value || isUploading.value) {
    return
  }

  const now = Date.now()
  if (now - lastSendAt.value < SEND_THROTTLE_MS) {
    return
  }

  const content = inputMessage.value.trim()

  if (!content && !selectedFile.value) {
    message.error('請輸入消息或選擇圖片/影片')
    return
  }

  if (!authStore.user?.id) {
    message.error('尚未登入，無法發送消息')
    return
  }

  try {
    lastSendAt.value = now
    isSending.value = true
    let imageUrl: string | undefined = undefined

    // 如果有選擇的媒體文件，先上傳
    if (selectedFile.value) {
      isUploading.value = true
      uploadProgress.value = 0
      const uploadResult = await chatService.uploadMedia(selectedFile.value, (progress) => {
        uploadProgress.value = progress
      })
      
      if (!uploadResult.success) {
        message.error(uploadResult.message || '媒體上傳失敗')
        return
      }
      
      imageUrl = uploadResult.data?.mediaUrl
      message.success('媒體上傳成功')
    }

    // 使用 WebSocket 發送消息
    const result = await socketSendMessage(
      authStore.user.id, 
      props.room.id, 
      content,
      imageUrl,
      replyTarget.value?.id ?? null
    )

    if (!result?.success) {
      message.error(result?.message || '發送失敗')
      return
    }

    inputMessage.value = '' // 清空輸入框
    replyTarget.value = null
    clearImagePreview() // 清空媒體預覽
    emit('messageSent')
  } catch (error) {
    console.error('發送消息失敗:', error)
    message.error((error as Error)?.message || '發送失敗')
  } finally {
    isSending.value = false
    isUploading.value = false
    uploadProgress.value = 0
  }
}

// 滾動到底部
const scrollToBottom = () => {
  if (messagesListRef.value) {
    messagesListRef.value.scrollTop = messagesListRef.value.scrollHeight
  }
}

// 打開編輯模態框
const openEditModal = () => {
  if (!contextMenu.value.message) return
  if (contextMenu.value.message.userId !== props.currentUserId) {
    hideContextMenu()
    return
  }
  editingMessage.value = contextMenu.value.message
  editingContent.value = contextMenu.value.message.content
  showEditModal.value = true
  hideContextMenu()
}

// 提交編輯
const submitEdit = async () => {
  if (!editingMessage.value || !editingContent.value.trim()) {
    message.error('消息內容不能為空')
    return
  }

  try {
    const result = await socketUpdateMessage(
      props.room.id,
      editingMessage.value.id,
      editingContent.value
    )
    
    if (result.success) {
      message.success('消息已更新')
      showEditModal.value = false
      editingMessage.value = null
      editingContent.value = ''
    } else {
      message.error(result.message || '編輯失敗')
    }
  } catch (error) {
    console.error('編輯消息失敗:', error)
    message.error('編輯失敗')
  }
}

// 刪除消息
const deleteMessage = async () => {
  if (!contextMenu.value.message) return
  if (contextMenu.value.message.userId !== props.currentUserId) {
    hideContextMenu()
    return
  }
  
  try {
    const result = await socketDeleteMessage(
      props.room.id,
      contextMenu.value.message.id
    )
    
    if (result.success) {
      message.success('消息已收回')
    } else {
      message.error(result.message || '收回消息失敗')
    }
  } catch (error) {
    console.error('收回消息失敗:', error)
    message.error('收回消息失敗')
  } finally {
    hideContextMenu()
  }
}

// 組件掛載時初始化 Socket
onMounted(async () => {
  // 初始化 Socket 連接
  initSocket()

  roomMessageListener = (data: any) => {
    applyCreatedMessage(data)
  }

  roomMissedMessagesListener = (events: any[]) => {
    if (!Array.isArray(events)) {
      return
    }

    events.forEach((item) => applyCreatedMessage(item))
  }

  messageUpdatedListener = (data: any) => {
    applyUpdatedMessage(data)
  }

  messageDeletedListener = (data: any) => {
    applyDeletedMessage(data)
  }

  stockAiStatusListener = (data: any) => {
    if (Number(data?.roomId) !== props.room.id) {
      return
    }

    isStockAiThinking.value = data?.status === 'thinking'
    if (typeof data?.message === 'string' && data.message.trim()) {
      stockAiStatusMessage.value = data.message
    }
    nextTick(() => scrollToBottom())
  }

  connectListener = (recovered: boolean) => {
    if (recovered) {
      // Socket.IO 已恢復房間與遺漏封包，只記錄目前加入狀態，不重送 join_room。
      joinedRoomId.value = props.room.id
      return
    }

    // 恢復失敗時，先以 HTTP 權威快照校正新增、編輯與刪除，再由 WS 補快照交界的新訊息。
    void syncRoomSnapshotAndJoin()
  }

  onReceiveMessage(roomMessageListener)
  onRoomMissedMessages(roomMissedMessagesListener)
  onMessageUpdated(messageUpdatedListener)
  onMessageDeleted(messageDeletedListener)
  onStockAiStatus(stockAiStatusListener)
  onConnect(connectListener)
  
  // 先取得後端快照，再加入 WS 並補上快照交界的訊息。
  await syncRoomSnapshotAndJoin()
})

// 每次更新後自動滾動到底部
onUpdated(() => {
  scrollToBottom()
})

// 組件卸載時清理 Socket
onUnmounted(() => {
  ragSearchRequestId.value += 1
  if (ragSourceHighlightTimer) {
    clearTimeout(ragSourceHighlightTimer)
    ragSourceHighlightTimer = null
  }
  highlightedMessageElement?.classList.remove('rag-source-highlight')
  highlightedMessageElement = null

  if (joinedRoomId.value) {
    leaveRoom(joinedRoomId.value)
  }

  if (roomMessageListener) {
    offReceiveMessage(roomMessageListener)
    roomMessageListener = null
  }

  if (roomMissedMessagesListener) {
    offRoomMissedMessages(roomMissedMessagesListener)
    roomMissedMessagesListener = null
  }

  if (messageUpdatedListener) {
    offMessageUpdated(messageUpdatedListener)
    messageUpdatedListener = null
  }

  if (messageDeletedListener) {
    offMessageDeleted(messageDeletedListener)
    messageDeletedListener = null
  }

  if (stockAiStatusListener) {
    offStockAiStatus(stockAiStatusListener)
    stockAiStatusListener = null
  }

  if (connectListener) {
    offConnect(connectListener)
    connectListener = null
  }
})

// 監控房間變化，重新加載消息
watch(() => props.room.id, async (_, oldRoomId) => {
  closeRagSearch()
  if (ragSourceHighlightTimer) {
    clearTimeout(ragSourceHighlightTimer)
    ragSourceHighlightTimer = null
  }
  highlightedMessageElement?.classList.remove('rag-source-highlight')
  highlightedMessageElement = null
  ragSearchQuestion.value = ''
  ragSearchAnswer.value = ''
  ragSearchSources.value = []
  ragSearchError.value = ''

  if (oldRoomId) {
    leaveRoom(oldRoomId)
  }

  joinedRoomId.value = null
  replyTarget.value = null
  isStockAiThinking.value = false
  chatStore.setCurrentRoom(props.room)
  await syncRoomSnapshotAndJoin()
}, { immediate: false })
</script>

<style scoped lang="scss">
.room-detail {
  padding: 0;
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: white;
}

/* 聊天室頭部 */
.chat-header {
  padding: 16px 24px;
  border-bottom: 1px solid #e8e8e8;
  display: flex;
  justify-content: space-between;
  align-items: center;
  background: linear-gradient(135deg, #fafbfc 0%, #f5f7fa 100%);
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.05);
}

.header-left {
  flex: 1;
  min-width: 0;
}

.chat-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: #333;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-subtitle {
  margin: 4px 0 0 0;
  font-size: 13px;
  color: #999;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.member-count {
  font-size: 14px;
  color: #000000;
  font-weight: 500;
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  transition: all 0.2s;
  padding: 6px 10px;
  border-radius: 6px;
}

.members-avatars {
  display: flex;
  align-items: center;
  gap: 4px;
}

.member-avatar-small {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  flex-shrink: 0;
  object-fit: cover;
  border: 2px solid #e8e8e8;
  transition: all 0.2s;
}

.members-more {
  font-size: 12px;
  font-weight: 600;
  color: #999;
  margin-left: 2px;
}

.btn-icon-small {
  width: 32px;
  height: 32px;
  border: none;
  background: linear-gradient(135deg, #667eea 0%, #a894c7 100%);
  color: white;
  border-radius: 50%;
  cursor: pointer;
  font-weight: 600;
  font-size: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s;

  &:hover {
    transform: scale(1.1);
    box-shadow: 0 4px 12px rgba(102, 126, 234, 0.3);
  }
}

.btn-rag-search {
  border: 1px solid rgba(102, 126, 234, 0.24);
  border-radius: 999px;
  padding: 8px 14px;
  background: #f1f3ff;
  color: #5362bd;
  font-size: 13px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.2s ease, transform 0.2s ease;

  &:hover {
    background: #e5e9ff;
    transform: translateY(-1px);
  }
}

.rag-search-modal :deep(.modal-content) {
  width: min(680px, calc(100vw - 32px));
  max-width: 680px;
  max-height: min(82vh, 760px);
}

.rag-search-hint {
  margin: 0 0 16px;
  color: #687087;
  font-size: 13px;
  line-height: 1.6;
}

.rag-search-form {
  display: flex;
  flex-direction: column;
  gap: 8px;

  label {
    color: #30364a;
    font-size: 14px;
    font-weight: 700;
  }
}

.rag-search-textarea {
  width: 100%;
  min-height: 96px;
  resize: vertical;
  border: 1px solid #d9deef;
  border-radius: 10px;
  padding: 12px 14px;
  color: #252a3a;
  font: inherit;
  line-height: 1.5;

  &:focus {
    outline: none;
    border-color: #667eea;
    box-shadow: 0 0 0 3px rgba(102, 126, 234, 0.12);
  }

  &:disabled {
    background: #f6f7fa;
  }
}

.rag-search-form-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: #8a90a1;
  font-size: 12px;

  button:disabled {
    cursor: not-allowed;
    opacity: 0.55;
  }
}

.rag-search-loading,
.rag-search-error {
  margin-top: 18px;
  border-radius: 10px;
  padding: 12px 14px;
  font-size: 14px;
  line-height: 1.6;
}

.rag-search-loading {
  background: #f3f5ff;
  color: #5362bd;
}

.rag-search-error {
  background: #fff2f0;
  color: #b42318;
}

.rag-search-result {
  margin-top: 20px;

  h3,
  h4 {
    margin: 0 0 10px;
    color: #30364a;
    font-size: 15px;
    font-weight: 700;
  }
}

.rag-search-answer {
  margin: 0;
  border-left: 3px solid #667eea;
  border-radius: 0 10px 10px 0;
  padding: 12px 14px;
  background: #f5f6ff;
  color: #30364a;
  font-size: 14px;
  line-height: 1.75;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.rag-search-sources {
  margin-top: 18px;
}

.rag-search-source {
  margin-top: 8px;
  border: 1px solid #e8eaf2;
  border-radius: 10px;
  padding: 0;
  background: #fff;
  overflow: hidden;
}

.rag-search-source-button {
  display: block;
  width: 100%;
  padding: 11px 12px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.2s ease;

  &:hover {
    background: #f7f8ff;
  }

  &:focus-visible {
    outline: 2px solid #667eea;
    outline-offset: -2px;
  }

  p {
    margin: 7px 0 0;
    color: #53596b;
    font-size: 13px;
    line-height: 1.6;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
}

.rag-search-source-action {
  display: block;
  margin-top: 8px;
  color: #5362bd;
  font-size: 12px;
  font-weight: 600;
}

.rag-search-source-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  color: #81879a;
  font-size: 12px;

  strong {
    color: #5362bd;
  }
}

.rag-search-no-sources {
  margin: 10px 0 0;
  color: #81879a;
  font-size: 13px;
}

/* 消息容器 */
.messages-container {
  flex: 1;
  overflow-y: auto;
  padding: 16px 24px;
  background: white;
  display: flex;
  flex-direction: column;

  &::-webkit-scrollbar {
    width: 6px;
  }

  &::-webkit-scrollbar-track {
    background: transparent;
  }

  &::-webkit-scrollbar-thumb {
    background: #d9d9d9;
    border-radius: 3px;

    &:hover {
      background: #999;
    }
  }
}

.empty-messages {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #999;
  font-size: 14px;
  text-align: center;
}

/* 消息列表 */
.messages-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* FinMind MCP 查詢中的暫態提示，不寫入訊息資料庫。 */
.stock-ai-thinking {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0 4px 48px;
  padding: 9px 12px;
  border: 1px solid #dfe3fb;
  border-radius: 12px;
  background: #f5f6ff;
  color: #5360b9;
  font-size: 13px;
}

.stock-ai-thinking-dots {
  display: inline-flex;
  gap: 3px;

  span {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    animation: stock-ai-dot 1.2s ease-in-out infinite;

    &:nth-child(2) {
      animation-delay: 0.15s;
    }

    &:nth-child(3) {
      animation-delay: 0.3s;
    }
  }
}

@keyframes stock-ai-dot {
  0%, 60%, 100% {
    opacity: 0.35;
    transform: translateY(0);
  }

  30% {
    opacity: 1;
    transform: translateY(-3px);
  }
}

.message-item {
  display: flex;
  gap: 12px;
  align-items: flex-end;
  animation: slideIn 0.3s ease;
  transition: background 0.25s ease, box-shadow 0.25s ease;

  &.rag-source-highlight {
    border-radius: 12px;
    background: rgba(102, 126, 234, 0.08);
    box-shadow: 0 0 0 3px rgba(102, 126, 234, 0.42);
  }

  &.own {
    flex-direction: row-reverse;
    align-items: flex-end;
  }

  &.own .message-content {
    align-items: flex-end;
  }

  &.own .message-text {
    background: linear-gradient(135deg, #667eea 0%, #a894c7 100%);
    color: white;
  }
}

@keyframes slideIn {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.message-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  flex-shrink: 0;
  overflow: hidden;
  background: #f0f0f0;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
}

.message-content {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 60%;
  align-items: flex-start;
}

.message-header {
  display: flex;
  gap: 8px;
  align-items: center;
}

.message-author {
  font-size: 13px;
  font-weight: 600;
  color: #333;
}

.message-time {
  font-size: 12px;
  color: #999;
}

.message-text {
  padding: 10px 14px;
  background: #f0f2f5;
  border-radius: 12px;
  word-break: break-word;
  font-size: 14px;
  color: #333;
  line-height: 1.5;
}

.reply-preview {
  border-left: 3px solid #8b95d6;
  background: rgba(139, 149, 214, 0.14);
  border-radius: 6px;
  padding: 6px 8px;
  margin-bottom: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.reply-author {
  font-size: 12px;
  font-weight: 600;
}

.reply-content {
  font-size: 12px;
  opacity: 0.9;
}

.reply-media-thumb {
  width: 64px;
  height: 64px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid rgba(139, 149, 214, 0.35);
}

.reply-target-bar {
  border-top: 1px solid #e8e8e8;
  border-bottom: 1px solid #e8e8e8;
  padding: 10px 24px;
  background: #f7f8fc;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.reply-target-text {
  font-size: 13px;
  color: #495057;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reply-cancel-btn {
  border: none;
  background: transparent;
  color: #667eea;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
}

.reply-target-thumb {
  width: 40px;
  height: 40px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid #d9d9d9;
}

/* 聊天輸入框區域 */
.chat-input-area {
  padding: 16px 24px;
  border-top: 1px solid #e8e8e8;
  background: white;
  display: flex;
  gap: 12px;
  align-items: center;
}

.chat-input {
  flex: 1;
  padding: 10px 14px;
  border: 1px solid #d9d9d9;
  border-radius: 8px;
  font-size: 14px;
  font-family: inherit;
  transition: all 0.2s;

  &:focus {
    outline: none;
    border-color: #667eea;
    box-shadow: 0 0 0 3px rgba(102, 126, 234, 0.1);
    background: #fafbfc;
  }

  &::placeholder {
    color: #bbb;
  }
}

.btn-send {
  padding: 10px 20px;
  background: linear-gradient(135deg, #667eea 0%, #a894c7 100%);
  color: white;
  border: none;
  border-radius: 6px;
  font-weight: 600;
  font-size: 14px;
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;

  &:hover {
    transform: translateY(-2px);
    box-shadow: 0 4px 12px rgba(102, 126, 234, 0.3);
  }

  &:active {
    transform: translateY(0);
  }
}

/* 成員列表 */
.members-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 60vh;
  overflow-y: auto;
}

.member-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  border-radius: 8px;
  transition: all 0.2s;
  background: #fafbfc;

  &:hover {
    background: #f0f2f5;
  }

  &.is-creator {
    background: linear-gradient(135deg, rgba(102, 126, 234, 0.1) 0%, rgba(168, 148, 199, 0.1) 100%);
    border: 1px solid rgba(102, 126, 234, 0.2);
  }
}

.member-avatar {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  flex-shrink: 0;
  object-fit: cover;
  border: 2px solid #e8e8e8;
  transition: all 0.2s;
}

.member-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
}

.member-name {
  font-size: 14px;
  font-weight: 600;
  color: #333;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.creator-badge {
  font-size: 12px;
  color: #667eea;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: fit-content;
}

.creator-badge :deep(svg) {
  width: 14px;
  height: 14px;
}

@media (max-width: 640px) {
  .chat-header {
    padding: 12px;
  }

  .header-right {
    gap: 6px;
  }

  .member-count {
    gap: 4px;
    padding: 4px;
    font-size: 12px;
  }

  .btn-rag-search {
    padding: 7px 10px;
    font-size: 12px;
  }

  .btn-icon-small {
    width: 30px;
    height: 30px;
  }
}

/* 右鍵菜單 */
.context-menu {
  position: fixed;
  background: white;
  border: 1px solid #ddd;
  border-radius: 6px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  z-index: 1000;
  min-width: 120px;
  overflow: hidden;
}

.context-item {
  padding: 10px 16px;
  cursor: pointer;
  transition: all 0.2s;
  font-size: 14px;
  color: #333;
  
  &:hover {
    background: #f5f5f5;
    color: #667eea;
  }
  
  &.danger {
    color: #ff4d4f;
    
    &:hover {
      background: #fff1f0;
    }
  }
}

/* 編輯消息 */
.edit-textarea {
  width: 100%;
  padding: 12px;
  border: 1px solid #d9d9d9;
  border-radius: 6px;
  font-family: inherit;
  font-size: 14px;
  line-height: 1.5;
  resize: vertical;
  min-height: 100px;
  transition: all 0.2s;

  &:focus {
    outline: none;
    border-color: #667eea;
    box-shadow: 0 0 0 3px rgba(102, 126, 234, 0.1);
    background: #fafbfc;
  }
}

.btn-primary,
.btn-secondary {
  padding: 10px 20px;
  border: none;
  border-radius: 6px;
  font-weight: 600;
  font-size: 14px;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-primary {
  background: linear-gradient(135deg, #667eea 0%, #a894c7 100%);
  color: white;

  &:hover {
    transform: translateY(-2px);
    box-shadow: 0 4px 12px rgba(102, 126, 234, 0.3);
  }
}

.btn-secondary {
  background: #f0f0f0;
  color: #666;

  &:hover {
    background: #e8e8e8;
  }
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translateY(20px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* 成員列表 */
.members-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 400px;
  overflow-y: auto;

  &::-webkit-scrollbar {
    width: 6px;
  }

  &::-webkit-scrollbar-track {
    background: transparent;
  }

  &::-webkit-scrollbar-thumb {
    background: #d9d9d9;
    border-radius: 3px;

    &:hover {
      background: #999;
    }
  }
}

.member-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  background: #f9fafb;
  border: 1px solid #e8e8e8;
  border-radius: 8px;
  transition: all 0.2s;

  &:hover {
    background: #f0f2f5;
    border-color: #d9d9d9;
  }
}

.member-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  flex-shrink: 0;
  object-fit: cover;
}

.member-name {
  font-size: 14px;
  font-weight: 500;
  color: #333;
}

/* 媒體相關樣式 */
.message-media {
  max-width: 300px;
  max-height: 300px;
  border-radius: 8px;
  margin-bottom: 4px;
  cursor: pointer;
  transition: all 0.2s;

  &:hover {
    transform: scale(1.05);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
  }
}

.message-text-content {
  word-break: break-word;
}

.input-controls {
  display: flex;
  align-items: center;
}

.file-input-hidden {
  display: none;
}

.btn-icon-input {
  width: 40px;
  height: 40px;
  border: 1px solid #d9d9d9;
  background: white;
  border-radius: 6px;
  cursor: pointer;
  font-size: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s;

  &:hover {
    border-color: #667eea;
    background: #f9fafb;
    color: #667eea;
  }

  &:active {
    transform: scale(0.95);
  }
}

.image-preview {
  padding: 12px 24px 0 24px;
  background: white;
  border-top: 1px solid #e8e8e8;
  display: flex;
  gap: 8px;
}

.preview-content {
  position: relative;
  display: inline-block;

  img,
  video {
    max-width: 100px;
    max-height: 100px;
    border-radius: 8px;
    border: 1px solid #d9d9d9;
  }

  .btn-clear-preview {
    position: absolute;
    top: -8px;
    right: -8px;
    width: 24px;
    height: 24px;
    border: none;
    background: #ff4d4f;
    color: white;
    border-radius: 50%;
    font-size: 12px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.2s;

    &:hover {
      background: #ff7875;
      transform: scale(1.1);
    }
  }
}

.btn-send:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.upload-progress-bar {
  padding: 12px 24px;
  background: white;
  border-top: 1px solid #e8e8e8;
}

.progress-wrapper {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.progress-info {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: #666;
}

.progress-text {
  font-weight: 500;
}

.progress-percent {
  font-weight: 600;
  color: #1890ff;
}

.progress-container {
  width: 100%;
  height: 6px;
  background: #f0f0f0;
  border-radius: 3px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, #1890ff, #52c41a);
  border-radius: 3px;
  transition: width 0.3s ease;
}

</style>
