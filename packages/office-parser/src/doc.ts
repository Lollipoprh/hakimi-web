import CFB from 'cfb'
import type { CFB$Blob, CFB$Container, CFB$Entry } from 'cfb'
import { registerDocumentBlockStarts } from './document'
import { OfficeParseError } from './errors'
import type { OfficeLimits } from './limits'
import type {
  DocBlock,
  OfficeWarning,
  OutlineEntry,
  ParsedDocument,
  ParsedOffice,
} from './model'

const WORD_IDENT = 0xa5ec
const WORD_97_FIB = 0x00c1
const PSEUDO_SECTION_CHARS = 4_000
const DECODE_CHUNK_BYTES = 64 * 1024
const LEGACY_ENCODINGS = ['windows-1252', 'gbk', 'big5', 'shift_jis', 'euc-kr'] as const
const CHAPTER_HEADING = /^(?:第\s*[0-9一二三四五六七八九十百千万零〇]+\s*章(?:\s+.*|\s*[:：].*)?|Chapter\s+\d+(?:\s*[:.\-]?\s+.*)?)$/i

type LegacyEncoding = (typeof LEGACY_ENCODINGS)[number]

interface Piece {
  cpStart: number
  cpEnd: number
  offset: number
  compressed: boolean
}

function invalidDoc(message: string, detail?: string): OfficeParseError {
  return new OfficeParseError('invalid_file', message, detail)
}

function dataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function findEntry(container: CFB$Container, name: string): CFB$Entry | null {
  return CFB.find(container, `/${name}`) ?? CFB.find(container, name)
}

function readStream(container: CFB$Container, name: string, required = true): Uint8Array | null {
  const entry = findEntry(container, name)
  if (!entry) {
    if (required) throw invalidDoc(`DOC is missing its ${name} stream`)
    return null
  }
  const content: CFB$Blob = entry.content
  return content instanceof Uint8Array ? content : new Uint8Array(content)
}

function assertRange(offset: number, length: number, available: number, label: string): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > available) {
    throw invalidDoc(`DOC ${label} points outside its stream`)
  }
}

class DocRenderer {
  private readonly blocks: DocBlock[] = []
  private readonly rendered: string[] = []
  private readonly starts: number[] = []
  private readonly fieldResults: boolean[] = []
  private current = ''
  private length = 0
  private pendingCell = false
  private hiddenFields = 0

  constructor(
    private readonly maxChars: number,
    private readonly warnings: Set<OfficeWarning>,
    private readonly signal?: AbortSignal,
  ) {}

  private get visible(): boolean {
    return this.hiddenFields === 0
  }

  private checkAbort(): void {
    if (this.signal?.aborted) throw new OfficeParseError('aborted', 'DOC parsing was aborted')
  }

  private append(text: string): void {
    const separatorLength = this.blocks.length > 0 ? 2 : 0
    const nextLength = this.length + separatorLength + this.current.length + text.length
    if (nextLength > this.maxChars) {
      throw new OfficeParseError(
        'text_too_large',
        'DOC rendered text exceeds the character limit',
        `Rendered ${nextLength} characters; maximum ${this.maxChars}`,
      )
    }
    this.current += text
  }

  private flushCell(): void {
    if (!this.pendingCell) return
    this.append('\t')
    this.pendingCell = false
  }

  private finishParagraph(): void {
    this.flushCell()
    if (!this.current) return
    const separator = this.blocks.length > 0 ? '\n\n' : ''
    const start = this.length + separator.length
    if (separator) this.rendered.push(separator)
    this.starts.push(start)
    this.blocks.push({ kind: 'paragraph', text: this.current })
    this.rendered.push(this.current)
    this.length = start + this.current.length
    this.current = ''
  }

  write(text: string): void {
    for (let index = 0; index < text.length; index += 1) {
      if (index % 4096 === 0) this.checkAbort()
      const char = text[index]
      const code = char.charCodeAt(0)
      if (code === 0x13) {
        if (this.visible) this.flushCell()
        this.fieldResults.push(false)
        this.hiddenFields += 1
        continue
      }
      if (code === 0x14) {
        const last = this.fieldResults.length - 1
        if (last >= 0 && !this.fieldResults[last]) {
          this.fieldResults[last] = true
          this.hiddenFields -= 1
        }
        continue
      }
      if (code === 0x15) {
        const result = this.fieldResults.pop()
        if (result === false) this.hiddenFields -= 1
        continue
      }
      if (!this.visible) continue

      switch (code) {
        case 0x07:
          this.warnings.add('tables-flattened')
          if (this.pendingCell) {
            this.append('\n')
            this.pendingCell = false
          } else {
            this.pendingCell = true
          }
          break
        case 0x0d:
          this.finishParagraph()
          break
        case 0x0b:
        case 0x0c:
          this.flushCell()
          this.append('\n')
          break
        case 0x1e:
        case 0x1f:
          this.flushCell()
          this.append('-')
          break
        case 0x01:
        case 0x08:
          this.flushCell()
          this.warnings.add('images-omitted')
          this.append('[图片]')
          break
        default:
          this.flushCell()
          this.append(char)
      }
    }
    this.checkAbort()
  }

  finish(): ParsedDocument {
    this.checkAbort()
    this.finishParagraph()
    const markdown = this.rendered.join('')
    const document: ParsedDocument = {
      blocks: this.blocks,
      markdown,
      outline: makePseudoOutline(this.blocks, markdown, this.starts, this.warnings),
      charCount: markdown.length,
    }
    registerDocumentBlockStarts(document, this.starts)
    return document
  }
}

function outlineEntry(
  index: number,
  title: string,
  charStart: number,
  end: number,
): OutlineEntry {
  return { index, level: 1, title, charStart, chars: Math.max(0, end - charStart), pseudo: true }
}

function makePseudoOutline(
  blocks: DocBlock[],
  markdown: string,
  starts: number[],
  warnings: Set<OfficeWarning>,
): OutlineEntry[] {
  const chapterBlocks = blocks
    .map((block, index) => ({ block, index }))
    .filter(({ block }) => CHAPTER_HEADING.test(block.text?.trim() ?? ''))

  if (chapterBlocks.length >= 2) {
    warnings.add('heuristic-outline')
    return chapterBlocks.map(({ block, index }, position) => ({
      ...outlineEntry(
        position + 1,
        block.text?.trim() ?? `片段 ${position + 1}`,
        starts[index],
        position + 1 < chapterBlocks.length ? starts[chapterBlocks[position + 1].index] : markdown.length,
      ),
      level: 1,
    }))
  }

  const boundaries: number[] = []
  let startBlock = 0
  for (let index = 1; index < blocks.length; index += 1) {
    if (starts[index] - starts[startBlock] > PSEUDO_SECTION_CHARS) {
      boundaries.push(startBlock)
      startBlock = index
    }
  }
  if (blocks.length > 0) boundaries.push(startBlock)
  return boundaries.map((blockIndex, position) => outlineEntry(
    position + 1,
    `片段 ${position + 1}`,
    starts[blockIndex],
    position + 1 < boundaries.length ? starts[boundaries[position + 1]] : markdown.length,
  ))
}

function readPieceTable(table: Uint8Array, offset: number, length: number): Piece[] {
  assertRange(offset, length, table.length, 'CLX')
  const view = dataView(table)
  const end = offset + length
  let cursor = offset
  while (cursor < end) {
    const marker = table[cursor]
    if (marker === 0x01) {
      assertRange(cursor + 1, 2, end, 'Prc header')
      const prcLength = view.getUint16(cursor + 1, true)
      assertRange(cursor + 3, prcLength, end, 'Prc')
      cursor += 3 + prcLength
      continue
    }
    if (marker !== 0x02) throw invalidDoc('DOC CLX contains an unknown record')
    assertRange(cursor + 1, 4, end, 'Pcdt header')
    const plcLength = view.getUint32(cursor + 1, true)
    const plcOffset = cursor + 5
    assertRange(plcOffset, plcLength, end, 'PlcPcd')
    if (plcLength < 16 || (plcLength - 4) % 12 !== 0) {
      throw invalidDoc('DOC PlcPcd has an invalid length')
    }

    const pieceCount = (plcLength - 4) / 12
    const cps = new Uint32Array(pieceCount + 1)
    for (let index = 0; index <= pieceCount; index += 1) {
      cps[index] = view.getUint32(plcOffset + index * 4, true)
      if (index > 0 && cps[index] < cps[index - 1]) {
        throw invalidDoc('DOC piece character positions are not ordered')
      }
    }
    if (cps[0] !== 0) throw invalidDoc('DOC piece table does not start at character zero')

    const pcdOffset = plcOffset + (pieceCount + 1) * 4
    const pieces: Piece[] = []
    for (let index = 0; index < pieceCount; index += 1) {
      const rawFc = view.getUint32(pcdOffset + index * 8 + 2, true)
      const compressed = (rawFc & 0x40000000) !== 0
      const fc = rawFc & 0x3fffffff
      if (compressed && fc % 2 !== 0) throw invalidDoc('DOC compressed piece has an odd offset')
      pieces.push({
        cpStart: cps[index],
        cpEnd: cps[index + 1],
        offset: compressed ? fc / 2 : fc,
        compressed,
      })
    }
    return pieces
  }
  throw invalidDoc('DOC CLX does not contain a piece table')
}

function decodeChunks(
  bytes: Uint8Array,
  encoding: string,
  fatal: boolean,
  consume: (text: string) => void,
): void {
  const decoder = new TextDecoder(encoding, { fatal })
  for (let offset = 0; offset < bytes.length; offset += DECODE_CHUNK_BYTES) {
    const end = Math.min(offset + DECODE_CHUNK_BYTES, bytes.length)
    consume(decoder.decode(bytes.subarray(offset, end), { stream: end < bytes.length }))
  }
  const tail = decoder.decode()
  if (tail) consume(tail)
}

function replacementRatio(text: string): number {
  if (!text) return 0
  let replacements = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 0xfffd) replacements += 1
  }
  return replacements / text.length
}

function legacyEncodingForLid(lid: number): LegacyEncoding {
  if (lid === 0x0804 || lid === 0x1004) return 'gbk'
  if (lid === 0x0404 || lid === 0x0c04) return 'big5'
  if (lid === 0x0411) return 'shift_jis'
  if (lid === 0x0412) return 'euc-kr'
  return 'windows-1252'
}

function selectLegacyEncoding(bytes: Uint8Array, preferred: LegacyEncoding): LegacyEncoding {
  const sample = bytes.subarray(0, DECODE_CHUNK_BYTES)
  try {
    const text = new TextDecoder(preferred).decode(sample)
    if (replacementRatio(text) <= 0.02) return preferred
  } catch {
    // Try the other browser-supported legacy encodings below.
  }

  let best: LegacyEncoding = 'windows-1252'
  let bestScore = Number.POSITIVE_INFINITY
  for (const encoding of LEGACY_ENCODINGS) {
    try {
      const score = replacementRatio(new TextDecoder(encoding).decode(sample))
      if (score < bestScore) {
        best = encoding
        bestScore = score
      }
    } catch {
      // An unavailable encoding cannot be selected.
    }
  }
  return best
}

function extractLegacyText(
  word: Uint8Array,
  renderer: DocRenderer,
): void {
  if (word.length < 0x20) throw invalidDoc('DOC FIB is truncated')
  const view = dataView(word)
  const fcMin = view.getUint32(0x18, true)
  const fcMac = view.getUint32(0x1c, true)
  if (fcMac < fcMin) throw invalidDoc('DOC legacy text range is reversed')
  assertRange(fcMin, fcMac - fcMin, word.length, 'legacy text range')
  const bytes = word.subarray(fcMin, fcMac)
  const encoding = selectLegacyEncoding(bytes, legacyEncodingForLid(view.getUint16(0x06, true)))
  decodeChunks(bytes, encoding, false, (text) => renderer.write(text))
}

function extractWord97Text(
  word: Uint8Array,
  table: Uint8Array,
  renderer: DocRenderer,
): void {
  if (word.length < 0x1aa) throw invalidDoc('DOC Word 97 FIB is truncated')
  const view = dataView(word)
  const mainChars = view.getUint32(0x4c, true)
  if (mainChars === 0) return
  const pieces = readPieceTable(table, view.getUint32(0x01a2, true), view.getUint32(0x01a6, true))
  if ((pieces.at(-1)?.cpEnd ?? 0) < mainChars) {
    throw invalidDoc('DOC piece table does not cover the main document')
  }

  for (const piece of pieces) {
    renderer.write('')
    const cpEnd = Math.min(piece.cpEnd, mainChars)
    if (cpEnd <= piece.cpStart) continue
    const charCount = cpEnd - piece.cpStart
    const unit = piece.compressed ? 1 : 2
    assertRange(piece.offset, charCount * unit, word.length, 'text piece')
    const bytes = word.subarray(piece.offset, piece.offset + charCount * unit)
    try {
      decodeChunks(
        bytes,
        piece.compressed ? 'windows-1252' : 'utf-16le',
        !piece.compressed,
        (text) => renderer.write(text),
      )
    } catch (error) {
      if (error instanceof OfficeParseError) throw error
      throw invalidDoc('DOC text piece cannot be decoded', error instanceof Error ? error.message : String(error))
    }
  }
}

export function parseDoc(
  bytes: Uint8Array,
  limits: OfficeLimits,
  signal?: AbortSignal,
): ParsedOffice {
  if (signal?.aborted) throw new OfficeParseError('aborted', 'DOC parsing was aborted')
  const container = CFB.read(bytes, { type: 'array' })
  const word = readStream(container, 'WordDocument')
  if (!word || word.length < 12) throw invalidDoc('DOC WordDocument stream is truncated')
  const view = dataView(word)
  if (view.getUint16(0x00, true) !== WORD_IDENT) throw invalidDoc('DOC has an invalid wIdent')
  const flags = view.getUint16(0x0a, true)
  if ((flags & 0x0100) !== 0) throw new OfficeParseError('encrypted', 'DOC is password-protected')

  const legacy = view.getUint16(0x02, true) < WORD_97_FIB
  const warnings = new Set<OfficeWarning>()
  if (legacy) warnings.add('legacy-version')
  const renderer = new DocRenderer(limits.maxTextChars, warnings, signal)
  if (legacy) {
    extractLegacyText(word, renderer)
  } else {
    const tableName = (flags & 0x0200) !== 0 ? '1Table' : '0Table'
    const table = readStream(container, tableName)
    if (!table) throw invalidDoc(`DOC is missing its ${tableName} stream`)
    extractWord97Text(word, table, renderer)
  }

  const document = renderer.finish()
  return {
    format: 'doc',
    kind: 'document',
    meta: {},
    warnings: [...warnings],
    document,
    sourceBytes: bytes.byteLength,
  }
}
