import { strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { createXlsx } from './create'
import { editXlsx } from './edit'
import { OfficeWriteError } from '../errors'

function read(bytes: Uint8Array): XLSX.WorkBook {
  return XLSX.read(bytes, { type: 'array' })
}

function sheetXml(bytes: Uint8Array, path = 'xl/worksheets/sheet1.xml'): string {
  return new TextDecoder().decode(unzipSync(bytes)[path])
}

function mutate(bytes: Uint8Array, change: (files: Record<string, Uint8Array>) => void): Uint8Array {
  const files = unzipSync(bytes)
  change(files)
  return zipSync(files)
}

describe('editXlsx', () => {
  it('writes typed cell values, keeps styles, and expands the dimension', async () => {
    const created = await createXlsx([
      { name: '明细', rows: [['区域', '金额'], ['华东', 100]] },
    ])
    const withStyle = mutate(created.bytes, (files) => {
      const xml = new TextDecoder().decode(files['xl/worksheets/sheet1.xml'])
      files['xl/worksheets/sheet1.xml'] = strToU8(xml.replace('<c r="B2"', '<c r="B2" s="5"'))
    })

    const result = editXlsx(withStyle, {
      sheet: '明细',
      cells: { B2: 200, C2: '=B2*2', D2: true, E2: '  文本  ' },
    })

    expect(result.cells).toBe(4)
    expect(result.range).toBe('B2:E2')
    expect(result.recalculated).toBe(true)

    const workbook = read(result.bytes)
    const sheet = workbook.Sheets['明细']!
    expect(sheet['B2']).toMatchObject({ t: 'n', v: 200 })
    const xml = sheetXml(result.bytes)
    expect(sheet['C2']).toBeUndefined()
    expect(xml).toContain('<c r="C2"><f>B2*2</f></c>')
    expect(sheet['D2']).toMatchObject({ t: 'b', v: true })
    expect(sheet['E2']).toMatchObject({ t: 's', v: '  文本  ' })
    expect(sheet['!ref']).toBe('A1:E2')

    expect(xml).toContain('s="5"')
    expect(xml).toContain('<dimension ref="A1:E2"')
    expect(xml).not.toMatch(/<c r="C2" t=/)
    const workbookXml = new TextDecoder().decode(unzipSync(result.bytes)['xl/workbook.xml'])
    expect(workbookXml).toContain('fullCalcOnLoad="1"')
  })

  it('appends rows after the last used row', async () => {
    const created = await createXlsx([{ name: 'S', rows: [['a', 'b'], ['c', 'd']] }])
    const result = editXlsx(created.bytes, {
      sheet: 'S',
      appendRows: [['e', 5], [null, true]],
    })

    expect(result.appendedRows).toBe(3)
    const sheet = read(result.bytes).Sheets['S']!
    expect(sheet['A3']).toMatchObject({ t: 's', v: 'e' })
    expect(sheet['B3']).toMatchObject({ t: 'n', v: 5 })
    expect(sheet['A4']).toBeUndefined()
    expect(sheet['B4']).toMatchObject({ t: 'b', v: true })
    expect(sheet['!ref']).toBe('A1:B4')
  })

  it('refuses non-anchor cells of a merged range but allows the anchor', async () => {
    const created = await createXlsx([{ name: 'S', rows: [['a', 'b']] }])
    const merged = mutate(created.bytes, (files) => {
      const xml = new TextDecoder().decode(files['xl/worksheets/sheet1.xml'])
      files['xl/worksheets/sheet1.xml'] = strToU8(
        xml.replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>'),
      )
    })

    expect(() => editXlsx(merged, { sheet: 'S', cells: { B1: 'x' } })).toThrow(OfficeWriteError)
    const result = editXlsx(merged, { sheet: 'S', cells: { A1: 'x' } })
    expect(read(result.bytes).Sheets['S']!['A1']).toMatchObject({ t: 's', v: 'x' })
  })

  it('removes calcChain and its content type and relationship', async () => {
    const created = await createXlsx([{ name: 'S', rows: [['=1+1']] }])
    const withChain = mutate(created.bytes, (files) => {
      files['xl/calcChain.xml'] = strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="A1" i="1"/></calcChain>',
      )
      files['[Content_Types].xml'] = strToU8(
        new TextDecoder()
          .decode(files['[Content_Types].xml'])
          .replace(
            '</Types>',
            '<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>',
          ),
      )
      files['xl/_rels/workbook.xml.rels'] = strToU8(
        new TextDecoder()
          .decode(files['xl/_rels/workbook.xml.rels'])
          .replace(
            '</Relationships>',
            '<Relationship Id="rIdCalc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/></Relationships>',
          ),
      )
    })

    const result = editXlsx(withChain, { sheet: 'S', cells: { A1: 2 } })
    const files = unzipSync(result.bytes)
    expect(files['xl/calcChain.xml']).toBeUndefined()
    expect(new TextDecoder().decode(files['[Content_Types].xml'])).not.toContain('calcChain')
    expect(new TextDecoder().decode(files['xl/_rels/workbook.xml.rels'])).not.toContain('calcChain')
  })

  it('reports macros-preserved and rejects invalid input', async () => {
    const created = await createXlsx([{ name: 'S', rows: [['a']] }])
    const macro = mutate(created.bytes, (files) => {
      files['xl/vbaProject.bin'] = new Uint8Array([1, 2, 3])
    })
    const result = editXlsx(macro, { sheet: 'S', cells: { A1: 'b' } })
    expect(result.warnings).toContain('macros-preserved')

    expect(() => editXlsx(created.bytes, { sheet: 'Missing', cells: { A1: 'x' } })).toThrow(
      OfficeWriteError,
    )
    expect(() => editXlsx(created.bytes, { sheet: 'S' })).toThrow(OfficeWriteError)
    expect(() => editXlsx(created.bytes, { sheet: 'S', cells: { 'not-a-cell': 'x' } })).toThrow(
      OfficeWriteError,
    )
  })
})
