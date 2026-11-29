export type OfficeFormat = 'docx' | 'xlsx' | 'doc' | 'xls'
export type OfficeKind = 'document' | 'spreadsheet'

export type OfficeWarning =
  | 'tables-flattened'
  | 'images-omitted'
  | 'footnotes-omitted'
  | 'textboxes-omitted'
  | 'toc-entries-dropped'
  | 'formulas-without-value'
  | 'sheet-truncated'
  | 'macros-ignored'
  | 'legacy-version'
  | 'heuristic-outline'

export interface OutlineEntry {
  index: number
  level: number
  title: string
  charStart: number
  chars: number
  pseudo?: boolean
}

export interface DocBlock {
  kind: 'heading' | 'paragraph' | 'listItem' | 'table'
  level?: number
  ordered?: boolean
  text?: string
  rows?: string[][]
}

export interface ParsedDocument {
  blocks: DocBlock[]
  markdown: string
  outline: OutlineEntry[]
  charCount: number
}

export interface SheetInfo {
  name: string
  rows: number
  cols: number
  usedRange: string
  hidden: boolean
  header: string[]
}

export interface ParsedWorkbook {
  sheets: SheetInfo[]
  activeSheet: string
}

export interface OfficeMeta {
  title?: string
  author?: string
  createdAt?: string
  pages?: number
  words?: number
}

export interface ParsedOffice {
  format: OfficeFormat
  kind: OfficeKind
  meta: OfficeMeta
  warnings: OfficeWarning[]
  document?: ParsedDocument
  workbook?: ParsedWorkbook
  sourceBytes: number
}

export type FormatDetection =
  | { kind: OfficeFormat }
  | { kind: 'encrypted'; container: 'ooxml' | 'ole' }
  | { kind: 'unsupported'; reason: 'rtf' | 'html' | 'pdf' | 'ppt' | 'unknown' }

export interface SheetReadOptions {
  sheet?: string
  range?: string
  includeHeader?: boolean
  values?: 'formatted' | 'raw'
  maxChars?: number
}

export interface SheetReadResult {
  sheet: string
  range: string
  header: string[]
  format: 'markdown' | 'tsv'
  truncated: boolean
  hasMore: boolean
  nextRange: string | null
  table: string
  totalRows: number
  startRow: number
  endRow: number
}
