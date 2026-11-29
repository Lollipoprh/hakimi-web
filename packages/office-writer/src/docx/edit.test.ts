import { strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { parseOfficeFile } from 'office-parser'
import { createDocx } from './create'
import { editDocx } from './edit'
import { OfficeWriteError } from '../errors'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

function makeDocx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    ),
    'word/document.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    ),
  })
}

function decodeDocument(bytes: Uint8Array): string {
  return new TextDecoder().decode(unzipSync(bytes)['word/document.xml'])
}

describe('editDocx', () => {
  it('replaces text, appends, inserts, deletes and writes table cells', async () => {
    const { bytes } = await createDocx(
      [
        '# 合同',
        '',
        '甲方与乙方签订，甲方付款。',
        '',
        '| 名称 | 金额 |',
        '| --- | --- |',
        '| 甲方 | 100 |',
      ].join('\n'),
    )

    const result = editDocx(bytes, [
      { op: 'replace_text', find: '甲方', replace: '委托方', all: true },
      { op: 'append_paragraph', text: '本合同自双方签字之日起生效。' },
      { op: 'insert_paragraph_after', anchor: '委托方与乙方', text: '插入段落' },
      { op: 'set_table_cell', table: 1, row: 2, column: 2, text: '200' },
      { op: 'delete_paragraph', anchor: '插入段落' },
    ])

    expect(result.applied).toBe(5)
    expect(result.replacements).toBe(3)

    const parsed = await parseOfficeFile({ name: 'contract.docx', bytes: result.bytes })
    const markdown = parsed.document!.markdown
    expect(markdown).toContain('委托方与乙方签订，委托方付款。')
    expect(markdown).not.toContain('甲方')
    expect(markdown).toContain('本合同自双方签字之日起生效。')
    expect(markdown).not.toContain('插入段落')
    expect(markdown).toContain('200')
    expect(markdown.indexOf('本合同自双方签字之日起生效。')).toBeGreaterThan(
      markdown.indexOf('| 名称 |'),
    )
  })

  it('rejects cross-run matches in single_run mode and succeeds in paragraph mode', () => {
    const bytes = makeDocx(
      '<w:p><w:r><w:t>甲</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>方</w:t></w:r></w:p><w:p><w:r><w:t>其他</w:t></w:r></w:p>',
    )

    expect(() => editDocx(bytes, [{ op: 'replace_text', find: '甲方', replace: '委托方' }])).toThrow(
      OfficeWriteError,
    )

    const result = editDocx(bytes, [
      { op: 'replace_text', find: '甲方', replace: '委托方', mode: 'paragraph' },
    ])
    expect(result.replacements).toBe(1)
    expect(result.warnings).toContain('formatting-collapsed')
    expect(decodeDocument(result.bytes)).toContain('委托方')
    expect(decodeDocument(result.bytes)).not.toContain('甲方')
  })

  it('keeps unrelated zip entries byte-for-byte', async () => {
    const { bytes } = await createDocx('hello')
    const files = unzipSync(bytes)
    const media = new Uint8Array([1, 2, 3, 4, 5])
    files['word/media/image1.png'] = media
    const withMedia = zipSync(files)

    const result = editDocx(withMedia, [{ op: 'append_paragraph', text: 'world' }])
    expect(unzipSync(result.bytes)['word/media/image1.png']).toEqual(media)
  })

  it('refuses to delete paragraphs with bookmarks', () => {
    const bytes = makeDocx(
      '<w:p><w:bookmarkStart w:id="0" w:name="x"/><w:r><w:t>保留</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>',
    )
    expect(() => editDocx(bytes, [{ op: 'delete_paragraph', anchor: '保留' }])).toThrow(
      /bookmarks, comments, fields or images/,
    )
  })

  it('rejects empty and oversized operations', () => {
    expect(() => editDocx(makeDocx('<w:p/>'), [])).toThrow(OfficeWriteError)
    expect(() =>
      editDocx(makeDocx('<w:p/>'), Array.from({ length: 51 }, () => ({
        op: 'append_paragraph' as const,
        text: 'x',
      }))),
    ).toThrow(OfficeWriteError)
  })
})
