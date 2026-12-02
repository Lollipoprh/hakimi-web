import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentToolContext } from 'agent-core'
import { MAX_OFFICE_FILE_BYTES } from 'office-parser'
import { getFileHandle, listBoundFiles } from '../shared/file-handle-store'
import { listSessionFiles } from '../shared/session-file-store'
import { createFileTools } from './file-tools'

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
  return { getFileHandle, getReadableFile, listBoundFiles: vi.fn(), updateFileMeta: vi.fn() }
})

vi.mock('../shared/session-file-store', () => ({
  listSessionFiles: vi.fn(async () => []),
  readSessionFile: vi.fn(async () => null),
}))

vi.mock('../shared/session-storage', () => ({
  appendSessionArtifact: vi.fn(),
  getSession: vi.fn(),
}))

const mockedGetFileHandle = vi.mocked(getFileHandle)
const mockedListBoundFiles = vi.mocked(listBoundFiles)
const context: AgentToolContext = {
  signal: new AbortController().signal,
  taskId: 'task-1',
  round: 1,
}

function mockBoundFile(file: File): void {
  mockedGetFileHandle.mockResolvedValue({
    getFile: vi.fn().mockResolvedValue(file),
  } as unknown as FileSystemFileHandle)
}

function getTool(name: string) {
  const tool = createFileTools('session-1').find((item) => item.name === name)
  if (!tool) throw new Error(`missing tool: ${name}`)
  return tool
}

beforeEach(() => {
  mockedGetFileHandle.mockReset()
  mockedListBoundFiles.mockReset()
})

describe('Office file routing', () => {
  it('marks Word and Excel formats in list_bound_files without reading file bodies', async () => {
    mockedListBoundFiles.mockResolvedValue([
      { name: '报告.docx', size: 100, lastModified: 1 },
      { name: '宏表.xlsm', size: 200, lastModified: 2 },
      { name: '说明.md', size: 20, lastModified: 3 },
    ])

    const result = await getTool('list_bound_files').execute({}, context)
    const data = result.data as Array<Record<string, unknown>>

    expect(result.ok).toBe(true)
    expect(data[0]).toMatchObject({ kind: 'office', format: 'docx' })
    expect(data[1]).toMatchObject({ kind: 'office', format: 'xlsx' })
    expect(data[2]).toEqual({ name: '说明.md', size: 20, lastModified: 3 })
    expect(mockedGetFileHandle).not.toHaveBeenCalled()
  })

  it('lists read-only files downloaded by http_request next to bound files', async () => {
    mockedListBoundFiles.mockResolvedValue([{ name: 'notes.md', size: 12, lastModified: 1 }])
    vi.mocked(listSessionFiles).mockResolvedValueOnce([
      {
        id: 'session-1::report.pdf',
        sessionId: 'session-1',
        name: 'report.pdf',
        mimeType: 'application/pdf',
        size: 400,
        createdAt: 5,
      },
    ])

    const result = await getTool('list_bound_files').execute({}, context)
    const data = result.data as Array<Record<string, unknown>>

    expect(result.ok).toBe(true)
    expect(data).toHaveLength(2)
    expect(data[1]).toMatchObject({ name: 'report.pdf', source: 'download', readOnly: true })
  })

  it('redirects OLE documents to the Office tools instead of decoding them as text', async () => {
    mockBoundFile(
      new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], '旧文档.doc'),
    )

    const result = await getTool('read_file').execute({ file_name: '旧文档.doc' }, context)

    expect(result).toMatchObject({ ok: false, code: 'unsupported_page' })
    expect(result.message).toContain('read_office_outline')
    expect(result.message).toContain('read_office_content')
  })

  it('rejects PDF and RTF with their actual format', async () => {
    mockBoundFile(new File(['%PDF-1.7'], '文档.pdf'))
    const pdf = await getTool('read_file').execute({ file_name: '文档.pdf' }, context)
    expect(pdf.message).toContain('PDF')

    mockBoundFile(new File(['{\\rtf1 text}'], '文档.rtf'))
    const rtf = await getTool('read_file').execute({ file_name: '文档.rtf' }, context)
    expect(rtf.message).toContain('RTF')
  })

  it('rejects an oversized ZIP by size without reading the whole file', async () => {
    const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], '超大.zip')
    Object.defineProperty(file, 'size', { value: MAX_OFFICE_FILE_BYTES + 1 })
    const readAll = vi.fn(async () => new ArrayBuffer(0))
    Object.defineProperty(file, 'arrayBuffer', { value: readAll })
    mockBoundFile(file)

    const result = await getTool('read_file').execute({ file_name: '超大.zip' }, context)

    expect(result).toMatchObject({ ok: false, code: 'unsupported_page' })
    expect(result.message).toContain('ZIP 压缩包')
    expect(result.message).toContain('超过 Office 文件总上限')
    expect(readAll).not.toHaveBeenCalled()
  })

  it('keeps reading normal text files', async () => {
    mockBoundFile(new File(['hello office'], 'notes.txt'))

    const result = await getTool('read_file').execute({ file_name: 'notes.txt' }, context)

    expect(result.ok).toBe(true)
    expect(result.data).toMatchObject({ content: 'hello office' })
  })
})
