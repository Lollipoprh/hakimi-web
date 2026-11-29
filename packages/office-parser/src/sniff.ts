import CFB from 'cfb'
import type { CFB$Blob, CFB$Container, CFB$Entry } from 'cfb'
import { unzipSync } from 'fflate'
import type { FormatDetection } from './model'

export const FILE_SIGNATURES = {
  ZIP: [0x50, 0x4b, 0x03, 0x04],
  OLE: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  PDF: [0x25, 0x50, 0x44, 0x46],
  RTF: [0x7b, 0x5c, 0x72, 0x74, 0x66],
} as const satisfies Record<string, readonly number[]>

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte)
}

function findEntry(container: CFB$Container, name: string): CFB$Entry | null {
  return CFB.find(container, `/${name}`) ?? CFB.find(container, name)
}

function entryBytes(entry: CFB$Entry | null): Uint8Array | null {
  if (!entry) return null
  const content: CFB$Blob = entry.content
  return content instanceof Uint8Array ? content : new Uint8Array(content)
}

function isEncryptedWord(entry: CFB$Entry | null): boolean {
  const bytes = entryBytes(entry)
  if (!bytes || bytes.length < 12) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return (view.getUint16(0x0a, true) & 0x0100) !== 0
}

function hasFilePass(entry: CFB$Entry | null): boolean {
  const bytes = entryBytes(entry)
  if (!bytes) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0
  while (offset + 4 <= bytes.length) {
    const recordType = view.getUint16(offset, true)
    const length = view.getUint16(offset + 2, true)
    if (recordType === 0x002f) return true
    offset += 4 + length
  }
  return false
}

function sniffOle(bytes: Uint8Array): FormatDetection {
  try {
    const container = CFB.read(bytes, { type: 'array' })
    if (findEntry(container, 'EncryptedPackage')) {
      return { kind: 'encrypted', container: 'ooxml' }
    }

    const wordDocument = findEntry(container, 'WordDocument')
    if (wordDocument) {
      return isEncryptedWord(wordDocument)
        ? { kind: 'encrypted', container: 'ole' }
        : { kind: 'doc' }
    }

    const workbook = findEntry(container, 'Workbook') ?? findEntry(container, 'Book')
    if (workbook) {
      return hasFilePass(workbook)
        ? { kind: 'encrypted', container: 'ole' }
        : { kind: 'xls' }
    }

    if (findEntry(container, 'PowerPoint Document')) {
      return { kind: 'unsupported', reason: 'ppt' }
    }
  } catch {
    return { kind: 'unsupported', reason: 'unknown' }
  }
  return { kind: 'unsupported', reason: 'unknown' }
}

function sniffZip(bytes: Uint8Array): FormatDetection {
  let docx = false
  let xlsx = false
  try {
    unzipSync(bytes, {
      filter: (file) => {
        if (file.name === 'word/document.xml') docx = true
        if (file.name === 'xl/workbook.xml') xlsx = true
        return false
      },
    })
  } catch {
    return { kind: 'unsupported', reason: 'unknown' }
  }
  if (docx) return { kind: 'docx' }
  if (xlsx) return { kind: 'xlsx' }
  return { kind: 'unsupported', reason: 'unknown' }
}

function looksLikeHtml(bytes: Uint8Array): boolean {
  const prefix = Array.from(bytes.subarray(0, 256))
    .map((byte) => String.fromCharCode(byte))
    .join('')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase()
  return prefix.startsWith('<html') || prefix.startsWith('<!doctype html')
}

export function detectFormat(bytes: Uint8Array): FormatDetection {
  if (startsWith(bytes, FILE_SIGNATURES.ZIP)) return sniffZip(bytes)
  if (startsWith(bytes, FILE_SIGNATURES.OLE)) return sniffOle(bytes)
  if (startsWith(bytes, FILE_SIGNATURES.RTF)) return { kind: 'unsupported', reason: 'rtf' }
  if (startsWith(bytes, FILE_SIGNATURES.PDF)) return { kind: 'unsupported', reason: 'pdf' }
  if (looksLikeHtml(bytes)) return { kind: 'unsupported', reason: 'html' }
  return { kind: 'unsupported', reason: 'unknown' }
}
