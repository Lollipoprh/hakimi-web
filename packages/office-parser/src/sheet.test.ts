import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import * as XLSX from 'xlsx'
import type { WorkBook, WorkSheet } from 'xlsx'
import { describe, expect, it } from 'vitest'
import { parseOfficeFile, readSheetRange } from './index'
import type { ParsedOffice } from './model'

function workbookWith(sheet: WorkSheet, name = 'Data'): WorkBook {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, name)
  return workbook
}

function writeWorkbook(workbook: WorkBook, bookType: 'xlsx' | 'xls' = 'xlsx'): Uint8Array {
  return new Uint8Array(XLSX.write(workbook, { type: 'array', bookType }) as ArrayBuffer)
}

async function parseSheet(workbook: WorkBook, bookType: 'xlsx' | 'xls' = 'xlsx'): Promise<ParsedOffice> {
  return parseOfficeFile({ name: `workbook.${bookType}`, bytes: writeWorkbook(workbook, bookType) })
}

describe('SheetJS workbook parsing', () => {
  it('computes usedRange from non-empty cells rather than an inflated !ref', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      [],
      [undefined, 'Name', 'Amount'],
      [undefined, 'East', 1200],
    ])
    const files = unzipSync(writeWorkbook(workbookWith(sheet)))
    const sheetPath = 'xl/worksheets/sheet1.xml'
    const xml = strFromU8(files[sheetPath])
    files[sheetPath] = strToU8(xml.replace(/<dimension ref="[^"]*"\/>/, '<dimension ref="A1:XFD1048576"/>'))
    const parsed = await parseOfficeFile({ name: 'inflated.xlsx', bytes: zipSync(files) })
    expect(parsed.workbook?.sheets[0]).toMatchObject({
      rows: 2,
      cols: 2,
      usedRange: 'B2:C3',
      header: ['Name', 'Amount'],
    })
    const result = readSheetRange(parsed, { range: 'A1:Z999' })
    expect(result.range).toBe('B2:C3')
    expect(result.table).toContain('East')
  })

  it('keeps merged cells only at their top-left and skips hidden sheets by default', async () => {
    const hidden = XLSX.utils.aoa_to_sheet([['secret'], ['hidden value']])
    const visible = XLSX.utils.aoa_to_sheet([['Merged', ''], ['left', 'right']])
    visible['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }]
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, hidden, 'Hidden')
    XLSX.utils.book_append_sheet(workbook, visible, 'Visible')
    workbook.Workbook = { Sheets: [{ Hidden: 1 }, { Hidden: 0 }] }
    const parsed = await parseSheet(workbook)

    expect(parsed.workbook?.sheets.map((sheet) => [sheet.name, sheet.hidden])).toEqual([
      ['Hidden', true],
      ['Visible', false],
    ])
    const result = readSheetRange(parsed)
    expect(result.sheet).toBe('Visible')
    expect(result.table.match(/Merged/g)).toHaveLength(1)
    expect(result.table).toContain('| left | right |')
    expect(readSheetRange(parsed, { sheet: 'Hidden' }).table).toContain('hidden value')
  })

  it('uses display values for dates and timezone-independent ISO raw values', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([['Date']])
    sheet.A2 = { t: 'n', v: 44927 + 1 / 48, z: 'yyyy-mm-dd hh:mm:ss' }
    sheet['!ref'] = 'A1:A2'
    const parsed = await parseSheet(workbookWith(sheet))
    const formatted = readSheetRange(parsed)
    const raw = readSheetRange(parsed, { values: 'raw' })
    expect(formatted.table).toContain('2023-01-01 00:30:00')
    expect(formatted.table).not.toContain('44927')
    expect(raw.table).toContain('2023-01-01T00:30:00')
  })

  it('passes date1904 when converting raw dates', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([['Date']])
    sheet.A2 = { t: 'n', v: 1, z: 'yyyy-mm-dd' }
    sheet['!ref'] = 'A1:A2'
    const workbook = workbookWith(sheet)
    workbook.Workbook = { WBProps: { date1904: true } }
    const parsed = await parseSheet(workbook)
    expect(readSheetRange(parsed).table).toContain('1904-01-02')
    expect(readSheetRange(parsed, { values: 'raw' }).table).toContain('1904-01-02')
  })

  it('reads XLS and formula cache values through the same adapter', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([['Formula']])
    sheet.A2 = { t: 'n', v: 3, f: '1+2' }
    sheet['!ref'] = 'A1:A2'
    const parsed = await parseSheet(workbookWith(sheet), 'xls')
    expect(parsed.format).toBe('xls')
    expect(parsed.workbook?.sheets[0]).toMatchObject({
      name: 'Data',
      rows: 2,
      cols: 1,
      usedRange: 'A1:A2',
      header: ['Formula'],
    })
    expect(readSheetRange(parsed).table).toContain('3')
    expect(readSheetRange(parsed, { values: 'raw' }).table).toContain('3')
  })

  it('accepts string creation dates produced by legacy XLS metadata', async () => {
    const workbook = workbookWith(XLSX.utils.aoa_to_sheet([['Date'], ['2024-01-02']]))
    workbook.Props = { CreatedDate: '2024-01-02T03:04:05Z' as unknown as Date }
    const parsed = await parseSheet(workbook, 'xls')
    expect(parsed.format).toBe('xls')
    expect(parsed.meta.createdAt).toBe('2024-01-02T03:04:05Z')
    expect(readSheetRange(parsed).table).toContain('2024-01-02')
  })

  it('handles empty worksheets and reports invalid arguments with stable codes', async () => {
    const parsed = await parseSheet(workbookWith(XLSX.utils.aoa_to_sheet([]), 'Empty'))
    expect(parsed.workbook?.sheets[0]).toMatchObject({ rows: 0, cols: 0, usedRange: 'A1:A1' })
    expect(readSheetRange(parsed)).toMatchObject({
      sheet: 'Empty',
      totalRows: 0,
      startRow: 0,
      endRow: 0,
      table: '',
      nextRange: null,
    })
    expect(() => readSheetRange(parsed, { range: 'A1:' })).toThrowError(expect.objectContaining({
      code: 'invalid_range',
    }))
    expect(() => readSheetRange(parsed, { sheet: 'Missing' })).toThrowError(expect.objectContaining({
      code: 'invalid_sheet',
    }))
  })
})

describe('sheet range rendering', () => {
  it('returns header plus 50 rows and repeats the header on the next page', async () => {
    const rows: Array<Array<string | number>> = [['Name', 'Value']]
    for (let index = 1; index <= 60; index += 1) rows.push([`row-${index}`, index])
    const parsed = await parseSheet(workbookWith(XLSX.utils.aoa_to_sheet(rows)))

    const first = readSheetRange(parsed)
    expect(first).toMatchObject({
      range: 'A1:B51',
      header: ['Name', 'Value'],
      truncated: false,
      hasMore: true,
      nextRange: 'A52:B61',
      totalRows: 61,
      startRow: 1,
      endRow: 51,
    })
    const second = readSheetRange(parsed, { range: first.nextRange ?? undefined })
    expect(second).toMatchObject({
      range: 'A52:B61',
      header: ['Name', 'Value'],
      hasMore: false,
      nextRange: null,
      startRow: 52,
      endRow: 61,
    })
    expect(second.table.split('\n')[0]).toBe('| Name | Value |')
    expect(second.table).toContain('row-60')
  })

  it('enforces row, character and cell limits while retaining continuation ranges', async () => {
    const rows: Array<Array<string | number>> = [['Value']]
    for (let index = 1; index <= 250; index += 1) rows.push([index])
    rows[1].push('x'.repeat(250))
    const sheet = XLSX.utils.aoa_to_sheet(rows)
    const parsed = await parseSheet(workbookWith(sheet))

    const page = readSheetRange(parsed, { range: 'A1:A250', maxChars: 16_000 })
    expect(page.endRow).toBe(200)
    expect(page.nextRange).toBe('A201:A251')
    expect(page.truncated).toBe(false)

    const short = readSheetRange(parsed, { range: 'A1:A250', maxChars: 500 })
    expect(short.table.length).toBeLessThanOrEqual(500)
    expect(short.truncated).toBe(true)
    expect(short.nextRange).not.toBeNull()

    const longCell = readSheetRange(parsed, { range: 'B1:B1' })
    expect(longCell.truncated).toBe(false)
    const truncatedCell = readSheetRange(parsed, { range: 'B2:B2' })
    expect(truncatedCell.truncated).toBe(true)
    expect(truncatedCell.table).not.toContain('x'.repeat(250))
  })
})
