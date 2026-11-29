// xmldom 封装：解析失败直接抛错，不拿半截 DOM 继续写；序列化补回 Word 期望的声明。
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { OfficeWriteError } from './errors'

export function parseXml(text: string, label = 'XML'): Document {
  let failure: string | null = null
  const parser = new DOMParser({
    errorHandler: (level, message) => {
      if (level === 'error' || level === 'fatalError') {
        failure = failure ?? `${level}: ${String(message)}`
      }
    },
  })
  const document = parser.parseFromString(text, 'text/xml')
  if (failure) {
    throw new OfficeWriteError('invalid_file', `Unable to parse ${label}`, failure)
  }
  if (!document || !document.documentElement) {
    throw new OfficeWriteError('invalid_file', `Unable to parse ${label}`, 'empty document')
  }
  return document
}

export function serializeXml(document: Document): string {
  const body = new XMLSerializer().serializeToString(document)
  const withoutDeclaration = body.replace(/^<\?xml[^>]*\?>\s*/, '')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${withoutDeclaration}`
}

const CELL_REFERENCE = /^([A-Za-z]+)([1-9][0-9]*)$/

/** 解析 A1 引用；返回 1 起的行列，非法引用返回 null。 */
export function parseCellReference(reference: string): { row: number; column: number } | null {
  const match = CELL_REFERENCE.exec(reference.trim())
  if (!match) return null
  let column = 0
  for (const char of match[1]!.toUpperCase()) {
    column = column * 26 + (char.charCodeAt(0) - 64)
  }
  return { row: Number(match[2]), column }
}

export function columnLetters(column: number): string {
  let value = column
  let name = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    value = Math.floor((value - 1) / 26)
  }
  return name || 'A'
}

/** 归一化 A1 引用大小写与空白，非法时抛 invalid_args。 */
export function normalizeCellReference(reference: string): string {
  const parsed = parseCellReference(reference)
  if (!parsed) {
    throw new OfficeWriteError('invalid_args', `Invalid cell reference: ${reference}`)
  }
  return `${columnLetters(parsed.column)}${parsed.row}`
}
