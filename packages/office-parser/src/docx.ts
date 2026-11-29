import { XMLParser } from 'fast-xml-parser'
import { registerDocumentBlockStarts } from './document'
import { OfficeParseError, asOfficeParseError } from './errors'
import type { OfficeLimits } from './limits'
import type {
  DocBlock,
  OfficeMeta,
  OfficeWarning,
  OutlineEntry,
  ParsedDocument,
  ParsedOffice,
} from './model'
import { readDocxArchive } from './zip'
import type { DocxZipEntry } from './zip'

type XmlNode = Record<string, unknown>

interface StyleDefinition {
  name: string
  basedOn?: string
}

interface NumberingDefinition {
  numToAbstract: Map<string, string>
  formats: Map<string, Map<number, string>>
}

interface ParseContext {
  styles: Map<string, StyleDefinition>
  numbering: NumberingDefinition
  warnings: Set<OfficeWarning>
  maxTextChars: number
  signal?: AbortSignal
}

const textDecoder = new TextDecoder('utf-8', { fatal: true })

const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: false,
  parseTagValue: false,
  removeNSPrefix: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
})

function isXmlNode(value: unknown): value is XmlNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function childNodes(node: XmlNode, name: string): XmlNode[] {
  const value = node[name]
  return Array.isArray(value) ? value.filter(isXmlNode) : []
}

function elementChildren(node: XmlNode): XmlNode[] {
  const result: XmlNode[] = []
  for (const [key, value] of Object.entries(node)) {
    if (key === ':@' || key === '#text' || !Array.isArray(value)) continue
    result.push(...value.filter(isXmlNode))
  }
  return result
}

function nodeName(node: XmlNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ':@' && key !== '#text') return key
  }
  return null
}

function firstChild(node: XmlNode, name: string): XmlNode | null {
  const ownName = nodeName(node)
  if (!ownName) return null
  return childNodes(node, ownName).find((child) => nodeName(child) === name) ?? null
}

function attribute(node: XmlNode | null, name: string): string | undefined {
  if (!node) return undefined
  const attributes = node[':@']
  if (!isXmlNode(attributes)) return undefined
  const value = attributes[`@_${name}`]
  return typeof value === 'string' ? value : undefined
}

function findFirst(nodes: XmlNode[], name: string): XmlNode | null {
  for (const node of nodes) {
    if (nodeName(node) === name) return node
    for (const child of elementChildren(node)) {
      if (nodeName(child) === name) return child
      const nested = findFirst(childNodes(child, nodeName(child) ?? ''), name)
      if (nested) return nested
    }
  }
  return null
}

function containsElement(nodes: XmlNode[], name: string): boolean {
  return findFirst(nodes, name) !== null
}

function directText(node: XmlNode | null): string {
  if (!node) return ''
  const name = nodeName(node)
  if (!name) return ''
  return childNodes(node, name)
    .map((child) => (typeof child['#text'] === 'string' ? child['#text'] : ''))
    .join('')
}

function parseXml(bytes: Uint8Array, entry: string): XmlNode[] {
  let xml: string
  try {
    xml = textDecoder.decode(bytes)
  } catch {
    throw new OfficeParseError('invalid_file', 'DOCX XML is not valid UTF-8', entry)
  }
  if (/<!doctype/i.test(xml)) {
    throw new OfficeParseError('invalid_file', 'DOCX XML must not contain a DOCTYPE', entry)
  }
  try {
    const parsed: unknown = xmlParser.parse(xml)
    if (!Array.isArray(parsed)) throw new Error('expected an ordered XML node list')
    return parsed.filter(isXmlNode)
  } catch (error) {
    throw asOfficeParseError(error, `Unable to parse ${entry}`)
  }
}

function styleLevelFromName(name: string): number | null {
  const normalized = name.trim()
  const heading = /^(?:heading|标题)\s*([1-9])$/i.exec(normalized)
  if (heading) return Number(heading[1])
  if (/^(?:title|标题)$/i.test(normalized)) return 1
  if (/^(?:subtitle|副标题)$/i.test(normalized)) return 2
  return null
}

function isTocStyle(styleId: string | undefined, styles: Map<string, StyleDefinition>): boolean {
  if (!styleId) return false
  const name = styles.get(styleId)?.name
  return /^(?:toc|目录)\s*[1-9]$/i.test(styleId.trim()) ||
    (name !== undefined && /^(?:toc|目录)\s*[1-9]$/i.test(name.trim()))
}

function parseStyles(tree: XmlNode[]): Map<string, StyleDefinition> {
  const result = new Map<string, StyleDefinition>()
  const root = findFirst(tree, 'styles')
  if (!root) return result
  for (const style of elementChildren(root).filter((node) => nodeName(node) === 'style')) {
    const styleId = attribute(style, 'styleId')
    if (!styleId) continue
    const name = attribute(firstChild(style, 'name'), 'val') ?? ''
    const basedOn = attribute(firstChild(style, 'basedOn'), 'val')
    result.set(styleId, basedOn === undefined ? { name } : { name, basedOn })
  }
  return result
}

function resolveStyleLevel(
  styleId: string | undefined,
  styles: Map<string, StyleDefinition>,
  seen = new Set<string>(),
): number | null {
  if (!styleId || seen.has(styleId)) return null
  seen.add(styleId)
  const definition = styles.get(styleId)
  if (!definition) return styleLevelFromName(styleId)
  const direct = styleLevelFromName(definition.name)
  if (direct !== null) return direct
  return resolveStyleLevel(definition.basedOn, styles, seen)
}

function safeInteger(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function paragraphLevel(pPr: XmlNode | null, context: ParseContext): number | null {
  const styleId = attribute(firstChild(pPr ?? {}, 'pStyle'), 'val')
  const styled = resolveStyleLevel(styleId, context.styles)
  if (styled !== null) return styled
  const outline = safeInteger(attribute(firstChild(pPr ?? {}, 'outlineLvl'), 'val'))
  return outline !== null && outline >= 0 && outline <= 8 ? outline + 1 : null
}

function parseNumbering(tree: XmlNode[]): NumberingDefinition {
  const result: NumberingDefinition = { numToAbstract: new Map(), formats: new Map() }
  const root = findFirst(tree, 'numbering')
  if (!root) return result

  for (const abstractNum of elementChildren(root).filter((node) => nodeName(node) === 'abstractNum')) {
    const id = attribute(abstractNum, 'abstractNumId')
    if (!id) continue
    const levels = new Map<number, string>()
    for (const level of elementChildren(abstractNum).filter((node) => nodeName(node) === 'lvl')) {
      const ilvl = safeInteger(attribute(level, 'ilvl'))
      if (ilvl === null) continue
      levels.set(ilvl, attribute(firstChild(level, 'numFmt'), 'val') ?? 'decimal')
    }
    result.formats.set(id, levels)
  }
  for (const num of elementChildren(root).filter((node) => nodeName(node) === 'num')) {
    const numId = attribute(num, 'numId')
    const abstractId = attribute(firstChild(num, 'abstractNumId'), 'val')
    if (numId && abstractId) result.numToAbstract.set(numId, abstractId)
  }
  return result
}

function listProperties(
  pPr: XmlNode | null,
  context: ParseContext,
): { level: number; ordered: boolean } | null {
  const numPr = firstChild(pPr ?? {}, 'numPr')
  if (!numPr) return null
  const rawLevel = safeInteger(attribute(firstChild(numPr, 'ilvl'), 'val')) ?? 0
  const level = Math.min(8, rawLevel)
  const numId = attribute(firstChild(numPr, 'numId'), 'val')
  const abstractId = numId === undefined ? undefined : context.numbering.numToAbstract.get(numId)
  const format = abstractId === undefined
    ? undefined
    : context.numbering.formats.get(abstractId)?.get(level)
  return { level, ordered: format !== 'bullet' }
}

function appendInlineText(text: string, addition: string, maximum: number): string {
  const actual = text.length + addition.length
  if (actual > maximum) {
    throw new OfficeParseError(
      'text_too_large',
      'DOCX rendered text exceeds the character limit',
      `Rendered ${actual} characters; maximum ${maximum}`,
    )
  }
  return text + addition
}

function extractInline(nodes: XmlNode[], context: ParseContext): string {
  let text = ''
  for (const node of nodes) {
    const name = nodeName(node)
    if (!name) continue
    const children = childNodes(node, name)
    switch (name) {
      case 't':
        for (const child of children) {
          if (typeof child['#text'] === 'string') {
            text = appendInlineText(text, child['#text'], context.maxTextChars)
          }
        }
        break
      case 'tab':
        text = appendInlineText(text, '\t', context.maxTextChars)
        break
      case 'br':
      case 'cr':
        text = appendInlineText(text, '\n', context.maxTextChars)
        break
      case 'drawing':
      case 'pict':
        if (containsElement(children, 'txbxContent')) context.warnings.add('textboxes-omitted')
        context.warnings.add('images-omitted')
        text = appendInlineText(text, '[图片]', context.maxTextChars)
        break
      case 'txbxContent':
        context.warnings.add('textboxes-omitted')
        break
      case 'del':
      case 'instrText':
      case 'fldChar':
      case 'Fallback':
        break
      case 'AlternateContent': {
        const choice = children.find((child) => nodeName(child) === 'Choice')
        if (choice) {
          text = appendInlineText(
            text,
            extractInline(childNodes(choice, 'Choice'), context),
            context.maxTextChars,
          )
        }
        break
      }
      default:
        text = appendInlineText(text, extractInline(children, context), context.maxTextChars)
    }
  }
  return text
}

function collectCellText(nodes: XmlNode[], context: ParseContext): string[] {
  const parts: string[] = []
  for (const node of nodes) {
    const name = nodeName(node)
    if (!name) continue
    const children = childNodes(node, name)
    if (name === 'p') {
      parts.push(extractInline(children, context))
    } else if (name === 'AlternateContent') {
      const choice = children.find((child) => nodeName(child) === 'Choice')
      if (choice) parts.push(...collectCellText(childNodes(choice, 'Choice'), context))
    } else if (name === 'tbl') {
      const text = extractInline(children, context)
      if (text) parts.push(text)
    } else if (name === 'txbxContent') {
      context.warnings.add('textboxes-omitted')
    } else if (name !== 'del' && name !== 'Fallback') {
      parts.push(...collectCellText(children, context))
    }
  }
  return parts
}

function collectNested(nodes: XmlNode[], name: string): XmlNode[] {
  const result: XmlNode[] = []
  for (const node of nodes) {
    const currentName = nodeName(node)
    if (!currentName) continue
    const children = childNodes(node, currentName)
    if (currentName === name) {
      result.push(node)
    } else if (currentName === 'AlternateContent') {
      const choice = children.find((child) => nodeName(child) === 'Choice')
      if (choice) result.push(...collectNested(childNodes(choice, 'Choice'), name))
    } else if (currentName !== 'Fallback' && currentName !== 'del') {
      result.push(...collectNested(children, name))
    }
  }
  return result
}

function parseTable(table: XmlNode, context: ParseContext): DocBlock | null {
  const rows: string[][] = []
  for (const row of collectNested(childNodes(table, 'tbl'), 'tr')) {
    const cells: string[] = []
    for (const cell of collectNested(childNodes(row, 'tr'), 'tc')) {
      const tcPr = firstChild(cell, 'tcPr')
      const rawSpan = safeInteger(attribute(firstChild(tcPr ?? {}, 'gridSpan'), 'val')) ?? 1
      const span = Math.max(1, Math.min(256, rawSpan))
      const merge = firstChild(tcPr ?? {}, 'vMerge')
      const continuation = merge !== null && attribute(merge, 'val') !== 'restart'
      const text = continuation
        ? ''
        : collectCellText(childNodes(cell, 'tc'), context).join('\n')
      cells.push(text)
      for (let index = 1; index < span; index += 1) cells.push('')
    }
    rows.push(cells)
  }
  return rows.length > 0 ? { kind: 'table', rows } : null
}

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ')
}

function renderTable(rows: string[][]): string {
  const width = Math.max(...rows.map((row) => row.length), 0)
  if (width === 0) return ''
  const normalized = rows.map((row) => {
    const copy = row.map(escapeTableCell)
    while (copy.length < width) copy.push('')
    return `| ${copy.join(' | ')} |`
  })
  normalized.splice(1, 0, `| ${Array.from({ length: width }, () => '---').join(' | ')} |`)
  return normalized.join('\n')
}

function renderBlock(block: DocBlock): string {
  switch (block.kind) {
    case 'heading':
      return `${'#'.repeat(block.level ?? 1)} ${block.text ?? ''}`
    case 'paragraph':
      return block.text ?? ''
    case 'listItem':
      return `${' '.repeat((block.level ?? 0) * 2)}${block.ordered ? '1.' : '-'} ${block.text ?? ''}`
    case 'table':
      return renderTable(block.rows ?? [])
  }
}

class DocumentRenderer {
  readonly blocks: DocBlock[] = []
  readonly starts: number[] = []
  private readonly rendered: string[] = []
  private length = 0

  constructor(private readonly maxChars: number) {}

  add(block: DocBlock): void {
    const markdown = renderBlock(block)
    if (!markdown) return
    const previous = this.blocks.at(-1)
    const separator = previous?.kind === 'listItem' && block.kind === 'listItem' ? '\n' : '\n\n'
    const actualSeparator = this.blocks.length === 0 ? '' : separator
    const start = this.length + actualSeparator.length
    const nextLength = start + markdown.length
    if (nextLength > this.maxChars) {
      throw new OfficeParseError(
        'text_too_large',
        'DOCX rendered text exceeds the character limit',
        `Rendered ${nextLength} characters; maximum ${this.maxChars}`,
      )
    }
    if (actualSeparator) this.rendered.push(actualSeparator)
    this.starts.push(start)
    this.blocks.push(block)
    this.rendered.push(markdown)
    this.length = nextLength
  }

  finish(): ParsedDocument {
    const markdown = this.rendered.join('')
    const outline: OutlineEntry[] = []
    const openSections: number[] = []

    this.blocks.forEach((block, blockIndex) => {
      if (block.kind !== 'heading') return
      const level = block.level ?? 1
      while (openSections.length > 0) {
        const openIndex = openSections.at(-1)
        if (openIndex === undefined || outline[openIndex].level < level) break
        outline[openIndex].chars = this.starts[blockIndex] - outline[openIndex].charStart
        openSections.pop()
      }
      outline.push({
        index: outline.length + 1,
        level,
        title: block.text ?? '',
        charStart: this.starts[blockIndex],
        chars: 0,
      })
      openSections.push(outline.length - 1)
    })
    for (const openIndex of openSections) {
      outline[openIndex].chars = markdown.length - outline[openIndex].charStart
    }

    const document: ParsedDocument = {
      blocks: this.blocks,
      markdown,
      outline,
      charCount: markdown.length,
    }
    registerDocumentBlockStarts(document, this.starts)
    return document
  }
}

function makeParagraph(paragraph: XmlNode, context: ParseContext): DocBlock | null {
  const children = childNodes(paragraph, 'p')
  const pPr = firstChild(paragraph, 'pPr')
  const styleId = attribute(firstChild(pPr ?? {}, 'pStyle'), 'val')
  if (isTocStyle(styleId, context.styles)) {
    context.warnings.add('toc-entries-dropped')
    return null
  }
  const text = extractInline(children, context)
  if (!text) return null
  const headingLevel = paragraphLevel(pPr, context)
  if (headingLevel !== null) return { kind: 'heading', level: headingLevel, text }
  const list = listProperties(pPr, context)
  if (list) return { kind: 'listItem', level: list.level, ordered: list.ordered, text }
  return { kind: 'paragraph', text }
}

function walkBlocks(
  nodes: XmlNode[],
  context: ParseContext,
  renderer: DocumentRenderer,
  stopAtSectPr = false,
): boolean {
  for (const node of nodes) {
    if (context.signal?.aborted) throw new OfficeParseError('aborted', 'DOCX parsing was aborted')
    const name = nodeName(node)
    if (!name) continue
    const children = childNodes(node, name)
    if (name === 'sectPr') {
      if (stopAtSectPr) return true
      continue
    }
    if (name === 'p') {
      const paragraph = makeParagraph(node, context)
      if (paragraph) renderer.add(paragraph)
    } else if (name === 'tbl') {
      const table = parseTable(node, context)
      if (table) renderer.add(table)
    } else if (name === 'sdt') {
      for (const content of children.filter((child) => nodeName(child) === 'sdtContent')) {
        walkBlocks(childNodes(content, 'sdtContent'), context, renderer)
      }
    } else if (name === 'AlternateContent') {
      const choice = children.find((child) => nodeName(child) === 'Choice')
      if (choice && walkBlocks(childNodes(choice, 'Choice'), context, renderer)) return true
    } else if (name === 'drawing' || name === 'pict') {
      const text = extractInline([node], context)
      if (text) renderer.add({ kind: 'paragraph', text })
    } else if (name === 'txbxContent') {
      context.warnings.add('textboxes-omitted')
    } else if (!['Fallback', 'del', 'instrText', 'fldChar'].includes(name)) {
      if (walkBlocks(children, context, renderer)) return true
    }
  }
  return false
}

function readMetadata(files: Partial<Record<DocxZipEntry, Uint8Array>>): OfficeMeta {
  const meta: OfficeMeta = {}
  const coreBytes = files['docProps/core.xml']
  if (coreBytes) {
    const core = parseXml(coreBytes, 'docProps/core.xml')
    const title = directText(findFirst(core, 'title'))
    const author = directText(findFirst(core, 'creator'))
    const createdAt = directText(findFirst(core, 'created'))
    if (title) meta.title = title
    if (author) meta.author = author
    if (createdAt) meta.createdAt = createdAt
  }
  const appBytes = files['docProps/app.xml']
  if (appBytes) {
    const app = parseXml(appBytes, 'docProps/app.xml')
    const pages = safeInteger(directText(findFirst(app, 'Pages')))
    const words = safeInteger(directText(findFirst(app, 'Words')))
    if (pages !== null) meta.pages = pages
    if (words !== null) meta.words = words
  }
  return meta
}

export async function parseDocx(
  bytes: Uint8Array,
  limits: OfficeLimits,
  signal?: AbortSignal,
  macrosIgnored = false,
): Promise<ParsedOffice> {
  if (signal?.aborted) throw new OfficeParseError('aborted', 'DOCX parsing was aborted')
  const archive = readDocxArchive(bytes, limits)
  const documentBytes = archive.files['word/document.xml']
  if (!documentBytes) throw new OfficeParseError('invalid_file', 'DOCX is missing word/document.xml')

  const documentTree = parseXml(documentBytes, 'word/document.xml')
  const documentElement = findFirst(documentTree, 'document')
  const body = documentElement ? firstChild(documentElement, 'body') : null
  if (!body) throw new OfficeParseError('invalid_file', 'DOCX is missing its document body')

  const stylesBytes = archive.files['word/styles.xml']
  const numberingBytes = archive.files['word/numbering.xml']
  const warnings = new Set<OfficeWarning>()
  if (archive.entryNames.some((name) => name === 'word/footnotes.xml' || name === 'word/endnotes.xml')) {
    warnings.add('footnotes-omitted')
  }
  if (macrosIgnored || archive.entryNames.includes('word/vbaProject.bin')) warnings.add('macros-ignored')
  const context: ParseContext = {
    styles: stylesBytes ? parseStyles(parseXml(stylesBytes, 'word/styles.xml')) : new Map(),
    numbering: numberingBytes
      ? parseNumbering(parseXml(numberingBytes, 'word/numbering.xml'))
      : { numToAbstract: new Map(), formats: new Map() },
    warnings,
    maxTextChars: limits.maxTextChars,
    ...(signal ? { signal } : {}),
  }
  const renderer = new DocumentRenderer(limits.maxTextChars)
  walkBlocks(childNodes(body, 'body'), context, renderer, true)

  return {
    format: 'docx',
    kind: 'document',
    meta: readMetadata(archive.files),
    warnings: [...warnings],
    document: renderer.finish(),
    sourceBytes: bytes.byteLength,
  }
}

