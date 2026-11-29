// Markdown 子集 → 块模型。写包保持纯函数，不依赖 UI 层的渲染解析器。
import { MAX_MARKDOWN_CHARS } from './limits'
import { OfficeWriteError } from './errors'

export type InlineKind = 'text' | 'bold' | 'italic' | 'code'

export interface InlineSegment {
  kind: InlineKind
  text: string
}

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'listItem'; ordered: boolean; level: number; text: string }
  | { kind: 'code'; lines: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }

const HEADING = /^(#{1,6})\s+(.*)$/
const BULLET = /^(\s*)[-*+]\s+(.*)$/
const ORDERED = /^(\s*)\d+[.)]\s+(.*)$/
const FENCE = /^\s*```/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/

function isBlank(line: string): boolean {
  return line.trim().length === 0
}

function listLevel(indent: string): number {
  return Math.min(5, Math.floor(indent.replace(/\t/g, '  ').length / 2))
}

/** 按未转义的 | 拆分表格行；`\|` 视为单元格内的竖线。 */
function splitTableRow(line: string): string[] {
  let value = line.trim()
  if (value.startsWith('|')) value = value.slice(1)
  if (value.endsWith('|')) value = value.slice(0, -1)

  const cells: string[] = []
  let current = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char === '\\' && value[index + 1] === '|') {
      current += '|'
      index += 1
      continue
    }
    if (char === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  cells.push(current.trim())
  return cells
}

function isTableStart(lines: string[], index: number): boolean {
  const header = lines[index]?.trim() ?? ''
  const separator = lines[index + 1]?.trim() ?? ''
  return header.startsWith('|') && TABLE_SEPARATOR.test(separator)
}

function normalizeRow(row: string[], columnCount: number): string[] {
  const cells = row.slice(0, columnCount)
  while (cells.length < columnCount) cells.push('')
  return cells
}

/** 把 Markdown 文本解析成文档块；超长直接拒绝，不静默截断。 */
export function parseMarkdown(source: string): Block[] {
  if (source.length > MAX_MARKDOWN_CHARS) {
    throw new OfficeWriteError(
      'too_large',
      'Markdown is too long',
      `${source.length} characters; maximum ${MAX_MARKDOWN_CHARS}`,
    )
  }

  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let paragraph: string[] = []

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return
    blocks.push({ kind: 'paragraph', text: paragraph.join(' ') })
    paragraph = []
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''

    if (FENCE.test(line)) {
      flushParagraph()
      const codeLines: string[] = []
      index += 1
      while (index < lines.length && !FENCE.test(lines[index] ?? '')) {
        codeLines.push(lines[index] ?? '')
        index += 1
      }
      blocks.push({ kind: 'code', lines: codeLines })
      continue
    }

    if (isBlank(line)) {
      flushParagraph()
      continue
    }

    if (isTableStart(lines, index)) {
      flushParagraph()
      const headers = splitTableRow(line)
      index += 2
      const rows: string[][] = []
      while (index < lines.length) {
        const rowLine = lines[index] ?? ''
        if (isBlank(rowLine) || !rowLine.trim().startsWith('|')) break
        rows.push(normalizeRow(splitTableRow(rowLine), headers.length))
        index += 1
      }
      index -= 1
      blocks.push({ kind: 'table', headers, rows })
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      flushParagraph()
      blocks.push({
        kind: 'heading',
        level: heading[1]!.length,
        text: (heading[2] ?? '').trim(),
      })
      continue
    }

    const ordered = ORDERED.exec(line)
    if (ordered) {
      flushParagraph()
      blocks.push({
        kind: 'listItem',
        ordered: true,
        level: listLevel(ordered[1] ?? ''),
        text: (ordered[2] ?? '').trim(),
      })
      continue
    }

    const bullet = BULLET.exec(line)
    if (bullet) {
      flushParagraph()
      blocks.push({
        kind: 'listItem',
        ordered: false,
        level: listLevel(bullet[1] ?? ''),
        text: (bullet[2] ?? '').trim(),
      })
      continue
    }

    paragraph.push(line.trim())
  }
  flushParagraph()
  return blocks
}

const INLINE_TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[([^\]\n]+)\]\([^)\n]*\))/g

/** 解析行内标记；链接只保留文字，超链接后续再做。 */
export function parseInline(text: string): InlineSegment[] {
  const segments: InlineSegment[] = []
  let cursor = 0
  for (const match of text.matchAll(INLINE_TOKEN)) {
    const start = match.index ?? 0
    if (start > cursor) segments.push({ kind: 'text', text: text.slice(cursor, start) })
    const token = match[0]
    if (token.startsWith('`')) {
      segments.push({ kind: 'code', text: token.slice(1, -1) })
    } else if (token.startsWith('**')) {
      segments.push({ kind: 'bold', text: token.slice(2, -2) })
    } else if (token.startsWith('*')) {
      segments.push({ kind: 'italic', text: token.slice(1, -1) })
    } else {
      segments.push({ kind: 'text', text: match[2] ?? token.slice(1, token.indexOf(']')) })
    }
    cursor = start + token.length
  }
  if (cursor < text.length) segments.push({ kind: 'text', text: text.slice(cursor) })
  return segments
}
