// xlsx 外科手术：只改目标 sheet XML，必要时调整 calcPr 并移除 calcChain。
import { OfficeWriteError } from '../errors'
import { MAX_APPEND_ROWS, MAX_CELL_CHARS, MAX_CELLS_PER_EDIT } from '../limits'
import {
  columnLetters,
  normalizeCellReference,
  parseCellReference,
  parseXml,
  serializeXml,
} from '../xml'
import { unzipOffice, zipOffice } from '../zip'
import type { CellValue } from './create'

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types'
const XML_NS = 'http://www.w3.org/XML/1998/namespace'

export interface EditXlsxInput {
  sheet: string
  cells?: Record<string, CellValue>
  appendRows?: CellValue[][]
}

export interface EditXlsxResult {
  bytes: Uint8Array
  sheet: string
  cells: number
  range: string
  appendedRows: number
  recalculated: boolean
  warnings: string[]
}

function decode(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    throw new OfficeWriteError('invalid_file', `Unable to decode ${label}`)
  }
}

function normalizeTarget(target: string): string {
  const parts = (target.startsWith('/') ? target.slice(1) : `xl/${target}`).split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') stack.pop()
    else stack.push(part)
  }
  return stack.join('/')
}

function resolveSheetPath(
  files: Record<string, Uint8Array>,
  sheetName: string,
): { path: string; name: string } {
  const workbookBytes = files['xl/workbook.xml']
  const relsBytes = files['xl/_rels/workbook.xml.rels']
  if (!workbookBytes || !relsBytes) {
    throw new OfficeWriteError('invalid_file', 'XLSX has no workbook.xml or workbook rels')
  }
  const workbook = parseXml(decode(workbookBytes, 'xl/workbook.xml'), 'xl/workbook.xml')
  const sheets = Array.from(workbook.getElementsByTagNameNS(S, 'sheet'))
  const names = sheets.map((sheet) => sheet.getAttribute('name') ?? '')
  const sheet = sheets.find((item) => item.getAttribute('name') === sheetName)
  if (!sheet) {
    throw new OfficeWriteError(
      'invalid_args',
      `Sheet not found: ${sheetName}`,
      `available: ${names.join(', ')}`,
    )
  }
  const relationshipId = sheet.getAttributeNS(R, 'id')
  if (!relationshipId) {
    throw new OfficeWriteError('invalid_file', `Sheet ${sheetName} has no relationship id`)
  }

  const rels = parseXml(decode(relsBytes, 'workbook rels'), 'xl/_rels/workbook.xml.rels')
  const relationship = Array.from(rels.getElementsByTagNameNS(PKG_REL, 'Relationship')).find(
    (item) => item.getAttribute('Id') === relationshipId,
  )
  const target = relationship?.getAttribute('Target')
  if (!target) {
    throw new OfficeWriteError('invalid_file', `Missing relationship for sheet ${sheetName}`)
  }
  return { path: normalizeTarget(target), name: sheetName }
}

function elementChildren(parent: Element, tag: string): Element[] {
  const result: Element[] = []
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === 1 && (node as Element).localName === tag) result.push(node as Element)
  }
  return result
}

function cellColumn(cell: Element): number {
  const parsed = parseCellReference(cell.getAttribute('r') ?? '')
  return parsed?.column ?? Number.MAX_SAFE_INTEGER
}

function findOrCreateRow(document: Document, sheetData: Element, rowNumber: number): Element {
  const rows = elementChildren(sheetData, 'row')
  const existing = rows.find((row) => Number(row.getAttribute('r')) === rowNumber)
  if (existing) return existing
  const row = document.createElementNS(S, 'row')
  row.setAttribute('r', String(rowNumber))
  const next = rows.find((item) => Number(item.getAttribute('r')) > rowNumber)
  if (next) sheetData.insertBefore(row, next)
  else sheetData.appendChild(row)
  return row
}

function findCell(row: Element, reference: string): Element | null {
  return elementChildren(row, 'c').find((cell) => cell.getAttribute('r') === reference) ?? null
}

function removeChildren(cell: Element, tag: string): void {
  for (const child of Array.from(cell.childNodes)) {
    if (child.nodeType === 1 && (child as Element).localName === tag) cell.removeChild(child)
  }
}

function appendText(document: Document, parent: Element, tag: string, text: string): void {
  const node = document.createElementNS(S, tag)
  if (tag === 't' && (/^\s|\s$/.test(text) || text.includes('\n'))) {
    node.setAttributeNS(XML_NS, 'xml:space', 'preserve')
  }
  node.appendChild(document.createTextNode(text))
  parent.appendChild(node)
}

function assertValue(value: CellValue): void {
  if (value === null) return
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new OfficeWriteError('invalid_args', 'Cell number must be finite', String(value))
  }
  if (typeof value === 'string') {
    if (value.length > MAX_CELL_CHARS) {
      throw new OfficeWriteError(
        'too_large',
        'Cell text is too long',
        `${value.length} characters; maximum ${MAX_CELL_CHARS}`,
      )
    }
    if (value.startsWith('=') && !value.slice(1).trim()) {
      throw new OfficeWriteError('invalid_args', 'Formula is empty', value)
    }
  }
}

function writeCell(
  document: Document,
  row: Element,
  existing: Element | null,
  reference: string,
  value: CellValue,
): Element | null {
  if (value === null) {
    if (existing) row.removeChild(existing)
    return null
  }
  const cell = existing ?? document.createElementNS(S, 'c')
  if (!existing) {
    cell.setAttribute('r', reference)
    const parsed = parseCellReference(reference)!
    const next = elementChildren(row, 'c').find((item) => cellColumn(item) > parsed.column)
    if (next) row.insertBefore(cell, next)
    else row.appendChild(cell)
  }

  removeChildren(cell, 'v')
  removeChildren(cell, 'is')
  removeChildren(cell, 'f')

  if (typeof value === 'number') {
    cell.removeAttribute('t')
    appendText(document, cell, 'v', String(value))
  } else if (typeof value === 'boolean') {
    cell.setAttribute('t', 'b')
    appendText(document, cell, 'v', value ? '1' : '0')
  } else if (value.startsWith('=')) {
    cell.removeAttribute('t')
    appendText(document, cell, 'f', value.slice(1).trim())
  } else {
    cell.setAttribute('t', 'inlineStr')
    const inline = document.createElementNS(S, 'is')
    appendText(document, inline, 't', value)
    cell.appendChild(inline)
  }
  return cell
}

interface MergeRange {
  fromRow: number
  fromColumn: number
  toRow: number
  toColumn: number
  anchor: string
}

function collectMergeRanges(sheetDocument: Document): MergeRange[] {
  const ranges: MergeRange[] = []
  for (const merge of Array.from(sheetDocument.getElementsByTagNameNS(S, 'mergeCell'))) {
    const [start, end] = (merge.getAttribute('ref') ?? '').split(':')
    const from = parseCellReference(start ?? '')
    const to = parseCellReference(end ?? '')
    if (!from || !to) continue
    ranges.push({
      fromRow: from.row,
      fromColumn: from.column,
      toRow: to.row,
      toColumn: to.column,
      anchor: `${columnLetters(from.column)}${from.row}`,
    })
  }
  return ranges
}

function mergedAnchor(ranges: MergeRange[], reference: string): string | null {
  const parsed = parseCellReference(reference)!
  for (const range of ranges) {
    if (parsed.row < range.fromRow || parsed.row > range.toRow) continue
    if (parsed.column < range.fromColumn || parsed.column > range.toColumn) continue
    return range.anchor
  }
  return null
}

function collectSharedFormulaCells(sheetDocument: Document): Set<string> {
  const cells = new Set<string>()
  for (const cell of Array.from(sheetDocument.getElementsByTagNameNS(S, 'c'))) {
    const reference = cell.getAttribute('r')
    if (!reference) continue
    if (elementChildren(cell, 'f').some((formula) => formula.getAttribute('t') === 'shared')) {
      cells.add(reference)
    }
  }
  return cells
}

function updateDimension(sheetDocument: Document, sheetData: Element): void {
  let minRow = Number.MAX_SAFE_INTEGER
  let minCol = Number.MAX_SAFE_INTEGER
  let maxRow = 0
  let maxCol = 0
  for (const cell of Array.from(sheetData.getElementsByTagNameNS(S, 'c'))) {
    const parsed = parseCellReference(cell.getAttribute('r') ?? '')
    if (!parsed) continue
    minRow = Math.min(minRow, parsed.row)
    minCol = Math.min(minCol, parsed.column)
    maxRow = Math.max(maxRow, parsed.row)
    maxCol = Math.max(maxCol, parsed.column)
  }
  const worksheet = sheetDocument.documentElement
  let dimension = sheetDocument.getElementsByTagNameNS(S, 'dimension')[0]
  if (maxRow === 0) return
  const next = `A1:${columnLetters(maxCol)}${maxRow}`
  if (!dimension) {
    dimension = sheetDocument.createElementNS(S, 'dimension')
    worksheet.insertBefore(dimension, worksheet.firstChild)
    dimension.setAttribute('ref', next)
    return
  }
  const existing = dimension.getAttribute('ref') ?? ''
  const [start, end] = existing.split(':')
  const from = parseCellReference(start ?? '')
  const to = parseCellReference(end ?? start ?? '')
  if (!from || !to) {
    dimension.setAttribute('ref', next)
    return
  }
  const left = Math.min(from.column, minCol)
  const top = Math.min(from.row, minRow)
  const right = Math.max(to.column, maxCol)
  const bottom = Math.max(to.row, maxRow)
  dimension.setAttribute('ref', `${columnLetters(left)}${top}:${columnLetters(right)}${bottom}`)
}

function removeCalcChain(files: Record<string, Uint8Array>): void {
  if (!files['xl/calcChain.xml']) return
  delete files['xl/calcChain.xml']

  const contentTypes = files['[Content_Types].xml']
  if (contentTypes) {
    const document = parseXml(decode(contentTypes, '[Content_Types].xml'), '[Content_Types].xml')
    for (const override of Array.from(document.getElementsByTagNameNS(CONTENT_TYPES, 'Override'))) {
      if (override.getAttribute('PartName') === '/xl/calcChain.xml') {
        override.parentNode?.removeChild(override)
      }
    }
    files['[Content_Types].xml'] = new TextEncoder().encode(serializeXml(document))
  }

  const rels = files['xl/_rels/workbook.xml.rels']
  if (rels) {
    const document = parseXml(decode(rels, 'workbook rels'), 'xl/_rels/workbook.xml.rels')
    for (const relationship of Array.from(document.getElementsByTagNameNS(PKG_REL, 'Relationship'))) {
      const target = relationship.getAttribute('Target') ?? ''
      if (target.endsWith('calcChain.xml')) relationship.parentNode?.removeChild(relationship)
    }
    files['xl/_rels/workbook.xml.rels'] = new TextEncoder().encode(serializeXml(document))
  }
}

function forceRecalculation(files: Record<string, Uint8Array>): void {
  const bytes = files['xl/workbook.xml']
  if (!bytes) return
  const document = parseXml(decode(bytes, 'xl/workbook.xml'), 'xl/workbook.xml')
  let calcPr = document.getElementsByTagNameNS(S, 'calcPr')[0]
  if (!calcPr) {
    calcPr = document.createElementNS(S, 'calcPr')
    const root = document.documentElement
    const extLst = document.getElementsByTagNameNS(S, 'extLst')[0]
    if (extLst && extLst.parentNode === root) root.insertBefore(calcPr, extLst)
    else root.appendChild(calcPr)
  }
  calcPr.setAttribute('fullCalcOnLoad', '1')
  files['xl/workbook.xml'] = new TextEncoder().encode(serializeXml(document))
}

/** 改单元格或追加行；只重写目标 sheet 与必要的 workbook 元数据。 */
export function editXlsx(bytes: Uint8Array, input: EditXlsxInput): EditXlsxResult {
  if (!input.sheet) {
    throw new OfficeWriteError('invalid_args', 'sheet is required when editing cells')
  }
  const cells = Object.entries(input.cells ?? {})
  const appendRows = input.appendRows ?? []
  if (cells.length === 0 && appendRows.length === 0) {
    throw new OfficeWriteError('invalid_args', 'Provide cells or append_rows')
  }
  if (cells.length > MAX_CELLS_PER_EDIT) {
    throw new OfficeWriteError(
      'too_large',
      'Too many cells in one edit',
      `${cells.length}; maximum ${MAX_CELLS_PER_EDIT}`,
    )
  }
  if (appendRows.length > MAX_APPEND_ROWS) {
    throw new OfficeWriteError(
      'too_large',
      'Too many appended rows',
      `${appendRows.length}; maximum ${MAX_APPEND_ROWS}`,
    )
  }

  const archive = unzipOffice(bytes)
  const { path, name } = resolveSheetPath(archive.files, input.sheet)
  const sheetBytes = archive.files[path]
  if (!sheetBytes) {
    throw new OfficeWriteError('invalid_file', `Missing worksheet XML: ${path}`)
  }
  const sheetDocument = parseXml(decode(sheetBytes, path), path)
  const sheetData = sheetDocument.getElementsByTagNameNS(S, 'sheetData')[0]
  if (!sheetData) throw new OfficeWriteError('invalid_file', 'Worksheet has no sheetData')

  let written = 0
  let minRow = Number.MAX_SAFE_INTEGER
  let minCol = Number.MAX_SAFE_INTEGER
  let maxRow = 0
  let maxCol = 0
  const track = (reference: string): void => {
    const parsed = parseCellReference(reference)!
    minRow = Math.min(minRow, parsed.row)
    minCol = Math.min(minCol, parsed.column)
    maxRow = Math.max(maxRow, parsed.row)
    maxCol = Math.max(maxCol, parsed.column)
  }

  const mergeRanges = collectMergeRanges(sheetDocument)
  const sharedCells = collectSharedFormulaCells(sheetDocument)

  for (const [rawReference, value] of cells) {
    assertValue(value)
    const reference = normalizeCellReference(rawReference)
    const merged = mergedAnchor(mergeRanges, reference)
    if (merged && merged !== reference) {
      throw new OfficeWriteError(
        'invalid_args',
        `Cell ${reference} is inside a merged range; write to its top-left cell ${merged} instead`,
      )
    }
    if (sharedCells.has(reference)) {
      throw new OfficeWriteError(
        'invalid_args',
        `Cell ${reference} is part of a shared formula; only normal cells can be edited`,
      )
    }
    const { row: rowNumber } = parseCellReference(reference)!
    const row = findOrCreateRow(sheetDocument, sheetData, rowNumber)
    const result = writeCell(sheetDocument, row, findCell(row, reference), reference, value)
    if (result) {
      written += 1
      track(reference)
    }
  }

  let appendedRows = 0
  if (appendRows.length > 0) {
    const rows = elementChildren(sheetData, 'row')
    const lastRow = rows.reduce((max, row) => Math.max(max, Number(row.getAttribute('r')) || 0), 0)
    appendRows.forEach((values, rowOffset) => {
      const rowNumber = lastRow + rowOffset + 1
      const row = findOrCreateRow(sheetDocument, sheetData, rowNumber)
      values.forEach((value, columnOffset) => {
        assertValue(value)
        if (value === null) return
        const reference = `${columnLetters(columnOffset + 1)}${rowNumber}`
        if (writeCell(sheetDocument, row, findCell(row, reference), reference, value)) {
          written += 1
          appendedRows += 1
          track(reference)
        }
      })
    })
  }

  updateDimension(sheetDocument, sheetData)
  archive.files[path] = new TextEncoder().encode(serializeXml(sheetDocument))
  forceRecalculation(archive.files)
  removeCalcChain(archive.files)

  const warnings: string[] = []
  if (archive.files['xl/vbaProject.bin']) warnings.push('macros-preserved')

  const range =
    written > 0
      ? `${columnLetters(minCol)}${minRow}:${columnLetters(maxCol)}${maxRow}`
      : `${columnLetters(1)}1`
  return {
    bytes: zipOffice(archive.files, archive.order),
    sheet: name,
    cells: written,
    range,
    appendedRows,
    recalculated: true,
    warnings,
  }
}
