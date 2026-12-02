// 页面请求观察（R1）
//
// 只采集元数据：URL、方法、资源类型、状态码、响应大小、耗时与失败原因。
// chrome.webRequest 本身拿不到响应体，因此不存在「把页面响应内容写进日志」的风险。
//
// 关键规则：
// - 采集默认关闭，关闭后 handler 首行直接返回；已捕获的历史保留，仍可查询。
// - 入库前脱敏 URL 里的 token / key / 签名 / 密码等 query 参数。
// - 每个 Tab 最多 200 条，FIFO 淘汰；Tab 关闭即清理。
// - 内存 Map 是查询主数据源，debounce 后同步到 chrome.storage.session；
//   Service Worker 重启后从 session storage 恢复。

import {
  MAX_CAPTURED_REQUESTS_PER_TAB,
  MAX_CAPTURED_URL_LENGTH,
  MAX_TOTAL_CAPTURED_REQUESTS,
  NETWORK_CAPTURE_ENABLED_KEY,
  NETWORK_CAPTURE_STORAGE_KEY,
  type CapturedRequest,
  type CapturedResourceType,
} from '../shared/network-types'

/** 查询过滤条件：与 list_captured_requests 工具参数一一对应 */
export interface CaptureQuery {
  tabId?: number
  /** 大小写不敏感的 URL 子串 */
  urlFilter?: string
  /** 'api' 表示只保留 xhr / fetch 这类接口请求 */
  resourceType?: CapturedResourceType | 'api'
  onlyFailed?: boolean
  limit?: number
}

/** 已开始、尚未结束的请求（等待 onCompleted / onErrorOccurred 补齐） */
interface PendingRequest {
  id: string
  tabId: number
  url: string
  method: string
  resourceType: CapturedResourceType
  startedAt: number
}

export interface NetworkCaptureOptions {
  /** 时钟注入，便于单测 */
  now?: () => number
  /** 持久化回调；未提供时只在内存里保存 */
  persist?: (records: CapturedRequest[]) => void
  /** debounce 时长 */
  persistDelayMs?: number
  /** 初始开关状态 */
  enabled?: boolean
}

/** session storage 里保存的结构版本；格式变化时丢弃旧数据而不是崩溃 */
const CAPTURE_SCHEMA_VERSION = 1

const CAPTURE_FILTER: chrome.webRequest.RequestFilter = {
  urls: ['http://*/*', 'https://*/*'],
}

/** 采集阶段就要脱敏的 query 键（小写比较） */
const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'api_key',
  'api-key',
  'apikey',
  'key',
  'sign',
  'sig',
  'signature',
  'password',
  'passwd',
  'pwd',
  'session',
  'session_id',
  'sessionid',
  'auth',
  'authorization',
  'secret',
  'client_secret',
])

/** 覆盖 csrf_token、x-api-key、user_password 这类组合键 */
const SENSITIVE_KEY_SUFFIXES = ['token', 'secret', 'password', 'signature', 'apikey']

/** 不进入缓冲的内部地址与伪协议 */
const IGNORED_URL_PREFIXES = [
  'chrome:',
  'chrome-extension:',
  'chrome-search:',
  'chrome-untrusted:',
  'devtools:',
  'edge:',
  'about:',
  'view-source:',
  'data:',
  'blob:',
  'file:',
  'javascript:',
]

/** 这些类型不适合出现在「页面发出了什么接口」的答案里，查询时默认不优先返回 */
const API_RESOURCE_TYPES: ReadonlySet<CapturedResourceType> = new Set(['xhr', 'fetch'])

export function isSensitiveQueryKey(key: string): boolean {
  const lower = key.toLowerCase()
  if (SENSITIVE_QUERY_KEYS.has(lower)) return true
  return SENSITIVE_KEY_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

/** 把 query 中敏感键的值替换为 ***；解析失败时只做长度截断 */
export function redactUrl(rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return clipUrl(rawUrl)
  }

  if (parsed.password) parsed.password = '***'

  if (parsed.search) {
    const original = parsed.searchParams
    const next = new URLSearchParams()
    let changed = false
    original.forEach((value, key) => {
      if (isSensitiveQueryKey(key)) {
        next.append(key, '***')
        changed = true
      } else {
        next.append(key, value)
      }
    })
    if (changed) parsed.search = next.toString()
  }

  return clipUrl(parsed.toString())
}

function clipUrl(url: string): string {
  return url.length > MAX_CAPTURED_URL_LENGTH ? `${url.slice(0, MAX_CAPTURED_URL_LENGTH)}…` : url
}

/** 扩展内部地址、伪协议与不可归属页面的请求都不采集 */
export function shouldCaptureUrl(rawUrl: string): boolean {
  const lower = rawUrl.trim().toLowerCase()
  if (!lower) return false
  if (IGNORED_URL_PREFIXES.some((prefix) => lower.startsWith(prefix))) return false
  return lower.startsWith('http://') || lower.startsWith('https://')
}

/** chrome.webRequest.ResourceType -> 稳定的采集枚举 */
export function mapResourceType(rawType: string): CapturedResourceType {
  switch (rawType) {
    case 'main_frame':
    case 'sub_frame':
      return 'document'
    case 'stylesheet':
      return 'stylesheet'
    case 'script':
      return 'script'
    case 'image':
      return 'image'
    case 'font':
      return 'font'
    case 'media':
      return 'media'
    case 'websocket':
      return 'websocket'
    case 'xmlhttprequest':
      return 'xhr'
    default:
      return 'other'
  }
}

/**
 * 请求观察缓冲。
 * 与 chrome.* 解耦：handler 接收事件详情对象，便于用普通对象做单元测试。
 */
export class NetworkCapture {
  private enabled: boolean
  private readonly buffers = new Map<number, CapturedRequest[]>()
  private readonly pending = new Map<string, PendingRequest>()
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private readonly now: () => number
  private readonly persist?: (records: CapturedRequest[]) => void
  private readonly persistDelayMs: number

  constructor(options: NetworkCaptureOptions = {}) {
    this.enabled = options.enabled === true
    this.now = options.now ?? (() => Date.now())
    this.persist = options.persist
    this.persistDelayMs = options.persistDelayMs ?? 300
  }

  isEnabled(): boolean {
    return this.enabled
  }

  /** 切换开关；关闭时丢弃进行中的请求，避免重新开启后把旧请求合并进来 */
  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return
    this.enabled = enabled
    if (!enabled) this.pending.clear()
  }

  handleBeforeRequest = (details: chrome.webRequest.WebRequestBodyDetails): void => {
    if (!this.enabled) return
    if (!this.accepts(details)) return

    const record: PendingRequest = {
      id: this.recordId(details),
      tabId: details.tabId,
      url: redactUrl(details.url),
      method: (details.method || 'GET').toUpperCase(),
      resourceType: mapResourceType(details.type),
      startedAt: this.timestamp(details),
    }
    this.pending.set(record.id, record)
  }

  handleCompleted = (details: chrome.webRequest.WebResponseCacheDetails): void => {
    if (!this.enabled) return
    if (!this.accepts(details)) return

    const id = this.recordId(details)
    const pending = this.pending.get(id)
    this.pending.delete(id)

    const endedAt = this.timestamp(details)
    const startedAt = pending?.startedAt ?? endedAt
    const bytes = contentLength(details.responseHeaders)
    this.addRecord({
      id,
      tabId: details.tabId,
      url: pending?.url ?? redactUrl(details.url),
      method: pending?.method ?? (details.method || 'GET').toUpperCase(),
      resourceType: pending?.resourceType ?? mapResourceType(details.type),
      statusCode: details.statusCode,
      ...(bytes !== undefined ? { responseBytes: bytes } : {}),
      durationMs: Math.max(0, endedAt - startedAt),
      startedAt,
    })
  }

  handleError = (details: chrome.webRequest.WebResponseErrorDetails): void => {
    if (!this.enabled) return
    if (!this.accepts(details)) return

    const id = this.recordId(details)
    const pending = this.pending.get(id)
    this.pending.delete(id)

    const endedAt = this.timestamp(details)
    const startedAt = pending?.startedAt ?? endedAt
    this.addRecord({
      id,
      tabId: details.tabId,
      url: pending?.url ?? redactUrl(details.url),
      method: pending?.method ?? (details.method || 'GET').toUpperCase(),
      resourceType: pending?.resourceType ?? mapResourceType(details.type),
      durationMs: Math.max(0, endedAt - startedAt),
      startedAt,
      error: details.error || 'request_failed',
    })
  }

  /**
   * 查询已捕获记录（只读，不受开关影响）。
   * 关闭采集后仍返回历史；没有任何记录时返回空数组。
   */
  list(query: CaptureQuery = {}): CapturedRequest[] {
    const all: CapturedRequest[] = []
    if (query.tabId !== undefined) {
      all.push(...(this.buffers.get(query.tabId) ?? []))
    } else {
      for (const records of this.buffers.values()) all.push(...records)
    }

    const filter = query.urlFilter?.trim().toLowerCase()
    const wanted = query.resourceType
    const matched = all.filter((record) => {
      if (filter && !record.url.toLowerCase().includes(filter)) return false
      if (wanted) {
        if (wanted === 'api') {
          if (!API_RESOURCE_TYPES.has(record.resourceType)) return false
        } else if (record.resourceType !== wanted) {
          return false
        }
      }
      if (query.onlyFailed && !isFailed(record)) return false
      return true
    })

    const limit = Math.min(Math.max(Math.floor(query.limit ?? 50), 1), MAX_CAPTURED_REQUESTS_PER_TAB)
    return matched
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map((record) => ({ ...record }))
  }

  /** 清空指定 Tab 或全部历史；返回删除的条数 */
  clear(tabId?: number): number {
    if (tabId === undefined) {
      let removed = 0
      for (const records of this.buffers.values()) removed += records.length
      this.buffers.clear()
      this.pending.clear()
      this.schedulePersist(0)
      return removed
    }

    const records = this.buffers.get(tabId) ?? []
    this.buffers.delete(tabId)
    for (const [id, pending] of this.pending) {
      if (pending.tabId === tabId) this.pending.delete(id)
    }
    this.schedulePersist(0)
    return records.length
  }

  /** Tab 关闭时丢弃它的缓冲与进行中的请求 */
  removeTab(tabId: number): void {
    const had = this.buffers.delete(tabId)
    for (const [id, pending] of this.pending) {
      if (pending.tabId === tabId) this.pending.delete(id)
    }
    if (had) this.schedulePersist(0)
  }

  /** 从持久化数据恢复；输入来自 storage.session，可能被外部改坏，逐条校验 */
  restore(records: readonly CapturedRequest[]): void {
    this.buffers.clear()
    this.pending.clear()
    const grouped = new Map<number, CapturedRequest[]>()
    for (const record of records) {
      const copied = { ...record }
      const list = grouped.get(copied.tabId) ?? []
      list.push(copied)
      grouped.set(copied.tabId, list)
    }
    for (const [tabId, list] of grouped) {
      list.sort((a, b) => a.startedAt - b.startedAt)
      this.buffers.set(tabId, list.slice(-MAX_CAPTURED_REQUESTS_PER_TAB))
    }
    this.trimTotal()
  }

  /** 立即落盘（测试与 Service Worker 挂起前使用） */
  flushPersist(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.persist?.(this.snapshot())
  }

  /** 全部记录的浅拷贝，供持久化使用 */
  snapshot(): CapturedRequest[] {
    const all: CapturedRequest[] = []
    for (const records of this.buffers.values()) all.push(...records.map((record) => ({ ...record })))
    return all
  }

  private accepts(details: chrome.webRequest.WebRequestDetails): boolean {
    // tabId < 0 表示请求不属于任何标签页（扩展自身、Service Worker 或浏览器内部）
    if (details.tabId < 0) return false
    return shouldCaptureUrl(details.url)
  }

  private recordId(details: chrome.webRequest.WebRequestDetails): string {
    return `${details.tabId}:${details.requestId}`
  }

  private timestamp(details: chrome.webRequest.WebRequestDetails): number {
    return Number.isFinite(details.timeStamp) && details.timeStamp > 0
      ? Math.round(details.timeStamp)
      : this.now()
  }

  private addRecord(record: CapturedRequest): void {
    const list = this.buffers.get(record.tabId) ?? []
    list.push(record)
    if (list.length > MAX_CAPTURED_REQUESTS_PER_TAB) {
      list.splice(0, list.length - MAX_CAPTURED_REQUESTS_PER_TAB)
    }
    this.buffers.set(record.tabId, list)
    this.trimTotal()
    this.schedulePersist()
  }

  /** 全局条数上限：从最旧的那条开始丢，避免开很多标签页把 session storage 撑爆 */
  private trimTotal(): void {
    let total = 0
    for (const records of this.buffers.values()) total += records.length
    while (total > MAX_TOTAL_CAPTURED_REQUESTS) {
      let oldestTab: number | null = null
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [tabId, records] of this.buffers) {
        const first = records[0]
        if (!first) continue
        if (first.startedAt < oldestAt) {
          oldestAt = first.startedAt
          oldestTab = tabId
        }
      }
      if (oldestTab === null) break
      const records = this.buffers.get(oldestTab)!
      records.shift()
      if (records.length === 0) this.buffers.delete(oldestTab)
      total -= 1
    }
  }

  private schedulePersist(delayMs = this.persistDelayMs): void {
    if (!this.persist) return
    if (this.persistTimer !== null) {
      if (delayMs > 0) return
      clearTimeout(this.persistTimer)
    }
    if (delayMs <= 0) {
      this.persistTimer = null
      this.persist(this.snapshot())
      return
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persist?.(this.snapshot())
    }, delayMs)
  }
}

function isFailed(record: CapturedRequest): boolean {
  if (record.error) return true
  if (record.statusCode === undefined) return true
  return record.statusCode < 200 || record.statusCode >= 300
}

function contentLength(
  headers: chrome.webRequest.HttpHeader[] | undefined,
): number | undefined {
  if (!headers) return undefined
  for (const header of headers) {
    if (header.name.toLowerCase() !== 'content-length') continue
    const value = Number(header.value ?? '')
    return Number.isFinite(value) && value >= 0 ? value : undefined
  }
  return undefined
}

/** 校验 storage.session 读出的记录，丢弃形状不对的条目 */
export function parseStoredRecords(raw: unknown): CapturedRequest[] {
  if (!raw || typeof raw !== 'object') return []
  const container = raw as Record<string, unknown>
  if (container.version !== CAPTURE_SCHEMA_VERSION) return []
  const list = container.records
  if (!Array.isArray(list)) return []

  const out: CapturedRequest[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (
      typeof record.id !== 'string' ||
      typeof record.tabId !== 'number' ||
      typeof record.url !== 'string' ||
      typeof record.method !== 'string' ||
      typeof record.resourceType !== 'string' ||
      typeof record.startedAt !== 'number'
    ) {
      continue
    }
    out.push(record as unknown as CapturedRequest)
  }
  return out
}

// ---------------------------------------------------------------------------
// Service Worker 集成
// ---------------------------------------------------------------------------

let installed: NetworkCapture | null = null

/**
 * 注册 webRequest 监听并恢复开关与历史。
 * 监听器必须常驻注册（不能等开关打开再注册），handler 首行判断开关。
 */
export function installNetworkCapture(): NetworkCapture {
  if (installed) return installed

  const capture = new NetworkCapture({
    persist: (records) => {
      // 只存元数据；浏览器会话结束时 session storage 自然清空
      void chrome.storage.session
        .set({ [NETWORK_CAPTURE_STORAGE_KEY]: { version: CAPTURE_SCHEMA_VERSION, records } })
        .catch((error) => {
          console.warn('[network] 持久化请求缓冲失败:', error)
        })
    },
  })
  installed = capture

  // 缺少 webRequest（权限被裁剪或环境不支持）时不能中断整个 Service Worker
  if (!chrome.webRequest) {
    console.warn('[network] 当前环境没有 chrome.webRequest，请求采集不可用')
    void bootstrapCapture(capture)
    return capture
  }

  chrome.webRequest.onBeforeRequest.addListener(capture.handleBeforeRequest, CAPTURE_FILTER)
  chrome.webRequest.onCompleted.addListener(capture.handleCompleted, CAPTURE_FILTER, [
    'responseHeaders',
  ])
  chrome.webRequest.onErrorOccurred.addListener(capture.handleError, CAPTURE_FILTER)

  chrome.tabs.onRemoved.addListener((tabId) => capture.removeTab(tabId))

  // 多个 Side Panel 实例通过 storage.onChanged 同步开关
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return
    const change = changes[NETWORK_CAPTURE_ENABLED_KEY]
    if (change) capture.setEnabled(change.newValue === true)
  })

  void bootstrapCapture(capture)
  return capture
}

/** Service Worker 冷启动：恢复开关与上次会话的缓冲 */
async function bootstrapCapture(capture: NetworkCapture): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(NETWORK_CAPTURE_ENABLED_KEY)
    capture.setEnabled(stored[NETWORK_CAPTURE_ENABLED_KEY] === true)
  } catch (error) {
    console.warn('[network] 读取采集开关失败:', error)
  }

  try {
    const stored = await chrome.storage.session.get(NETWORK_CAPTURE_STORAGE_KEY)
    const records = parseStoredRecords(stored[NETWORK_CAPTURE_STORAGE_KEY])
    if (records.length > 0) capture.restore(records)
  } catch (error) {
    console.warn('[network] 恢复请求缓冲失败:', error)
  }
}
