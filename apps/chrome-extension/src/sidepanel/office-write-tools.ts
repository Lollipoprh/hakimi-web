// Office 新建工具：生成 docx/xlsx 并保存到下载目录，不触碰已绑定文件。
import type { AgentTool, ToolResult } from 'agent-core'
import {
  createDocx,
  createXlsx,
  editDocx,
  editXlsx,
  MAX_APPEND_ROWS,
  MAX_CELLS_PER_EDIT,
  MAX_EDIT_OPERATIONS,
  MAX_MARKDOWN_CHARS,
  OfficeWriteError,
  type CellValue,
  type DocxOperation,
  type SheetDefinition,
} from 'office-writer'
import { getFileHandle, updateFileMeta } from '../shared/file-handle-store'
import { appendSessionArtifact, getSession } from '../shared/session-storage'
import { clearOfficeCache } from './office-cache'
import { loadBoundOfficeFile } from './office-tools'
import {
  clearEditSnapshot,
  getEditSnapshot,
  recordEditSnapshot,
} from './office-edit-history'
import { downloadBytes, mimeForDownload, resolveDownloadName } from './file-tools'

type OfficeEditExtension = '.docx' | '.docm' | '.xlsx' | '.xlsm'

type OfficeCreateExtension = '.docx' | '.xlsx'

function formatKb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** HTTP 工具下载到会话的副本没有句柄，只能读；覆盖原文件的分支必须明确拒绝 */
function readOnlyDownloadError(fileName: string): ToolResult {
  return {
    ok: false,
    code: 'invalid_args',
    message: `「${fileName}」是 HTTP 下载到当前会话的只读副本，不能覆盖原文件；请选择「另存为」，或让用户先绑定磁盘上的原文件`,
  }
}

function mapWriteError(error: unknown): ToolResult {
  if (error instanceof OfficeWriteError) {
    const detail = error.detail ? `：${error.detail}` : ''
    if (error.code === 'too_large') {
      return { ok: false, code: 'invalid_args', message: `内容超出生成上限${detail}` }
    }
    if (error.code === 'invalid_args') {
      return { ok: false, code: 'invalid_args', message: `${error.message}${detail}` }
    }
    return { ok: false, code: 'execution_failed', message: `生成文档失败：${error.message}${detail}` }
  }
  return {
    ok: false,
    code: 'execution_failed',
    message: `生成文档失败：${error instanceof Error ? error.message : String(error)}`,
  }
}

/** 新建只接受严格匹配的现代扩展名；不做 .doc→.docx 之类的隐式转换。 */
function resolveCreateName(
  raw: string,
  sessionTitle: string | undefined,
  extension: OfficeCreateExtension,
): string | ToolResult {
  const value = raw.trim()
  if (!value) {
    return { ok: false, code: 'invalid_args', message: 'file_name 不能为空' }
  }
  const lower = value.toLowerCase()
  if (lower.endsWith('.doc') || lower.endsWith('.xls')) {
    return {
      ok: false,
      code: 'invalid_args',
      message: '旧版 .doc/.xls 只支持读取，不支持生成；请使用 .docx 或 .xlsx',
    }
  }
  if (!lower.endsWith(extension)) {
    return {
      ok: false,
      code: 'invalid_args',
      message: `file_name 必须以 ${extension} 结尾，不要使用其他扩展名`,
    }
  }
  const safeName = resolveDownloadName(value, sessionTitle, extension)
  if (!safeName) {
    return {
      ok: false,
      code: 'invalid_args',
      message: '文件名无效：不能是绝对路径、不能包含 ..；如需子目录请用正斜杠分隔',
    }
  }
  return safeName
}

function isToolResult(value: unknown): value is ToolResult {
  return typeof value === 'object' && value !== null && 'ok' in value && 'message' in value
}

async function sessionTitleOf(sessionId: string): Promise<string | undefined> {
  try {
    return (await getSession(sessionId))?.title
  } catch {
    return undefined
  }
}

async function registerArtifact(
  sessionId: string,
  name: string,
  downloadId: number,
  bytes: number,
): Promise<void> {
  try {
    await appendSessionArtifact(sessionId, {
      name,
      downloadId,
      bytes,
      createdAt: Date.now(),
    })
  } catch (error) {
    // 产物登记失败不影响文件已经生成的事实
    console.warn('[office] 产物登记失败', error)
  }
}

function parseSheets(raw: unknown): SheetDefinition[] | ToolResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, code: 'invalid_args', message: 'sheets 必须是非空数组' }
  }
  const sheets: SheetDefinition[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      return { ok: false, code: 'invalid_args', message: 'sheets 的每一项必须是对象' }
    }
    const record = item as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name : ''
    if (!Array.isArray(record.rows)) {
      return { ok: false, code: 'invalid_args', message: '每个 sheet 必须包含 rows 数组' }
    }
    const rows: CellValue[][] = []
    for (const row of record.rows) {
      if (!Array.isArray(row)) {
        return { ok: false, code: 'invalid_args', message: 'rows 的每一项必须是数组' }
      }
      const cells: CellValue[] = []
      for (const value of row) {
        if (
          value !== null &&
          typeof value !== 'string' &&
          typeof value !== 'number' &&
          typeof value !== 'boolean'
        ) {
          return {
            ok: false,
            code: 'invalid_args',
            message: '单元格值只能是字符串、数字、布尔值或 null',
          }
        }
        cells.push(value)
      }
      rows.push(cells)
    }
    sheets.push({ name, rows })
  }
  return sheets
}

function isCellValue(value: unknown): value is CellValue {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
}

function parseDocxOperations(raw: unknown): DocxOperation[] | ToolResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, code: 'invalid_args', message: 'operations 必须是非空数组' }
  }
  if (raw.length > MAX_EDIT_OPERATIONS) {
    return {
      ok: false,
      code: 'invalid_args',
      message: `单次最多 ${MAX_EDIT_OPERATIONS} 个操作`,
    }
  }

  const operations: DocxOperation[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      return { ok: false, code: 'invalid_args', message: 'operations 的每一项必须是对象' }
    }
    const record = item as Record<string, unknown>
    const op = record.op
    const stringField = (key: string): string | null =>
      typeof record[key] === 'string' ? (record[key] as string) : null

    if (op === 'replace_text') {
      const find = stringField('find')
      const replace = stringField('replace')
      if (find === null || find === '' || replace === null) {
        return { ok: false, code: 'invalid_args', message: 'replace_text 需要非空的 find 和 replace' }
      }
      const mode = record.mode
      if (mode !== undefined && mode !== 'single_run' && mode !== 'paragraph') {
        return {
          ok: false,
          code: 'invalid_args',
          message: 'replace_text 的 mode 只能是 single_run 或 paragraph',
        }
      }
      operations.push({
        op: 'replace_text',
        find,
        replace,
        ...(record.all === true ? { all: true } : {}),
        ...(mode === 'paragraph' ? { mode: 'paragraph' as const } : {}),
      })
      continue
    }
    if (op === 'append_paragraph') {
      const text = stringField('text')
      if (text === null) {
        return { ok: false, code: 'invalid_args', message: 'append_paragraph 需要 text' }
      }
      operations.push({ op: 'append_paragraph', text })
      continue
    }
    if (op === 'insert_paragraph_after') {
      const anchor = stringField('anchor')
      const text = stringField('text')
      if (anchor === null || anchor === '' || text === null) {
        return {
          ok: false,
          code: 'invalid_args',
          message: 'insert_paragraph_after 需要非空的 anchor 和 text',
        }
      }
      operations.push({ op: 'insert_paragraph_after', anchor, text })
      continue
    }
    if (op === 'delete_paragraph') {
      const anchor = stringField('anchor')
      if (anchor === null || anchor === '') {
        return { ok: false, code: 'invalid_args', message: 'delete_paragraph 需要非空的 anchor' }
      }
      operations.push({
        op: 'delete_paragraph',
        anchor,
        ...(record.all === true ? { all: true } : {}),
      })
      continue
    }
    if (op === 'set_table_cell') {
      const text = stringField('text')
      const table = record.table
      const row = record.row
      const column = record.column
      const positive = (value: unknown): value is number =>
        typeof value === 'number' && Number.isInteger(value) && value >= 1
      if (text === null || !positive(table) || !positive(row) || !positive(column)) {
        return {
          ok: false,
          code: 'invalid_args',
          message: 'set_table_cell 需要 text 与 1 起的 table/row/column',
        }
      }
      operations.push({ op: 'set_table_cell', table, row, column, text })
      continue
    }
    return { ok: false, code: 'invalid_args', message: `未知操作：${String(op)}` }
  }
  return operations
}

function parseXlsxCells(raw: unknown): Record<string, CellValue> | undefined | ToolResult {
  if (raw === undefined) return undefined
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, code: 'invalid_args', message: 'cells 必须是 A1 引用到值的对象' }
  }
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > MAX_CELLS_PER_EDIT) {
    return { ok: false, code: 'invalid_args', message: `单次最多 ${MAX_CELLS_PER_EDIT} 个单元格` }
  }
  const cells: Record<string, CellValue> = {}
  for (const [reference, value] of entries) {
    if (!isCellValue(value)) {
      return { ok: false, code: 'invalid_args', message: `单元格 ${reference} 的值类型不受支持` }
    }
    cells[reference] = value
  }
  return cells
}

function parseAppendRows(raw: unknown): CellValue[][] | undefined | ToolResult {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) {
    return { ok: false, code: 'invalid_args', message: 'append_rows 必须是二维数组' }
  }
  if (raw.length > MAX_APPEND_ROWS) {
    return { ok: false, code: 'invalid_args', message: `单次最多追加 ${MAX_APPEND_ROWS} 行` }
  }
  const rows: CellValue[][] = []
  for (const row of raw) {
    if (!Array.isArray(row)) {
      return { ok: false, code: 'invalid_args', message: 'append_rows 的每一项必须是数组' }
    }
    const cells: CellValue[] = []
    for (const value of row) {
      if (!isCellValue(value)) {
        return { ok: false, code: 'invalid_args', message: '追加行的值类型不受支持' }
      }
      cells.push(value)
    }
    rows.push(cells)
  }
  return rows
}

function ensureEditExtension(name: string, kind: 'docx' | 'xlsx'): ToolResult | null {
  const lower = name.toLowerCase()
  if (kind === 'docx') {
    if (lower.endsWith('.doc')) {
      return {
        ok: false,
        code: 'unsupported_page',
        message: '.doc 是旧版二进制格式，只支持读取；请让用户在 Word/WPS 中另存为 .docx 后再编辑',
      }
    }
    if (!lower.endsWith('.docx') && !lower.endsWith('.docm')) {
      return { ok: false, code: 'invalid_args', message: 'edit_docx 只接受 .docx / .docm 文件' }
    }
    return null
  }
  if (lower.endsWith('.xls')) {
    return {
      ok: false,
      code: 'unsupported_page',
      message: '.xls 是旧版二进制格式，只支持读取；请让用户在 Excel/WPS 中另存为 .xlsx 后再编辑',
    }
  }
  if (!lower.endsWith('.xlsx') && !lower.endsWith('.xlsm')) {
    return { ok: false, code: 'invalid_args', message: 'edit_xlsx 只接受 .xlsx / .xlsm 文件' }
  }
  return null
}

function deriveSaveAsName(name: string): string | ToolResult {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  const safe = resolveDownloadName(`${stem}（修改版）${extension}`)
  if (!safe) {
    return { ok: false, code: 'invalid_args', message: '无法生成另存文件名' }
  }
  return safe
}

function mapFileWriteError(error: unknown, fileName: string): ToolResult {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') {
      return {
        ok: false,
        code: 'execution_failed',
        message: `写入「${fileName}」的权限已失效，请重新授权写入（无需重新绑定文件）`,
      }
    }
    if (error.name === 'NoModificationAllowedError' || error.name === 'InvalidStateError') {
      return {
        ok: false,
        code: 'execution_failed',
        message: `文件「${fileName}」正被其他程序占用，请关闭 Word/WPS 后重试`,
      }
    }
  }
  return {
    ok: false,
    code: 'execution_failed',
    message: `写入文件「${fileName}」失败：${error instanceof Error ? error.message : String(error)}`,
  }
}

/**
 * 覆盖写回前再次读取文件，确认没有被外部修改。
 * 返回 null 表示写入成功，否则返回错误结果。
 */
async function writeBack(
  handle: FileSystemFileHandle,
  bytes: Uint8Array,
  expected: { size: number; lastModified: number },
  fileName: string,
): Promise<ToolResult | null> {
  let current: File
  try {
    current = await handle.getFile()
  } catch {
    return {
      ok: false,
      code: 'execution_failed',
      message: `无法读取「${fileName}」，可能已被移动或删除`,
    }
  }
  if (current.size !== expected.size || current.lastModified !== expected.lastModified) {
    return {
      ok: false,
      code: 'execution_failed',
      message: `文件「${fileName}」已被其他程序修改，请重新读取后再编辑`,
    }
  }
  try {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const writable = await handle.createWritable()
    await writable.write(copy)
    await writable.close()
    return null
  } catch (error) {
    return mapFileWriteError(error, fileName)
  }
}

export function createOfficeWriteTools(sessionId: string): AgentTool[] {
  return [
    {
      name: 'create_docx',
      description:
        'Create a new Word document (.docx) from markdown and save it to the Downloads folder. ' +
        'Supports headings (#..######), paragraphs, bullet/ordered lists, GFM tables, fenced code blocks, ' +
        'and **bold** / *italic* / `code` inline. Existing files are kept unless overwrite is true. ' +
        'This is a side-effecting action that requires user confirmation.',
      parameters: {
        type: 'object',
        properties: {
          file_name: {
            type: 'string',
            description: 'File name ending in .docx; may include a subdirectory',
          },
          markdown: { type: 'string', maxLength: MAX_MARKDOWN_CHARS },
          title: {
            type: 'string',
            description: 'Document title shown in Word properties',
          },
          overwrite: {
            type: 'boolean',
            description: 'Replace an existing file with the same name (default false)',
          },
        },
        required: ['file_name', 'markdown'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      alwaysConfirm: (args) => args.overwrite === true,
      async execute(args): Promise<ToolResult> {
        const markdown = typeof args.markdown === 'string' ? args.markdown : ''
        const sessionTitle = await sessionTitleOf(sessionId)
        const resolved = resolveCreateName(String(args.file_name ?? ''), sessionTitle, '.docx')
        if (isToolResult(resolved)) return resolved

        try {
          const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined
          const { bytes, characters } = await createDocx(markdown, title ? { title } : {})
          const saved = await downloadBytes(
            resolved,
            bytes,
            mimeForDownload(resolved),
            args.overwrite === true ? 'overwrite' : 'uniquify',
          )
          await registerArtifact(sessionId, saved.filename, saved.downloadId, saved.bytes)
          return {
            ok: true,
            data: {
              file: saved.filename,
              downloadId: saved.downloadId,
              bytes: saved.bytes,
              characters,
            },
            message: args.overwrite === true
              ? `已生成并覆盖《${saved.filename}》（${formatKb(saved.bytes)}），保存在下载目录`
              : `已生成《${saved.filename}》（${formatKb(saved.bytes)}），保存在下载目录`,
          }
        } catch (error) {
          return mapWriteError(error)
        }
      },
    },
    {
      name: 'create_xlsx',
      description:
        'Create a new Excel workbook (.xlsx) from sheet definitions and save it to Downloads. ' +
        'Each sheet has a name and rows of values (string, number, boolean, null); a string starting with "=" ' +
        'becomes a formula. Existing files are kept unless overwrite is true. ' +
        'This is a side-effecting action that requires user confirmation.',
      parameters: {
        type: 'object',
        properties: {
          file_name: { type: 'string', description: 'File name ending in .xlsx' },
          sheets: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                rows: { type: 'array', items: { type: 'array' } },
              },
              required: ['name', 'rows'],
              additionalProperties: false,
            },
          },
          overwrite: { type: 'boolean' },
        },
        required: ['file_name', 'sheets'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      alwaysConfirm: (args) => args.overwrite === true,
      async execute(args): Promise<ToolResult> {
        const sheets = parseSheets(args.sheets)
        if (!Array.isArray(sheets)) return sheets
        const sessionTitle = await sessionTitleOf(sessionId)
        const resolved = resolveCreateName(String(args.file_name ?? ''), sessionTitle, '.xlsx')
        if (isToolResult(resolved)) return resolved

        try {
          const result = await createXlsx(sheets)
          const saved = await downloadBytes(
            resolved,
            result.bytes,
            mimeForDownload(resolved),
            args.overwrite === true ? 'overwrite' : 'uniquify',
          )
          await registerArtifact(sessionId, saved.filename, saved.downloadId, saved.bytes)
          return {
            ok: true,
            data: {
              file: saved.filename,
              downloadId: saved.downloadId,
              bytes: saved.bytes,
              sheets: result.sheetNames,
              cells: result.cells,
              warnings: result.warnings,
            },
            message: `${args.overwrite === true ? '已生成并覆盖' : '已生成'}《${saved.filename}》（${formatKb(saved.bytes)}，${result.sheetNames.length} 个工作表），保存在下载目录`,
          }
        } catch (error) {
          return mapWriteError(error)
        }
      },
    },
    {
      name: 'edit_docx',
      description:
        'Edit a bound .docx. operations is a list; each has op plus its own fields: ' +
        'replace_text (find, replace, all, mode: "single_run"|"paragraph"), append_paragraph (text), ' +
        'insert_paragraph_after (anchor, text), delete_paragraph (anchor, all), ' +
        'set_table_cell (table, row, column, text; table/row/column are 1-based). ' +
        'Returns applied counts and warnings. When confirming, the user chooses to overwrite the bound file ' +
        'or save the result as a new download; one-step undo applies to overwrite. Charts, images and other ' +
        'parts are preserved.',
      parameters: {
        type: 'object',
        properties: {
          file_name: { type: 'string' },
          operations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                op: {
                  type: 'string',
                  enum: [
                    'replace_text',
                    'append_paragraph',
                    'insert_paragraph_after',
                    'delete_paragraph',
                    'set_table_cell',
                  ],
                },
                find: { type: 'string' },
                replace: { type: 'string' },
                text: { type: 'string' },
                anchor: { type: 'string' },
                all: { type: 'boolean' },
                mode: { type: 'string', enum: ['single_run', 'paragraph'] },
                table: { type: 'integer', minimum: 1 },
                row: { type: 'integer', minimum: 1 },
                column: { type: 'integer', minimum: 1 },
              },
              required: ['op'],
              additionalProperties: false,
            },
          },
        },
        required: ['file_name', 'operations'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      alwaysConfirm: true,
      confirmationChoices: ['save_as', 'overwrite'],
      requiresFileWritePermission: true,
      async execute(args, context): Promise<ToolResult> {
        const fileName = String(args.file_name ?? '').trim()
        const extensionError = ensureEditExtension(fileName, 'docx')
        if (extensionError) return extensionError
        const operations = parseDocxOperations(args.operations)
        if (!Array.isArray(operations)) return operations

        const loaded = await loadBoundOfficeFile(sessionId, fileName)
        if (!('bytes' in loaded)) return loaded
        if (loaded.format !== 'docx') {
          return {
            ok: false,
            code: 'unsupported_page',
            message: `文件「${fileName}」不是 .docx；edit_docx 只能编辑 Word 文档`,
          }
        }

        let edited
        try {
          edited = editDocx(loaded.bytes, operations)
        } catch (error) {
          return mapWriteError(error)
        }

        if (context.confirmationChoice !== 'overwrite') {
          const saveName = deriveSaveAsName(loaded.file.name)
          if (isToolResult(saveName)) return saveName
          try {
            const saved = await downloadBytes(
              saveName,
              edited.bytes,
              mimeForDownload(saveName),
              'uniquify',
            )
            await registerArtifact(sessionId, saved.filename, saved.downloadId, saved.bytes)
            return {
              ok: true,
              data: {
                file: saved.filename,
                applied: edited.applied,
                replacements: edited.replacements,
                savedAs: 'save_as',
                warnings: edited.warnings,
                undo: false,
              },
              message: `已另存为《${saved.filename}》（下载），原文件未改动`,
            }
          } catch (error) {
            return mapWriteError(error)
          }
        }

        if (!loaded.handle) return readOnlyDownloadError(loaded.file.name)

        const writeError = await writeBack(
          loaded.handle,
          edited.bytes,
          loaded.file,
          loaded.file.name,
        )
        if (writeError) return writeError

        let updated: File
        try {
          updated = await loaded.handle.getFile()
        } catch {
          updated = loaded.file
        }
        const undo = recordEditSnapshot({
          sessionId,
          name: loaded.file.name,
          before: loaded.bytes,
          beforeSize: loaded.file.size,
          writtenSize: updated.size,
          writtenLastModified: updated.lastModified,
          at: Date.now(),
        })
        try {
          await updateFileMeta(sessionId, updated.name, updated.size, updated.lastModified)
        } catch {
          // 元数据回写失败不影响写入结果
        }
        clearOfficeCache(sessionId, loaded.file.name)

        return {
          ok: true,
          data: {
            file: loaded.file.name,
            applied: edited.applied,
            replacements: edited.replacements,
            savedAs: 'overwrite',
            warnings: edited.warnings,
            undo,
          },
          message: `已修改《${loaded.file.name}》（覆盖）：${edited.applied} 个操作、替换 ${edited.replacements} 处${
            undo ? '；原文可在本会话内撤销' : '；文件较大，未保留撤销'
          }`,
        }
      },
    },
    {
      name: 'edit_xlsx',
      description:
        'Edit a bound .xlsx: set cell values by A1 reference (cells is an object like {"B2": 100}) ' +
        'and/or append rows to a sheet. Strings starting with "=" become formulas. Charts, images and other ' +
        'parts are preserved. When confirming, the user chooses to overwrite the bound file or save the ' +
        'result as a new download; one-step undo applies to overwrite.',
      parameters: {
        type: 'object',
        properties: {
          file_name: { type: 'string' },
          sheet: {
            type: 'string',
            description: 'Target sheet name; required when cells or append_rows are given',
          },
          cells: {
            type: 'object',
            description: 'Map of A1 reference to value (string, number, boolean, null)',
          },
          append_rows: { type: 'array', items: { type: 'array' } },
        },
        required: ['file_name'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      alwaysConfirm: true,
      confirmationChoices: ['save_as', 'overwrite'],
      requiresFileWritePermission: true,
      async execute(args, context): Promise<ToolResult> {
        const fileName = String(args.file_name ?? '').trim()
        const extensionError = ensureEditExtension(fileName, 'xlsx')
        if (extensionError) return extensionError
        const sheet = typeof args.sheet === 'string' ? args.sheet.trim() : ''
        if (!sheet) {
          return { ok: false, code: 'invalid_args', message: 'sheet 不能为空' }
        }
        const cellsResult = parseXlsxCells(args.cells)
        if (cellsResult && isToolResult(cellsResult)) return cellsResult
        const cells = cellsResult as Record<string, CellValue> | undefined
        const appendRows = parseAppendRows(args.append_rows)
        if (appendRows && !Array.isArray(appendRows)) return appendRows
        if ((!cells || Object.keys(cells).length === 0) && (!appendRows || appendRows.length === 0)) {
          return { ok: false, code: 'invalid_args', message: '请提供 cells 或 append_rows' }
        }

        const loaded = await loadBoundOfficeFile(sessionId, fileName)
        if (!('bytes' in loaded)) return loaded
        if (loaded.format !== 'xlsx') {
          return {
            ok: false,
            code: 'unsupported_page',
            message: `文件「${fileName}」不是 .xlsx；edit_xlsx 只能编辑 Excel 工作簿`,
          }
        }

        let edited
        try {
          edited = editXlsx(loaded.bytes, {
            sheet,
            ...(cells && Object.keys(cells).length > 0 ? { cells } : {}),
            ...(appendRows ? { appendRows } : {}),
          })
        } catch (error) {
          return mapWriteError(error)
        }

        if (context.confirmationChoice !== 'overwrite') {
          const saveName = deriveSaveAsName(loaded.file.name)
          if (isToolResult(saveName)) return saveName
          try {
            const saved = await downloadBytes(
              saveName,
              edited.bytes,
              mimeForDownload(saveName),
              'uniquify',
            )
            await registerArtifact(sessionId, saved.filename, saved.downloadId, saved.bytes)
            return {
              ok: true,
              data: {
                file: saved.filename,
                sheet: edited.sheet,
                cells: edited.cells,
                range: edited.range,
                appendedRows: edited.appendedRows,
                recalculated: edited.recalculated,
                savedAs: 'save_as',
                warnings: edited.warnings,
                undo: false,
              },
              message: `已另存为《${saved.filename}》（下载），原文件未改动`,
            }
          } catch (error) {
            return mapWriteError(error)
          }
        }

        if (!loaded.handle) return readOnlyDownloadError(loaded.file.name)

        const writeError = await writeBack(
          loaded.handle,
          edited.bytes,
          loaded.file,
          loaded.file.name,
        )
        if (writeError) return writeError

        let updated: File
        try {
          updated = await loaded.handle.getFile()
        } catch {
          updated = loaded.file
        }
        const undo = recordEditSnapshot({
          sessionId,
          name: loaded.file.name,
          before: loaded.bytes,
          beforeSize: loaded.file.size,
          writtenSize: updated.size,
          writtenLastModified: updated.lastModified,
          at: Date.now(),
        })
        try {
          await updateFileMeta(sessionId, updated.name, updated.size, updated.lastModified)
        } catch {
          // 元数据回写失败不影响写入结果
        }
        clearOfficeCache(sessionId, loaded.file.name)

        return {
          ok: true,
          data: {
            file: loaded.file.name,
            sheet: edited.sheet,
            cells: edited.cells,
            range: edited.range,
            appendedRows: edited.appendedRows,
            recalculated: edited.recalculated,
            savedAs: 'overwrite',
            warnings: edited.warnings,
            undo,
          },
          message: `已更新「${edited.sheet}」${edited.cells} 个单元格（${edited.range}）${
            edited.appendedRows > 0 ? `、追加 ${edited.appendedRows} 行` : ''
          }，覆盖原文件；保存后 Excel 会重算公式${
            undo ? '，原文可在本会话内撤销' : '，但文件较大未保留撤销'
          }`,
        }
      },
    },
    {
      name: 'undo_document_edit',
      description:
        'Restore the previous content of a bound file overwritten in this session. Only the last overwrite ' +
        'can be undone; save-as results do not create an undo record. The restore is itself an overwrite, ' +
        'so it also requires confirmation and is only kept in memory while the side panel stays open.',
      parameters: {
        type: 'object',
        properties: {
          file_name: { type: 'string', description: 'Bound file name' },
        },
        required: ['file_name'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      alwaysConfirm: true,
      requiresFileWritePermission: true,
      async execute(args): Promise<ToolResult> {
        const fileName = String(args.file_name ?? '').trim()
        const snapshot = getEditSnapshot(sessionId, fileName)
        if (!snapshot) {
          return {
            ok: false,
            code: 'invalid_args',
            message: `「${fileName}」没有可撤销的覆盖记录（只有本会话内覆盖过的文件才能撤销）`,
          }
        }
        const handle = await getFileHandle(sessionId, fileName)
        if (!handle) {
          return {
            ok: false,
            code: 'invalid_args',
            message: `当前会话未绑定文件「${fileName}」，请提醒用户重新添加`,
          }
        }
        const writeError = await writeBack(
          handle,
          snapshot.before,
          {
            size: snapshot.writtenSize,
            lastModified: snapshot.writtenLastModified,
          },
          fileName,
        )
        if (writeError) return writeError

        let updated: File
        const restored = new Uint8Array(snapshot.before.byteLength)
        restored.set(snapshot.before)
        try {
          updated = await handle.getFile()
        } catch {
          updated = new File([restored.buffer], fileName)
        }
        try {
          await updateFileMeta(sessionId, updated.name, updated.size, updated.lastModified)
        } catch {
          // 元数据回写失败不影响撤销结果
        }
        clearOfficeCache(sessionId, fileName)
        clearEditSnapshot(sessionId, fileName)
        return {
          ok: true,
          data: { file: fileName, bytes: snapshot.before.byteLength, undo: false },
          message: `已撤销对《${fileName}》的上次覆盖，文件已恢复为编辑前内容`,
        }
      },
    },
  ]
}
