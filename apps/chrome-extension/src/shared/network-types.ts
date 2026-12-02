// 网络能力的共享契约：请求观察记录、主动请求工具结果、大小与超时常量。
//
// 本文件保持纯类型 + 常量（不依赖 chrome.* 与 DOM），
// Side Panel、Service Worker 与单元测试都从这里取同一份定义。

/** 采集到的资源类型：把 chrome.webRequest.ResourceType 收敛成稳定的枚举 */
export type CapturedResourceType =
  | 'xhr'
  | 'fetch'
  | 'document'
  | 'script'
  | 'stylesheet'
  | 'image'
  | 'font'
  | 'media'
  | 'websocket'
  | 'other'

/** 一条已捕获的请求元数据；不含请求头、Cookie 与响应体 */
export interface CapturedRequest {
  /** `${tabId}:${requestId}` */
  id: string
  tabId: number
  /** 已脱敏的 URL */
  url: string
  method: string
  resourceType: CapturedResourceType
  statusCode?: number
  responseBytes?: number
  durationMs?: number
  startedAt: number
  error?: string
}

/** 采集开关的存储键（chrome.storage.local，跨浏览器重启保留） */
export const NETWORK_CAPTURE_ENABLED_KEY = 'networkCaptureEnabled'

/** 采集缓冲的持久化键（chrome.storage.session，浏览器会话结束自动清空） */
export const NETWORK_CAPTURE_STORAGE_KEY = 'networkCaptureBuffer'

/** 每个 Tab 保留的请求条数上限，超出按 FIFO 淘汰最旧记录 */
export const MAX_CAPTURED_REQUESTS_PER_TAB = 200

/** 全局条数上限：避免开很多标签页时把 storage.session 撑爆 */
export const MAX_TOTAL_CAPTURED_REQUESTS = 2000

/** 单个 URL 入库前的长度上限：超长 URL 只保留前缀，避免单条记录占用过多空间 */
export const MAX_CAPTURED_URL_LENGTH = 2048

/** 主动请求响应的工具级硬上限 */
export const MAX_HTTP_RESPONSE_BYTES = 30 * 1024 * 1024

/** 文本响应保留的字符上限（超出截断并标记 truncated） */
export const MAX_HTTP_TEXT_CHARS = 500 * 1024

/** 文本请求体上限 */
export const MAX_HTTP_REQUEST_BODY_BYTES = 1024 * 1024

/** 流式聚合的总时长上限 */
export const HTTP_STREAM_DEADLINE_MS = 120_000

/**
 * 图片以 data URL 回传给 Agent Loop 的体积上限。
 * 超过这个量级走文件落盘：data URL 要经 chrome.runtime 消息传一份 base64，
 * 再进入媒体仓，过大的图会让内存和消息都吃不消。
 */
export const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024

/** 网络能力的错误码：与工具结果、界面提示一一对应 */
export type NetworkErrorCode =
  | 'invalid_args'
  | 'blocked_url'
  | 'permission_required'
  | 'response_too_large'
  | 'stream_timeout'
  | 'request_timeout'
  | 'http_error'
  | 'download_failed'
  | 'cancelled'

/** Service Worker 对网络消息的统一响应外壳 */
export type NetworkResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: NetworkErrorCode; message: string } }

/** 工具最终返回给模型的三种结果之一 */
export type HttpToolResult =
  | {
      kind: 'text'
      status: number
      finalUrl: string
      headers: Record<string, string>
      body: string
      truncated: boolean
      totalBytes: number
    }
  | {
      kind: 'image'
      status: number
      finalUrl: string
      mimeType: string
      byteLength: number
    }
  | {
      kind: 'file'
      status: number
      finalUrl: string
      fileName: string
      mimeType: string
      byteLength: number
      downloadId: number
    }

/**
 * Service Worker 执行完请求后回给 Side Panel 的中间结果。
 * 文本/图片已是最终形态（图片带 data URL，由 Agent Loop 注入视觉上下文并落媒体仓）；
 * 文件还需要 Side Panel 落到下载目录（拿到 downloadId）并登记为会话可读文件。
 * 文件字节以 base64 传输：chrome.runtime 消息只能传 JSON 可序列化的值。
 */
export type HttpExecutorResult =
  | Extract<HttpToolResult, { kind: 'text' }>
  | (Extract<HttpToolResult, { kind: 'image' }> & { dataUrl: string })
  | {
      kind: 'file'
      status: number
      finalUrl: string
      fileName: string
      mimeType: string
      byteLength: number
      bytesBase64: string
    }

/** 请求支持的方法 */
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]

/** 请求体编码方式 */
export const HTTP_BODY_TYPES = ['json', 'text', 'form'] as const
export type HttpBodyType = (typeof HTTP_BODY_TYPES)[number]

/** 响应处理模式：auto 按内容自动分流 */
export const HTTP_RESPONSE_MODES = ['auto', 'text', 'file', 'media'] as const
export type HttpResponseMode = (typeof HTTP_RESPONSE_MODES)[number]
