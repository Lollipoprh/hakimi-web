// 会话内可读取的下载文件。
//
// HTTP 工具把二进制响应保存到系统下载目录，但扩展本身读不到任意磁盘路径，
// 因此这里按会话再留一份只读副本：元数据与字节分两个 object store 存放，
// 列表、淘汰只读元数据，不会为了统计大小把几十 MB 的字节全部加载进内存。
//
// 这些文件只能读：没有 FileSystemFileHandle，写入工具必须明确拒绝。

import {
  SESSION_FILE_BYTES_STORE,
  SESSION_FILE_SESSION_INDEX,
  SESSION_FILE_STORE,
  openLocalDb,
  requestResult,
  txDone,
} from './local-db'

/** 单个下载文件可登记为会话可读副本的体积上限 */
export const MAX_SESSION_FILE_BYTES = 30 * 1024 * 1024
/** 每个会话最多保留多少份下载副本 */
export const MAX_SESSION_FILES_PER_SESSION = 20
/** 每个会话的下载副本总字节上限，超出后先淘汰最旧的 */
export const MAX_SESSION_FILE_TOTAL_BYTES = 100 * 1024 * 1024

export interface SessionFileMeta {
  /** 主键：`${sessionId}::${name}` */
  id: string
  sessionId: string
  name: string
  mimeType: string
  size: number
  createdAt: number
  /** chrome.downloads 的任务 id，便于界面「在文件夹中显示」 */
  downloadId?: number
}

export interface SessionFileLimits {
  maxFiles: number
  maxTotalBytes: number
}

export const DEFAULT_SESSION_FILE_LIMITS: SessionFileLimits = {
  maxFiles: MAX_SESSION_FILES_PER_SESSION,
  maxTotalBytes: MAX_SESSION_FILE_TOTAL_BYTES,
}

export function buildSessionFileId(sessionId: string, name: string): string {
  return `${sessionId}::${name}`
}

/**
 * 计算需要淘汰的记录 id（最旧优先）。
 * keepId 是刚写入的记录：即使它自己就超过总量上限也保留，避免存完立刻被删。
 */
export function planSessionFileEviction(
  metas: readonly SessionFileMeta[],
  limits: SessionFileLimits = DEFAULT_SESSION_FILE_LIMITS,
  keepId?: string,
): string[] {
  const sorted = [...metas].sort((a, b) => a.createdAt - b.createdAt)
  let total = sorted.reduce((sum, meta) => sum + meta.size, 0)
  let remaining = sorted.length
  const removed: string[] = []

  for (const meta of sorted) {
    if (remaining <= limits.maxFiles && total <= limits.maxTotalBytes) break
    if (meta.id === keepId) continue
    removed.push(meta.id)
    total -= meta.size
    remaining -= 1
  }
  return removed
}

export type SaveSessionFileOutcome = { ok: true } | { ok: false; reason: 'too_large' }

/**
 * 登记一份下载副本，随后按会话限额淘汰最旧的记录。
 * 单个文件超过上限时返回 too_large，由调用方在工具结果里说明；
 * IndexedDB 写入异常会向上抛，调用方自己决定是否影响主流程。
 */
export async function saveSessionFile(
  sessionId: string,
  input: { name: string; mimeType: string; bytes: Uint8Array; downloadId?: number },
): Promise<SaveSessionFileOutcome> {
  if (input.bytes.byteLength > MAX_SESSION_FILE_BYTES) {
    return { ok: false, reason: 'too_large' }
  }

  const meta: SessionFileMeta = {
    id: buildSessionFileId(sessionId, input.name),
    sessionId,
    name: input.name,
    mimeType: input.mimeType,
    size: input.bytes.byteLength,
    createdAt: Date.now(),
    ...(input.downloadId !== undefined ? { downloadId: input.downloadId } : {}),
  }

  const copy = new Uint8Array(input.bytes.byteLength)
  copy.set(input.bytes)

  const db = await openLocalDb()
  const tx = db.transaction([SESSION_FILE_STORE, SESSION_FILE_BYTES_STORE], 'readwrite')
  tx.objectStore(SESSION_FILE_STORE).put(meta)
  tx.objectStore(SESSION_FILE_BYTES_STORE).put({ id: meta.id, bytes: copy.buffer })
  await txDone(tx)

  await evictSessionFiles(sessionId, meta.id)
  return { ok: true }
}

/** 读取一份下载副本；不存在时返回 null */
export async function readSessionFile(
  sessionId: string,
  name: string,
): Promise<{ meta: SessionFileMeta; bytes: Uint8Array } | null> {
  const id = buildSessionFileId(sessionId, name)
  const db = await openLocalDb()
  const tx = db.transaction([SESSION_FILE_STORE, SESSION_FILE_BYTES_STORE], 'readonly')
  const meta = await requestResult<SessionFileMeta | undefined>(
    tx.objectStore(SESSION_FILE_STORE).get(id) as IDBRequest<SessionFileMeta | undefined>,
  )
  if (!meta) {
    await txDone(tx)
    return null
  }
  const stored = await requestResult<{ id: string; bytes: ArrayBuffer } | undefined>(
    tx.objectStore(SESSION_FILE_BYTES_STORE).get(id) as IDBRequest<
      { id: string; bytes: ArrayBuffer } | undefined
    >,
  )
  await txDone(tx)
  if (!stored?.bytes) return null
  return { meta, bytes: new Uint8Array(stored.bytes) }
}

/** 某会话的全部下载副本元数据，按登记时间升序 */
export async function listSessionFiles(sessionId: string): Promise<SessionFileMeta[]> {
  const db = await openLocalDb()
  const tx = db.transaction(SESSION_FILE_STORE, 'readonly')
  const records = await requestResult<SessionFileMeta[]>(
    tx
      .objectStore(SESSION_FILE_STORE)
      .index(SESSION_FILE_SESSION_INDEX)
      .getAll(IDBKeyRange.only(sessionId)) as IDBRequest<SessionFileMeta[]>,
  )
  await txDone(tx)
  return records.sort((a, b) => a.createdAt - b.createdAt)
}

/** 删除一份下载副本（元数据与字节） */
export async function deleteSessionFile(sessionId: string, name: string): Promise<void> {
  await deleteSessionFileIds([buildSessionFileId(sessionId, name)])
}

/** 会话删除时清理它的全部下载副本 */
export async function deleteSessionDownloadedFiles(sessionId: string): Promise<void> {
  const metas = await listSessionFiles(sessionId)
  if (metas.length === 0) return
  await deleteSessionFileIds(metas.map((meta) => meta.id))
}

async function evictSessionFiles(sessionId: string, keepId: string): Promise<void> {
  const metas = await listSessionFiles(sessionId)
  const removed = planSessionFileEviction(metas, DEFAULT_SESSION_FILE_LIMITS, keepId)
  if (removed.length > 0) await deleteSessionFileIds(removed)
}

async function deleteSessionFileIds(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return
  const db = await openLocalDb()
  const tx = db.transaction([SESSION_FILE_STORE, SESSION_FILE_BYTES_STORE], 'readwrite')
  const metaStore = tx.objectStore(SESSION_FILE_STORE)
  const bytesStore = tx.objectStore(SESSION_FILE_BYTES_STORE)
  for (const id of ids) {
    metaStore.delete(id)
    bytesStore.delete(id)
  }
  await txDone(tx)
}
