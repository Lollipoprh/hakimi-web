// 已保存媒体（生成图片 / 音频）的持久化层。
// 只保存「用户希望留下」的媒体：模型生成的图片、工具产出的可复用结果。
// 识别用的临时图片/音频由 Agent Loop 在请求结束后释放，不进入这里。

import type { ImageSource } from './message-image'
import {
  MEDIA_SESSION_INDEX,
  MEDIA_STORE,
  openLocalDb,
  requestResult,
  txDone,
} from './local-db'

export type SavedMediaKind = 'image' | 'audio'

export interface SavedMediaRecord {
  id: string
  sessionId: string
  /** 产生这条媒体的会话消息；用户上传与模型产出都会写入 */
  messageId?: string
  kind: SavedMediaKind
  mimeType: string
  /** data URL（base64），单体已由上游限制体积 */
  dataUrl: string
  source: ImageSource
  /** 原始文件名或工具名，清理后用作 [文件名] 占位符 */
  name?: string
  width?: number
  height?: number
  bytes?: number
  /** 240px WebP data URL，随消息记录冗余一份，避免气泡异步闪烁 */
  thumbnail?: string
  /** 生成时使用的提示词或工具名，便于在列表里辨认 */
  label?: string
  createdAt: number
  lastUsedAt: number
}

export interface MediaSaveLimits {
  /** 最多保留多少张图片 */
  images: number
  /** 最多保留多少条音频 */
  audio: number
}

export const MEDIA_LIMITS_KEY = 'mediaSaveLimits'

export const DEFAULT_MEDIA_LIMITS: MediaSaveLimits = { images: 50, audio: 10 }

export async function loadMediaLimits(): Promise<MediaSaveLimits> {
  const stored = await chrome.storage.local.get(MEDIA_LIMITS_KEY)
  const raw = stored[MEDIA_LIMITS_KEY]
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_MEDIA_LIMITS }
  const record = raw as Record<string, unknown>
  return {
    images: normalizeLimit(record.images, DEFAULT_MEDIA_LIMITS.images),
    audio: normalizeLimit(record.audio, DEFAULT_MEDIA_LIMITS.audio),
  }
}

export async function saveMediaLimits(limits: MediaSaveLimits): Promise<void> {
  await chrome.storage.local.set({
    [MEDIA_LIMITS_KEY]: {
      images: normalizeLimit(limits.images, DEFAULT_MEDIA_LIMITS.images),
      audio: normalizeLimit(limits.audio, DEFAULT_MEDIA_LIMITS.audio),
    },
  })
}

function normalizeLimit(value: unknown, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return fallback
  // 0 表示不保存；上限 500 防止误填过大值
  return Math.min(Math.max(Math.floor(num), 0), 500)
}

/** 媒体 id：同一会话内单调递增即可，用时间戳 + 随机后缀避免碰撞 */
function createMediaId(): string {
  return `media-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 保存一批媒体，返回写入后的完整记录（含生成的 id）。
 * 图片的数量/字节上限由会话层处理（需要同步回写消息占位符）；
 * 音频仍按全局上限淘汰最旧记录。
 */
export async function saveMediaRecords(
  items: Array<Omit<SavedMediaRecord, 'id' | 'createdAt' | 'lastUsedAt'>>,
): Promise<SavedMediaRecord[]> {
  if (items.length === 0) return []

  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readwrite')
  const store = tx.objectStore(MEDIA_STORE)
  const now = Date.now()
  const records = items.map((item) => ({
    ...item,
    id: createMediaId(),
    createdAt: now,
    lastUsedAt: now,
  }))

  for (const record of records) store.put(record)
  await txDone(tx)
  return records
}

/** 读取单条媒体；已被清理时返回 null */
export async function getSavedMedia(id: string): Promise<SavedMediaRecord | null> {
  if (!id) return null
  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readonly')
  const record = await requestResult<SavedMediaRecord | undefined>(
    tx.objectStore(MEDIA_STORE).get(id) as IDBRequest<SavedMediaRecord | undefined>,
  )
  await txDone(tx)
  return record ?? null
}

/** 一个会话的全部媒体，按创建时间升序 */
export async function listSessionMedia(sessionId: string): Promise<SavedMediaRecord[]> {
  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readonly')
  const store = tx.objectStore(MEDIA_STORE)
  const index = store.index(MEDIA_SESSION_INDEX)
  const records = await requestResult<SavedMediaRecord[]>(
    index.getAll(IDBKeyRange.only(sessionId)) as IDBRequest<SavedMediaRecord[]>,
  )
  await txDone(tx)
  return records.sort((a, b) => a.createdAt - b.createdAt)
}

/** 删除单条媒体 */
export async function deleteSavedMediaRecord(id: string): Promise<void> {
  if (!id) return
  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readwrite')
  tx.objectStore(MEDIA_STORE).delete(id)
  await txDone(tx)
}

/** 删除一个会话的全部媒体（删会话 / 清空会话时调用） */
export async function deleteSessionMedia(sessionId: string): Promise<void> {
  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readwrite')
  const store = tx.objectStore(MEDIA_STORE)
  await new Promise<void>((resolve, reject) => {
    const request = store.index(MEDIA_SESSION_INDEX).openKeyCursor(IDBKeyRange.only(sessionId))
    request.onerror = () => reject(request.error ?? new Error('读取媒体索引失败'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve()
        return
      }
      store.delete(cursor.primaryKey)
      cursor.continue()
    }
  })
  await txDone(tx)
}

/** 按创建时间升序列出已保存媒体；不传 sessionId 时返回全部 */
export async function listSavedMedia(sessionId?: string): Promise<SavedMediaRecord[]> {
  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readonly')
  const store = tx.objectStore(MEDIA_STORE)
  const records = await requestResult(store.getAll() as IDBRequest<SavedMediaRecord[]>)
  await txDone(tx)

  return records
    .filter((item) => (sessionId ? item.sessionId === sessionId : true))
    .sort((a, b) => a.createdAt - b.createdAt)
}

export async function deleteSavedMedia(id: string): Promise<void> {
  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readwrite')
  tx.objectStore(MEDIA_STORE).delete(id)
  await txDone(tx)
}

export async function clearSavedMedia(kind?: SavedMediaKind): Promise<void> {
  // 先读后写：在同一事务里再开读事务会与 readwrite 互相等待
  const remaining =
    kind === undefined ? [] : (await listSavedMedia()).filter((item) => item.kind !== kind)

  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readwrite')
  const store = tx.objectStore(MEDIA_STORE)
  store.clear()
  for (const item of remaining) store.put(item)
  await txDone(tx)
}
