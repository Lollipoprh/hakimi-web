import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { getDocumentBlockStarts, parseOfficeFile } from './index'
import type { ParsedDocument } from './model'

function makeDocx(body: string, styles = '', numbering = ''): Uint8Array {
  const files: Record<string, Uint8Array> = {
    'word/document.xml': strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${body}</w:body></w:document>`,
    ),
  }
  if (styles) files['word/styles.xml'] = strToU8(`<w:styles xmlns:w="urn:w">${styles}</w:styles>`)
  if (numbering) files['word/numbering.xml'] = strToU8(`<w:numbering xmlns:w="urn:w">${numbering}</w:numbering>`)
  return zipSync(files)
}

function paragraph(text: string, properties = ''): string {
  return `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
}

async function parseDocument(bytes: Uint8Array): Promise<ParsedDocument> {
  const parsed = await parseOfficeFile({ name: 'renamed.bin', bytes })
  if (!parsed.document) throw new Error('expected a document')
  return parsed.document
}

const styles = `
  <w:style w:styleId="Mixed"><w:name w:val="HeAdInG 1"/></w:style>
  <w:style w:styleId="Chinese"><w:name w:val="标题 1"/></w:style>
  <w:style w:styleId="TitleZh"><w:name w:val="标题"/></w:style>
  <w:style w:styleId="Custom"><w:name w:val="Custom"/><w:basedOn w:val="Mixed"/></w:style>
`

describe('DOCX parsing', () => {
  it('recognizes named, inherited and outline headings without inventing numbering', async () => {
    const document = await parseDocument(makeDocx([
      paragraph('English', '<w:pStyle w:val="Mixed"/><w:numPr><w:numId w:val="1"/></w:numPr>'),
      paragraph('中文', '<w:pStyle w:val="Chinese"/>'),
      paragraph('文档标题', '<w:pStyle w:val="TitleZh"/>'),
      paragraph('Inherited', '<w:pStyle w:val="Custom"/>'),
      paragraph('Outline', '<w:outlineLvl w:val="1"/>'),
      paragraph('Body text', '<w:outlineLvl w:val="9"/>'),
      paragraph('Level 9', '<w:outlineLvl w:val="8"/>'),
      paragraph('Next', '<w:pStyle w:val="Mixed"/>'),
    ].join(''), styles))

    expect(document.outline.map((entry) => [entry.title, entry.level])).toEqual([
      ['English', 1],
      ['中文', 1],
      ['文档标题', 1],
      ['Inherited', 1],
      ['Outline', 2],
      ['Level 9', 9],
      ['Next', 1],
    ])
    expect(document.markdown).toContain('Body text')
    expect(document.markdown).not.toContain('1. English')
    expect(document.blocks.some((block) => block.level === 10)).toBe(false)

    const starts = getDocumentBlockStarts(document)
    expect(starts).toHaveLength(document.blocks.length)
    for (const entry of document.outline) {
      expect(starts).toContain(entry.charStart)
      const section = document.markdown.slice(entry.charStart, entry.charStart + entry.chars)
      expect(section.startsWith(`${'#'.repeat(entry.level)} ${entry.title}`)).toBe(true)
      if (entry.title === 'Outline') expect(section).toContain('Body text')
      if (entry.title === 'English') expect(section).not.toContain('# 中文')
    }
  })

  it('renders lists and tables, drops revisions/TOC, and preserves inserted text', async () => {
    const numbering = `
      <w:abstractNum w:abstractNumId="7">
        <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
        <w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="3"><w:abstractNumId w:val="7"/></w:num>
    `
    const body = `
      ${paragraph('duplicate toc', '<w:pStyle w:val="TOC1"/>')}
      ${paragraph('parent', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>')}
      ${paragraph('child', '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr>')}
      <w:p><w:r><w:t>before</w:t></w:r><w:ins><w:r><w:t>added</w:t></w:r></w:ins><w:del><w:r><w:delText>deleted</w:delText></w:r></w:del><w:r><w:instrText>SECRET FIELD</w:instrText><w:fldChar w:fldCharType="end"/><w:t>after</w:t></w:r></w:p>
      <w:tbl>
        <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${paragraph('A|B')}</w:tc><w:tc>${paragraph('C')}</w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="continue"/></w:tcPr>${paragraph('ignored')}</w:tc><w:tc>${paragraph('D')}</w:tc></w:tr>
      </w:tbl>
    `
    const parsed = await parseOfficeFile({ name: 'structure.docx', bytes: makeDocx(body, '', numbering) })
    const document = parsed.document
    expect(document).toBeDefined()
    expect(document?.markdown).toContain('- parent\n  1. child')
    expect(document?.markdown).toContain('beforeaddedafter')
    expect(document?.markdown).not.toContain('deleted')
    expect(document?.markdown).not.toContain('SECRET FIELD')
    expect(document?.markdown).not.toContain('duplicate toc')
    expect(parsed.warnings).toContain('toc-entries-dropped')
    const table = document?.blocks.find((block) => block.kind === 'table')
    expect(table?.rows).toEqual([['A|B', '', 'C'], ['', '', 'D']])
    expect(document?.markdown).toContain('| A\\|B |  | C |')
  })

  it('uses only AlternateContent Choice and emits one image placeholder', async () => {
    const body = `
      <w:p><mc:AlternateContent><mc:Choice><w:r><w:t>chosen</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>fallback</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>
      <w:p><mc:AlternateContent><mc:Choice><w:drawing><w:txbxContent><w:p><w:r><w:t>hidden textbox</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:r><w:t>fallback image</w:t></w:r></w:pict></mc:Fallback></mc:AlternateContent></w:p>
    `
    const parsed = await parseOfficeFile({ name: 'choice.docx', bytes: makeDocx(body) })
    expect(parsed.document?.markdown).toBe('chosen\n\n[图片]')
    expect(parsed.document?.markdown).not.toContain('fallback')
    expect(parsed.document?.markdown).not.toContain('hidden textbox')
    expect(parsed.warnings).toEqual(expect.arrayContaining(['images-omitted', 'textboxes-omitted']))
  })

  it('stops only at a body-level sectPr and ignores pretty-print whitespace', async () => {
    const body = `
      ${paragraph('before', '<w:sectPr/>')}
      ${paragraph('after')}
      <w:sectPr/>
      ${paragraph('not rendered')}
    `
    const document = await parseDocument(makeDocx(body))
    expect(document.markdown).toBe('before\n\nafter')
    expect(document.markdown).not.toContain('not rendered')

    const spaced = await parseDocument(makeDocx(`\n  ${paragraph('  kept  ')}\n  <w:sectPr/>\n`))
    expect(spaced.markdown).toBe('  kept  ')
  })

  it('enforces the rendered text limit while building blocks', async () => {
    await expect(parseOfficeFile({
      name: 'large.docx',
      bytes: makeDocx(paragraph('123456')),
    }, { limits: { maxTextChars: 5 } })).rejects.toMatchObject({ code: 'text_too_large' })
  })
})
