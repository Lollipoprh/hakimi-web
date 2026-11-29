// Markdown → .docx：使用 docx 库生成完整 OOXML 包（styles/numbering/sectPr 由库负责）。
import { parseInline, parseMarkdown, type Block, type InlineSegment } from '../markdown'

export interface CreateDocxOptions {
  title?: string
}

export interface CreateDocxResult {
  bytes: Uint8Array
  characters: number
}

const BODY_FONT = { ascii: 'Calibri', eastAsia: '宋体' }
const CODE_FONT = 'Consolas'
const LIST_INDENT = 720
const LIST_LEVELS = 3

function runsFor(
  docx: typeof import('docx'),
  segments: InlineSegment[],
  boldBase = false,
): InstanceType<typeof docx.TextRun>[] {
  const runs = segments.map(
    (segment) =>
      new docx.TextRun({
        text: segment.text,
        ...(segment.kind === 'bold' || boldBase ? { bold: true } : {}),
        ...(segment.kind === 'italic' ? { italics: true } : {}),
        font: segment.kind === 'code' ? CODE_FONT : BODY_FONT,
      }),
  )
  // 段落允许空文本；没有 run 时 Word 会把它当成空行，仍合法
  return runs
}

function toParagraph(
  docx: typeof import('docx'),
  block: Exclude<Block, { kind: 'table' }>,
): InstanceType<typeof docx.Paragraph> {
  switch (block.kind) {
    case 'heading': {
      const heading = [
        docx.HeadingLevel.HEADING_1,
        docx.HeadingLevel.HEADING_2,
        docx.HeadingLevel.HEADING_3,
        docx.HeadingLevel.HEADING_4,
        docx.HeadingLevel.HEADING_5,
        docx.HeadingLevel.HEADING_6,
      ][block.level - 1] ?? docx.HeadingLevel.HEADING_6
      return new docx.Paragraph({
        heading,
        children: runsFor(docx, parseInline(block.text)),
      })
    }
    case 'listItem': {
      const children = runsFor(docx, parseInline(block.text))
      const level = Math.min(block.level, LIST_LEVELS - 1)
      return block.ordered
        ? new docx.Paragraph({
            numbering: { reference: 'ordered-list', level },
            children,
          })
        : new docx.Paragraph({ bullet: { level }, children })
    }
    case 'code': {
      const lines = block.lines.length > 0 ? block.lines : ['']
      return new docx.Paragraph({
        shading: { fill: 'F2F2F2' },
        children: lines.flatMap((line, index) => {
          const run = new docx.TextRun({
            text: line,
            font: CODE_FONT,
            size: 20,
          })
          return index === 0 ? [run] : [new docx.TextRun({ break: 1 }), run]
        }),
      })
    }
    case 'paragraph':
    default:
      return new docx.Paragraph({ children: runsFor(docx, parseInline(block.text)) })
  }
}

function toTable(
  docx: typeof import('docx'),
  block: Extract<Block, { kind: 'table' }>,
): InstanceType<typeof docx.Table> {
  const row = (cells: string[], header: boolean): InstanceType<typeof docx.TableRow> =>
    new docx.TableRow({
      tableHeader: header,
      children: cells.map(
        (cell) =>
          new docx.TableCell({
            children: [
              new docx.Paragraph({
                children: [
                  new docx.TextRun({
                    text: cell,
                    bold: header,
                    font: BODY_FONT,
                  }),
                ],
              }),
            ],
          }),
      ),
    })

  return new docx.Table({
    width: { size: 100, type: docx.WidthType.PERCENTAGE },
    rows: [row(block.headers, true), ...block.rows.map((cells) => row(cells, false))],
  })
}

function orderedListConfig(docx: typeof import('docx')): import('docx').NumberingDefinition {
  return {
    reference: 'ordered-list',
    levels: Array.from({ length: LIST_LEVELS }, (_, level) => ({
      level,
      format: docx.LevelFormat.DECIMAL,
      text: `%${level + 1}.`,
      alignment: docx.AlignmentType.START,
      style: {
        paragraph: {
          indent: { left: LIST_INDENT * (level + 1), hanging: 360 },
        },
      },
    })),
  }
}

/** 生成 .docx 字节；docx 库按需加载，避免进入首屏 chunk。 */
export async function createDocx(
  markdown: string,
  options: CreateDocxOptions = {},
): Promise<CreateDocxResult> {
  const blocks = parseMarkdown(markdown)
  const docx = await import('docx')

  const children = blocks
    .map((block) =>
      block.kind === 'table' ? toTable(docx, block) : toParagraph(docx, block),
    )
    .filter((node) => node !== undefined)
  if (children.length === 0) children.push(new docx.Paragraph({ children: [] }))

  const document = new docx.Document({
    creator: 'Web Chat Helper',
    ...(options.title ? { title: options.title } : {}),
    numbering: { config: [orderedListConfig(docx)] },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
          },
        },
        children,
      },
    ],
  })

  const buffer = await docx.Packer.toArrayBuffer(document)
  return { bytes: new Uint8Array(buffer), characters: markdown.length }
}
