import CFB from 'cfb'
import { describe, expect, it } from 'vitest'
import { getDocumentBlockStarts, parseOfficeFile } from './index'
import type { ParsedOffice } from './model'

interface DocPiece {
  text: string
  compressed?: boolean
}

interface DocFixtureOptions {
  table?: '0Table' | '1Table'
  withPrc?: boolean
  mainChars?: number
  encrypted?: boolean
  clxLength?: number
}

function ole(streams: Record<string, Uint8Array>): Uint8Array {
  const container = CFB.utils.cfb_new({ root: 'Root Entry' })
  for (const [name, bytes] of Object.entries(streams)) {
    CFB.utils.cfb_add(container, `/${name}`, bytes)
  }
  return new Uint8Array(CFB.write(container, { type: 'array' }) as ArrayBuffer)
}

function encodePiece(piece: DocPiece): Uint8Array {
  if (piece.compressed) {
    return Uint8Array.from({ length: piece.text.length }, (_, index) => {
      const code = piece.text.charCodeAt(index)
      if (code > 0xff) throw new Error('compressed fixture only supports single-byte characters')
      return code
    })
  }
  const bytes = new Uint8Array(piece.text.length * 2)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < piece.text.length; index += 1) {
    view.setUint16(index * 2, piece.text.charCodeAt(index), true)
  }
  return bytes
}

function makeModernDoc(pieces: DocPiece[], options: DocFixtureOptions = {}): Uint8Array {
  const encoded = pieces.map(encodePiece)
  const offsets: number[] = []
  let wordLength = 0x400
  for (const bytes of encoded) {
    offsets.push(wordLength)
    wordLength += bytes.length
  }
  const word = new Uint8Array(wordLength)
  const wordView = new DataView(word.buffer)
  wordView.setUint16(0x00, 0xa5ec, true)
  wordView.setUint16(0x02, 0x00c1, true)
  const tableName = options.table ?? '1Table'
  wordView.setUint16(
    0x0a,
    (tableName === '1Table' ? 0x0200 : 0) | (options.encrypted ? 0x0100 : 0),
    true,
  )
  const totalChars = pieces.reduce((total, piece) => total + piece.text.length, 0)
  wordView.setUint32(0x4c, options.mainChars ?? totalChars, true)
  encoded.forEach((bytes, index) => word.set(bytes, offsets[index]))

  const pieceCount = pieces.length
  const plc = new Uint8Array(pieceCount * 12 + 4)
  const plcView = new DataView(plc.buffer)
  let cp = 0
  pieces.forEach((piece, index) => {
    plcView.setUint32(index * 4, cp, true)
    cp += piece.text.length
    const pcdOffset = (pieceCount + 1) * 4 + index * 8
    const offset = offsets[index]
    const fc = piece.compressed ? ((offset * 2) | 0x40000000) >>> 0 : offset
    plcView.setUint32(pcdOffset + 2, fc, true)
  })
  plcView.setUint32(pieceCount * 4, cp, true)

  const prefix = options.withPrc ? new Uint8Array([0x01, 0x02, 0x00, 0xaa, 0xbb]) : new Uint8Array()
  const clxOffset = 0x20
  const clxLength = prefix.length + 5 + plc.length
  const table = new Uint8Array(clxOffset + clxLength)
  table.set(prefix, clxOffset)
  const pcdtOffset = clxOffset + prefix.length
  table[pcdtOffset] = 0x02
  const tableView = new DataView(table.buffer)
  tableView.setUint32(pcdtOffset + 1, plc.length, true)
  table.set(plc, pcdtOffset + 5)
  wordView.setUint32(0x01a2, clxOffset, true)
  wordView.setUint32(0x01a6, options.clxLength ?? clxLength, true)
  return ole({ WordDocument: word, [tableName]: table })
}

function makeLegacyDoc(text: readonly number[], lid: number): Uint8Array {
  const fcMin = 0x400
  const word = new Uint8Array(fcMin + text.length + 1)
  const view = new DataView(word.buffer)
  view.setUint16(0x00, 0xa5ec, true)
  view.setUint16(0x02, 0x0065, true)
  view.setUint16(0x06, lid, true)
  view.setUint32(0x18, fcMin, true)
  view.setUint32(0x1c, fcMin + text.length + 1, true)
  word.set([...text, 0x0d], fcMin)
  return ole({ WordDocument: word })
}

async function parseDoc(bytes: Uint8Array): Promise<ParsedOffice> {
  const parsed = await parseOfficeFile({ name: 'renamed.bin', bytes })
  expect(parsed.format).toBe('doc')
  expect(parsed.document).toBeDefined()
  return parsed
}

describe('DOC Word 97 piece-table parsing', () => {
  it('joins compressed and UTF-16 pieces, skips Prc and excludes other stories', async () => {
    const mainText = 'Hello 世界\r'
    const parsed = await parseDoc(makeModernDoc([
      { text: 'Hello ', compressed: true },
      { text: '世界' },
      { text: '\r', compressed: true },
      { text: 'HEADER', compressed: true },
    ], { withPrc: true, mainChars: mainText.length }))

    expect(parsed.document?.markdown).toBe('Hello 世界')
    expect(parsed.document?.markdown).not.toContain('HEADER')
    expect(parsed.document?.outline).toEqual([
      { index: 1, level: 1, title: '片段 1', charStart: 0, chars: 8, pseudo: true },
    ])
  })

  it('keeps only field results, including nested fields', async () => {
    const parsed = await parseDoc(makeModernDoc([{
      text: 'Before \u0013OUTER INSTRUCTION\u0014A \u0013INNER INSTRUCTION\u0014B\u0015 C\u0015 after\r',
      compressed: true,
    }]))
    expect(parsed.document?.markdown).toBe('Before A B C after')
    expect(parsed.document?.markdown).not.toContain('INSTRUCTION')
  })

  it('preserves simple table cells and rows, image placeholders and special characters', async () => {
    const parsed = await parseDoc(makeModernDoc([{
      text: 'A\u0007B\u0007\u0007C\u0007D\u0007\u0007\rPicture \u0001 and \u0008\rA\u000bB\u000cC\u001e\u001f\r',
      compressed: true,
    }]))
    expect(parsed.document?.markdown).toContain('A\tB\nC\tD')
    expect(parsed.document?.markdown).toContain('Picture [图片] and [图片]')
    expect(parsed.document?.markdown).toContain('A\nB\nC--')
    expect(parsed.warnings).toEqual(expect.arrayContaining(['tables-flattened', 'images-omitted']))
  })

  it('uses chapter headings only when at least two are present', async () => {
    const parsed = await parseDoc(makeModernDoc([{
      text: '第一章 开始\r正文\r第二章 后续\r末段\r',
    }]))
    const document = parsed.document
    expect(document?.outline.map((entry) => entry.title)).toEqual(['第一章 开始', '第二章 后续'])
    expect(document?.outline.every((entry) => entry.pseudo)).toBe(true)
    expect(parsed.warnings).toContain('heuristic-outline')
    const starts = document ? getDocumentBlockStarts(document) : []
    for (const entry of document?.outline ?? []) {
      expect(starts).toContain(entry.charStart)
      expect(document?.markdown.slice(entry.charStart, entry.charStart + entry.chars)).toContain(entry.title)
    }
  })

  it('falls back to paragraph-aligned chunks when chapter headings are absent', async () => {
    const parsed = await parseDoc(makeModernDoc([{
      text: `${'a'.repeat(2500)}\r${'b'.repeat(2500)}\r${'c'.repeat(2500)}\r`,
      compressed: true,
    }]))
    const document = parsed.document
    expect(document?.outline).toHaveLength(2)
    expect(document?.outline.map((entry) => entry.title)).toEqual(['片段 1', '片段 2'])
    expect(parsed.warnings).not.toContain('heuristic-outline')
    const starts = document ? getDocumentBlockStarts(document) : []
    for (const entry of document?.outline ?? []) {
      expect(starts).toContain(entry.charStart)
      expect(entry.chars).toBeGreaterThan(0)
    }
  })

  it('enforces the rendered text limit while traversing pieces', async () => {
    await expect(parseOfficeFile({
      name: 'large.doc',
      bytes: makeModernDoc([{ text: '123456', compressed: true }]),
    }, { limits: { maxTextChars: 5 } })).rejects.toMatchObject({ code: 'text_too_large' })
  })

  it('rejects encrypted files and malformed CLX structures with stable codes', async () => {
    await expect(parseOfficeFile({
      name: 'encrypted.doc',
      bytes: makeModernDoc([{ text: 'secret', compressed: true }], { encrypted: true }),
    })).rejects.toMatchObject({ code: 'encrypted' })
    await expect(parseOfficeFile({
      name: 'broken.doc',
      bytes: makeModernDoc([{ text: 'broken', compressed: true }], { clxLength: 3 }),
    })).rejects.toMatchObject({ code: 'invalid_file' })
  })
})

describe('DOC Word 6/95 legacy decoding', () => {
  it.each([
    { name: 'GBK simplified Chinese', lid: 0x0804, bytes: [0xd6, 0xd0, 0xce, 0xc4], text: '中文' },
    { name: 'Big5 traditional Chinese', lid: 0x0404, bytes: [0xa4, 0xa4, 0xa4, 0xe5], text: '中文' },
    { name: 'Shift_JIS Japanese', lid: 0x0411, bytes: [0x93, 0xfa, 0x96, 0x7b], text: '日本' },
    { name: 'EUC-KR Korean', lid: 0x0412, bytes: [0xc7, 0xd1, 0xb1, 0xb9], text: '한국' },
    { name: 'cp1252 Western text', lid: 0x0409, bytes: [0x48, 0x65, 0x6c, 0x6c, 0x6f], text: 'Hello' },
  ])('decodes $name using the FIB language', async ({ lid, bytes, text }) => {
    const parsed = await parseDoc(makeLegacyDoc(bytes, lid))
    expect(parsed.document?.markdown).toBe(text)
    expect(parsed.document?.markdown).not.toContain('\uFFFD')
    expect(parsed.warnings).toContain('legacy-version')
  })
})
