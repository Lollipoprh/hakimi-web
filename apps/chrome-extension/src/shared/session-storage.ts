// 会话与消息的 IndexedDB 持久化
//
// 一个会话对应 Side Panel 里的一段连续对话；任务日志通过 sessionId 与之关联。
// 只持久化已结束的消息（complete/error/cancelled），流式中间态不落盘。

import { clearChatMessages, loadChatMessages } from './chat-storage'
import type { MessageImage } from './message-image'
import type { SelectionQuote } from './selection'
import {
  MESSAGE_SESSION_INDEX,
  MESSAGE_STORE,
  SESSION_STORE,
  deleteByIndex,
  openLocalDb,
  requestResult,
  txDone,
} from './local-db'

export const ACTIVE_SESSION_STORAGE_KEY = 'activeSessionId'
export const DEFAULT_SESSION_TITLE = '新会话'

const TITLE_MAX_CHARS = 30

export type SessionRole = 'user' | 'assistant'
export type SessionMessageStatus = 'complete' | 'error' | 'cancelled'

export interface SessionRecord {
  sessionId: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
  /** 会话内所有请求累计的输入 token */
  inputTokens?: number
  /** 会话内所有请求累计的输出 token */
  outputTokens?: number
  /** 会话摘要：历史过长时由 /compact 生成，只在请求中注入，不删除界面消息 */
  digest?: string
  /** 摘要的估算 token 数，用于预算提示 */
  digestTokens?: number
  /** 最近一次压缩时间 */
  compactedAt?: number
  /** 摘要覆盖到的最后一条消息；历史从它之后开始取，避免摘要与历史重复计费 */
  digestThroughMessageId?: string
  /** 当前上下文的估算 token 占用；/compact 后立即下降，用于进度条 */
  contextTokens?: number
  /** 本会话产出的文件（只存元数据，最新的在后面） */
  artifacts?: SessionArtifact[]
}

/**
 * 会话产物的描述信息。
 * 只存文件名、大小、下载任务 id 与时间，**不存内容**：
 * 文件本体已经在系统下载目录里，重复保存只会白占存储。
 */
export interface SessionArtifact {
  /** 相对下载目录的路径，例如 notes/todo.md */
  name: string
  /** chrome.downloads 的任务 id，用于「在文件夹中显示」 */
  downloadId?: number
  /** 写入的字节数 */
  bytes?: number
  createdAt: number
}

/** 每个会话最多保留的产物条数：只存元数据，但仍要防止无限增长 */
const ARTIFACT_LIMIT = 50

export interface SessionMessageRecord {
  id: string
  sessionId: string
  role: SessionRole
  content: string
  status: SessionMessageStatus
  createdAt: number
  error?: string
  /** 指令回执卡片；持久化并在界面展示，但永不进入模型请求 */
  kind?: 'notice'
  /**
   * 这条助手回复对应的运行任务 id。
   * 用来在刷新后从任务日志里重新装配「执行记录」，旧记录没有该字段。
   */
  taskId?: string
  /** 消息附带的图片；缩略图随消息存，原图在媒体仓 */
  images?: MessageImage[]
  /** 用户从页面带入的引用块；只读展示，发送时拼进模型请求 */
  quote?: SelectionQuote
}

/** 新建空白会话 */
export async function createSession(): Promise<SessionRecord> {
  const db = await openLocalDb()
  const now = Date.now()
  const session: SessionRecord = {
    sessionId: crypto.randomUUID(),
    title: DEFAULT_SESSION_TITLE,
    createdAt: now,
    updatedAt: now,
    messageCount: 0,
    inputTokens: 0,
    outputTokens: 0,
  }
  const tx = db.transaction(SESSION_STORE, 'readwrite')
  tx.objectStore(SESSION_STORE).put(session)
  await txDone(tx)
  return session
}

/** 全部会话，最近更新的在前 */
export async function listSessions(): Promise<SessionRecord[]> {
  const db = await openLocalDb()
  const tx = db.transaction(SESSION_STORE, 'readonly')
  const records = await requestResult<SessionRecord[]>(
    tx.objectStore(SESSION_STORE).getAll() as IDBRequest<SessionRecord[]>,
  )
  return records.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 读取一个会话的全部消息，按时间升序 */
export async function loadSessionMessages(sessionId: string): Promise<SessionMessageRecord[]> {
  const db = await openLocalDb()
  const tx = db.transaction(MESSAGE_STORE, 'readonly')
  const records = await requestResult<SessionMessageRecord[]>(
    tx.objectStore(MESSAGE_STORE).index(MESSAGE_SESSION_INDEX).getAll(
      IDBKeyRange.only(sessionId),
    ) as IDBRequest<SessionMessageRecord[]>,
  )
  return records.sort((a, b) => a.createdAt - b.createdAt)
}

/**
 * 追加一条已结束的消息，并同步会话的标题、更新时间与消息数。
 * 相同 id 重复写入不会重复计数。
 */
export async function appendSessionMessage(
  sessionId: string,
  message: SessionMessageRecord,
): Promise<void> {
  const db = await openLocalDb()
  const now = Date.now()
  const tx = db.transaction([SESSION_STORE, MESSAGE_STORE], 'readwrite')
  const sessionStore = tx.objectStore(SESSION_STORE)
  const messageStore = tx.objectStore(MESSAGE_STORE)

  const session = await requestResult<SessionRecord | undefined>(
    sessionStore.get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  const alreadyStored = await requestResult<SessionMessageRecord | undefined>(
    messageStore.get(message.id) as IDBRequest<SessionMessageRecord | undefined>,
  )
  messageStore.put({ ...message, sessionId })

  if (session) {
    const firstImage = message.images?.[0]
    const firstImageName = firstImage
      ? firstImage.kind === 'remote'
        ? firstImage.alt ?? firstImage.url
        : firstImage.name
      : ''
    const fallbackTitle = message.content || message.quote?.text.trim() || firstImageName
    const nextTitle =
      session.title === DEFAULT_SESSION_TITLE && message.role === 'user' && fallbackTitle
        ? deriveTitle(fallbackTitle)
        : session.title
    sessionStore.put({
      ...session,
      title: nextTitle,
      updatedAt: now,
      messageCount: alreadyStored ? session.messageCount : session.messageCount + 1,
    })
  }

  await txDone(tx)
}

/**
 * 覆盖一条消息的图片引用。
 * 图片被会话上限淘汰时，用它把消息里的原图条目替换成 [文件名] 占位。
 */
export async function updateSessionMessageImages(
  messageId: string,
  images: MessageImage[],
): Promise<void> {
  const db = await openLocalDb()
  const tx = db.transaction(MESSAGE_STORE, 'readwrite')
  const store = tx.objectStore(MESSAGE_STORE)
  const existing = await requestResult<SessionMessageRecord | undefined>(
    store.get(messageId) as IDBRequest<SessionMessageRecord | undefined>,
  )
  if (existing) store.put({ ...existing, images })
  await txDone(tx)
}


export interface SessionRemovalResult {
  /** 删除并修复后的会话记录；会话不存在时为 null */
  session: SessionRecord | null
  /** 摘要游标落在被删消息上，摘要已一并清空 */
  digestCleared: boolean
}

export interface SessionRemovalOptions {
  /**
   * 被删用户消息原本会生成的自动标题。
   * 只有会话标题恰好是它时才重置，避免覆盖用户手动改过的会话名。
   */
  autoTitle?: string
}

/**
 * 计算删除消息后的会话记录：重算消息数、修复摘要游标、必要时恢复默认标题。
 * 抽成纯函数便于单测；调用方保证 remaining 已排除被删消息。
 */
export function planSessionRemoval(
  session: SessionRecord,
  remaining: readonly SessionMessageRecord[],
  deletedIds: ReadonlySet<string>,
  options: SessionRemovalOptions = {},
): SessionRecord {
  const next: SessionRecord = { ...session, messageCount: remaining.length }
  if (session.digestThroughMessageId && deletedIds.has(session.digestThroughMessageId)) {
    next.digest = undefined
    next.digestTokens = undefined
    next.compactedAt = undefined
    next.digestThroughMessageId = undefined
  }
  if (
    !remaining.some((message) => message.role === 'user') &&
    options.autoTitle !== undefined &&
    session.title === options.autoTitle
  ) {
    next.title = DEFAULT_SESSION_TITLE
  }
  return next
}

/**
 * 批量删除消息并修复会话元数据。
 *
 * 撤销整轮对话与「重新生成」共用。删掉的消息可能正好是摘要游标：
 * 摘要覆盖的是游标及更早的内容，游标没了就必须清空摘要，
 * 否则下一轮会把摘要和它已经覆盖过的历史一起发给模型。
 * 被删消息如果决定了自动标题，也在会话里没有用户消息时恢复默认标题。
 */
export async function deleteSessionMessages(
  sessionId: string,
  messageIds: readonly string[],
  options: SessionRemovalOptions = {},
): Promise<SessionRemovalResult> {
  if (messageIds.length === 0) {
    return { session: await getSession(sessionId), digestCleared: false }
  }

  const db = await openLocalDb()
  const ids = new Set(messageIds)
  const tx = db.transaction([SESSION_STORE, MESSAGE_STORE], 'readwrite')
  const sessionStore = tx.objectStore(SESSION_STORE)
  const messageStore = tx.objectStore(MESSAGE_STORE)

  const session = await requestResult<SessionRecord | undefined>(
    sessionStore.get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  for (const messageId of ids) messageStore.delete(messageId)

  // 同一个事务里的读取能看到上面的删除，用剩余消息重算计数，
  // 比逐条减一更耐得住「记录本来就不存在」的情况
  const remaining = await requestResult<SessionMessageRecord[]>(
    messageStore.index(MESSAGE_SESSION_INDEX).getAll(
      IDBKeyRange.only(sessionId),
    ) as IDBRequest<SessionMessageRecord[]>,
  )

  const digestCleared = Boolean(
    session?.digestThroughMessageId && ids.has(session.digestThroughMessageId),
  )

  let updated: SessionRecord | null = session ?? null
  if (session) {
    const next = planSessionRemoval(session, remaining, ids, options)
    sessionStore.put(next)
    updated = next
  }

  await txDone(tx)
  return { session: updated, digestCleared }
}

/**
 * 删除单条消息并同步消息计数。
 * 目前只用于「重新生成」：把上一次的回答从会话里去掉，再重跑同一个问题。
 */
export async function deleteSessionMessage(
  sessionId: string,
  messageId: string,
): Promise<void> {
  await deleteSessionMessages(sessionId, [messageId])
}

/**
 * 追加一条会话产物（只存元数据）。
 * 不动 updatedAt：产物是某轮任务的副产品，不该把会话顶到列表最前。
 * 同名产物保留最后一条，避免「覆盖保存」时列表里堆一串同名文件。
 */
export async function appendSessionArtifact(
  sessionId: string,
  artifact: SessionArtifact,
): Promise<void> {
  const db = await openLocalDb()
  const tx = db.transaction(SESSION_STORE, 'readwrite')
  const store = tx.objectStore(SESSION_STORE)
  const session = await requestResult<SessionRecord | undefined>(
    store.get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  if (!session) {
    await txDone(tx)
    return
  }

  const previous = (session.artifacts ?? []).filter((item) => item.name !== artifact.name)
  store.put({
    ...session,
    artifacts: [...previous, artifact].slice(-ARTIFACT_LIMIT),
  })
  await txDone(tx)
}

/** 清空会话消息但保留会话本身 */
export async function clearSessionMessages(sessionId: string): Promise<void> {  const db = await openLocalDb()
  const tx = db.transaction([SESSION_STORE, MESSAGE_STORE], 'readwrite')
  const sessionStore = tx.objectStore(SESSION_STORE)

  const session = await requestResult<SessionRecord | undefined>(
    sessionStore.get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  if (session) {
    sessionStore.put({
      ...session,
      title: DEFAULT_SESSION_TITLE,
      messageCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      digest: undefined,
      digestTokens: undefined,
      compactedAt: undefined,
      digestThroughMessageId: undefined,
      contextTokens: 0,
      updatedAt: Date.now(),
    })
  }
  await deleteByIndex(tx.objectStore(MESSAGE_STORE), MESSAGE_SESSION_INDEX, sessionId)

  await txDone(tx)
}

/** 删除会话及其全部消息 */
export async function deleteSession(sessionId: string): Promise<void> {
  const db = await openLocalDb()
  const tx = db.transaction([SESSION_STORE, MESSAGE_STORE], 'readwrite')
  tx.objectStore(SESSION_STORE).delete(sessionId)
  await deleteByIndex(tx.objectStore(MESSAGE_STORE), MESSAGE_SESSION_INDEX, sessionId)
  await txDone(tx)
}

/**
 * 累加会话的 token 用量。
 * 不更新 updatedAt：用量变化不应改变会话在列表中的排序。
 */
export async function addSessionUsage(
  sessionId: string,
  inputTokens: number,
  outputTokens: number,
): Promise<void> {
  if (!inputTokens && !outputTokens) return

  const db = await openLocalDb()
  const tx = db.transaction(SESSION_STORE, 'readwrite')
  const store = tx.objectStore(SESSION_STORE)
  const session = await requestResult<SessionRecord | undefined>(
    store.get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  if (session) {
    store.put({
      ...session,
      inputTokens: (session.inputTokens ?? 0) + inputTokens,
      outputTokens: (session.outputTokens ?? 0) + outputTokens,
    })
  }
  await txDone(tx)
}

/** 读取单个会话；不存在时返回 null */
export async function getSession(sessionId: string): Promise<SessionRecord | null> {
  const db = await openLocalDb()
  const tx = db.transaction(SESSION_STORE, 'readonly')
  const record = await requestResult<SessionRecord | undefined>(
    tx.objectStore(SESSION_STORE).get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  return record ?? null
}

/**
 * 重命名会话。
 * 刻意不动 updatedAt：改名是元数据操作，不应该把这个会话顶到列表最前面。
 */
export async function renameSession(sessionId: string, title: string): Promise<void> {
  const trimmed = title.trim()
  if (!trimmed) return
  const db = await openLocalDb()
  const tx = db.transaction(SESSION_STORE, 'readwrite')
  const store = tx.objectStore(SESSION_STORE)
  const existing = await requestResult<SessionRecord | undefined>(
    store.get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  if (existing) store.put({ ...existing, title: trimmed })
  await txDone(tx)
}

/**
 * 写入会话摘要（/compact 的结果）。
 * 只影响请求装配，不删除任何界面消息。
 */
export async function saveSessionDigest(
  sessionId: string,
  input: {
    digest: string
    digestTokens?: number
    digestThroughMessageId?: string
  },
): Promise<void> {
  const db = await openLocalDb()
  const tx = db.transaction(SESSION_STORE, 'readwrite')
  const store = tx.objectStore(SESSION_STORE)
  const session = await requestResult<SessionRecord | undefined>(
    store.get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  if (session) {
    store.put({
      ...session,
      digest: input.digest,
      digestTokens: input.digestTokens,
      digestThroughMessageId: input.digestThroughMessageId,
      compactedAt: Date.now(),
    })
  }
  await txDone(tx)
}

/** 更新当前上下文占用估算，供进度条在压缩后立即下降 */
export async function saveSessionContextTokens(sessionId: string, tokens: number): Promise<void> {
  const db = await openLocalDb()
  const tx = db.transaction(SESSION_STORE, 'readwrite')
  const store = tx.objectStore(SESSION_STORE)
  const session = await requestResult<SessionRecord | undefined>(
    store.get(sessionId) as IDBRequest<SessionRecord | undefined>,
  )
  if (session) {
    store.put({ ...session, contextTokens: Math.max(0, Math.floor(tokens)) })
  }
  await txDone(tx)
}

export async function getActiveSessionId(): Promise<string | null> {
  const stored = await chrome.storage.local.get(ACTIVE_SESSION_STORAGE_KEY)
  const value = stored[ACTIVE_SESSION_STORAGE_KEY]
  return typeof value === 'string' ? value : null
}

export async function setActiveSessionId(sessionId: string): Promise<void> {
  await chrome.storage.local.set({ [ACTIVE_SESSION_STORAGE_KEY]: sessionId })
}

/**
 * Side Panel 启动时调用：保证至少有一个会话。
 * 首次升级时把 chrome.storage.local 里的旧聊天记录迁移为一个会话。
 */
export async function ensureSessions(): Promise<{
  sessions: SessionRecord[]
  activeSessionId: string
}> {
  let sessions = await listSessions()

  if (sessions.length === 0) {
    sessions = await migrateLegacyMessages()
  }
  if (sessions.length === 0) {
    sessions = [await createSession()]
  }

  const storedId = await getActiveSessionId()
  const activeSessionId =
    sessions.find((session) => session.sessionId === storedId)?.sessionId ?? sessions[0].sessionId
  if (activeSessionId !== storedId) await setActiveSessionId(activeSessionId)

  return { sessions, activeSessionId }
}

async function migrateLegacyMessages(): Promise<SessionRecord[]> {
  const legacy = await loadChatMessages()
  if (legacy.length === 0) return []

  const session: SessionRecord = {
    sessionId: crypto.randomUUID(),
    title: deriveTitle(
      legacy.find((message) => message.role === 'user')?.content ?? DEFAULT_SESSION_TITLE,
    ),
    createdAt: legacy[0].createdAt,
    updatedAt: legacy[legacy.length - 1].createdAt,
    messageCount: legacy.length,
  }

  const db = await openLocalDb()
  const tx = db.transaction([SESSION_STORE, MESSAGE_STORE], 'readwrite')
  tx.objectStore(SESSION_STORE).put(session)
  const messageStore = tx.objectStore(MESSAGE_STORE)
  for (const message of legacy) {
    messageStore.put({
      id: message.id,
      sessionId: session.sessionId,
      role: message.role,
      content: message.content,
      status: 'complete',
      createdAt: message.createdAt,
    } satisfies SessionMessageRecord)
  }
  await txDone(tx)

  await clearChatMessages()
  return [session]
}

function deriveTitle(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (!collapsed) return DEFAULT_SESSION_TITLE
  return collapsed.length > TITLE_MAX_CHARS
    ? `${collapsed.slice(0, TITLE_MAX_CHARS)}…`
    : collapsed
}

/**
 * 用户消息自动生成的会话标题。
 * 撤销把最后一轮（也是唯一一轮）删空时，用它判断标题是不是自动来的：
 * 手动改过的标题不该被撤销顺手覆盖掉。
 */
export function deriveSessionTitle(text: string): string {
  return deriveTitle(text)
}
