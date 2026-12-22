import { ref, watch } from 'vue'
import { io, Socket } from 'socket.io-client'

const socketRef = ref<Socket | null>(null)
const isConnectedRef = ref(false)
let lastTokenRef: string | null = null
let isHandlingWsAuthFailure = false
type PendingJoinIntent =
  | { type: 'room'; userId: number; roomId: number; lastSeq: number }
  | { type: 'private'; userId: number; friendId: number; lastSeq: number }
let pendingJoinIntent: PendingJoinIntent | null = null
const connectListenerMap = new WeakMap<
  (recovered: boolean) => void,
  () => void
>()

const DEFAULT_ACK_TIMEOUT_MS = 8000
let wsLogEnabled = false
const WS_LOG_PREFIX = 'Socket:debug'

const wsLog = (message: string, details?: unknown) => {
  if (!wsLogEnabled) {
    return
  }

  if (typeof details === 'undefined') {
    console.info(`[${WS_LOG_PREFIX}] ${message}`)
    return
  }

  console.info(`[${WS_LOG_PREFIX}] ${message}`, details)
}

const getConnectedSocket = () => {
  if (socketRef.value && socketRef.value.connected) {
    return socketRef.value
  }
  return null
}

const emitIfConnected = (event: string, payload: any, options?: { volatile?: boolean }) => {
  const socket = getConnectedSocket()
  if (!socket) {
    wsLog('emit skipped: socket not connected', {
      event,
      hasSocket: Boolean(socketRef.value),
      connected: Boolean(socketRef.value?.connected)
    })
    console.warn(`[Socket] 尚未連線，略過事件: ${event}`)
    return false
  }

  // volatile：非可靠傳送模式。
  // 如果目前無法傳送事件，Socket.IO 允許直接丟棄，不會保留等待重新連線後補送。
  if (options?.volatile) {
    wsLog('emit volatile', {
      event,
      socketId: socket.id
    })
    socket.volatile.emit(event, payload)
    return true
  }

  wsLog('emit', {
    event,
    socketId: socket.id
  })
  
  // 一般事件傳送模式。
  // 如果 Socket 暫時斷線，事件會暫存在傳送佇列中，待重新連線後嘗試送出。
  // 注意：不代表伺服器一定收到或處理完成。
  socket.emit(event, payload)
  return true
}

/**
 * 封裝一個帶有 ACK 超時機制的 emit 函數，確保在指定時間內收到服務器的回應，否則視為失敗。
 * @param event - 事件名稱
 * @param payload - 發送的數據
 * @param timeoutMs - ACK 超時時間（默認 8000ms）
 * @returns Promise，成功時解析服務器回應的數據，失敗時拋出錯誤
*/
const emitWithAck = <T = any>(event: string, payload: any, timeoutMs = DEFAULT_ACK_TIMEOUT_MS): Promise<T> => {
  return new Promise((resolve, reject) => {
    const socket = getConnectedSocket()
    if (!socket) {
      wsLog('ack emit blocked: socket not connected', { event })
      reject(new Error('Socket 尚未連接'))
      return
    }

    const startedAt = Date.now()
    wsLog('ack emit start', {
      event,
      socketId: socket.id,
      timeoutMs
    })

    let settled = false

    const cleanup = () => {
      clearTimeout(fallbackTimer)
      socket.off('disconnect', onDisconnect)
    }

    const onDisconnect = (reason: string) => {
      if (settled) {
        return
      }

      settled = true
      cleanup()
      wsLog('ack emit disconnected', {
        event,
        socketId: socket.id,
        reason,
        elapsedMs: Date.now() - startedAt
      })
      reject(new Error(`${event} 傳送期間連線中斷`))
    }

    const fallbackTimeoutMs = timeoutMs + 1000

    const fallbackTimer = setTimeout(() => {
      if (settled) {
        return
      }

      settled = true
      cleanup()
      wsLog('ack emit client-timeout', {
        event,
        socketId: socket.id,
        elapsedMs: Date.now() - startedAt
      })
      reject(new Error(`${event} 客戶端逾時`))
    }, fallbackTimeoutMs)

    socket.on('disconnect', onDisconnect)

    // 以 Socket.IO 的 timeout 為主，本地超時僅作為最終保底。
    socket.timeout(timeoutMs).emit(event, payload, (error: Error | null, response: T) => {
      if (settled) {
        return
      }

      settled = true
      cleanup()

      if (error) {
        wsLog('ack emit failed', {
          event,
          socketId: socket.id,
          elapsedMs: Date.now() - startedAt,
          error: error?.message || 'unknown'
        })
        reject(new Error(`${event} ACK 超時或重試失敗`))
        return
      }

      wsLog('ack emit success', {
        event,
        socketId: socket.id,
        elapsedMs: Date.now() - startedAt
      })

      resolve(response)
    })
  })
}

export const useSocket = () => {
  const authStore = useAuthStore()
  const config = useRuntimeConfig()
  const router = useRouter()

  const socketUrl = config.public.socketUrl || 'http://127.0.0.1:3001'
  const wsDebugEnabled = Boolean(config.public.wsDebug)
  wsLogEnabled = wsDebugEnabled

  // 初始化 Socket 連接（WebSocket 優先；連線中斷時由 Socket.IO 負責重連）
  const initSocket = () => {
    const authStore = useAuthStore()
    const currentToken = authStore.token

    // 如果 socket 已存在但 token 變了（登出或切換帳號），斷開並重新連接
    if (socketRef.value && lastTokenRef && lastTokenRef !== currentToken) {
      wsLog('initSocket token changed, recreate socket', {
        hasSocket: true
      })
      wsLog('Token 變化，重新連接...')
      socketRef.value.disconnect()
      socketRef.value = null
    }

    if (socketRef.value) {
      if (!socketRef.value.connected) {
        wsLog('initSocket reusing disconnected socket, calling connect()', {
          socketId: socketRef.value.id || null
        })
        socketRef.value.connect()
      }

      wsLog('initSocket skipped: socket instance already exists', {
        connected: socketRef.value.connected,
        socketId: socketRef.value.id || null
      })
      return
    }

    // 使用 token 進行身份驗證，並設置重連選項
    socketRef.value = io(socketUrl, {
      auth: (cb) => {
        cb({
          token: authStore.token
        })
      },
      reconnection: true,
      reconnectionDelay: 1000, // 初始重連延遲時間 1 秒
      reconnectionDelayMax: 5000, // 最大重連延遲時間 5 秒
      reconnectionAttempts: 5 // 最大重連次數 5 次
    })

    lastTokenRef = currentToken

    socketRef.value.on('connect', () => {
      isConnectedRef.value = true
      wsLog('socket connected', {
        socketId: socketRef.value?.id || null,
        recovered: Boolean(socketRef.value?.recovered)
      })
      const isRecovered = Boolean(socketRef.value?.recovered)

      if (isRecovered) {
        wsLog('連線狀態恢復成功，斷線期間漏掉的事件將由 Socket.IO 補送')
      } else {
        wsLog('非恢復連線（首次連線或恢復失敗），維持既有 Snapshot + lastSeq 補償流程')
      }

      if (pendingJoinIntent) {
        const intent = pendingJoinIntent
        pendingJoinIntent = null

        if (intent.type === 'room') {
          wsLog('flush pending join_room', {
            userId: intent.userId,
            roomId: intent.roomId,
            lastSeq: intent.lastSeq,
            socketId: socketRef.value?.id || null
          })
          socketRef.value?.emit('join_room', {
            userId: intent.userId,
            roomId: intent.roomId,
            lastSeq: intent.lastSeq
          })
        } else {
          wsLog('flush pending join_private_chat', {
            userId: intent.userId,
            friendId: intent.friendId,
            lastSeq: intent.lastSeq,
            socketId: socketRef.value?.id || null
          })
          socketRef.value?.emit('join_private_chat', {
            userId: intent.userId,
            friendId: intent.friendId,
            lastSeq: intent.lastSeq
          })
        }
      }

      const engine = socketRef.value?.io.engine
      if (engine) {
        wsLog(`transport=${engine.transport.name}`)
        engine.once('upgrade', () => {
          wsLog(`transport 升級為 ${engine.transport.name}`)
        })
        engine.once('close', (reason: string) => {
          wsLog(`底層連線關閉: ${reason}`)
        })
      }
    })

    socketRef.value.on('connect_error', (error: any) => {
      isConnectedRef.value = false
      const errorCode = String(error?.data?.code || '')
      wsLog('socket connect_error', {
        message: error?.message || 'unknown',
        code: errorCode,
        data: error?.data,
        description: error?.description,
        context: error?.context
      })
      console.error('Socket 連線失敗(connect_error):', error?.message || error)
      wsLog('connect_error 詳細資訊', {
        code: errorCode,
        data: error?.data,
        description: error?.description,
        context: error?.context,
      })

      // 後端在握手中間件拒絕連線（token 缺失/過期)，走與 HTTP 401 一致的登出流程。
      const errorMessage = String(error?.message || '')
      const isUnauthorizedCode = errorCode === 'WS_AUTH_MISSING_TOKEN' || errorCode === 'WS_AUTH_INVALID_TOKEN'
      if (isUnauthorizedCode || errorMessage.includes('未授權')) {
        console.warn('[Socket] 驗證失敗，將清除登入狀態並導向登入頁')

        if (socketRef.value) {
          socketRef.value.disconnect()
          socketRef.value = null
        }

        if (!isHandlingWsAuthFailure) {
          isHandlingWsAuthFailure = true
          authStore.clearAuth()

          if (router.currentRoute.value.path !== '/login') {
            router.push('/login')
          }

          setTimeout(() => {
            isHandlingWsAuthFailure = false
          }, 300)
        }
      }
    })

    socketRef.value.on('disconnect', (reason: string, details?: any) => {
      isConnectedRef.value = false
      wsLog('socket disconnected', {
        reason,
        message: details?.message,
        description: details?.description,
        context: details?.context,
        socketId: socketRef.value?.id || null
      })
      wsLog('disconnect 詳細資訊', {
        message: details?.message,
        description: details?.description,
        context: details?.context,
      })

      if (reason === 'io server disconnect') {
        console.warn('[Socket] 伺服器主動斷線，如需重連請手動呼叫 initSocket/socket.connect()')
      }
    })

    socketRef.value.on('error', (error: any) => {
      console.error('Socket 錯誤:', error)
    })

    socketRef.value.io.on('error', (error: any) => {
      wsLog('manager error', {
        message: error?.message || 'unknown',
        description: error?.description,
        context: error?.context
      })
      console.error('Socket Manager 錯誤:', error?.message || error)
    })

    socketRef.value.io.on('reconnect_attempt', (attempt: number) => {
      wsLog(`嘗試重連 (${attempt})`)
    })

    socketRef.value.io.on('reconnect', (attempt: number) => {
      wsLog(`重連成功 (attempt=${attempt})`)
    })

    socketRef.value.io.on('reconnect_error', (error: any) => {
      wsLog('重連失敗', error?.message || error)
    })

    socketRef.value.io.on('reconnect_failed', () => {
      wsLog('已達重連上限，停止重連')
    })
  }

  // 斷開 Socket 連接
  const disconnectSocket = () => {
    if (socketRef.value) {
      socketRef.value.disconnect()
      socketRef.value = null
      isConnectedRef.value = false
      pendingJoinIntent = null
    }
  }

  const ensureSocketConnected = (timeoutMs: number = DEFAULT_ACK_TIMEOUT_MS) => {
    initSocket()

    const currentSocket = socketRef.value
    if (!currentSocket) {
      return Promise.reject(new Error('Socket 初始化失敗'))
    }

    if (currentSocket.connected) {
      return Promise.resolve()
    }

    currentSocket.connect()

    return new Promise<void>((resolve, reject) => {
      let settled = false

      const cleanup = () => {
        clearTimeout(timer)
        currentSocket.off('connect', onConnect)
        currentSocket.off('connect_error', onConnectError)
      }

      const onConnect = () => {
        if (settled) {
          return
        }

        settled = true
        cleanup()
        resolve()
      }

      const onConnectError = (error: any) => {
        if (settled) {
          return
        }

        settled = true
        cleanup()
        reject(new Error(error?.message || 'Socket 連線失敗'))
      }

      const timer = setTimeout(() => {
        if (settled) {
          return
        }

        settled = true
        cleanup()
        reject(new Error('Socket 連線逾時'))
      }, timeoutMs)

      currentSocket.on('connect', onConnect)
      currentSocket.on('connect_error', onConnectError)
    })
  }

  // Snapshot + WS：加入時帶上 lastSeq，讓後端先補發遺失事件再接即時流。
  const joinRoom = (userId: number, roomId: number, lastSeq: number = 0) => {
    wsLog('join_room requested', {
      userId,
      roomId,
      lastSeq,
      connected: Boolean(socketRef.value?.connected),
      socketId: socketRef.value?.id || null
    })

    const payload = { userId, roomId, lastSeq }
    const sent = emitIfConnected('join_room', payload)

    if (!sent) {
      pendingJoinIntent = {
        type: 'room',
        userId,
        roomId,
        lastSeq
      }
      wsLog('queue pending join_room', payload)
      initSocket()
      return
    }

    pendingJoinIntent = null
  }

  // 離開聊天室
  const leaveRoom = (roomId: number) => {
    if (pendingJoinIntent?.type === 'room' && pendingJoinIntent.roomId === roomId) {
      pendingJoinIntent = null
    }

    emitIfConnected('leave_room', { roomId })
  }

  // 發送消息（ACK）
  const sendMessage = async (
    userId: number,
    roomId: number,
    content: string,
    imageUrl?: string,
    replyToMessageId?: number | null
  ) => {
    await ensureSocketConnected()

    return emitWithAck<{ success: boolean; message?: string; event?: any }>('send_message', {
      userId,
      roomId,
      content,
      imageUrl,
      replyToMessageId
    })
  }

  // 編輯消息（ACK）
  const updateMessage = async (roomId: number, messageId: number, content: string) => {
    return emitWithAck<{ success: boolean; message?: string; event?: any }>('update_message', { roomId, messageId, content })
  }

  // 刪除消息（ACK）
  const deleteMessage = async (roomId: number, messageId: number) => {
    return emitWithAck<{ success: boolean; message?: string; event?: any }>('delete_message', { roomId, messageId })
  }

  // 監聽消息
  const onReceiveMessage = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('receive_message', callback)
    }
  }

  const onRoomMissedMessages = (callback: (data: any[]) => void) => {
    if (socketRef.value) {
      socketRef.value.on('room_missed_messages', callback)
    }
  }

  const onMessageUpdated = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('message_updated', callback)
    }
  }

  const onMessageDeleted = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('message_deleted', callback)
    }
  }

  // 股票 AI 透過此事件通知 FinMind 查詢／回覆整理中的暫態狀態。
  const onStockAiStatus = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('stock_ai_status', callback)
    }
  }

  // 監聽使用者加入
  const onUserJoined = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('user_joined', callback)
    }
  }

  // 監聽使用者離開
  const onUserLeft = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('user_left', callback)
    }
  }

  // 移除監聽
  const offReceiveMessage = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('receive_message', callback)
        return
      }

      socketRef.value.off('receive_message')
    }
  }

  const offRoomMissedMessages = (callback?: (data: any[]) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('room_missed_messages', callback)
        return
      }

      socketRef.value.off('room_missed_messages')
    }
  }

  const offMessageUpdated = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('message_updated', callback)
        return
      }

      socketRef.value.off('message_updated')
    }
  }

  const offMessageDeleted = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('message_deleted', callback)
        return
      }

      socketRef.value.off('message_deleted')
    }
  }

  const offStockAiStatus = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('stock_ai_status', callback)
        return
      }

      socketRef.value.off('stock_ai_status')
    }
  }

  const onConnect = (callback: (recovered: boolean) => void) => {
    if (socketRef.value) {
  
      // 每次呼叫 onConnect() 都會建立一個新的函式實例。
      // 透過 JavaScript 閉包（Closure），記住當次傳入的 callback。
      // 因此不同呼叫者（A、B、C）會有各自獨立的 wrappedListener。
      const wrappedListener = () => {
        callback(Boolean(socketRef.value?.recovered))
      }

      connectListenerMap.set(callback, wrappedListener)
      socketRef.value.on('connect', wrappedListener)
    }
  }

  const offConnect = (callback?: (recovered: boolean) => void) => {
    if (socketRef.value) {
      if (callback) {
        const wrappedListener = connectListenerMap.get(callback)
        if (wrappedListener) {
          socketRef.value.off('connect', wrappedListener)
          connectListenerMap.delete(callback)
        }
        return
      }

      socketRef.value.off('connect')
    }
  }

  // ==================== 私聊功能 ====================

  // 設置用戶ID（連接時調用）
  const setUserId = (userId: number) => {
    emitIfConnected('set_user_id', userId)
  }

  // 加入私聊對話
  const joinPrivateChat = (userId: number, friendId: number) => {
    joinPrivateChatWithSeq(userId, friendId, 0)
  }

  const joinPrivateChatWithSeq = (userId: number, friendId: number, lastSeq: number = 0) => {
    // Snapshot + WS：私聊重入時使用 lastSeq 續傳未收消息。
    wsLog('join_private_chat requested', {
      userId,
      friendId,
      lastSeq,
      connected: Boolean(socketRef.value?.connected),
      socketId: socketRef.value?.id || null
    })

    const payload = { userId, friendId, lastSeq }
    const sent = emitIfConnected('join_private_chat', payload)

    if (!sent) {
      pendingJoinIntent = {
        type: 'private',
        userId,
        friendId,
        lastSeq
      }
      wsLog('queue pending join_private_chat', payload)
      initSocket()
      return
    }

    pendingJoinIntent = null
  }

  const leavePrivateChat = (friendId: number) => {
    if (pendingJoinIntent?.type === 'private' && pendingJoinIntent.friendId === friendId) {
      pendingJoinIntent = null
    }

    emitIfConnected('leave_private_chat', { friendId })
  }

  // 針對非關鍵即時事件使用（例如輸入中狀態），斷線時不緩衝。
  const emitVolatile = (event: string, payload: any) => {
    return emitIfConnected(event, payload, { volatile: true })
  }

  // 發送私聊消息（ACK）
  const sendPrivateMessage = async (
    userId: number,
    friendId: number,
    content: string,
    imageUrl?: string,
    replyToMessageId?: number | null
  ) => {
    await ensureSocketConnected()

    return emitWithAck<{ success: boolean; message?: string; event?: any }>('send_private_message', {
      userId,
      friendId,
      content,
      imageUrl,
      replyToMessageId
    })
  }

  // 編輯私聊消息（ACK）
  const updatePrivateMessage = async (userId: number, friendId: number, messageId: number, content: string) => {
    await ensureSocketConnected()

    return emitWithAck<{ success: boolean; message?: string; event?: any }>('update_private_message', { userId, friendId, messageId, content })
  }

  // 刪除私聊消息（ACK）
  const deletePrivateMessage = async (userId: number, friendId: number, messageId: number) => {
    await ensureSocketConnected()

    return emitWithAck<{ success: boolean; message?: string; event?: any }>('delete_private_message', { userId, friendId, messageId })
  }

  // 監聽接收私聊消息
  const onReceivePrivateMessage = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('receive_private_message', callback)
    }
  }

  // 監聽私聊消息接收通知
  const onPrivateMessageReceived = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('private_message_received', callback)
    }
  }

  // 監聽私聊消息被標記為已讀
  const onPrivateMessagesRead = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('private_messages_read', callback)
    }
  }

  const onFriendDataChanged = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('friend_data_changed', callback)
    }
  }

  const onPrivateMissedMessages = (callback: (data: any[]) => void) => {
    if (socketRef.value) {
      socketRef.value.on('private_missed_messages', callback)
    }
  }

  const onPrivateMessageUpdated = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('private_message_updated', callback)
    }
  }

  const onPrivateMessageDeleted = (callback: (data: any) => void) => {
    if (socketRef.value) {
      socketRef.value.on('private_message_deleted', callback)
    }
  }

  // 移除私聊監聽
  const offReceivePrivateMessage = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('receive_private_message', callback)
        return
      }

      socketRef.value.off('receive_private_message')
    }
  }

  const offPrivateMessageReceived = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('private_message_received', callback)
        return
      }

      socketRef.value.off('private_message_received')
    }
  }

  const offPrivateMessagesRead = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('private_messages_read', callback)
        return
      }

      socketRef.value.off('private_messages_read')
    }
  }

  const offFriendDataChanged = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('friend_data_changed', callback)
        return
      }

      socketRef.value.off('friend_data_changed')
    }
  }

  const offPrivateMissedMessages = (callback?: (data: any[]) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('private_missed_messages', callback)
        return
      }

      socketRef.value.off('private_missed_messages')
    }
  }

  const offPrivateMessageUpdated = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('private_message_updated', callback)
        return
      }

      socketRef.value.off('private_message_updated')
    }
  }

  const offPrivateMessageDeleted = (callback?: (data: any) => void) => {
    if (socketRef.value) {
      if (callback) {
        socketRef.value.off('private_message_deleted', callback)
        return
      }

      socketRef.value.off('private_message_deleted')
    }
  }

  return {
    socket: socketRef,
    isConnected: isConnectedRef,
    initSocket,
    disconnectSocket,
    joinRoom,
    leaveRoom,
    sendMessage,
    updateMessage,
    deleteMessage,
    onReceiveMessage,
    onRoomMissedMessages,
    onMessageUpdated,
    onMessageDeleted,
    onStockAiStatus,
    onUserJoined,
    onUserLeft,
    offReceiveMessage,
    offRoomMissedMessages,
    offMessageUpdated,
    offMessageDeleted,
    offStockAiStatus,
    onConnect,
    offConnect,
    setUserId,
    joinPrivateChat,
    joinPrivateChatWithSeq,
    leavePrivateChat,
    emitVolatile,
    sendPrivateMessage,
    updatePrivateMessage,
    deletePrivateMessage,
    onReceivePrivateMessage,
    onPrivateMessageReceived,
    onPrivateMessagesRead,
    onFriendDataChanged,
    onPrivateMissedMessages,
    onPrivateMessageUpdated,
    onPrivateMessageDeleted,
    offReceivePrivateMessage,
    offPrivateMessageReceived,
    offPrivateMessagesRead,
    offFriendDataChanged,
    offPrivateMissedMessages,
    offPrivateMessageUpdated,
    offPrivateMessageDeleted
  }
}
