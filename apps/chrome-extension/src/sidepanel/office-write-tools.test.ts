import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentToolContext } from 'agent-core'
import { createDocx } from 'office-writer'
import { parseOfficeFile } from 'office-parser'
import { getFileHandle } from '../shared/file-handle-store'
import { downloadBytes } from './file-tools'
import { createOfficeWriteTools } from './office-write-tools'
import { clearEditSnapshot, getEditSnapshot } from './office-edit-history'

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
  return { getFileHandle, getReadableFile, updateFileMeta: vi.fn(async () => undefined) }
})
vi.mock('../shared/session-storage', () => ({
  getSession: vi.fn(async () => undefined),
  appendSessionArtifact: vi.fn(async () => undefined),
}))
vi.mock('./file-tools', () => ({
  downloadBytes: vi.fn(),
  mimeForDownload: vi.fn(() => 'application/octet-stream'),
  resolveDownloadName: vi.fn((raw: string) => raw),
}))
vi.mock('./office-cache', () => ({ clearOfficeCache: vi.fn() }))

const mockedGetFileHandle = vi.mocked(getFileHandle)
const mockedDownload = vi.mocked(downloadBytes)

const context: AgentToolContext = {
  signal: new AbortController().signal,
  taskId: 'task-1',
  round: 1,
}

function fileFrom(bytes: Uint8Array, name: string, lastModified = 1_000): File {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new File([copy.buffer], name, { lastModified })
}

/** 模拟 File System Access 句柄：close 后替换当前 File，保留写入字节 */
function makeHandle(file: File): {
  handle: FileSystemFileHandle
  writes: Uint8Array[]
  current: () => File
} {
  let current = file
  const writes: Uint8Array[] = []
  let pending: Uint8Array | null = null
  const handle = {
    getFile: async () => current,
    createWritable: async () => ({
      write: async (chunk: Uint8Array) => {
        pending = chunk
      },
      close: async () => {
        if (!pending) return
        writes.push(pending)
        current = fileFrom(pending, current.name, current.lastModified + 1)
        pending = null
      },
      seek: async () => undefined,
    }),
  } as unknown as FileSystemFileHandle
  return { handle, writes, current: () => current }
}

function tool(name: string) {
  const found = createOfficeWriteTools('session').find((item) => item.name === name)
  if (!found) throw new Error(`missing tool ${name}`)
  return found
}

beforeEach(() => {
  mockedGetFileHandle.mockReset()
  mockedDownload.mockReset()
  mockedDownload.mockResolvedValue({ downloadId: 7, filename: 'out.docx', bytes: 100 })
  clearEditSnapshot('session', 'a.docx')
})

describe('create tools', () => {
  it('creates a docx and downloads it with uniquify', async () => {
    const result = await tool('create_docx').execute(
      { file_name: '报告.docx', markdown: '# 标题' },
      context,
    )

    expect(result.ok).toBe(true)
    expect(mockedDownload).toHaveBeenCalledTimes(1)
    const [name, bytes, , conflict] = mockedDownload.mock.calls[0]!
    expect(name).toBe('报告.docx')
    expect(conflict).toBe('uniquify')
    const parsed = await parseOfficeFile({ name: 'report.docx', bytes: bytes as Uint8Array })
    expect(parsed.document!.markdown).toContain('# 标题')
  })

  it('rejects .doc and mismatched extensions', async () => {
    expect((await tool('create_docx').execute({ file_name: 'a.doc', markdown: 'x' }, context)).ok).toBe(
      false,
    )
    expect(
      (await tool('create_docx').execute({ file_name: 'a.txt', markdown: 'x' }, context)).ok,
    ).toBe(false)
  })
})

describe('edit tools', () => {
  it('defaults to save_as without touching the bound file', async () => {
    const { bytes } = await createDocx('原文')
    const { handle } = makeHandle(fileFrom(bytes, 'a.docx'))
    mockedGetFileHandle.mockResolvedValue(handle)
    mockedDownload.mockResolvedValue({ downloadId: 8, filename: 'a（修改版）.docx', bytes: 50 })

    const result = await tool('edit_docx').execute(
      { file_name: 'a.docx', operations: [{ op: 'append_paragraph', text: '追加' }] },
      context,
    )

    expect(result.ok).toBe(true)
    expect((result.data as Record<string, unknown>).savedAs).toBe('save_as')
    expect(mockedDownload).toHaveBeenCalledTimes(1)
    expect(getEditSnapshot('session', 'a.docx')).toBeUndefined()
  })

  it('overwrites on choice=overwrite and records an undo snapshot', async () => {
    const { bytes } = await createDocx('原文')
    const fake = makeHandle(fileFrom(bytes, 'a.docx'))
    mockedGetFileHandle.mockResolvedValue(fake.handle)

    const result = await tool('edit_docx').execute(
      { file_name: 'a.docx', operations: [{ op: 'append_paragraph', text: '追加' }] },
      { ...context, confirmationChoice: 'overwrite' },
    )

    expect(result.ok).toBe(true)
    expect((result.data as Record<string, unknown>).savedAs).toBe('overwrite')
    expect((result.data as Record<string, unknown>).undo).toBe(true)
    expect(fake.writes).toHaveLength(1)
    const snapshot = getEditSnapshot('session', 'a.docx')
    expect(snapshot?.before.byteLength).toBe(bytes.byteLength)

    const undoResult = await tool('undo_document_edit').execute(
      { file_name: 'a.docx' },
      context,
    )
    expect(undoResult.ok).toBe(true)
    expect(getEditSnapshot('session', 'a.docx')).toBeUndefined()
    const parsed = await parseOfficeFile({
      name: 'restored.docx',
      bytes: new Uint8Array(await fake.current().arrayBuffer()),
    })
    expect(parsed.document!.markdown).not.toContain('追加')
  })

  it('aborts when the file changed externally before overwrite', async () => {
    const { bytes } = await createDocx('原文')
    const fake = makeHandle(fileFrom(bytes, 'a.docx'))
    const originalGetFile = fake.handle.getFile.bind(fake.handle)
    let reads = 0
    fake.handle.getFile = async () => {
      const file = await originalGetFile()
      reads += 1
      // 第一次是工具加载文件，之后模拟另一个程序改动了文件
      return reads === 1
        ? file
        : fileFrom(new Uint8Array(await file.arrayBuffer()), file.name, file.lastModified + 5)
    }
    mockedGetFileHandle.mockResolvedValue(fake.handle)

    const result = await tool('edit_docx').execute(
      { file_name: 'a.docx', operations: [{ op: 'append_paragraph', text: '追加' }] },
      { ...context, confirmationChoice: 'overwrite' },
    )

    expect(result.ok).toBe(false)
    expect(result.message).toContain('已被其他程序修改')
    expect(fake.writes).toHaveLength(0)
  })
})
