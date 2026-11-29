// docx 外科手术：只替换 word/document.xml，其余 zip 条目按原始字节写回。
import { OfficeWriteError } from '../errors'
import { MAX_EDIT_OPERATIONS, MAX_REPLACE_CHARS } from '../limits'
import { parseXml, serializeXml } from '../xml'
import { unzipOffice, zipOffice, type UnzippedOffice } from '../zip'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const XML_NS = 'http://www.w3.org/XML/1998/namespace'

export type DocxOperation =
  | {
      op: 'replace_text'
      find: string
      replace: string
      all?: boolean
      mode?: 'single_run' | 'paragraph'
    }
  | { op: 'append_paragraph'; text: string }
  | { op: 'insert_paragraph_after'; anchor: string; text: string }
  | { op: 'delete_paragraph'; anchor: string; all?: boolean }
  | { op: 'set_table_cell'; table: number; row: number; column: number; text: string }

export type DocxEditWarning =
  | 'formatting-collapsed'
  | 'signature-invalidated'
  | 'macros-preserved'
  | 'comments-may-shift'

export interface EditDocxResult {
  bytes: Uint8Array
  applied: number
  replacements: number
  warnings: DocxEditWarning[]
}

function elements(parent: Document | Element, tag: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS(W, tag))
}

function directChildren(parent: Element, tag: string): Element[] {
  const result: Element[] = []
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === 1 && (node as Element).localName === tag) {
      result.push(node as Element)
    }
  }
  return result
}

function paragraphText(paragraph: Element): string {
  return elements(paragraph, 't')
    .map((node) => node.textContent ?? '')
    .join('')
}

function setNodeText(node: Element, text: string): void {
  while (node.firstChild) node.removeChild(node.firstChild)
  node.appendChild(node.ownerDocument!.createTextNode(text))
  node.setAttributeNS(XML_NS, 'xml:space', 'preserve')
}

function containsAny(parent: Element, tags: string[]): boolean {
  return tags.some((tag) => elements(parent, tag).length > 0)
}

const OBJECT_TAGS = [
  'drawing',
  'pict',
  'object',
  'fldChar',
  'instrText',
  'footnoteReference',
  'endnoteReference',
  'commentReference',
]

const ANCHOR_TAGS = ['bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd', ...OBJECT_TAGS]

function assertEditableParagraph(paragraph: Element): void {
  if (containsAny(paragraph, ANCHOR_TAGS)) {
    throw new OfficeWriteError(
      'invalid_args',
      'Paragraph contains bookmarks, comments, fields or images and cannot be edited safely',
      'unsupported_paragraph',
    )
  }
}

function createParagraph(document: Document, text: string): Element {
  const paragraph = document.createElementNS(W, 'w:p')
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  lines.forEach((line, index) => {
    if (index > 0) {
      const breakRun = document.createElementNS(W, 'w:r')
      breakRun.appendChild(document.createElementNS(W, 'w:br'))
      paragraph.appendChild(breakRun)
    }
    if (line.length === 0) return
    const run = document.createElementNS(W, 'w:r')
    const node = document.createElementNS(W, 'w:t')
    node.setAttributeNS(XML_NS, 'xml:space', 'preserve')
    node.appendChild(document.createTextNode(line))
    run.appendChild(node)
    paragraph.appendChild(run)
  })
  return paragraph
}

function getBody(document: Document): Element {
  const body = document.getElementsByTagNameNS(W, 'body')[0]
  if (!body) throw new OfficeWriteError('invalid_file', 'DOCX has no body element')
  return body
}

function appendParagraph(document: Document, body: Element, paragraph: Element): void {
  const sectPr = directChildren(body, 'sectPr')[0]
  if (sectPr) body.insertBefore(paragraph, sectPr)
  else body.appendChild(paragraph)
}

function replaceInSingleRun(
  paragraphs: Element[],
  find: string,
  replace: string,
  all: boolean,
): number {
  let replacements = 0
  for (const paragraph of paragraphs) {
    for (const node of elements(paragraph, 't')) {
      const text = node.textContent ?? ''
      const index = text.indexOf(find)
      if (index < 0) continue
      if (all) {
        const occurrences = text.split(find).length - 1
        setNodeText(node, text.split(find).join(replace))
        replacements += occurrences
        continue
      }
      setNodeText(node, `${text.slice(0, index)}${replace}${text.slice(index + find.length)}`)
      return 1
    }
  }
  return replacements
}

function replaceAcrossParagraph(
  document: Document,
  paragraphs: Element[],
  find: string,
  replace: string,
  all: boolean,
): { replacements: number; collapsed: boolean } {
  let replacements = 0
  let collapsed = false
  for (const paragraph of paragraphs) {
    const text = paragraphText(paragraph)
    if (!text.includes(find)) continue
    assertEditableParagraph(paragraph)
    const target = all ? text.split(find).join(replace) : text.replace(find, replace)
    const runs = elements(paragraph, 'r')
    const first = runs[0]
    if (!first) continue

    for (const node of elements(paragraph, 't')) node.parentNode?.removeChild(node)
    const node = document.createElementNS(W, 'w:t')
    node.setAttributeNS(XML_NS, 'xml:space', 'preserve')
    node.appendChild(document.createTextNode(target))
    first.appendChild(node)

    replacements += all ? text.split(find).length - 1 : 1
    if (runs.length > 1 || elements(paragraph, 'hyperlink').length > 0) collapsed = true
    if (!all) break
  }
  return { replacements, collapsed }
}

function operationTextLengths(operation: DocxOperation): void {
  const texts: string[] = []
  if (operation.op === 'replace_text') texts.push(operation.find, operation.replace)
  if (operation.op === 'append_paragraph') texts.push(operation.text)
  if (operation.op === 'insert_paragraph_after') texts.push(operation.anchor, operation.text)
  if (operation.op === 'delete_paragraph') texts.push(operation.anchor)
  if (operation.op === 'set_table_cell') texts.push(operation.text)
  for (const text of texts) {
    if (text.length > MAX_REPLACE_CHARS) {
      throw new OfficeWriteError(
        'too_large',
        'Operation text is too long',
        `${text.length} characters; maximum ${MAX_REPLACE_CHARS}`,
      )
    }
  }
}

function applyOperation(
  document: Document,
  body: Element,
  operation: DocxOperation,
  warnings: Set<DocxEditWarning>,
): { applied: number; replacements: number } {
  switch (operation.op) {
    case 'replace_text': {
      if (!operation.find) {
        throw new OfficeWriteError('invalid_args', 'replace_text requires a non-empty find')
      }
      const paragraphs = elements(body, 'p')
      const mode = operation.mode ?? 'single_run'
      if (mode === 'paragraph') {
        const result = replaceAcrossParagraph(
          document,
          paragraphs,
          operation.find,
          operation.replace,
          operation.all === true,
        )
        if (result.collapsed) warnings.add('formatting-collapsed')
        if (result.replacements === 0) {
          throw new OfficeWriteError('invalid_args', `Text not found: ${operation.find}`)
        }
        return { applied: result.replacements > 0 ? 1 : 0, replacements: result.replacements }
      }
      const replacements = replaceInSingleRun(
        paragraphs,
        operation.find,
        operation.replace,
        operation.all === true,
      )
      if (replacements === 0) {
        const spansRuns = paragraphs.some((paragraph) =>
          paragraphText(paragraph).includes(operation.find),
        )
        throw new OfficeWriteError(
          'invalid_args',
          spansRuns
            ? 'Text spans multiple runs; use mode "paragraph" (formatting may be collapsed)'
            : `Text not found: ${operation.find}`,
        )
      }
      return { applied: 1, replacements }
    }
    case 'append_paragraph': {
      appendParagraph(document, body, createParagraph(document, operation.text))
      return { applied: 1, replacements: 0 }
    }
    case 'insert_paragraph_after': {
      const anchor = operation.anchor
      const target = directChildren(body, 'p').find((paragraph) =>
        paragraphText(paragraph).includes(anchor),
      )
      if (!target) {
        throw new OfficeWriteError('invalid_args', `Anchor not found: ${anchor}`)
      }
      const paragraph = createParagraph(document, operation.text)
      target.parentNode?.insertBefore(paragraph, target.nextSibling)
      return { applied: 1, replacements: 0 }
    }
    case 'delete_paragraph': {
      const matches = directChildren(body, 'p').filter((paragraph) =>
        paragraphText(paragraph).includes(operation.anchor),
      )
      if (matches.length === 0) {
        throw new OfficeWriteError('invalid_args', `Anchor not found: ${operation.anchor}`)
      }
      const targets = operation.all === true ? matches : matches.slice(0, 1)
      for (const paragraph of targets) {
        assertEditableParagraph(paragraph)
        paragraph.parentNode?.removeChild(paragraph)
      }
      return { applied: 1, replacements: 0 }
    }
    case 'set_table_cell': {
      const tables = elements(body, 'tbl')
      const table = tables[operation.table - 1]
      if (!table) {
        throw new OfficeWriteError(
          'invalid_args',
          `Table ${operation.table} does not exist; document has ${tables.length} table(s)`,
        )
      }
      const rows = directChildren(table, 'tr')
      const row = rows[operation.row - 1]
      if (!row) {
        throw new OfficeWriteError(
          'invalid_args',
          `Row ${operation.row} does not exist; table has ${rows.length} row(s)`,
        )
      }
      const cells = directChildren(row, 'tc')
      const cell = cells[operation.column - 1]
      if (!cell) {
        throw new OfficeWriteError(
          'invalid_args',
          `Column ${operation.column} does not exist; row has ${cells.length} cell(s)`,
        )
      }
      for (const node of Array.from(cell.childNodes)) {
        if (node.nodeType !== 1 || (node as Element).localName !== 'tcPr') {
          cell.removeChild(node)
        }
      }
      cell.appendChild(createParagraph(document, operation.text))
      return { applied: 1, replacements: 0 }
    }
    default:
      throw new OfficeWriteError('invalid_args', 'Unknown operation')
  }
}

function collectWarnings(
  archive: UnzippedOffice,
  documentXml: string,
  changed: boolean,
  warnings: Set<DocxEditWarning>,
): void {
  if (Object.keys(archive.files).some((name) => name.startsWith('_xmlsignatures/'))) {
    warnings.add('signature-invalidated')
  }
  if (archive.files['word/vbaProject.bin']) warnings.add('macros-preserved')
  if (
    changed &&
    (documentXml.includes('commentRangeStart') || documentXml.includes('commentRangeEnd'))
  ) {
    warnings.add('comments-may-shift')
  }
}

/** 对 docx 执行一组文本/段落/表格操作，返回新字节。 */
export function editDocx(bytes: Uint8Array, operations: DocxOperation[]): EditDocxResult {
  if (operations.length === 0) {
    throw new OfficeWriteError('invalid_args', 'At least one operation is required')
  }
  if (operations.length > MAX_EDIT_OPERATIONS) {
    throw new OfficeWriteError(
      'too_large',
      'Too many operations',
      `${operations.length}; maximum ${MAX_EDIT_OPERATIONS}`,
    )
  }
  operations.forEach(operationTextLengths)

  const archive = unzipOffice(bytes)
  const documentBytes = archive.files['word/document.xml']
  if (!documentBytes) {
    throw new OfficeWriteError('invalid_file', 'DOCX has no word/document.xml')
  }
  const documentXml = new TextDecoder('utf-8').decode(documentBytes)
  const document = parseXml(documentXml, 'word/document.xml')
  const body = getBody(document)

  const warnings = new Set<DocxEditWarning>()
  let applied = 0
  let replacements = 0
  for (const operation of operations) {
    const result = applyOperation(document, body, operation, warnings)
    applied += result.applied
    replacements += result.replacements
  }

  collectWarnings(archive, documentXml, applied > 0 || replacements > 0, warnings)
  archive.files['word/document.xml'] = new TextEncoder().encode(serializeXml(document))
  return {
    bytes: zipOffice(archive.files, archive.order),
    applied,
    replacements,
    warnings: [...warnings],
  }
}
