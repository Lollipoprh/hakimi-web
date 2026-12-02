import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentToolContext } from 'agent-core'
import { getDocumentBlockStarts, type ParsedOffice } from 'office-parser'
import { getFileHandle, getReadableFile } from '../shared/file-handle-store'
import { parseCachedOffice } from './office-cache'
import { createOfficeTools } from './office-tools'

vi.mock('office-parser', () => ({
  detectFormat: vi.fn(() => ({ kind: 'docx' })),
  getDocumentBlockStarts: vi.fn(),
  MAX_OFFICE_FILE_BYTES: 25 * 1024 * 1024,
  OFFICE_SIZE_LIMITS: {
    docx: 25 * 1024 * 1024,
    xlsx: 10 * 1024 * 1024,
    doc: 25 * 1024 * 1024,
    xls: 10 * 1024 * 1024,
  },
  OfficeParseError: class OfficeParseError extends Error {
    constructor(
      public code: string,
      public detail?: string,
    ) {
      super(code)
    }
  },
  readSheetRange: vi.fn(),
}))

vi.mock('../shared/file-handle-store', () => {
  const getFileHandle = vi.fn()
  const getReadableFile = vi.fn(async (sessionId: string, name: string) => {
    const handle = await getFileHandle(sessionId, name)
    if (!handle) return { ok: false as const, reason: 'missing' as const }
    try {
      return {
        ok: true as const,
        value: { file: await handle.getFile(), handle, readOnly: false },
      }
    } catch {
      return { ok: false as const, reason: 'unreadable' as const }
    }
  })
  return { getFileHandle, getReadableFile }
})
vi.mock('./office-cache', () => ({ parseCachedOffice: vi.fn() }))

const mockedBlockStarts = vi.mocked(getDocumentBlockStarts)
const mockedGetFileHandle = vi.mocked(getFileHandle)
const mockedParse = vi.mocked(parseCachedOffice)
const context: AgentToolContext = {
  signal: new AbortController().signal,
  taskId: 'task-1',
  round: 1,
}

let blockStarts: number[] = []
let parsed: ParsedOffice

function documentFixture(): ParsedOffice {
  const heading1 = '# 第一章'
  const body1 = '甲'.repeat(1_000)
  const heading2 = '## 第二节'
  const body2 = '正文结束'
  const markdown = [heading1, body1, heading2, body2].join('\n\n')
  const body1Start = heading1.length + 2
  const heading2Start = body1Start + body1.length + 2
  const body2Start = heading2Start + heading2.length + 2
  blockStarts = [0, body1Start, heading2Start, body2Start]
  return {
    format: 'docx',
    kind: 'document',
    meta: {},
    warnings: [],
    sourceBytes: 100,
    document: {
      blocks: [
        { kind: 'heading', level: 1, text: '第一章' },
        { kind: 'paragraph', text: body1 },
        { kind: 'heading', level: 2, text: '第二节' },
        { kind: 'paragraph', text: body2 },
      ],
      markdown,
      outline: [
        { index: 1, level: 1, title: '第一章', charStart: 0, chars: heading2Start },
        {
          index: 2,
          level: 2,
          title: '第二节',
          charStart: heading2Start,
          chars: markdown.length - heading2Start,
        },
      ],
      charCount: markdown.length,
    },
  }
}

function getTool(name: string) {
  const tool = createOfficeTools('session-1').find((item) => item.name === name)
  if (!tool) throw new Error(`missing tool: ${name}`)
  return tool
}

beforeEach(() => {
  parsed = documentFixture()
  mockedBlockStarts.mockReset()
  mockedBlockStarts.mockImplementation(() => blockStarts)
  mockedGetFileHandle.mockReset()
  mockedGetFileHandle.mockResolvedValue({
    getFile: vi.fn().mockResolvedValue(new File(['docx'], '测试.docx')),
  } as unknown as FileSystemFileHandle)
  mockedParse.mockReset()
  mockedParse.mockImplementation(async () => parsed)
})

describe('read_office_outline', () => {
  it('reads a docx downloaded by http_request without a bound handle', async () => {
    mockedGetFileHandle.mockResolvedValue(null)
    vi.mocked(getReadableFile).mockResolvedValueOnce({
      ok: true,
      value: { file: new File(['docx'], '下载报告.docx'), readOnly: true },
    })

    const result = await getTool('read_office_outline').execute(
      { file_name: '下载报告.docx' },
      context,
    )

    expect(result.ok).toBe(true)
  })

  it('returns the real outline total and a continuation offset when truncated', async () => {
    const source = documentFixture()
    const outline = Array.from({ length: 201 }, (_, index) => ({
      index: index + 1,
      level: 1,
      title: `章节 ${index + 1}`,
      charStart: index * 100,
      chars: 100,
    }))
    source.document = {
      blocks: [],
      markdown: '',
      outline,
      charCount: outline.length * 100,
    }
    parsed = source

    const result = await getTool('read_office_outline').execute(
      { file_name: '测试.docx' },
      context,
    )
    const data = result.data as Record<string, unknown>
    const entries = data.outline as Array<Record<string, unknown>>

    expect(result.ok).toBe(true)
    expect(data.outlineTotal).toBe(201)
    expect(data.truncated).toBe(true)
    expect(entries.length).toBeLessThanOrEqual(200)
    expect(JSON.stringify(entries).length).toBeLessThanOrEqual(6_000)
    expect(data.nextOffset).toBe(
      Number(entries.at(-1)?.charStart) + Number(entries.at(-1)?.chars),
    )
  })
})

describe('read_office_content', () => {
  it('reads a section to its boundary and gives section priority over offset', async () => {
    const document = parsed.document
    if (!document) throw new Error('missing document')
    const second = document.outline[1]

    const result = await getTool('read_office_content').execute(
      { file_name: '测试.docx', section: 2, offset: 0 },
      context,
    )
    const data = result.data as Record<string, unknown>

    expect(data.startChar).toBe(second.charStart)
    expect(data.endChar).toBe(document.charCount)
    expect(data.text).toBe(document.markdown.slice(second.charStart))
    expect(result.message).toContain('已忽略 offset')
  })

  it('aligns arbitrary offsets to a block but follows issued nextOffset exactly', async () => {
    const tool = getTool('read_office_content')
    const first = await tool.execute(
      { file_name: '测试.docx', offset: 3, max_chars: 500 },
      context,
    )
    const firstData = first.data as Record<string, unknown>
    expect(firstData.startChar).toBe(0)

    const second = await tool.execute(
      { file_name: '测试.docx', offset: firstData.nextOffset, max_chars: 500 },
      context,
    )
    const secondData = second.data as Record<string, unknown>
    expect(secondData.startChar).toBe(firstData.nextOffset)
    expect(secondData.startChar).not.toBe(blockStarts[1])
  })

  it('clamps offsets beyond the end to an empty successful result', async () => {
    const document = parsed.document
    if (!document) throw new Error('missing document')

    const result = await getTool('read_office_content').execute(
      { file_name: '测试.docx', offset: document.charCount + 100 },
      context,
    )

    expect(result).toMatchObject({ ok: true })
    expect(result.data).toMatchObject({
      startChar: document.charCount,
      endChar: document.charCount,
      nextOffset: null,
      text: '',
    })
    expect(result.message).toContain('已到')
  })
})
