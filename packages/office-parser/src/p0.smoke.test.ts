import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { detectFormat, parseOfficeFile } from './index'

describe('office parser smoke', () => {
  it('parses a real DOCX through the public entry point', async () => {
    const bytes = zipSync({
      'word/document.xml': strToU8(
        '<w:document><w:body><w:p><w:r><w:t xml:space="preserve"> hi </w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
      ),
    })

    expect(detectFormat(bytes)).toEqual({ kind: 'docx' })
    const result = await parseOfficeFile({ name: 'smoke.docx', bytes })
    expect(result.format).toBe('docx')
    expect(result.document?.markdown).toBe(' hi ')
    expect(result.document?.charCount).toBe(4)
  })
})
