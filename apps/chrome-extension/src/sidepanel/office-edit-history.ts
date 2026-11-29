// 一步撤销快照：只保留“覆盖原文件”的编辑，内存 only，关闭侧边栏即释放。
const MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024
const MAX_TOTAL_BYTES = 60 * 1024 * 1024
const MAX_SNAPSHOTS = 5

export interface EditSnapshot {
  sessionId: string
  name: string
  before: Uint8Array
  beforeSize: number
  /** 覆盖成功后的文件状态，撤销前用来确认文件没被外部改过 */
  writtenSize: number
  writtenLastModified: number
  at: number
}

const snapshots = new Map<string, EditSnapshot>()

function keyOf(sessionId: string, name: string): string {
  return `${sessionId}::${name}`
}

function totalBytes(): number {
  let total = 0
  for (const snapshot of snapshots.values()) total += snapshot.before.byteLength
  return total
}

function evictOldest(): void {
  let oldest: { key: string; at: number } | null = null
  for (const [key, snapshot] of snapshots) {
    if (!oldest || snapshot.at < oldest.at) oldest = { key, at: snapshot.at }
  }
  if (oldest) snapshots.delete(oldest.key)
}

/**
 * 记录覆盖前的字节。单条超过 25MB 时不记录（返回 false），
 * 总量超过 60MB 或条数超过 5 个时淘汰最旧的一条。
 */
export function recordEditSnapshot(snapshot: EditSnapshot): boolean {
  if (snapshot.before.byteLength > MAX_SNAPSHOT_BYTES) return false
  const key = keyOf(snapshot.sessionId, snapshot.name)
  snapshots.delete(key)
  while (
    snapshots.size > 0 &&
    (totalBytes() + snapshot.before.byteLength > MAX_TOTAL_BYTES ||
      snapshots.size >= MAX_SNAPSHOTS)
  ) {
    evictOldest()
  }
  if (totalBytes() + snapshot.before.byteLength > MAX_TOTAL_BYTES) return false
  snapshots.set(key, snapshot)
  return true
}

export function getEditSnapshot(sessionId: string, name: string): EditSnapshot | undefined {
  return snapshots.get(keyOf(sessionId, name))
}

export function clearEditSnapshot(sessionId: string, name: string): void {
  snapshots.delete(keyOf(sessionId, name))
}

export function hasEditSnapshot(sessionId: string, name: string): boolean {
  return snapshots.has(keyOf(sessionId, name))
}
