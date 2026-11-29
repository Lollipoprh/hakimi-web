import type { CellObject, DenseWorkSheet, WorkBook } from 'xlsx'
import { OfficeParseError, asOfficeParseError } from './errors'
import type {
  OfficeMeta,
  OfficeWarning,
  ParsedOffice,
  SheetInfo,
  SheetReadOptions,
  SheetReadResult,
} from './model'

interface SheetRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

interface ParsedDateCode {
  y: number
  m: number
  d: number
  H: number
  M: number
  S: number
  u?: number
}

interface SsfApi {
  is_date(format: string | number): boolean
  parse_date_code(value: number, options: { date1904: boolean }): ParsedDateCode | null
}

interface WorkbookState {
  workbook: WorkBook
  ranges: Map<string, SheetRange | null>
  ssf: SsfApi
}

const workbookStates = new WeakMap<ParsedOffice, WorkbookState>()
const DEFAULT_MAX_CHARS = 8_000
const HARD_MAX_CHARS = 16_000
const MAX_ROWS = 200
const MAX_COLS = 40
const MAX_CELL_CHARS = 200
const DEFAULT_DATA_ROWS = 50
const MARKDOWN_SHORT_CELL_CHARS = 80

function denseSheet(workbook: WorkBook, name: string): DenseWorkSheet {
  const sheet = workbook.Sheets[name]
  if (!sheet) throw new OfficeParseError('invalid_file', 'Workbook sheet is missing', name)
  return sheet as DenseWorkSheet
}

function cellHasValue(cell: CellObject | undefined): cell is CellObject {
  if (!cell || cell.t === 'z') return false
  return cell.f !== undefined || (cell.v !== undefined && cell.v !== '')
}

function formulaWithoutValue(cell: CellObject): boolean {
  return cell.f !== undefined && (cell.v === undefined || cell.v === '')
}

function findUsedRange(workbook: WorkBook, name: string, signal?: AbortSignal): SheetRange | null {
  const data = denseSheet(workbook, name)['!data'] ?? []
  let startRow = -1
  let startCol = -1
  let endRow = -1
  let endCol = -1
  for (let row = 0; row < data.length; row += 1) {
    if (signal?.aborted && row % 1024 === 0) {
      throw new OfficeParseError('aborted', 'Workbook parsing was aborted')
    }
    const cells = data[row] ?? []
    for (let col = 0; col < cells.length; col += 1) {
      if (!cellHasValue(cells[col])) continue
      if (startRow < 0) {
        startRow = row
        startCol = col
      } else {
        startCol = Math.min(startCol, col)
      }
      endRow = row
      endCol = Math.max(endCol, col)
    }
  }
  return startRow < 0 ? null : { startRow, startCol, endRow, endCol }
}

function pad(value: number, width = 2): string {
  return String(Math.trunc(value)).padStart(width, '0')
}

function isoDate(code: ParsedDateCode): string {
  const date = `${pad(code.y, 4)}-${pad(code.m)}-${pad(code.d)}`
  if (code.H === 0 && code.M === 0 && code.S === 0 && !code.u) return date
  const seconds = pad(Math.floor(code.S))
  const fraction = code.u ? `.${pad(code.u, 3)}` : ''
  return `${date}T${pad(code.H)}:${pad(code.M)}:${seconds}${fraction}`
}

function rawCellText(cell: CellObject, state: WorkbookState): string {
  if (formulaWithoutValue(cell)) return `=${cell.f ?? ''}`
  const value = cell.v
  if (value === undefined) return cell.w ?? ''
  if (
    cell.t === 'n' &&
    typeof value === 'number' &&
    cell.z !== undefined &&
    state.ssf.is_date(cell.z)
  ) {
    const parsed = state.ssf.parse_date_code(value, {
      date1904: Boolean(state.workbook.Workbook?.WBProps?.date1904),
    })
    if (parsed) return isoDate(parsed)
  }
  return typeof value === 'string' ? value : String(value)
}

function formattedCellText(cell: CellObject): string {
  if (formulaWithoutValue(cell)) return `=${cell.f ?? ''}`
  if (cell.w !== undefined) return cell.w
  if (cell.v === undefined) return ''
  return typeof cell.v === 'string' ? cell.v : String(cell.v)
}

function cellText(
  state: WorkbookState,
  sheetName: string,
  row: number,
  col: number,
  values: 'formatted' | 'raw',
): string {
  const cell = denseSheet(state.workbook, sheetName)['!data']?.[row]?.[col]
  if (!cell) return ''
  return values === 'raw' ? rawCellText(cell, state) : formattedCellText(cell)
}

function encodeCol(col: number): string {
  let value = col + 1
  let result = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    result = String.fromCharCode(65 + remainder) + result
    value = Math.floor((value - 1) / 26)
  }
  return result
}

function encodeRange(range: SheetRange): string {
  return `${encodeCol(range.startCol)}${range.startRow + 1}:${encodeCol(range.endCol)}${range.endRow + 1}`
}

function decodeCol(text: string): number | null {
  let value = 0
  for (const character of text.toUpperCase()) {
    value = value * 26 + character.charCodeAt(0) - 64
  }
  return Number.isSafeInteger(value) ? value - 1 : null
}

function decodeCell(text: string): { row: number; col: number } | null {
  const match = /^\$?([A-Za-z]{1,3})\$?([1-9]\d*)$/.exec(text)
  if (!match) return null
  const col = decodeCol(match[1])
  const row = Number(match[2]) - 1
  if (col === null || !Number.isSafeInteger(row)) return null
  return { row, col }
}

function invalidRange(range: string): OfficeParseError {
  return new OfficeParseError(
    'invalid_range',
    `Invalid sheet range: ${range}`,
    'Use A1 or A1:D40 notation',
  )
}

function parseRange(text: string): SheetRange {
  const normalized = text.trim()
  const parts = normalized.split(':')
  if (parts.length > 2 || parts.some((part) => !part)) throw invalidRange(text)
  const start = decodeCell(parts[0])
  const end = parts.length === 1 ? start : decodeCell(parts[1])
  if (!start || !end || end.row < start.row || end.col < start.col) throw invalidRange(text)
  return { startRow: start.row, startCol: start.col, endRow: end.row, endCol: end.col }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function escapeMarkdown(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ')
}

function escapeTsv(text: string): string {
  return text.replace(/[\t\r\n]+/g, ' ')
}

function renderRows(rows: string[][], format: 'markdown' | 'tsv', hasHeader: boolean): string {
  if (rows.length === 0) return ''
  if (format === 'tsv') {
    return rows.map((row) => row.map(escapeTsv).join('\t')).join('\n')
  }
  const header = hasHeader ? rows[0] : rows[0].map(() => '')
  const body = hasHeader ? rows.slice(1) : rows
  const lines = [
    `| ${header.map(escapeMarkdown).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...body.map((row) => `| ${row.map(escapeMarkdown).join(' | ')} |`),
  ]
  return lines.join('\n')
}

function workbookMeta(workbook: WorkBook): OfficeMeta {
  const meta: OfficeMeta = {}
  if (workbook.Props?.Title) meta.title = workbook.Props.Title
  if (workbook.Props?.Author) meta.author = workbook.Props.Author
  const created: unknown = workbook.Props?.CreatedDate
  if (created instanceof Date && !Number.isNaN(created.getTime())) {
    meta.createdAt = created.toISOString()
  } else if (typeof created === 'string' && created) {
    meta.createdAt = created
  }
  return meta
}

function activeSheetName(workbook: WorkBook, hidden: boolean[]): string {
  const view = workbook.Workbook?.Views?.[0] as { activeTab?: number } | undefined
  const activeIndex = view?.activeTab
  if (
    activeIndex !== undefined &&
    Number.isInteger(activeIndex) &&
    activeIndex >= 0 &&
    activeIndex < workbook.SheetNames.length &&
    !hidden[activeIndex]
  ) {
    return workbook.SheetNames[activeIndex]
  }
  const firstVisible = hidden.findIndex((value) => !value)
  return workbook.SheetNames[firstVisible >= 0 ? firstVisible : 0] ?? ''
}

export async function parseWorkbook(
  bytes: Uint8Array,
  format: 'xlsx' | 'xls',
  signal?: AbortSignal,
  macrosIgnored = false,
): Promise<ParsedOffice> {
  if (signal?.aborted) throw new OfficeParseError('aborted', 'Workbook parsing was aborted')
  const XLSX = await import('xlsx')
  if (signal?.aborted) throw new OfficeParseError('aborted', 'Workbook parsing was aborted')
  const ssf = XLSX.SSF as SsfApi
  let workbook: WorkBook
  try {
    workbook = XLSX.read(bytes, {
      type: 'array',
      cellDates: false,
      cellNF: true,
      cellText: true,
      cellFormula: true,
      cellHTML: false,
      cellStyles: false,
      bookVBA: false,
      dense: true,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/password-protected|filepass|encrypted/i.test(message)) {
      throw new OfficeParseError('encrypted', 'Workbook is password-protected')
    }
    throw asOfficeParseError(error, 'Unable to parse workbook')
  }
  if (signal?.aborted) throw new OfficeParseError('aborted', 'Workbook parsing was aborted')

  const state: WorkbookState = { workbook, ranges: new Map(), ssf }
  const warnings = new Set<OfficeWarning>()
  if (macrosIgnored) warnings.add('macros-ignored')
  const hidden = workbook.SheetNames.map((_, index) => workbook.Workbook?.Sheets?.[index]?.Hidden !== 0 &&
    workbook.Workbook?.Sheets?.[index]?.Hidden !== undefined)
  const sheets: SheetInfo[] = []

  for (let index = 0; index < workbook.SheetNames.length; index += 1) {
    const name = workbook.SheetNames[index]
    const range = findUsedRange(workbook, name, signal)
    state.ranges.set(name, range)
    if (range) {
      const data = denseSheet(workbook, name)['!data'] ?? []
      for (const row of data) {
        for (const cell of row ?? []) {
          if (cell && formulaWithoutValue(cell)) warnings.add('formulas-without-value')
        }
      }
    }
    const header: string[] = []
    if (range) {
      const headerEnd = Math.min(range.endCol, range.startCol + 19)
      for (let col = range.startCol; col <= headerEnd; col += 1) {
        header.push(cellText(state, name, range.startRow, col, 'formatted'))
      }
    }
    sheets.push({
      name,
      rows: range ? range.endRow - range.startRow + 1 : 0,
      cols: range ? range.endCol - range.startCol + 1 : 0,
      usedRange: range ? encodeRange(range) : 'A1:A1',
      hidden: hidden[index] ?? false,
      header,
    })
  }

  const parsed: ParsedOffice = {
    format,
    kind: 'spreadsheet',
    meta: workbookMeta(workbook),
    warnings: [...warnings],
    workbook: { sheets, activeSheet: activeSheetName(workbook, hidden) },
    sourceBytes: bytes.byteLength,
  }
  workbookStates.set(parsed, state)
  return parsed
}

function emptyResult(sheet: string): SheetReadResult {
  return {
    sheet,
    range: 'A1:A1',
    header: [],
    format: 'markdown',
    truncated: false,
    hasMore: false,
    nextRange: null,
    table: '',
    totalRows: 0,
    startRow: 0,
    endRow: 0,
  }
}

export function readSheetRange(parsed: ParsedOffice, options: SheetReadOptions = {}): SheetReadResult {
  const state = workbookStates.get(parsed)
  const info = parsed.workbook
  if (!state || !info) {
    throw new OfficeParseError('invalid_args', 'A parsed workbook is required', 'missing_workbook')
  }
  let sheetName = options.sheet
  if (sheetName === undefined) {
    sheetName = info.sheets.find((sheet) => !sheet.hidden)?.name ?? info.sheets[0]?.name
  }
  const sheetInfo = info.sheets.find((sheet) => sheet.name === sheetName)
  if (!sheetName || !sheetInfo) {
    throw new OfficeParseError(
      'invalid_sheet',
      `Sheet does not exist: ${options.sheet ?? ''}`,
      options.sheet ?? 'No visible sheet is available',
    )
  }

  const requested = options.range === undefined ? null : parseRange(options.range)
  const used = state.ranges.get(sheetName) ?? null
  if (!used) return emptyResult(sheetName)

  const defaultRange: SheetRange = {
    startRow: used.startRow,
    startCol: used.startCol,
    endRow: Math.min(used.endRow, used.startRow + DEFAULT_DATA_ROWS),
    endCol: used.endCol,
  }
  const source = requested ?? defaultRange
  const startRow = clamp(source.startRow, used.startRow, used.endRow)
  const startCol = clamp(source.startCol, used.startCol, used.endCol)
  const requestedEndRow = clamp(source.endRow, used.startRow, used.endRow)
  const requestedEndCol = clamp(source.endCol, used.startCol, used.endCol)
  const repeatHeader = startRow > used.startRow && options.includeHeader !== false
  const maxDataRows = MAX_ROWS - (repeatHeader ? 1 : 0)
  const selectedEndRow = Math.min(requestedEndRow, startRow + maxDataRows - 1)
  const selectedEndCol = Math.min(requestedEndCol, startCol + MAX_COLS - 1)
  const values = options.values ?? 'formatted'
  let truncated = false

  const header: string[] = []
  for (let col = startCol; col <= selectedEndCol; col += 1) {
    let text = cellText(state, sheetName, used.startRow, col, 'formatted')
    if (text.length > MAX_CELL_CHARS) {
      text = text.slice(0, MAX_CELL_CHARS)
      truncated = true
    }
    header.push(text)
  }

  const makeRow = (row: number): string[] => {
    const result: string[] = []
    for (let col = startCol; col <= selectedEndCol; col += 1) {
      let text = cellText(state, sheetName, row, col, values)
      if (text.length > MAX_CELL_CHARS) {
        text = text.slice(0, MAX_CELL_CHARS)
        truncated = true
      }
      result.push(text)
    }
    return result
  }

  let dataRows: Array<{ row: number; values: string[] }> = []
  for (let row = startRow; row <= selectedEndRow; row += 1) {
    dataRows.push({ row, values: makeRow(row) })
  }
  const format = selectedEndCol - startCol + 1 <= 12 &&
    dataRows.every((entry) => entry.values.every((value) => value.length <= MARKDOWN_SHORT_CELL_CHARS)) &&
    header.every((value) => value.length <= MARKDOWN_SHORT_CELL_CHARS)
    ? 'markdown'
    : 'tsv'
  const hasMarkdownHeader = repeatHeader || startRow === used.startRow
  const requestedMaxChars = options.maxChars ?? DEFAULT_MAX_CHARS
  const maxChars = Number.isFinite(requestedMaxChars)
    ? Math.min(HARD_MAX_CHARS, Math.max(1, Math.floor(requestedMaxChars)))
    : DEFAULT_MAX_CHARS
  const render = (): string => {
    const rows = repeatHeader ? [header, ...dataRows.map((entry) => entry.values)] : dataRows.map((entry) => entry.values)
    return renderRows(rows, format, hasMarkdownHeader)
  }
  let table = render()
  while (table.length > maxChars && dataRows.length > 1) {
    dataRows = dataRows.slice(0, -1)
    truncated = true
    table = render()
  }
  if (table.length > maxChars) {
    table = table.slice(0, maxChars)
    truncated = true
  }

  const actualEndRow = dataRows.at(-1)?.row ?? startRow
  const pageRows = requested
    ? Math.max(1, selectedEndRow - startRow + 1)
    : DEFAULT_DATA_ROWS
  let nextRange: string | null = null
  if (actualEndRow < used.endRow) {
    const nextStart = actualEndRow + 1
    nextRange = encodeRange({
      startRow: nextStart,
      startCol,
      endRow: Math.min(used.endRow, nextStart + pageRows - 1),
      endCol: selectedEndCol,
    })
  } else if (selectedEndCol < requestedEndCol) {
    nextRange = encodeRange({
      startRow,
      startCol: selectedEndCol + 1,
      endRow: actualEndRow,
      endCol: requestedEndCol,
    })
  }

  return {
    sheet: sheetName,
    range: encodeRange({ startRow, startCol, endRow: actualEndRow, endCol: selectedEndCol }),
    header,
    format,
    truncated,
    hasMore: actualEndRow < used.endRow,
    nextRange,
    table,
    totalRows: used.endRow - used.startRow + 1,
    startRow: startRow + 1,
    endRow: actualEndRow + 1,
  }
}
