// 主动 HTTP 请求执行器（R2）
//
// 在 Service Worker 里执行：校验参数与 URL → 权限检查 → fetch → 手动流式聚合
// （30 MB / 120 秒双上限）→ 文本 / 图片 / 文件三态分流。
//
// 设计要点：
// - 不信任 TypeScript 类型：所有参数在进入 fetch 前再次逐项校验。
// - 只允许 http/https；scheme 白名单之外的地址返回 blocked_url。
// - 默认 credentials: 'omit'；只有用户在确认条选择「允许并携带 Cookie」时才 include。
// - 非 2xx 不是执行失败：仍返回状态码和可用内容，让模型自己判断。
// - 二进制不转 base64 塞进上下文：图片进媒体仓，其他文件交给 Side Panel 落下载目录。

import {
  HTTP_BODY_TYPES,
  HTTP_METHODS,
  HTTP_RESPONSE_MODES,
  HTTP_STREAM_DEADLINE_MS,
  MAX_HTTP_REQUEST_BODY_BYTES,
  MAX_HTTP_RESPONSE_BYTES,
  MAX_HTTP_TEXT_CHARS,
  MAX_MEDIA_IMAGE_BYTES,
  type HttpBodyType,
  type HttpExecutorResult,
  type HttpMethod,
  type HttpResponseMode,
  type NetworkErrorCode,
} from '../shared/network-types'
import { sniffImageMime } from '../shared/image-magic'
import { originPatternFromUrl } from '../shared/permissions'

/** 已校验、可执行的请求 */
export interface NormalizedHttpRequest {
  url: URL
  method: HttpMethod
  headers: Record<string, string>
  body?: string
  bodyType?: HttpBodyType
  includeCookie: boolean
  responseMode: HttpResponseMode
  maxResponseBytes: number
  sessionId?: string
}

export type HttpParseOutcome =
  | { ok: true; value: NormalizedHttpRequest }
  | { ok: false; code: NetworkErrorCode; message: string }

export type HttpExecutionOutcome =
  | { ok: true; result: HttpExecutorResult }
  | { ok: false; code: NetworkErrorCode; message: string }

export interface ImageSaveInput {
  bytes: Uint8Array
  mimeType: string
  url: string
  name: string
  sessionId?: string
}

export interface HttpExecutorDeps {
  fetchImpl?: typeof fetch
  /** 时钟注入，便于单测 */
  now?: () => number
  /** 任务取消信号 */
  signal?: AbortSignal
  /** 目标 origin 权限检查；默认走 chrome.permissions.contains */
  checkPermission?: (url: URL) => Promise<boolean>
  /** 图片落媒体仓；未提供时图片会退化为文件下载 */
  saveImage?: (input: ImageSaveInput) => Promise<{ mediaId: string }>
}

/** fetch 禁止脚本设置的请求头：模型想带 Cookie 时提示改用 include_cookie */
const FORBIDDEN_REQUEST_HEADERS = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
])

/** 回显给模型的响应头（会过滤敏感字段） */
const SENSITIVE_RESPONSE_HEADERS = new Set([
  'set-cookie',
  'set-cookie2',
  'cookie',
  'authorization',
  'proxy-authorization',
  'www-authenticate',
  'proxy-authenticate',
])

const MAX_HEADER_COUNT = 50
const MAX_HEADER_VALUE_LENGTH = 4096
const MAX_QUERY_COUNT = 50
const MAX_ECHOED_HEADERS = 40
const MAX_ECHOED_HEADER_LENGTH = 512

const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/gzip': 'gz',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/octet-stream': 'bin',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/json': 'json',
}

/** 只做纯文本判定，不含 image/*：图片走魔数复核 */
const TEXTUAL_APPLICATION_MIMES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'application/x-www-form-urlencoded',
  'application/graphql',
  'application/ld+json',
  'application/x-yaml',
  'application/yaml',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mimeFromContentType(contentType: string | null): string {
  if (!contentType) return ''
  return (contentType.split(';')[0] ?? '').trim().toLowerCase()
}

/**
 * 校验工具参数。
 * 返回规范化后的请求，或可直接回给模型的错误。
 */
export function parseHttpRequestArgs(raw: Record<string, unknown>): HttpParseOutcome {
  const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : ''
  if (!rawUrl) return fail('invalid_args', '缺少参数 url')

  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return fail('invalid_args', `url 不是合法的绝对地址：${rawUrl}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail('blocked_url', `只允许 http 或 https 地址，收到 ${url.protocol}`)
  }

  const methodOutcome = parseMethod(raw.method)
  if (!methodOutcome.ok) return methodOutcome
  const method = methodOutcome.value

  const queryOutcome = parseQuery(raw.query)
  if (!queryOutcome.ok) return queryOutcome
  for (const [key, value] of Object.entries(queryOutcome.value)) {
    url.searchParams.set(key, value)
  }

  const headersOutcome = parseHeaders(raw.headers)
  if (!headersOutcome.ok) return headersOutcome
  const headers = headersOutcome.value

  const bodyOutcome = parseBody(raw.body, raw.body_type, method)
  if (!bodyOutcome.ok) return bodyOutcome
  const { body, bodyType } = bodyOutcome.value

  if (body !== undefined && bodyType === 'json' && !hasHeader(headers, 'content-type')) {
    headers['Content-Type'] = 'application/json'
  }
  if (body !== undefined && bodyType === 'form' && !hasHeader(headers, 'content-type')) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8'
  }

  const responseMode = parseResponseMode(raw.response_mode)

  const maxBytesOutcome = parseMaxBytes(raw.max_response_bytes)
  if (!maxBytesOutcome.ok) return maxBytesOutcome

  if (raw.include_cookie !== undefined && typeof raw.include_cookie !== 'boolean') {
    return fail('invalid_args', 'include_cookie 必须是布尔值')
  }

  const sessionId = typeof raw.sessionId === 'string' && raw.sessionId ? raw.sessionId : undefined

  return {
    ok: true,
    value: {
      url,
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      ...(bodyType !== undefined ? { bodyType } : {}),
      includeCookie: raw.include_cookie === true,
      responseMode,
      maxResponseBytes: maxBytesOutcome.value,
      ...(sessionId ? { sessionId } : {}),
    },
  }
}

function parseMethod(raw: unknown): { ok: true; value: HttpMethod } | { ok: false; code: NetworkErrorCode; message: string } {
  if (raw === undefined) return { ok: true, value: 'GET' }
  if (typeof raw !== 'string') return fail('invalid_args', 'method 必须是字符串')
  const method = raw.trim().toUpperCase()
  if (!(HTTP_METHODS as readonly string[]).includes(method)) {
    return fail('invalid_args', `不支持的请求方法：${method}；可用：${HTTP_METHODS.join(' / ')}`)
  }
  return { ok: true, value: method as HttpMethod }
}

function parseQuery(raw: unknown): { ok: true; value: Record<string, string> } | { ok: false; code: NetworkErrorCode; message: string } {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isPlainObject(raw)) return fail('invalid_args', 'query 必须是对象')
  const entries = Object.entries(raw)
  if (entries.length > MAX_QUERY_COUNT) {
    return fail('invalid_args', `query 参数过多（上限 ${MAX_QUERY_COUNT} 个）`)
  }
  const value: Record<string, string> = {}
  for (const [key, item] of entries) {
    if (!key) return fail('invalid_args', 'query 的键不能为空')
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      value[key] = String(item)
      continue
    }
    return fail('invalid_args', `query.${key} 只能是字符串、数字或布尔值`)
  }
  return { ok: true, value }
}

function parseHeaders(raw: unknown): { ok: true; value: Record<string, string> } | { ok: false; code: NetworkErrorCode; message: string } {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isPlainObject(raw)) return fail('invalid_args', 'headers 必须是对象')
  const entries = Object.entries(raw)
  if (entries.length > MAX_HEADER_COUNT) {
    return fail('invalid_args', `请求头过多（上限 ${MAX_HEADER_COUNT} 个）`)
  }
  const value: Record<string, string> = {}
  for (const [name, item] of entries) {
    const lower = name.trim().toLowerCase()
    if (!lower) return fail('invalid_args', '请求头名称不能为空')
    if (FORBIDDEN_REQUEST_HEADERS.has(lower) || lower.startsWith('proxy-') || lower.startsWith('sec-')) {
      const hint =
        lower === 'cookie'
          ? '；需要携带站点 Cookie 时请改用 include_cookie 参数，由用户在确认条决定'
          : ''
      return fail('invalid_args', `请求头 ${name} 不能由脚本设置${hint}`)
    }
    if (typeof item !== 'string') return fail('invalid_args', `请求头 ${name} 的值必须是字符串`)
    if (item.length > MAX_HEADER_VALUE_LENGTH) {
      return fail('invalid_args', `请求头 ${name} 的值过长`)
    }
    if (item.includes('\n') || item.includes('\r')) {
      return fail('invalid_args', `请求头 ${name} 的值不能包含换行`)
    }
    value[name] = item
  }
  return { ok: true, value }
}

function parseBody(
  rawBody: unknown,
  rawType: unknown,
  method: HttpMethod,
): { ok: true; value: { body?: string; bodyType?: HttpBodyType } } | { ok: false; code: NetworkErrorCode; message: string } {
  if (rawType !== undefined) {
    if (typeof rawType !== 'string' || !(HTTP_BODY_TYPES as readonly string[]).includes(rawType)) {
      return fail('invalid_args', `body_type 只能是 ${HTTP_BODY_TYPES.join(' / ')}`)
    }
  }
  const bodyType = rawType as HttpBodyType | undefined

  if (rawBody === undefined) return { ok: true, value: {} }
  if (typeof rawBody !== 'string') return fail('invalid_args', 'body 必须是字符串')
  if (bodyType === undefined) return fail('invalid_args', '提供 body 时必须同时指定 body_type')
  if (method === 'GET' || method === 'HEAD') {
    return fail('invalid_args', `${method} 请求不能携带请求体`)
  }

  const size = new TextEncoder().encode(rawBody).byteLength
  if (size > MAX_HTTP_REQUEST_BODY_BYTES) {
    return fail(
      'invalid_args',
      `请求体超过上限（${Math.round(MAX_HTTP_REQUEST_BODY_BYTES / 1024)} KB），当前 ${size} 字节`,
    )
  }

  if (bodyType === 'json') {
    try {
      JSON.parse(rawBody)
    } catch {
      return fail('invalid_args', 'body_type 为 json 时请求体必须是合法 JSON 文本')
    }
  }

  if (bodyType === 'form') {
    // 允许直接给 a=1&b=2，也允许给 JSON 对象文本，统一按表单编码发送
    const trimmed = rawBody.trim()
    if (trimmed.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (isPlainObject(parsed)) {
          const params = new URLSearchParams()
          for (const [key, item] of Object.entries(parsed)) {
            if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
              params.set(key, String(item))
            }
          }
          return { ok: true, value: { body: params.toString(), bodyType } }
        }
      } catch {
        // 不是 JSON 就按原始表单字符串发送
      }
    }
  }

  return { ok: true, value: { body: rawBody, bodyType } }
}

function parseResponseMode(raw: unknown): HttpResponseMode {
  if (typeof raw === 'string' && (HTTP_RESPONSE_MODES as readonly string[]).includes(raw)) {
    return raw as HttpResponseMode
  }
  return 'auto'
}

function parseMaxBytes(raw: unknown): { ok: true; value: number } | { ok: false; code: NetworkErrorCode; message: string } {
  if (raw === undefined) return { ok: true, value: MAX_HTTP_RESPONSE_BYTES }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return fail('invalid_args', 'max_response_bytes 必须是正数')
  }
  return { ok: true, value: Math.min(Math.floor(raw), MAX_HTTP_RESPONSE_BYTES) }
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === name)
}

function fail(code: NetworkErrorCode, message: string): { ok: false; code: NetworkErrorCode; message: string } {
  return { ok: false, code, message }
}

/**
 * 执行请求并返回结构化结果。
 * 地址校验失败返回 blocked_url；DNS / 证书 / 连接失败返回 http_error；
 * 用户取消返回 cancelled；超过 30 MB 或 120 秒返回对应错误。
 */
export async function executeHttpRequest(
  rawArgs: Record<string, unknown>,
  deps: HttpExecutorDeps = {},
): Promise<HttpExecutionOutcome> {
  const parsed = parseHttpRequestArgs(rawArgs)
  if (!parsed.ok) return parsed
  const request = parsed.value

  const checkPermission = deps.checkPermission ?? defaultCheckPermission
  let granted = false
  try {
    granted = await checkPermission(request.url)
  } catch {
    granted = false
  }
  if (!granted) {
    return fail(
      'permission_required',
      `尚未获得 ${request.url.origin} 的访问权限；请在侧边栏授权该站点，或改用已授权地址`,
    )
  }

  if (deps.signal?.aborted) return fail('cancelled', '任务已取消，请求未发出')

  const now = deps.now ?? Date.now
  const controller = new AbortController()
  let timedOut = false
  const deadline = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, HTTP_STREAM_DEADLINE_MS)
  const onOuterAbort = () => controller.abort()
  deps.signal?.addEventListener('abort', onOuterAbort, { once: true })

  try {
    const response = await (deps.fetchImpl ?? fetch)(request.url.toString(), {
      method: request.method,
      headers: request.headers,
      ...(request.body !== undefined ? { body: request.body } : {}),
      // 默认不带 Cookie；只有用户在确认条明确选择后才携带
      credentials: request.includeCookie ? 'include' : 'omit',
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
    })

    const status = response.status
    const finalUrl = response.url || request.url.toString()
    const contentType = response.headers.get('content-type')

    const declared = Number(response.headers.get('content-length') ?? '')
    if (request.method !== 'HEAD' && Number.isFinite(declared) && declared > request.maxResponseBytes) {
      await response.body?.cancel().catch(() => {})
      return fail(
        'response_too_large',
        `响应体积（${formatBytes(declared)}）超过上限 ${formatBytes(request.maxResponseBytes)}`,
      )
    }

    // HEAD 不读取响应体
    const read = request.method === 'HEAD'
      ? { ok: true as const, bytes: new Uint8Array(0) }
      : await readBodyWithLimits(response, request.maxResponseBytes, now, controller)

    if (!read.ok) {
      // 读取阶段已经给出具体原因（超出体积）；整体超时统一报 stream_timeout
      if (timedOut) {
        return fail(
          'stream_timeout',
          `请求超过 ${Math.round(HTTP_STREAM_DEADLINE_MS / 1000)} 秒未完成，已中止`,
        )
      }
      return read
    }

    const bytes = read.bytes
    const classification = classifyResponseBody({
      contentType,
      bytes,
      mode: request.responseMode,
    })
    if (classification.kind === 'error') {
      return fail('invalid_args', classification.message)
    }
    const { kind, mimeType } = classification

    if (kind === 'text') {
      const decoded = decodeText(bytes, contentType)
      const truncated = decoded.length > MAX_HTTP_TEXT_CHARS
      const body = truncated
        ? `${decoded.slice(0, MAX_HTTP_TEXT_CHARS)}\n\n…[响应已截断：完整响应 ${bytes.byteLength} 字节，仅显示前 ${MAX_HTTP_TEXT_CHARS} 字符]`
        : decoded
      return {
        ok: true,
        result: {
          kind: 'text',
          status,
          finalUrl,
          headers: echoResponseHeaders(response.headers),
          body,
          truncated,
          totalBytes: bytes.byteLength,
        },
      }
    }

    if (kind === 'image') {
      if (deps.saveImage && bytes.byteLength <= MAX_MEDIA_IMAGE_BYTES) {
        try {
          const saved = await deps.saveImage({
            bytes,
            mimeType,
            url: finalUrl,
            name: suggestedFileName(null, new URL(finalUrl), mimeType),
            ...(request.sessionId ? { sessionId: request.sessionId } : {}),
          })
          return {
            ok: true,
            result: {
              kind: 'image',
              status,
              finalUrl,
              mediaId: saved.mediaId,
              mimeType,
              byteLength: bytes.byteLength,
            },
          }
        } catch (error) {
          // 显式要求存成媒体时如实报错；auto 模式下退回落盘，避免响应内容丢失
          if (request.responseMode === 'media') {
            return fail('media_save_failed', `图片写入媒体仓失败：${describeError(error)}`)
          }
          console.warn('[network] 图片写入媒体仓失败，改为保存到下载目录:', error)
        }
      }
      // 超过媒体仓上限或当前上下文不能存图：按文件保存，避免内容丢失
      const fileName = suggestedFileName(null, new URL(finalUrl), mimeType)
      return {
        ok: true,
        result: {
          kind: 'file',
          status,
          finalUrl,
          fileName,
          mimeType,
          byteLength: bytes.byteLength,
          bytesBase64: toBase64(bytes),
        },
      }
    }

    const fileName = suggestedFileName(
      response.headers.get('content-disposition'),
      new URL(finalUrl),
      mimeType,
    )
    return {
      ok: true,
      result: {
        kind: 'file',
        status,
        finalUrl,
        fileName,
        mimeType,
        byteLength: bytes.byteLength,
        bytesBase64: toBase64(bytes),
      },
    }
  } catch (error) {
    if (timedOut) {
      return fail('stream_timeout', `请求超过 ${Math.round(HTTP_STREAM_DEADLINE_MS / 1000)} 秒未完成，已中止`)
    }
    if (controller.signal.aborted || deps.signal?.aborted) {
      return fail('cancelled', '用户取消了请求')
    }
    return fail('http_error', `请求失败：${describeError(error)}`)
  } finally {
    clearTimeout(deadline)
    deps.signal?.removeEventListener('abort', onOuterAbort)
  }
}

type ReadOutcome =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: NetworkErrorCode; message: string }

/** 手动读流：超出体积或时长立即取消，避免把内存吃满 */
async function readBodyWithLimits(
  response: Response,
  maxBytes: number,
  now: () => number,
  controller: AbortController,
): Promise<ReadOutcome> {
  if (!response.body) {
    const buffer = await response.arrayBuffer().catch(() => new ArrayBuffer(0))
    const bytes = new Uint8Array(buffer)
    if (bytes.byteLength > maxBytes) {
      return {
        ok: false,
        code: 'response_too_large',
        message: `响应体积超过上限 ${formatBytes(maxBytes)}`,
      }
    }
    return { ok: true, bytes }
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  const startedAt = now()

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue

    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      return {
        ok: false,
        code: 'response_too_large',
        message: `响应体积超过上限 ${formatBytes(maxBytes)}，已中止读取`,
      }
    }
    if (now() - startedAt > HTTP_STREAM_DEADLINE_MS) {
      await reader.cancel().catch(() => {})
      controller.abort()
      return {
        ok: false,
        code: 'stream_timeout',
        message: `读取响应超过 ${Math.round(HTTP_STREAM_DEADLINE_MS / 1000)} 秒，已中止`,
      }
    }
    chunks.push(value)
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: merged }
}

export interface ClassifyInput {
  contentType: string | null
  bytes: Uint8Array
  mode: HttpResponseMode
}

export type ClassificationResult =
  | { kind: 'text' | 'image' | 'file'; mimeType: string }
  | { kind: 'error'; message: string }

/**
 * 三态分流的唯一入口：
 * 1. 先用 Content-Type 初判；
 * 2. 图片一律用文件头魔数复核，不轻信服务器声明；
 * 3. 没有 Content-Type 时按魔数与文本特征兜底。
 * 显式指定的 response_mode 不能把二进制强行当文本塞进上下文，做不到时返回 error。
 */
export function classifyResponseBody(input: ClassifyInput): ClassificationResult {
  const declared = mimeFromContentType(input.contentType)
  const sniffed = sniffImageMime(input.bytes)

  if (input.mode === 'media') {
    if (!sniffed) {
      return {
        kind: 'error',
        message: '响应不是受支持的图片格式（JPEG / PNG / GIF / WebP）；可改用 response_mode=auto 或 file',
      }
    }
    return { kind: 'image', mimeType: sniffed }
  }

  if (input.mode === 'text') {
    if (sniffed) {
      return {
        kind: 'error',
        message: '响应内容是图片，不能作为文本处理；请改用 response_mode=auto 或 media',
      }
    }
    if (!isTextualMime(declared) && !(!declared && looksLikeText(input.bytes))) {
      return {
        kind: 'error',
        message: `响应不是可解码的文本（Content-Type: ${declared || '未声明'}）`,
      }
    }
    return { kind: 'text', mimeType: declared || 'text/plain' }
  }

  if (input.mode === 'file') {
    return { kind: 'file', mimeType: declared || sniffed || 'application/octet-stream' }
  }

  // auto：魔数优先于服务器声明
  if (sniffed) return { kind: 'image', mimeType: sniffed }
  if (isTextualMime(declared)) return { kind: 'text', mimeType: declared }
  if (!declared && looksLikeText(input.bytes)) return { kind: 'text', mimeType: 'text/plain' }
  return { kind: 'file', mimeType: declared || 'application/octet-stream' }
}

export function isTextualMime(mime: string): boolean {
  if (!mime) return false
  if (mime.startsWith('text/')) return true
  if (TEXTUAL_APPLICATION_MIMES.has(mime)) return true
  return mime.endsWith('+json') || mime.endsWith('+xml')
}

/** 无 Content-Type 时的文本特征判断：UTF-8 可解码且几乎没有控制字符 */
export function looksLikeText(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, 4096)
  if (sample.byteLength === 0) return true
  let decoded: string
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(sample)
  } catch {
    return false
  }
  let control = 0
  for (const char of decoded) {
    const code = char.codePointAt(0) ?? 0
    if (code === 0) return false
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) control += 1
  }
  return control / Math.max(decoded.length, 1) < 0.01
}

/** 按 Content-Type 的 charset 解码；未知编码回退 UTF-8 */
export function decodeText(bytes: Uint8Array, contentType: string | null): string {
  const charset = /charset\s*=\s*"?([\w-]+)"?/i.exec(contentType ?? '')?.[1]
  if (charset && !/^utf-?8$/i.test(charset)) {
    try {
      return new TextDecoder(charset).decode(bytes)
    } catch {
      // 不认识的编码交给 UTF-8 处理
    }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

/** 回显给模型的响应头：过滤敏感字段，限制数量与长度 */
export function echoResponseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  let count = 0
  for (const [name, value] of headers.entries()) {
    const lower = name.toLowerCase()
    if (SENSITIVE_RESPONSE_HEADERS.has(lower)) continue
    if (count >= MAX_ECHOED_HEADERS) break
    out[lower] = value.length > MAX_ECHOED_HEADER_LENGTH
      ? `${value.slice(0, MAX_ECHOED_HEADER_LENGTH)}…`
      : value
    count += 1
  }
  return out
}

/**
 * 取文件名：Content-Disposition → URL 末段 → 按 MIME 猜扩展名。
 * 结果会去掉路径分隔符与控制字符；没有扩展名时按 MIME 补齐。
 */
export function suggestedFileName(
  contentDisposition: string | null,
  url: URL,
  mime: string,
): string {
  const fromHeader = fileNameFromContentDisposition(contentDisposition)
  const fromUrl = fileNameFromUrl(url)
  const raw = fromHeader ?? fromUrl ?? ''
  const sanitized = sanitizeFileName(raw)
  const extension = MIME_EXTENSIONS[mime] ?? 'bin'

  if (!sanitized) return `download-${Date.now().toString(36)}.${extension}`
  if (sanitized.includes('.')) return sanitized
  return `${sanitized}.${extension}`
}

export function fileNameFromContentDisposition(value: string | null): string | null {
  if (!value) return null
  // RFC 5987：filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(value)
  if (extended?.[2]) {
    try {
      return decodeURIComponent(extended[2].trim().replace(/^"|"$/g, ''))
    } catch {
      return extended[2].trim().replace(/^"|"$/g, '')
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(value)
  const candidate = plain?.[1] ?? plain?.[2]
  return candidate ? candidate.trim() : null
}

function fileNameFromUrl(url: URL): string | null {
  const segments = url.pathname.split('/').filter(Boolean)
  const last = segments[segments.length - 1]
  if (!last) return null
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, '_')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f]/g, '')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120)
  return cleaned
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

async function defaultCheckPermission(url: URL): Promise<boolean> {
  const pattern = originPatternFromUrl(url.toString())
  if (!pattern) return false
  try {
    return await chrome.permissions.contains({ origins: [pattern] })
  } catch {
    return false
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
