// 二维表 → .xlsx：用 SheetJS 生成工作簿；按需加载，避免进入首屏 chunk。
import type { CellObject, WorkSheet } from 'xlsx'
import { OfficeWriteError } from '../errors'
import {
  MAX_CELL_CHARS,
  MAX_CELLS,
  MAX_COLUMNS_PER_SHEET,
  MAX_COLUMN_WIDTH,
  MAX_ROWS_PER_SHEET,
  MAX_SHEETS,
  MAX_XLSX_BYTES,
  MIN_COLUMN_WIDTH,
} from '../limits'

export type CellValue = string | number | boolean | null

export interface SheetDefinition {
  name: string
  rows: CellValue[][]
}

export interface CreateXlsxResult {
  bytes: Uint8Array
  sheetNames: string[]
  cells: number
  warnings: string[]
}

const INVALID_SHEET_CHARS = /[[\]:*?/\\]/g

function safeSheetName(raw: string, used: Set<string>): { name: string; renamed: boolean } {
  const base = raw.replace(INVALID_SHEET_CHARS, '_').trim().slice(0, 31) || 'Sheet'
  let candidate = base
  let index = 2
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${index})`
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`
    index += 1
  }
  used.add(candidate.toLowerCase())
  return { name: candidate, renamed: candidate !== raw }
}

function displayWidth(text: string): number {
  let width = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    width += code > 0x2e80 ? 2 : 1
  }
  return width
}

function cellObject(value: CellValue): CellObject | null {
  if (value === null) return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new OfficeWriteError('invalid_args', 'Cell number must be finite', String(value))
    }
    return { t: 'n', v: value }
  }
  if (typeof value === 'boolean') return { t: 'b', v: value }
  if (typeof value !== 'string') {
    throw new OfficeWriteError(
      'invalid_args',
      'Cell value must be a string, number, boolean or null',
      typeof value,
    )
  }
  if (value.length > MAX_CELL_CHARS) {
    throw new OfficeWriteError(
      'too_large',
      'Cell text is too long',
      `${value.length} characters; maximum ${MAX_CELL_CHARS}`,
    )
  }
  if (value.startsWith('=')) {
    const formula = value.slice(1).trim()
    if (!formula) {
      throw new OfficeWriteError('invalid_args', 'Formula is empty', value)
    }
    return { t: 'n', f: formula }
  }
  return { t: 's', v: value }
}

function buildSheet(
  xlsx: typeof import('xlsx'),
  definition: SheetDefinition,
): { sheet: WorkSheet; cells: number } {
  if (definition.rows.length > MAX_ROWS_PER_SHEET) {
    throw new OfficeWriteError(
      'too_large',
      'Sheet has too many rows',
      `${definition.rows.length}; maximum ${MAX_ROWS_PER_SHEET}`,
    )
  }

  const sheet: WorkSheet = {}
  const widths: number[] = []
  let maxRow = -1
  let maxCol = -1
  let cells = 0

  definition.rows.forEach((row, rowIndex) => {
    if (row.length > MAX_COLUMNS_PER_SHEET) {
      throw new OfficeWriteError(
        'too_large',
        'Sheet has too many columns',
        `${row.length}; maximum ${MAX_COLUMNS_PER_SHEET}`,
      )
    }
    row.forEach((value, columnIndex) => {
      const object = cellObject(value)
      if (!object) return
      const address = xlsx.utils.encode_cell({ r: rowIndex, c: columnIndex })
      sheet[address] = object
      cells += 1
      maxRow = Math.max(maxRow, rowIndex)
      maxCol = Math.max(maxCol, columnIndex)
      const text = typeof value === 'string' ? value : String(value ?? '')
      widths[columnIndex] = Math.max(widths[columnIndex] ?? 0, displayWidth(text))
    })
  })

  sheet['!ref'] =
    maxRow < 0
      ? 'A1'
      : xlsx.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxRow, c: maxCol } })
  if (widths.length > 0) {
    sheet['!cols'] = widths.map((width) => ({
      wch: Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width + 2)),
    }))
  }
  return { sheet, cells }
}

/** 生成 .xlsx 字节；工作表名会按 Excel 规则清洗并去重。 */
export async function createXlsx(sheets: SheetDefinition[]): Promise<CreateXlsxResult> {
  if (sheets.length === 0) {
    throw new OfficeWriteError('invalid_args', 'At least one sheet is required')
  }
  if (sheets.length > MAX_SHEETS) {
    throw new OfficeWriteError(
      'too_large',
      'Too many sheets',
      `${sheets.length}; maximum ${MAX_SHEETS}`,
    )
  }

  const xlsx = await import('xlsx')
  const workbook = xlsx.utils.book_new()
  const used = new Set<string>()
  const warnings: string[] = []
  const sheetNames: string[] = []
  let totalCells = 0

  for (const definition of sheets) {
    const { name, renamed } = safeSheetName(definition.name, used)
    const { sheet, cells } = buildSheet(xlsx, definition)
    totalCells += cells
    if (totalCells > MAX_CELLS) {
      throw new OfficeWriteError(
        'too_large',
        'Workbook has too many cells',
        `${totalCells}; maximum ${MAX_CELLS}`,
      )
    }
    if (renamed) warnings.push('sheet-renamed')
    sheetNames.push(name)
    xlsx.utils.book_append_sheet(workbook, sheet, name)
  }

  const output: ArrayBuffer = xlsx.write(workbook, {
    type: 'array',
    bookType: 'xlsx',
    compression: true,
  })
  if (output.byteLength > MAX_XLSX_BYTES) {
    throw new OfficeWriteError(
      'too_large',
      'Generated workbook is too large',
      `${output.byteLength} bytes; maximum ${MAX_XLSX_BYTES}`,
    )
  }

  return {
    bytes: new Uint8Array(output),
    sheetNames,
    cells: totalCells,
    warnings,
  }
}
