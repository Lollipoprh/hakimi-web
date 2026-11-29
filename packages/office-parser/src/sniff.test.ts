import CFB from 'cfb'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  detectFormat,
  FILE_SIGNATURES,
  MAX_OFFICE_FILE_BYTES,
  OFFICE_SIZE_LIMITS,
  parseOfficeFile,
} from './index'

function ole(streams: Record<string, Uint8Array>): Uint8Array {
  const container = CFB.utils.cfb_new({ root: 'Root Entry' })
  for (const [name, bytes] of Object.entries(streams)) {
    CFB.utils.cfb_add(container, `/${name}`, bytes)
  }
  return new Uint8Array(CFB.write(container, { type: 'array' }) as ArrayBuffer)
}

function wordDocument(encrypted = false): Uint8Array {
  const bytes = new Uint8Array(16)
  new DataView(bytes.buffer).setUint16(0x0a, encrypted ? 0x0100 : 0, true)
  return bytes
}

describe('detectFormat', () => {
  it('uses ZIP entry names instead of extensions', () => {
    expect(detectFormat(zipSync({ 'word/document.xml': strToU8('<w:document/>') }))).toEqual({ kind: 'docx' })
    expect(detectFormat(zipSync({ 'xl/workbook.xml': strToU8('<workbook/>') }))).toEqual({ kind: 'xlsx' })
    expect(detectFormat(zipSync({ 'hello.txt': strToU8('hello') }))).toEqual({
      kind: 'unsupported',
      reason: 'unknown',
    })
  })

  it('recognizes DOC, XLS and encrypted OLE containers', () => {
    expect(detectFormat(ole({ WordDocument: wordDocument() }))).toEqual({ kind: 'doc' })
    expect(detectFormat(ole({ WordDocument: wordDocument(true) }))).toEqual({
      kind: 'encrypted',
      container: 'ole',
    })
    expect(detectFormat(ole({ EncryptedPackage: new Uint8Array([1]) }))).toEqual({
      kind: 'encrypted',
      container: 'ooxml',
    })

    const workbook = new Uint8Array([0x09, 0x08, 0x00, 0x00])
    expect(detectFormat(ole({ Workbook: workbook }))).toEqual({ kind: 'xls' })
    const filePass = new Uint8Array([0x09, 0x08, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00])
    expect(detectFormat(ole({ Workbook: filePass }))).toEqual({ kind: 'encrypted', container: 'ole' })
  })

  it('recognizes unsupported signatures and HTML with leading whitespace', () => {
    expect(detectFormat(strToU8('{\\rtf1 test'))).toEqual({ kind: 'unsupported', reason: 'rtf' })
    expect(detectFormat(strToU8('%PDF-1.7'))).toEqual({ kind: 'unsupported', reason: 'pdf' })
    expect(detectFormat(strToU8('  \n<!DOCTYPE HTML><html>'))).toEqual({ kind: 'unsupported', reason: 'html' })
    expect(detectFormat(new Uint8Array([1, 2, 3]))).toEqual({ kind: 'unsupported', reason: 'unknown' })
    expect(detectFormat(ole({ 'PowerPoint Document': new Uint8Array([1]) }))).toEqual({
      kind: 'unsupported',
      reason: 'ppt',
    })
  })

  it('exports the shared signatures and size limits', () => {
    expect(FILE_SIGNATURES.ZIP).toEqual([0x50, 0x4b, 0x03, 0x04])
    expect(FILE_SIGNATURES.OLE).toHaveLength(8)
    expect(FILE_SIGNATURES.PDF).toEqual([0x25, 0x50, 0x44, 0x46])
    expect(FILE_SIGNATURES.RTF).toEqual([0x7b, 0x5c, 0x72, 0x74, 0x66])
    expect(MAX_OFFICE_FILE_BYTES).toBe(25 * 1024 * 1024)
    expect(OFFICE_SIZE_LIMITS).toEqual({
      docx: 25 * 1024 * 1024,
      doc: 25 * 1024 * 1024,
      xlsx: 10 * 1024 * 1024,
      xls: 10 * 1024 * 1024,
    })
  })

  it('rejects malformed DOC streams instead of misclassifying them', async () => {
    await expect(parseOfficeFile({ name: 'legacy.doc', bytes: ole({ WordDocument: wordDocument() }) }))
      .rejects.toMatchObject({ code: 'invalid_file' })
  })
})
