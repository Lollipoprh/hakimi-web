import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown } from './markdown'
import { OfficeWriteError } from './errors'
import { MAX_MARKDOWN_CHARS } from './limits'

describe('parseMarkdown', () => {
  it('parses headings, paragraphs, lists, tables and fenced code', () => {
    const blocks = parseMarkdown(
      [
        '# Title',
        '',
        'first line',
        'second line',
        '',
        '- bullet',
        '  - nested',
        '1. ordered',
        '',
        '| A | B |',
        '| --- | --- |',
        '| 1 | 2 |',
        '',
        '```',
        'code line',
        '```',
      ].join('\n'),
    )

    expect(blocks[0]).toEqual({ kind: 'heading', level: 1, text: 'Title' })
    expect(blocks[1]).toEqual({ kind: 'paragraph', text: 'first line second line' })
    expect(blocks[2]).toEqual({ kind: 'listItem', ordered: false, level: 0, text: 'bullet' })
    expect(blocks[3]).toEqual({ kind: 'listItem', ordered: false, level: 1, text: 'nested' })
    expect(blocks[4]).toEqual({ kind: 'listItem', ordered: true, level: 0, text: 'ordered' })
    expect(blocks[5]).toEqual({
      kind: 'table',
      headers: ['A', 'B'],
      rows: [['1', '2']],
    })
    expect(blocks[6]).toEqual({ kind: 'code', lines: ['code line'] })
  })

  it('handles escaped pipes and pads short rows', () => {
    const blocks = parseMarkdown(
      ['| A | B | C |', '| --- | --- | --- |', '| a \\| b | c |'].join('\n'),
    )
    expect(blocks[0]).toEqual({
      kind: 'table',
      headers: ['A', 'B', 'C'],
      rows: [['a | b', 'c', '']],
    })
  })

  it('rejects markdown above the character limit', () => {
    expect(() => parseMarkdown('a'.repeat(MAX_MARKDOWN_CHARS + 1))).toThrow(OfficeWriteError)
  })
})

describe('parseInline', () => {
  it('splits bold, italic, code and links', () => {
    expect(parseInline('a **b** *c* `d` [e](https://x)')).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'bold', text: 'b' },
      { kind: 'text', text: ' ' },
      { kind: 'italic', text: 'c' },
      { kind: 'text', text: ' ' },
      { kind: 'code', text: 'd' },
      { kind: 'text', text: ' ' },
      { kind: 'text', text: 'e' },
    ])
  })

  it('keeps plain text as one segment', () => {
    expect(parseInline('plain')).toEqual([{ kind: 'text', text: 'plain' }])
  })
})
