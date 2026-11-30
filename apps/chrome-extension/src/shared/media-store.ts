// 已保存媒体（生成图片 / 音频）的持久化层。
// 只保存「用户希望留下」的媒体：模型生成的图片、工具产出的可复用结果。
// 识别用的临时图片/音频由 Agent Loop 在请求结束后释放，不进入这里。

import {
  MEDIA_STORE,
  openLocalDb,
  requestResult,
  txDone,
} from './local-db'

export type SavedMediaKind = 'image' | 'audio'

export interface SavedMediaRecord {
  id: string
  sessionId: string
  kind: SavedMediaKind
  mimeType: string
  /** data URL（base64），单体已由上游限制体积 */
  dataUrl: string
  source: 'generated' | 'tool'
  /** 生成时使用的提示词或工具名，便于在列表里辨认 */
  label?: string
  createdAt: number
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
 * 保存一批媒体，并按上限淘汰最旧的记录。
 * 返回实际保存的条数（上限为 0 时直接返回 0，不写入）。
 */
export async function saveMediaBatch(
  items: Array<Omit<SavedMediaRecord, 'id' | 'createdAt'>>,
  limits: MediaSaveLimits,
): Promise<number> {
  if (items.length === 0) return 0

  const accepted = items.filter((item) =>
    item.kind === 'image' ? limits.images > 0 : limits.audio > 0,
  )
  if (accepted.length === 0) return 0

  const db = await openLocalDb()
  const tx = db.transaction(MEDIA_STORE, 'readwrite')
  const store = tx.objectStore(MEDIA_STORE)
  const now = Date.now()

  for (const item of accepted) {
    const record: SavedMediaRecord = { ...item, id: createMediaId(), createdAt: now }
    store.put(record)
  }

  await txDone(tx)

  // 淘汰：每种类型只保留最新的 N 条
  await enforceLimit('image', limits.images)
  await enforceLimit('audio', limits.audio)

  return accepted.length
}

async function enforceLimit(kind: SavedMediaKind, limit: number): Promise<void> {
  const db = await openLocalDb()
  const records = await listSavedMedia()
  const sameKind = records.filter((item) => item.kind === kind)

  if (sameKind.length <= limit) return
  // records 已按 createdAt 升序，淘汰最前面的超出部分
  const overflow = sameKind.slice(0, sameKind.length - limit)
  const tx = db.transaction(MEDIA_STORE, 'readwrite')
  const store = tx.objectStore(MEDIA_STORE)
  for (const item of overflow) store.delete(item.id)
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
