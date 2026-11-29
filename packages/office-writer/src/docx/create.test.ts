import { describe, expect, it } from 'vitest'
import { parseOfficeFile } from 'office-parser'
import { createDocx } from './create'

const markdown = [
  '# 季度报告',
  '',
  '本季度收入 **增长 12%**，详见下表。',
  '',
  '## 明细',
  '',
  '- 华东',
  '- 华南',
  '',
  '1. 第一步',
  '2. 第二步',
  '',
  '| 区域 | 金额 |',
  '| --- | --- |',
  '| 华东 | 1200 |',
  '| 华南 | 900 |',
  '',
  '```ts',
  'const total = 2100',
  '```',
].join('\n')

describe('createDocx', () => {
  it('generates a docx that office-parser reads back with the same content', async () => {
    const { bytes, characters } = await createDocx(markdown, { title: '季度报告' })
    expect(bytes.byteLength).toBeGreaterThan(0)
    expect(characters).toBe(markdown.length)

    const parsed = await parseOfficeFile({ name: 'report.docx', bytes })
    expect(parsed.format).toBe('docx')
    expect(parsed.meta.title).toBe('季度报告')
    const document = parsed.document
    expect(document).toBeDefined()
    expect(document!.markdown).toContain('# 季度报告')
    expect(document!.markdown).toContain('## 明细')
    expect(document!.markdown).toContain('增长 12%')
    expect(document!.markdown).toContain('第一步')
    expect(document!.markdown).toContain('华东')
    expect(document!.markdown).toContain('1200')
    expect(document!.markdown).toContain('const total = 2100')
    expect(document!.outline.map((entry) => entry.title)).toEqual(['季度报告', '明细'])
  })

  it('escapes XML-sensitive characters and keeps surrounding spaces', async () => {
    const { bytes } = await createDocx('  A & B < C > "D" \'E\'  ')
    const parsed = await parseOfficeFile({ name: 'escape.docx', bytes })
    const text = parsed.document!.markdown
    expect(text).toContain('A & B < C > "D" \'E\'')
  })

  it('produces a valid empty document', async () => {
    const { bytes } = await createDocx('')
    const parsed = await parseOfficeFile({ name: 'empty.docx', bytes })
    expect(parsed.format).toBe('docx')
    expect(parsed.document!.charCount).toBe(0)
  })
})
