// 文件读写工具：基于 File System Access API，操作用户预先绑定的本地文件
//
// 设计要点：
// - 工具只接受文件名（file_name），引用用户在侧边栏已绑定的文件，不接受路径。
// - 读取是只读工具，不弹确认；写入是副作用工具，走 requiresConfirmation 流程。
// - 绑定时已获用户授权，读写不再重复校验权限；句柄失效（文件被移动/删除）时直接报错。
// - read_file/write_file 只处理纯文本；Word/Excel 由 office-tools.ts 读取，read_file 只负责分流提示。
// - read_file 按字节窗口分页返回，模型用 nextOffset 自己决定继续读哪一段，不把整文件塞进上下文。

import type { AgentTool, JsonSchema, ToolResult } from 'agent-core'
import {
  detectFormat,
  FILE_SIGNATURES,
  MAX_OFFICE_FILE_BYTES,
  type OfficeFormat,
} from 'office-parser'
import {
  getFileHandle,
  getReadableFile,
  listBoundFiles,
  updateFileMeta,
} from '../shared/file-handle-store'
import { listSessionFiles, readSessionFile } from '../shared/session-file-store'
import { appendSessionArtifact, getSession } from '../shared/session-storage'

/** 视为纯文本的扩展名白名单；其余格式拒绝读取，避免返回乱码给模型 */
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.text',
  '.json',
  '.csv',
  '.tsv',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.py',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.rs',
  '.go',
  '.rb',
  '.php',
  '.sh',
  '.bash',
  '.zsh',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.conf',
  '.log',
  '.sql',
  '.svg',
  '.env',
  '.gitignore',
  '.dockerfile',
])

const EMPTY_PARAMS: JsonSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}

/** read_file 单次返回的字符窗口：默认 8k，硬上限 12k；20k 仍由 buildToolContent 兜底 */
export const DEFAULT_TEXT_WINDOW_CHARS = 8_000
export const MAX_TEXT_WINDOW_CHARS = 12_000
/** UTF-8 单字符最多 4 字节，字符窗口按这个上界换算字节预算 */
const MAX_UTF8_BYTES_PER_CHAR = 4

function getExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot).toLowerCase() : ''
}

/**
 * 下载时用的 MIME。
 *
 * Chrome 会按 data URL / 响应的 MIME 修正下载文件的扩展名：MIME 是 text/plain 时，
 * 用户要的 report.md 会落成 report.txt（w3c/webextensions#856）。所以认识的文本格式
 * 必须给出与扩展名一致的 MIME；其余一律用 application/octet-stream —— Chrome 对
 * 未知 MIME 不改写 filename，扩展名保持原样。
 */
export function mimeForDownload(name: string): string {
  switch (getExtension(name)) {
    case '.txt':
    case '.text':
      return 'text/plain'
    case '.md':
    case '.markdown':
      return 'text/markdown'
    case '.json':
      return 'application/json'
    case '.csv':
      return 'text/csv'
    case '.tsv':
      return 'text/tab-separated-values'
    case '.xml':
      return 'application/xml'
    case '.html':
    case '.htm':
      return 'text/html'
    case '.css':
      return 'text/css'
    case '.js':
    case '.mjs':
    case '.cjs':
      return 'text/javascript'
    case '.svg':
      return 'image/svg+xml'
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case '.xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    default:
      // .log / .yml / .py / .ts / 无扩展名……：让 Chrome 原样保留文件名
      return 'application/octet-stream'
  }
}

function isTextFile(name: string): boolean {
  // 无扩展名的文件也按文本处理（如 README、Makefile、Dockerfile）
  const ext = getExtension(name)
  return ext === '' || TEXT_EXTENSIONS.has(ext)
}

type ResolvedBoundFile = { file: File; handle: FileSystemFileHandle }

/** 只读定位：绑定句柄优先，其次是 HTTP 工具下载到会话的只读副本 */
async function findReadableFile(
  sessionId: string,
  fileName: string,
  action: string,
): Promise<{ file: File } | ToolResult> {
  const readable = await getReadableFile(sessionId, fileName)
  if (readable.ok) return { file: readable.value.file }
  if (readable.reason === 'unreadable') {
    return {
      ok: false,
      code: 'execution_failed',
      message: `文件「${fileName}」无法${action}，可能已被移动或删除。请提醒用户解绑后重新添加该文件`,
    }
  }
  return {
    ok: false,
    code: 'invalid_args',
    message: `当前会话没有可读取的文件「${fileName}」，请先调用 list_bound_files 确认可用文件名，或提醒用户重新添加`,
  }
}

/** 写入只接受有句柄的绑定文件；下载副本是只读的，必须给模型明确提示 */
async function findBoundFile(
  sessionId: string,
  fileName: string,
  action: string,
): Promise<ResolvedBoundFile | ToolResult> {
  const handle = await getFileHandle(sessionId, fileName)
  if (!handle) {
    if (await readSessionFile(sessionId, fileName)) {
      return {
        ok: false,
        code: 'invalid_args',
        message: `「${fileName}」是 HTTP 下载到当前会话的只读副本，不能${action}；如需保存修改，请用 download_file 另存为新文件`,
      }
    }
    return {
      ok: false,
      code: 'invalid_args',
      message: `当前会话未绑定文件「${fileName}」，请先调用 list_bound_files 确认可用文件名，或提醒用户重新添加`,
    }
  }

  try {
    return { file: await handle.getFile(), handle }
  } catch {
    return {
      ok: false,
      code: 'execution_failed',
      message: `文件「${fileName}」无法${action}，可能已被移动或删除。请提醒用户解绑后重新添加该文件`,
    }
  }
}

function rejectNonTextFile(file: File, action: string): ToolResult {
  return {
    ok: false,
    code: 'unsupported_page',
    message: `文件「${file.name}」不是纯文本格式，暂不支持${action}（仅支持 .txt/.md/.json/.csv/代码文件等文本格式）`,
  }
}

/** 写入仍沿用原文本白名单，不能因新增 Office 读取工具而允许写回二进制文档 */
async function resolveBoundFile(
  sessionId: string,
  fileName: string,
  action: string,
): Promise<ResolvedBoundFile | ToolResult> {
  const resolved = await findBoundFile(sessionId, fileName, action)
  if (!isResolved(resolved)) return resolved
  return isTextFile(resolved.file.name) ? resolved : rejectNonTextFile(resolved.file, action)
}

function isResolved<T extends { file: File }>(result: T | ToolResult): result is T {
  return 'file' in result
}

const OFFICE_EXTENSIONS: Readonly<Record<string, OfficeFormat>> = {
  '.doc': 'doc',
  '.docx': 'docx',
  '.docm': 'docx',
  '.xls': 'xls',
  '.xlsx': 'xlsx',
  '.xlsm': 'xlsx',
}

function hasSignature(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte)
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** read_file 只识别需要分流的二进制头，其余内容仍按原来的文本白名单处理 */
async function inspectBinaryFile(file: File): Promise<ToolResult | null> {
  const prefix = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  if (hasSignature(prefix, FILE_SIGNATURES.OLE)) {
    return {
      ok: false,
      code: 'unsupported_page',
      message: `文件「${file.name}」是 OLE/Office 二进制文档，read_file 只读取纯文本；请改用 read_office_outline 和 read_office_content`,
    }
  }
  if (hasSignature(prefix, FILE_SIGNATURES.PDF) || hasSignature(prefix, FILE_SIGNATURES.RTF)) {
    const format = hasSignature(prefix, FILE_SIGNATURES.PDF) ? 'PDF' : 'RTF'
    return {
      ok: false,
      code: 'unsupported_page',
      message: `暂不支持读取 ${format} 文件「${file.name}」；Office 工具支持 doc/docx/xls/xlsx`,
    }
  }
  if (!hasSignature(prefix, FILE_SIGNATURES.ZIP)) return null

  // ZIP 的条目表在文件尾部，只有 PK 文件才需要读完整字节来判断是否为 OOXML；
  // 超过 Office 总上限的压缩包直接拒绝，避免为了嗅探把整包读进内存。
  if (file.size > MAX_OFFICE_FILE_BYTES) {
    return {
      ok: false,
      code: 'unsupported_page',
      message: `文件「${file.name}」是 ZIP 压缩包，大小 ${formatMegabytes(file.size)}，超过 Office 文件总上限 ${formatMegabytes(MAX_OFFICE_FILE_BYTES)}；read_file 不会整体读取超限的二进制压缩包。如为 Word/Excel 文档，请精简后重新绑定`,
    }
  }

  try {
    const detected = detectFormat(new Uint8Array(await file.arrayBuffer()))
    if (detected.kind === 'docx' || detected.kind === 'xlsx' || detected.kind === 'encrypted') {
      return {
        ok: false,
        code: 'unsupported_page',
        message: `文件「${file.name}」是 Office 文档，请改用 read_office_outline 查看结构，再用 read_office_content 按需读取`,
      }
    }
  } catch {
    // 损坏或受限的 ZIP 在这里仍按普通二进制拒绝，具体解析原因由 Office 工具报告。
  }
  return {
    ok: false,
    code: 'unsupported_page',
    message: `文件「${file.name}」是不受支持的 ZIP 二进制文件，并非可识别的 Word/Excel 文档`,
  }
}

/**
 * 清洗下载文件名：
 * - 统一用正斜杠，允许子目录（如 notes/todo.md）
 * - 拒绝绝对路径、盘符和 .. 目录穿越，避免写到下载目录之外
 * - 替换 Windows 非法字符，去掉结尾的点和空格
 * 返回 null 表示该文件名不可用。
 */
function sanitizeDownloadName(raw: string): string | null {
  const normalized = raw.trim().replace(/\\/g, '/')
  if (!normalized) return null
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null

  const segments = normalized.split('/').filter((segment) => segment.length > 0)
  if (segments.length === 0) return null
  if (segments.some((segment) => segment === '..' || segment === '.')) return null

  const cleaned = segments.map((segment) => {
    const safe = segment.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '')
    return safe || '_'
  })
  return cleaned.join('/')
}

/** 模型经常只给一个通用名（“下载”“export”），落盘后用户根本认不出内容 */
const GENERIC_FILE_STEMS = new Set([
  '下载',
  '导出',
  '文件',
  '未命名',
  '新建文件',
  'download',
  'export',
  'file',
  'untitled',
  'output',
  'new-file',
])

/** 清洗会话标题里的路径分隔符和非法字符，避免标题把文件带进子目录 */
function sanitizeStem(text: string): string {
  return text
    .replace(/[<>:"|?*/\\\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
}

/**
 * 决定最终写盘的文件名：
 * - 没写扩展名时补 `defaultExtension`（文本默认 `.md`，Office 写工具传 `.docx` / `.xlsx`）；
 * - 通用名（“下载”/“export”…）换成会话标题，避免下载目录里堆满“下载.md”。
 * 返回 null 表示文件名不可用。
 */
export function resolveDownloadName(
  raw: string,
  sessionTitle?: string,
  defaultExtension = '.md',
): string | null {
  const sanitized = sanitizeDownloadName(raw)
  if (!sanitized) return null

  const slash = sanitized.lastIndexOf('/')
  const directory = slash >= 0 ? sanitized.slice(0, slash + 1) : ''
  const base = slash >= 0 ? sanitized.slice(slash + 1) : sanitized
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const extension = dot > 0 ? base.slice(dot) : ''

  const title = sessionTitle ? sanitizeStem(sessionTitle) : ''
  const nextStem =
    GENERIC_FILE_STEMS.has(stem.trim().toLowerCase()) && title
      ? title
      : stem || title || 'export'

  return `${directory}${nextStem}${extension || defaultExtension}`
}

/** 把文本编码成 data URL；用 data URL 而不是 blob URL，避免下载期间 object URL 被回收 */
function textToDataUrl(text: string, mime: string): { url: string; byteLength: number } {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index])
  }
  return {
    url: `data:${mime};charset=utf-8;base64,${btoa(binary)}`,
    byteLength: bytes.length,
  }
}

/** 本工具发起的下载：等待 onDeterminingFilename 给它们改名 */
type DownloadConflictAction = 'uniquify' | 'overwrite'

interface PendingDownload {
  url: string
  filename: string
  conflictAction: DownloadConflictAction
}

const pendingDownloads: PendingDownload[] = []
let downloadNameListenerReady = false

/**
 * 某些环境会忽略 downloads.download 的 filename，把文件落成默认的「下载.md」：
 * Chrome 自身的下载流程在某些版本上如此，用户的下载管理器扩展（如 IDM / 迅雷）
 * 注册 onDeterminingFilename 后也会覆盖建议名（chromium 579563）。
 * 这里自己注册 onDeterminingFilename：本工具发起的下载显式 suggest 文件名，
 * 其余下载原样交回浏览器，不影响用户其他下载。
 */
function ensureDownloadNameListener(): void {
  if (downloadNameListenerReady) return
  downloadNameListenerReady = true
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    // 先按 URL 精确匹配；URL 被规范化时退回到「本扩展发起的最早一条」
    let index = pendingDownloads.findIndex((entry) => entry.url === item.url)
    if (index < 0 && item.byExtensionId === chrome.runtime.id) index = 0
    if (index < 0) {
      // 不是本工具发起的下载：让浏览器走默认逻辑
      suggest()
      return
    }
    const [entry] = pendingDownloads.splice(index, 1)
    suggest({ filename: entry.filename, conflictAction: entry.conflictAction })
  })
}

/** 通过 chrome.downloads 写文件，无需用户手势 */
function startDownload(
  url: string,
  filename: string,
  conflictAction: DownloadConflictAction,
): Promise<number> {
  ensureDownloadNameListener()
  const entry = { url, filename, conflictAction }
  pendingDownloads.push(entry)
  // 监听器没触发（或下载直接失败）时清掉，避免长 data URL 长期占内存
  window.setTimeout(() => {
    const index = pendingDownloads.indexOf(entry)
    if (index >= 0) pendingDownloads.splice(index, 1)
  }, 30_000)
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      { url, filename, conflictAction, saveAs: false },
      (downloadId) => {
        if (chrome.runtime.lastError || typeof downloadId !== 'number') {
          reject(new Error(chrome.runtime.lastError?.message ?? '下载任务创建失败'))
          return
        }
        resolve(downloadId)
      },
    )
  })
}

/**
 * 读回 Chrome 实际写下的文件名。
 * 下载管理器一类的扩展可以注册 onDeterminingFilename 改写名字，此时我们给的 filename
 * 会被忽略（chromium 579563），回复里必须说实际名字，不能照抄请求的名字。
 */
function getSavedFileName(downloadId: number): Promise<string | null> {
  return new Promise((resolve) => {
    chrome.downloads.search({ id: downloadId }, (items) => {
      if (chrome.runtime.lastError) {
        resolve(null)
        return
      }
      const absolute = items[0]?.filename
      if (!absolute) {
        resolve(null)
        return
      }
      const parts = absolute.split(/[\\/]/)
      resolve(parts[parts.length - 1] || null)
    })
  })
}

const MAX_DATA_URL_FALLBACK_BYTES = 8 * 1024 * 1024

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]!)
  }
  return `data:${mime};base64,${btoa(binary)}`
}

/** 下载完成后回收 blob URL，避免长期占用文件句柄 */
const pendingObjectUrls = new Map<number, string>()
let objectUrlCleanupReady = false

function trackObjectUrl(downloadId: number, url: string): void {
  if (!objectUrlCleanupReady) {
    objectUrlCleanupReady = true
    chrome.downloads.onChanged.addListener((delta) => {
      if (!delta.id || !delta.state) return
      const objectUrl = pendingObjectUrls.get(delta.id)
      if (!objectUrl) return
      if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
        URL.revokeObjectURL(objectUrl)
        pendingObjectUrls.delete(delta.id)
      }
    })
  }
  pendingObjectUrls.set(downloadId, url)
}

export interface DownloadedBytes {
  downloadId: number
  /** Chrome 实际写下的文件名（可能被下载管理器改写） */
  filename: string
  bytes: number
}

/**
 * 把二进制内容保存到下载目录。
 *
 * 优先用 Blob + object URL：data URL 在二进制上要 base64，体积会膨胀 33%，
 * 大文件还会撞到 URL 长度上限。只有 Blob 路径失败且内容不大时才退回 data URL。
 */
export async function downloadBytes(
  filename: string,
  bytes: Uint8Array,
  mime: string,
  conflictAction: DownloadConflictAction = 'uniquify',
): Promise<DownloadedBytes> {
  let objectUrl: string | null = null
  try {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const blob = new Blob([copy.buffer], { type: mime })
    objectUrl = URL.createObjectURL(blob)
    const downloadId = await startDownload(objectUrl, filename, conflictAction)
    trackObjectUrl(downloadId, objectUrl)
    const savedName = (await getSavedFileName(downloadId)) ?? filename
    return { downloadId, filename: savedName, bytes: bytes.byteLength }
  } catch (error) {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    if (bytes.byteLength > MAX_DATA_URL_FALLBACK_BYTES) throw error
    const downloadId = await startDownload(
      bytesToDataUrl(bytes, mime),
      filename,
      conflictAction,
    )
    const savedName = (await getSavedFileName(downloadId)) ?? filename
    return { downloadId, filename: savedName, bytes: bytes.byteLength }
  }
}

interface TextWindow {
  content: string
  startOffset: number
  endOffset: number
  nextOffset: number | null
}

/**
 * 把字节窗口的末尾裁到完整的 UTF-8 字符边界。
 *
 * TextDecoder 对切在多字节字符中间的尾巴会补一个或几个 U+FFFD；若直接把它们
 * 留给模型，下一页的偏移还会因为“重编码长度”算错而落到半个字符上。
 */
function trimIncompleteUtf8Tail(bytes: Uint8Array): number {
  let index = bytes.length - 1
  while (index >= 0 && (bytes[index]! & 0xc0) === 0x80) index -= 1
  if (index < 0) return 0
  const lead = bytes[index]!
  const expected = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  return index + expected <= bytes.length ? bytes.length : index
}

/**
 * 按字节窗口读取文本文件，不把整文件读进内存。
 *
 * 偏移量是**字节**偏移：`File.slice` 只能按字节切，要按字符偏移就得先解码全文，
 * 大文件会一次性进内存。模型只需要把返回的 `nextOffset` 原样回传，所以字节语义
 * 对调用方是透明的。
 */
async function readTextWindow(
  file: File,
  requestedOffset: number,
  maxChars: number,
): Promise<TextWindow> {
  const finiteOffset = Number.isFinite(requestedOffset) ? requestedOffset : 0
  const startOffset = Math.min(Math.max(0, Math.floor(finiteOffset)), file.size)
  if (startOffset >= file.size) {
    return { content: '', startOffset, endOffset: file.size, nextOffset: null }
  }

  // 4 字节/字符的上界保证窗口里至少有 maxChars 个完整字符；多读 4 字节用于判断
  // 末尾是否切在多字节字符中间。
  const byteBudget = Math.min(file.size - startOffset, maxChars * MAX_UTF8_BYTES_PER_CHAR + 4)
  const raw = new Uint8Array(await file.slice(startOffset, startOffset + byteBudget).arrayBuffer())
  const completeEnd = trimIncompleteUtf8Tail(raw)
  // 起点落在字符中间、且整个窗口里没有新的字符起始字节时 trim 返回 0；
  // 退回整窗口按替换字符解码，避免返回空内容后偏移原地打转（死循环）。
  const decodableEnd = completeEnd === 0 ? raw.length : completeEnd
  const text = new TextDecoder('utf-8').decode(raw.subarray(0, decodableEnd))
  // 按码点切，不能用 slice：slice 按 UTF-16 码元切，会把 emoji 的代理对劈成两半，
  // 半截代理对重新编码会变成 U+FFFD，下一页的偏移就落到字符中间了。
  const content = text.length > maxChars ? Array.from(text).slice(0, maxChars).join('') : text
  // content 一定是合法 UTF-8 前缀，用重新编码的字节数回推真实消费量；
  // 即使文件里混有非法字节，偏移也只会小幅漂移，不会倒退。
  const endOffset = Math.min(startOffset + new TextEncoder().encode(content).length, file.size)
  return {
    content,
    startOffset,
    endOffset,
    nextOffset: endOffset < file.size ? endOffset : null,
  }
}

/** 创建当前会话的文件读写工具集合，在 Side Panel 的 agent loop 中注册 */
export function createFileTools(sessionId: string): AgentTool[] {
  return [
    {
      name: 'list_bound_files',
      description:
        'List the local files available to the current chat session, each with file name, size and last modified time. Files bound by the user are writable; files downloaded by http_request are read-only snapshots and are marked source="download". Office files include kind="office" and a format hint; read them with read_office_outline and read_office_content. Call this before file tools to learn which files are available. Returns an empty list if no file is available.',
      parameters: EMPTY_PARAMS,
      readOnly: true,
      async execute(): Promise<ToolResult> {
        const bound = await listBoundFiles(sessionId)
        const boundNames = new Set(bound.map((file) => file.name))
        const downloads = (await listSessionFiles(sessionId))
          .filter((file) => !boundNames.has(file.name))
          .map((file) => ({
            name: file.name,
            size: file.size,
            lastModified: file.createdAt,
            source: 'download' as const,
            readOnly: true as const,
          }))
        const files = [...bound, ...downloads]
        if (files.length === 0) {
          return {
            ok: true,
            data: [],
            message:
              '当前会话没有可用的本地文件。如需新建文件，可直接调用 download_file 保存到系统下载目录。',
          }
        }
        const data = files.map((file) => {
          const format = OFFICE_EXTENSIONS[getExtension(file.name)]
          return format ? { ...file, kind: 'office' as const, format } : file
        })
        return {
          ok: true,
          data,
          message: `当前会话可用 ${files.length} 个文件：${files.map((f) => f.name).join('、')}`,
        }
      },
    },
    {
      name: 'read_file',
      description:
        'Read a bounded window of a plain-text file available to the session. It can be a file the user bound to the session or a file saved by http_request (read-only snapshot). The whole file is never returned: each call returns at most max_chars characters starting at offset (a byte offset; omit it to start at the beginning), and nextOffset tells you where to continue. Read one small window first, continue with offset = nextOffset only while you still need more, and stop as soon as you have what the task needs. Use list_bound_files first to get available file names and sizes. Only plain-text files (.txt, .md, .json, .csv, code files, etc.) are supported. For Word/Excel files, call read_office_outline first and then read_office_content instead. PDF and RTF are not supported.',
      parameters: {
        type: 'object',
        properties: {
          file_name: {
            type: 'string',
            description: 'The name of the file, from list_bound_files',
          },
          offset: {
            type: 'integer',
            minimum: 0,
            description:
              'Byte offset to start at; omit for the start of the file. Pass the nextOffset returned by the previous read_file call to continue.',
          },
          max_chars: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_TEXT_WINDOW_CHARS,
            description: `Maximum characters to return (default ${DEFAULT_TEXT_WINDOW_CHARS})`,
          },
        },
        required: ['file_name'],
        additionalProperties: false,
      },
      readOnly: true,
      async execute(args): Promise<ToolResult> {
        const resolved = await findReadableFile(sessionId, String(args.file_name), '读取')
        if (!isResolved(resolved)) return resolved

        const { file } = resolved
        const binaryResult = await inspectBinaryFile(file)
        if (binaryResult) return binaryResult
        if (!isTextFile(file.name)) return rejectNonTextFile(file, '读取')

        const requestedOffset = typeof args.offset === 'number' ? args.offset : 0
        const requestedChars =
          typeof args.max_chars === 'number' && Number.isFinite(args.max_chars)
            ? args.max_chars
            : DEFAULT_TEXT_WINDOW_CHARS
        const maxChars = Math.min(MAX_TEXT_WINDOW_CHARS, Math.max(1, Math.floor(requestedChars)))
        const window = await readTextWindow(file, requestedOffset, maxChars)
        const atEnd = window.nextOffset === null

        return {
          ok: true,
          data: {
            name: file.name,
            size: file.size,
            offset: window.startOffset,
            endOffset: window.endOffset,
            content: window.content,
            ...(atEnd ? {} : { truncated: true, nextOffset: window.nextOffset }),
          },
          message: atEnd
            ? `已读取文件「${file.name}」第 ${window.startOffset}–${window.endOffset} 字节（共 ${file.size} 字节），已到文末`
            : `已读取文件「${file.name}」第 ${window.startOffset}–${window.endOffset} 字节（共 ${file.size} 字节）；用 offset = ${window.nextOffset} 继续读取后续内容`,
        }
      },
    },
    {
      name: 'write_file',
      description:
        'Write text content to a bound local file by its file name. Use list_bound_files first to get available file names. By default the file is overwritten; set mode to "append" to add content at the end. This is a side-effecting action that requires user confirmation. Only plain-text content is supported.',
      parameters: {
        type: 'object',
        properties: {
          file_name: {
            type: 'string',
            description: 'The name of the bound file, from list_bound_files',
          },
          content: {
            type: 'string',
            description: 'Text content to write',
          },
          mode: {
            type: 'string',
            enum: ['overwrite', 'append'],
            description: 'overwrite (default) replaces the whole file; append adds to the end',
          },
        },
        required: ['file_name', 'content'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      alwaysConfirm: true,
      requiresFileWritePermission: true,
      async execute(args): Promise<ToolResult> {
        const content = String(args.content)
        const mode = args.mode === 'append' ? 'append' : 'overwrite'

        const resolved = await resolveBoundFile(sessionId, String(args.file_name), '写入')
        if (!isResolved(resolved)) return resolved

        const { file, handle } = resolved
        try {
          const writable = await handle.createWritable()
          if (mode === 'append') {
            await writable.seek(file.size)
          }
          await writable.write(content)
          await writable.close()
        } catch (error) {
          return {
            ok: false,
            code: 'execution_failed',
            message: `写入文件失败：${error instanceof Error ? error.message : String(error)}`,
          }
        }

        // 写入成功后回写元数据，让侧边栏列表显示最新的大小与修改时间
        try {
          const updated = await handle.getFile()
          await updateFileMeta(sessionId, updated.name, updated.size, updated.lastModified)
        } catch (error) {
          // 元数据回写失败不影响写入结果本身
          console.warn('[file] 回写文件元数据失败', error)
        }

        return {
          ok: true,
          data: { name: file.name, bytesWritten: content.length, mode },
          message: `已${mode === 'append' ? '追加' : '覆盖'}写入文件「${file.name}」，共 ${content.length} 字节`,
        }
      },
    },
    {
      name: 'download_file',
      description:
        'Save text content as a new file into the browser Downloads folder, without requiring the user to bind a file. Use this when the user wants a new file written and no bound file fits. filename is relative to the Downloads folder and may include a subdirectory, for example "notes/todo.md"; absolute paths and ".." are rejected. Give the file a descriptive name with the extension the user asked for — never use a generic name such as "download" or "export". Prefer one file per request: put the complete content in a single call instead of writing one file per section, and only split into several files when the user asks for separate files or the content is too large for one file. An existing file with the same name is overwritten. This is a side-effecting action that requires user confirmation.',
      parameters: {
        type: 'object',
        properties: {
          filename: {
            type: 'string',
            description:
              'Descriptive file name relative to the Downloads folder, e.g. "weekly-report.md" or "notes/todo.md". Include the extension. No absolute paths, no "..".',
          },
          content: {
            type: 'string',
            description: 'Text content to write into the file',
          },
        },
        required: ['filename', 'content'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const content = String(args.content ?? '')
        let sessionTitle: string | undefined
        try {
          sessionTitle = (await getSession(sessionId))?.title
        } catch {
          // 读不到标题不影响下载，退回到请求里的名字
        }
        const safeName = resolveDownloadName(String(args.filename ?? ''), sessionTitle)
        if (!safeName) {
          return {
            ok: false,
            code: 'invalid_args',
            message:
              '文件名无效：不能为空、不能是绝对路径、不能包含 ..；如需子目录请用正斜杠分隔（如 notes/todo.md）',
          }
        }

        try {
          const { url, byteLength } = textToDataUrl(content, mimeForDownload(safeName))
          const downloadId = await startDownload(url, safeName, 'overwrite')
          // Chrome（或别的下载管理器扩展）可能改写文件名，以磁盘上的实际名字为准
          const savedName = (await getSavedFileName(downloadId)) ?? safeName
          // 只在会话里记一条元数据；文件本体已经在下载目录，不重复存
          try {
            await appendSessionArtifact(sessionId, {
              name: savedName,
              downloadId,
              bytes: byteLength,
              createdAt: Date.now(),
            })
          } catch (error) {
            console.warn('[file] 产物登记失败', error)
          }
          return {
            ok: true,
            data: { downloadId, filename: savedName, bytesWritten: byteLength },
            message:
              savedName === safeName
                ? `已保存到下载目录：${savedName}（${byteLength} 字节）`
                : `已保存到下载目录：${savedName}（${byteLength} 字节；浏览器没有采用请求的文件名 ${safeName}，被改写了，可提醒用户检查下载管理器扩展）`,
          }
        } catch (error) {
          return {
            ok: false,
            code: 'execution_failed',
            message: `保存文件失败：${error instanceof Error ? error.message : String(error)}`,
          }
        }
      },
    },
  ]
}
