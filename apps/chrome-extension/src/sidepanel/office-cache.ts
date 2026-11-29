// Office 解析结果只保存在 Side Panel 内存中：文件内容不再次落盘，关闭侧边栏即释放。
import { parseOfficeFile, type ParsedOffice } from 'office-parser'

interface CacheEntry {
  parsed: ParsedOffice
}

interface ParseCachedOfficeInput {
  sessionId: string
  file: File
  bytes: Uint8Array
  signal?: AbortSignal
}

/** 避免同时驻留多个接近大小上限的工作簿；最近使用的条目优先保留 */
const MAX_CACHE_ENTRIES = 4
const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<ParsedOffice>>()

function cacheKey(input: ParseCachedOfficeInput): string {
  return [
    input.sessionId,
    input.file.name,
    input.file.size,
    input.file.lastModified,
  ].join('::')
}

/**
 * 同一会话、同一文件版本只解析一次；并发调用共享同一个 Promise。
 * size + lastModified 改变后使用新 key，外部修改文件不会读到旧内容。
 */
export async function parseCachedOffice(input: ParseCachedOfficeInput): Promise<ParsedOffice> {
  const key = cacheKey(input)
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached.parsed
  }

  const running = inFlight.get(key)
  if (running) return running

  const promise = parseOfficeFile(
    { name: input.file.name, bytes: input.bytes },
    { signal: input.signal },
  )
  inFlight.set(key, promise)

  try {
    const parsed = await promise
    cache.set(key, { parsed })
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value
      if (typeof oldest !== 'string') break
      cache.delete(oldest)
    }
    return parsed
  } finally {
    if (inFlight.get(key) === promise) inFlight.delete(key)
  }
}

/** 写入成功后清掉该文件的解析缓存，避免预览继续显示旧内容 */
export function clearOfficeCache(sessionId: string, name: string): void {
  const prefix = `${sessionId}::${name}::`
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key)
  }
}
