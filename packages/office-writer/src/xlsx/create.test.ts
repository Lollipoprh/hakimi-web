import { describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import * as XLSX from 'xlsx'
import { createXlsx } from './create'
import { OfficeWriteError } from '../errors'
import { MAX_SHEETS } from '../limits'

function read(bytes: Uint8Array): XLSX.WorkBook {
  return XLSX.read(bytes, { type: 'array' })
}

describe('createXlsx', () => {
  it('writes strings, numbers, booleans and formulas with sheet names', async () => {
    const { bytes, sheetNames, cells } = await createXlsx([
      {
        name: '明细',
        rows: [
          ['区域', '金额', '达标'],
          ['华东', 1200, true],
          ['合计', '=SUM(B2:B2)', null],
        ],
      },
      { name: '空表', rows: [] },
    ])

    expect(bytes.byteLength).toBeGreaterThan(0)
    expect(sheetNames).toEqual(['明细', '空表'])
    expect(cells).toBe(8)

    const workbook = read(bytes)
    expect(workbook.SheetNames).toEqual(['明细', '空表'])

    const sheet = workbook.Sheets['明细']!
    expect(sheet['A1']).toMatchObject({ t: 's', v: '区域' })
    expect(sheet['B2']).toMatchObject({ t: 'n', v: 1200 })
    expect(sheet['C2']).toMatchObject({ t: 'b', v: true })
    expect(sheet['B3']!.f).toBe('SUM(B2:B2)')
    expect(sheet['B3']!.v).toBeUndefined()
    expect(sheet['!ref']).toBe('A1:C3')
    const sheetXml = new TextDecoder().decode(unzipSync(bytes)['xl/worksheets/sheet1.xml'])
    expect(sheetXml).toContain('<cols>')
  })

  it('sanitizes invalid and duplicate sheet names', async () => {
    const { sheetNames, warnings } = await createXlsx([
      { name: 'a/b:c', rows: [['x']] },
      { name: 'a/b:c', rows: [['y']] },
      { name: '', rows: [['z']] },
    ])
    expect(sheetNames).toEqual(['a_b_c', 'a_b_c (2)', 'Sheet'])
    expect(warnings).toContain('sheet-renamed')
  })

  it('rejects empty workbooks and too many sheets', async () => {
    await expect(createXlsx([])).rejects.toBeInstanceOf(OfficeWriteError)
    await expect(
      createXlsx(
        Array.from({ length: MAX_SHEETS + 1 }, (_, index) => ({
          name: `S${index}`,
          rows: [['x']],
        })),
      ),
    ).rejects.toBeInstanceOf(OfficeWriteError)
  })

  it('rejects empty formulas and non-finite numbers', async () => {
    await expect(createXlsx([{ name: 'S', rows: [['=']] }])).rejects.toBeInstanceOf(OfficeWriteError)
    await expect(createXlsx([{ name: 'S', rows: [[Number.POSITIVE_INFINITY]] }])).rejects.toBeInstanceOf(
      OfficeWriteError,
    )
  })
})
