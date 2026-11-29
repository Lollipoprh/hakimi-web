// P0 benchmark: how long does SheetJS take to parse large real-world-shaped xlsx
// files? Calibrates the size limit in design doc section 8 / 12.2.
// Run: node --max-old-space-size=6144 packages/office-parser/scripts/p0-bench-xlsx.mjs
import * as XLSX from 'xlsx'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const READ_OPTIONS = {
  type: 'array',
  cellDates: false,
  cellNF: true,
  cellText: true,
  cellFormula: true,
  cellHTML: false,
  cellStyles: false,
  bookVBA: false,
  dense: true,
}

const REGIONS = ['华东', '华北', '华南', '西南', '西北', '东北', '华中']
const COLS = 12

function randomText(len) {
  let s = ''
  while (s.length < len) s += Math.random().toString(36).slice(2)
  return s.slice(0, len)
}

function buildRows(rowCount) {
  const rows = [['日期', '区域', '客户', '订单号', '金额', '数量', '单价', '业务员', '备注A', '备注B', '备注C', '备注D']]
  for (let i = 0; i < rowCount; i++) {
    const day = String((i % 28) + 1).padStart(2, '0')
    rows.push([
      `2026-03-${day}`,
      REGIONS[i % REGIONS.length],
      `客户${i}`,
      randomText(16),
      Math.round(Math.random() * 100000) / 100,
      i % 97,
      Math.round(Math.random() * 10000) / 100,
      `业务员${i % 50}`,
      randomText(24),
      randomText(24),
      randomText(24),
      randomText(24),
    ])
  }
  return rows
}

function measure(label, rowCount) {
  const t0 = performance.now()
  const ws = XLSX.utils.aoa_to_sheet(buildRows(rowCount))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, '明细')
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  const genMs = Math.round(performance.now() - t0)

  const dir = mkdtempSync(join(tmpdir(), 'office-p0-'))
  const file = join(dir, `${label}.xlsx`)
  writeFileSync(file, out)
  const bytes = statSync(file).size

  const data = new Uint8Array(readFileSync(file))
  const t1 = performance.now()
  const parsed = XLSX.read(data, READ_OPTIONS)
  const readMs = Math.round(performance.now() - t1)

  const sheet = parsed.Sheets[parsed.SheetNames[0]]
  const result = {
    label,
    rows: rowCount,
    fileMB: +(bytes / 1024 / 1024).toFixed(2),
    genMs,
    readMs,
    ref: sheet['!ref'],
    file,
  }
  console.log(JSON.stringify(result))
  return result
}

// Calibrate row counts from a small probe first (random text => low compression).
if (!process.argv.includes('--numeric-only')) {
  const probe = measure('probe', 20000)
  const bytesPerRow = (probe.fileMB * 1024 * 1024) / 20000
  for (const targetMB of [5, 10]) {
    const rows = Math.round((targetMB * 1024 * 1024) / bytesPerRow)
    measure(`${targetMB}MB-target`, rows)
  }
}

// Second shape: mostly numbers, so the same file size means far more cells.
function buildNumericRows(rowCount) {
  const rows = [['日期', '区域', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10']]
  for (let i = 0; i < rowCount; i++) {
    rows.push([
      46000 + (i % 365),
      REGIONS[i % REGIONS.length],
      Math.round(Math.random() * 100000) / 100,
      i % 97,
      Math.round(Math.random() * 10000),
      Math.round(Math.random() * 10000),
      Math.round(Math.random() * 10000),
      Math.round(Math.random() * 10000),
      Math.round(Math.random() * 10000),
      Math.round(Math.random() * 10000),
      Math.round(Math.random() * 10000),
      Math.round(Math.random() * 10000),
    ])
  }
  return rows
}

function measureNumeric(label, rowCount) {
  const t0 = performance.now()
  const ws = XLSX.utils.aoa_to_sheet(buildNumericRows(rowCount))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, '明细')
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  const genMs = Math.round(performance.now() - t0)
  const dir = mkdtempSync(join(tmpdir(), 'office-p0-'))
  const file = join(dir, `${label}.xlsx`)
  writeFileSync(file, out)
  const bytes = statSync(file).size
  const data = new Uint8Array(readFileSync(file))
  const t1 = performance.now()
  const parsed = XLSX.read(data, READ_OPTIONS)
  const readMs = Math.round(performance.now() - t1)
  const result = {
    label, rows: rowCount, cells: rowCount * COLS,
    fileMB: +(bytes / 1024 / 1024).toFixed(2), genMs, readMs,
    ref: parsed.Sheets[parsed.SheetNames[0]]['!ref'], file,
  }
  console.log(JSON.stringify(result))
  return result
}

const numProbe = measureNumeric('numeric-probe', 20000)
const numericBytesPerRow = (numProbe.fileMB * 1024 * 1024) / 20000
const numericRows = Math.round((10 * 1024 * 1024) / numericBytesPerRow)
measureNumeric('numeric-10MB-target', numericRows)

