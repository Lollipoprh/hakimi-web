import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { OfficeParseError } from './errors'
import { resolveOfficeLimits } from './limits'
import type { OfficeLimits } from './limits'
import { inspectZip, readDocxArchive } from './zip'

function getZipError(bytes: Uint8Array, overrides: Partial<OfficeLimits>): OfficeParseError {
  try {
    inspectZip(bytes, resolveOfficeLimits(overrides))
  } catch (error) {
    if (error instanceof OfficeParseError) return error
    throw error
  }
  throw new Error('expected ZIP inspection to fail')
}

describe('restricted ZIP extraction', () => {
  it('enforces entry count, individual size and total expanded size', () => {
    const many = zipSync({ a: strToU8('a'), b: strToU8('b'), c: strToU8('c') })
    expect(getZipError(many, { maxZipEntries: 2 })).toMatchObject({
      code: 'zip_limit',
      detail: expect.stringContaining('entries'),
    })

    const large = zipSync({ 'large.txt': strToU8('12345678901') })
    expect(getZipError(large, { maxZipEntryBytes: 10 })).toMatchObject({
      code: 'zip_limit',
      detail: expect.stringContaining('entry_bytes'),
    })

    const total = zipSync({ a: strToU8('12345678'), b: strToU8('abcdefgh') })
    expect(getZipError(total, { maxZipTotalBytes: 15 })).toMatchObject({
      code: 'zip_limit',
      detail: expect.stringContaining('total_bytes'),
    })
  })

  it('rejects compression bombs and oversized document.xml', () => {
    const bomb = zipSync({ 'bomb.txt': strToU8('a'.repeat(4096)) }, { level: 9 })
    expect(getZipError(bomb, { maxZipCompressionRatio: 2 })).toMatchObject({
      code: 'zip_limit',
      detail: expect.stringContaining('compression_ratio'),
    })

    const document = zipSync({
      'word/document.xml': strToU8('<w:document><w:body>0123456789</w:body></w:document>'),
    })
    expect(getZipError(document, { maxDocumentXmlBytes: 16 })).toMatchObject({
      code: 'zip_limit',
      detail: expect.stringContaining('document_xml_bytes'),
    })
  })

  it('decompresses only DOCX whitelist entries', () => {
    const bytes = zipSync({
      'word/document.xml': strToU8('<w:document><w:body/></w:document>'),
      'word/styles.xml': strToU8('<w:styles/>'),
      'word/media/image.png': new Uint8Array([1, 2, 3]),
      'word/embeddings/object.bin': new Uint8Array([4, 5, 6]),
    })
    const archive = readDocxArchive(bytes, resolveOfficeLimits())
    expect(Object.keys(archive.files).sort()).toEqual(['word/document.xml', 'word/styles.xml'])
    expect(archive.entryNames).toContain('word/media/image.png')
  })
})
