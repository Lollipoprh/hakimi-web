// Office 文件只读工具：文件句柄与解析都留在 Side Panel，不经过 Service Worker。
import type { AgentTool, AgentToolContext, ToolResult } from 'agent-core'
import {
  detectFormat,
  getDocumentBlockStarts,
  MAX_OFFICE_FILE_BYTES,
  OFFICE_SIZE_LIMITS,
  OfficeParseError,
  readSheetRange,
  type OfficeFormat,
  type OutlineEntry,
  type ParsedDocument,
  type ParsedOffice,
} from 'office-parser'
import { getReadableFile } from '../shared/file-handle-store'
import { parseCachedOffice } from './office-cache'

const DEFAULT_CONTENT_CHARS = 8_000
const OUTLINE_BUDGET_CHARS = 6_000
const OUTLINE_MAX_ENTRIES = 200
const OUTLINE_TITLE_CHARS = 120

/** 工具自己签发的续读位置可以落在块内；普通 offset 仍向下对齐，避免误切表格 */
const continuationOffsets = new WeakMap<ParsedDocument, Set<number>>()

function rememberContinuation(document: ParsedDocument, offset: number | null): void {
  if (offset === null) return
  const offsets = continuationOffsets.get(document) ?? new Set<number>()
  offsets.add(offset)
  continuationOffsets.set(document, offsets)
}

export interface LoadedOfficeFile {
  file: File
  bytes: Uint8Array
  format: OfficeFormat
  /** 用户绑定的文件才有句柄；HTTP 下载副本没有句柄，只能读不能写回 */
  handle?: FileSystemFileHandle
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function unsupportedFormat(fileName: string, reason?: string): ToolResult {
  const details: Record<string, string> = {
    pdf: 'PDF 暂不支持',
    rtf: 'RTF 暂不支持，请在 Word 中另存为 .docx',
    html: '这是网页格式而非 Word 二进制文档，请另存为 .docx',
    ppt: 'PowerPoint 暂不支持',
  }
  const knownReason = reason ? details[reason] : undefined
  return {
    ok: false,
    code: 'unsupported_page',
    message: knownReason
      ? `文件「${fileName}」：${knownReason}；目前支持 doc/docx/xls/xlsx`
      : `无法识别文件「${fileName}」，可能已损坏或扩展名与实际格式不符；目前支持 doc/docx/xls/xlsx`,
  }
}

function mapOfficeError(fileName: string, error: unknown): ToolResult {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return { ok: false, code: 'cancelled', message: `已取消读取「${fileName}」` }
  }
  if (!(error instanceof OfficeParseError)) {
    return {
      ok: false,
      code: 'execution_failed',
      message: `解析文件「${fileName}」失败，请确认文件未损坏并可正常打开`,
    }
  }

  const code = error.code
  if (code === 'aborted') {
    return { ok: false, code: 'cancelled', message: `已取消读取「${fileName}」` }
  }
  if (code === 'invalid_args' || code === 'invalid_sheet' || code === 'invalid_range') {
    return { ok: false, code: 'invalid_args', message: error.detail ?? '读取参数无效' }
  }
  if (code === 'encrypted') {
    return {
      ok: false,
      code: 'execution_failed',
      message: `文件「${fileName}」已加密，请先取消密码后重新绑定`,
    }
  }
  if (code === 'unsupported_format') {
    return unsupportedFormat(fileName, error.detail)
  }
  if (code.includes('too_large') || code.includes('limit') || code.includes('ratio')) {
    return {
      ok: false,
      code: 'execution_failed',
      message: `文件「${fileName}」超出安全解析上限${error.detail ? `：${error.detail}` : ''}`,
    }
  }
  return {
    ok: false,
    code: 'execution_failed',
    message: `解析文件「${fileName}」失败${error.detail ? `：${error.detail}` : '，文件可能已损坏'}；可尝试另存为 .docx/.xlsx 后重试`,
  }
}

/** Office 专用加载入口：不复用 read_file 的文本扩展名白名单。 */
export async function loadBoundOfficeFile(
  sessionId: string,
  fileName: string,
): Promise<LoadedOfficeFile | ToolResult> {
  const readable = await getReadableFile(sessionId, fileName)
  if (!readable.ok) {
    if (readable.reason === 'unreadable') {
      return {
        ok: false,
        code: 'execution_failed',
        message: `文件「${fileName}」无法读取，可能已被移动或删除。请提醒用户解绑后重新添加该文件`,
      }
    }
    return {
      ok: false,
      code: 'invalid_args',
      message: `当前会话没有可读取的文件「${fileName}」，请先调用 list_bound_files 确认可用文件名，或提醒用户重新添加`,
    }
  }

  const file = readable.value.file
  const handle = readable.value.handle

  if (file.size > MAX_OFFICE_FILE_BYTES) {
    return {
      ok: false,
      code: 'execution_failed',
      message: `文件「${fileName}」大小为 ${formatMb(file.size)}，超过 Office 文件总上限 ${formatMb(MAX_OFFICE_FILE_BYTES)}`,
    }
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const detected = detectFormat(bytes)
    if (detected.kind === 'encrypted') {
      return {
        ok: false,
        code: 'execution_failed',
        message: `文件「${fileName}」已加密，请先取消密码后重新绑定`,
      }
    }
    if (detected.kind === 'unsupported') return unsupportedFormat(fileName, detected.reason)

    const format = detected.kind
    const sizeLimit = OFFICE_SIZE_LIMITS[format]
    if (file.size > sizeLimit) {
      return {
        ok: false,
        code: 'execution_failed',
        message: `文件「${fileName}」实际为 ${format}，大小 ${formatMb(file.size)}，超过该格式上限 ${formatMb(sizeLimit)}`,
      }
    }
    return { file, bytes, format, handle }
  } catch (error) {
    return mapOfficeError(fileName, error)
  }
}

async function loadParsedOffice(
  sessionId: string,
  fileName: string,
  context: AgentToolContext,
): Promise<{ loaded: LoadedOfficeFile; parsed: ParsedOffice } | ToolResult> {
  const loaded = await loadBoundOfficeFile(sessionId, fileName)
  if (!('bytes' in loaded)) return loaded

  try {
    const parsed = await parseCachedOffice({
      sessionId,
      file: loaded.file,
      bytes: loaded.bytes,
      signal: context.signal,
    })
    return { loaded, parsed }
  } catch (error) {
    return mapOfficeError(fileName, error)
  }
}

function isParsed(
  result: { loaded: LoadedOfficeFile; parsed: ParsedOffice } | ToolResult,
): result is { loaded: LoadedOfficeFile; parsed: ParsedOffice } {
  return 'parsed' in result
}

function clippedOutlineEntry(entry: OutlineEntry): OutlineEntry {
  return {
    ...entry,
    title:
      entry.title.length <= OUTLINE_TITLE_CHARS
        ? entry.title
        : `${entry.title.slice(0, OUTLINE_TITLE_CHARS - 1)}…`,
  }
}

function documentOutline(document: ParsedDocument): {
  outline: OutlineEntry[]
  truncated: boolean
  nextOffset?: number
} {
  const outline: OutlineEntry[] = []
  let truncated = false
  for (const source of document.outline) {
    if (outline.length >= OUTLINE_MAX_ENTRIES) {
      truncated = true
      break
    }
    const entry = clippedOutlineEntry(source)
    if (JSON.stringify([...outline, entry]).length > OUTLINE_BUDGET_CHARS) {
      truncated = true
      break
    }
    outline.push(entry)
  }
  const last = outline.at(-1)
  return {
    outline,
    truncated,
    ...(truncated && last ? { nextOffset: last.charStart + last.chars } : {}),
  }
}

function alignBlockStart(document: ParsedDocument, offset: number): number {
  const starts = getDocumentBlockStarts(document)
  let low = 0
  let high = starts.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((starts[middle] ?? Number.POSITIVE_INFINITY) <= offset) low = middle
    else high = middle - 1
  }
  return starts[low] ?? 0
}

function readDocumentContent(
  fileName: string,
  document: ParsedDocument,
  args: Record<string, unknown>,
): ToolResult {
  const section = typeof args.section === 'number' ? args.section : undefined
  const requestedOffset = typeof args.offset === 'number' ? args.offset : undefined
  const maxChars =
    typeof args.max_chars === 'number' ? args.max_chars : DEFAULT_CONTENT_CHARS
  const bothSectionAndOffset = section !== undefined && requestedOffset !== undefined

  if (section !== undefined) {
    const entry = document.outline.find((item) => item.index === section)
    if (!entry) {
      return {
        ok: false,
        code: 'invalid_args',
        message:
          document.outline.length === 0
            ? `文件「${fileName}」没有可用大纲，section 无效；请改用 offset 按字符位置读取`
            : `section ${section} 越界；可用范围为 1–${document.outline.length}`,
      }
    }

    const startChar = Math.min(entry.charStart, document.charCount)
    const sectionEnd = Math.min(entry.charStart + entry.chars, document.charCount)
    const endChar = Math.min(startChar + maxChars, sectionEnd)
    const nextOffset = endChar < sectionEnd ? endChar : null
    rememberContinuation(document, nextOffset)
    return {
      ok: true,
      data: {
        file: fileName,
        section,
        title: entry.title,
        startChar,
        endChar,
        truncated: nextOffset !== null,
        nextOffset,
        text: document.markdown.slice(startChar, endChar),
      },
      message: `已读取《${fileName}》第 ${section} 节（第 ${startChar}–${endChar} 字符）${
        nextOffset !== null ? `；本节未读完，用 offset = ${nextOffset} 继续` : ''
      }${bothSectionAndOffset ? '；同时提供了 section 和 offset，已忽略 offset' : ''}`,
    }
  }

  if (requestedOffset !== undefined && requestedOffset >= document.charCount) {
    return {
      ok: true,
      data: {
        file: fileName,
        startChar: document.charCount,
        endChar: document.charCount,
        truncated: false,
        nextOffset: null,
        text: '',
      },
      message: `已到《${fileName}》文末（共 ${document.charCount} 字符）`,
    }
  }

  const isContinuation =
    requestedOffset !== undefined && continuationOffsets.get(document)?.has(requestedOffset) === true
  const startChar = isContinuation
    ? (requestedOffset ?? 0)
    : alignBlockStart(document, requestedOffset ?? 0)
  const endChar = Math.min(startChar + maxChars, document.charCount)
  const nextOffset = endChar < document.charCount ? endChar : null
  rememberContinuation(document, nextOffset)
  return {
    ok: true,
    data: {
      file: fileName,
      startChar,
      endChar,
      truncated: nextOffset !== null,
      nextOffset,
      text: document.markdown.slice(startChar, endChar),
    },
    message: `已读取《${fileName}》第 ${startChar}–${endChar} 字符${
      nextOffset !== null ? `；用 offset = ${nextOffset} 继续` : '，已到文末'
    }`,
  }
}

function columnName(columnCount: number): string {
  let value = Math.max(1, columnCount)
  let name = ''
  while (value > 0) {
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name
    value = Math.floor((value - 1) / 26)
  }
  return name || 'A'
}

export function createOfficeTools(sessionId: string): AgentTool[] {
  return [
    {
      name: 'read_office_outline',
      description:
        'Show the structure of a bound Office document (.docx/.doc/.xlsx/.xls) without returning its full text: headings with character ranges for Word files, or sheets with used ranges and header rows for Excel files. Call this first, then use read_office_content to read only the section or range you need.',
      parameters: {
        type: 'object',
        properties: {
          file_name: { type: 'string', description: 'Bound file name from list_bound_files' },
        },
        required: ['file_name'],
        additionalProperties: false,
      },
      readOnly: true,
      async execute(args, context): Promise<ToolResult> {
        const result = await loadParsedOffice(sessionId, String(args.file_name), context)
        if (!isParsed(result)) return result
        const { loaded, parsed } = result

        if (parsed.kind === 'document' && parsed.document) {
          const outline = documentOutline(parsed.document)
          const total = parsed.document.outline.length
          const continuation =
            outline.nextOffset === undefined
              ? ''
              : `；仅返回前 ${outline.outline.length} 节（共 ${total} 节），用 read_office_content 的 offset = ${outline.nextOffset} 继续读剩余部分`
          return {
            ok: true,
            data: {
              file: loaded.file.name,
              format: parsed.format,
              kind: parsed.kind,
              charCount: parsed.document.charCount,
              outline: outline.outline,
              outlineTotal: total,
              ...(outline.truncated ? { truncated: true } : {}),
              ...(outline.nextOffset === undefined ? {} : { nextOffset: outline.nextOffset }),
              warnings: parsed.warnings,
            },
            message:
              total === 0
                ? `《${loaded.file.name}》没有标题大纲，共 ${parsed.document.charCount} 字符；请用 read_office_content 的 offset 读取`
                : `《${loaded.file.name}》共 ${total} 节、${parsed.document.charCount} 字符；用 read_office_content 按 section 或 offset 读取${continuation}`,
          }
        }

        if (parsed.kind === 'spreadsheet' && parsed.workbook) {
          const active = parsed.workbook.sheets.find(
            (sheet) => sheet.name === parsed.workbook?.activeSheet,
          )
          const defaultRange = active
            ? active.rows === 0
              ? '空工作表'
              : `A1:${columnName(active.cols)}${Math.min(active.rows, 51)}`
            : '无可见工作表'
          return {
            ok: true,
            data: {
              file: loaded.file.name,
              format: parsed.format,
              kind: parsed.kind,
              sheets: parsed.workbook.sheets,
              activeSheet: parsed.workbook.activeSheet,
              warnings: parsed.warnings,
            },
            message: `《${loaded.file.name}》含 ${parsed.workbook.sheets.length} 个工作表；默认读取「${parsed.workbook.activeSheet}」${defaultRange}`,
          }
        }

        return {
          ok: false,
          code: 'execution_failed',
          message: `文件「${loaded.file.name}」没有可读取的文档内容`,
        }
      },
    },
    {
      name: 'read_office_content',
      description:
        'Read a bounded slice of a bound Office document. For Word files pass section (1-based outline index) or offset (character offset in the rendered markdown). For Excel files pass sheet and range (A1 notation) or omit them to read the header plus the first rows. Content is returned as markdown (Word) or a markdown/TSV table (Excel). Text is capped per call; nextOffset, nextRange or hasMore tells you how to continue. Spreadsheet values are displayed text by default; pass values="raw" before computing totals.',
      parameters: {
        type: 'object',
        properties: {
          file_name: { type: 'string' },
          section: {
            type: 'integer',
            minimum: 1,
            description: 'Word: outline index from read_office_outline',
          },
          offset: {
            type: 'integer',
            minimum: 0,
            description: 'Word: character offset, alternative to section',
          },
          sheet: { type: 'string', description: 'Excel: sheet name, default first visible sheet' },
          range: {
            type: 'string',
            description: 'Excel: A1:D40; default header row + 50 data rows',
          },
          include_header: {
            type: 'boolean',
            description: 'Excel: repeat the header row when range starts below row 1 (default true)',
          },
          values: {
            type: 'string',
            enum: ['formatted', 'raw'],
            description:
              'formatted (default) shows displayed values; raw shows numbers and ISO dates',
          },
          max_chars: {
            type: 'integer',
            minimum: 500,
            maximum: 16_000,
            description: 'Default 8000',
          },
        },
        required: ['file_name'],
        additionalProperties: false,
      },
      readOnly: true,
      async execute(args, context): Promise<ToolResult> {
        const result = await loadParsedOffice(sessionId, String(args.file_name), context)
        if (!isParsed(result)) return result
        const { loaded, parsed } = result

        if (parsed.kind === 'document' && parsed.document) {
          return readDocumentContent(loaded.file.name, parsed.document, args)
        }
        if (parsed.kind !== 'spreadsheet' || !parsed.workbook) {
          return {
            ok: false,
            code: 'execution_failed',
            message: `文件「${loaded.file.name}」没有可读取的表格内容`,
          }
        }

        try {
          const table = readSheetRange(parsed, {
            sheet: typeof args.sheet === 'string' ? args.sheet : undefined,
            range: typeof args.range === 'string' ? args.range : undefined,
            includeHeader:
              typeof args.include_header === 'boolean' ? args.include_header : undefined,
            values: args.values === 'raw' ? 'raw' : 'formatted',
            maxChars:
              typeof args.max_chars === 'number' ? args.max_chars : DEFAULT_CONTENT_CHARS,
          })
          const usedRange = parsed.workbook.sheets.find((sheet) => sheet.name === table.sheet)
            ?.usedRange
          const bounds = usedRange
            ? /^[A-Z]+(\d+):[A-Z]+(\d+)$/.exec(usedRange)
            : null
          const usedStartRow = bounds ? Number(bounds[1]) : 1
          const usedEndRow = bounds ? Number(bounds[2]) : table.endRow
          const remainingRows = table.hasMore ? Math.max(0, usedEndRow - table.endRow) : 0
          const includesHeader =
            table.header.length > 0 &&
            (table.startRow === usedStartRow ||
              (table.startRow > usedStartRow && args.include_header !== false))
          return {
            ok: true,
            data: { file: loaded.file.name, ...table },
            message: `已读取「${table.sheet}」${table.range}${
              includesHeader ? '（含表头）' : ''
            }，该表有效范围共 ${table.totalRows} 行${
              table.hasMore ? `，还有 ${remainingRows} 行未读` : '，当前行范围已读完'
            }${table.nextRange ? `；用 nextRange = ${table.nextRange} 继续` : ''}${
              table.truncated ? '；本次内容已按字符或单元格上限裁剪' : ''
            }`,
          }
        } catch (error) {
          if (error instanceof OfficeParseError && error.code === 'invalid_sheet') {
            return {
              ok: false,
              code: 'invalid_args',
              message: `工作表「${String(args.sheet ?? '')}」不存在；可用工作表：${parsed.workbook.sheets
                .map((sheet) => sheet.name)
                .join('、')}`,
            }
          }
          if (error instanceof OfficeParseError && error.code === 'invalid_range') {
            return {
              ok: false,
              code: 'invalid_args',
              message: `Excel 范围「${String(args.range ?? '')}」无效，请使用 A1:D40 这样的行列范围${
                error.detail ? `（${error.detail}）` : ''
              }`,
            }
          }
          return mapOfficeError(loaded.file.name, error)
        }
      },
    },
  ]
}
