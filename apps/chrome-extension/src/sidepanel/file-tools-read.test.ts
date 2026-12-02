import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentToolContext, ToolResult } from 'agent-core'
import { getFileHandle, getReadableFile } from '../shared/file-handle-store'
import {
  createFileTools,
  DEFAULT_TEXT_WINDOW_CHARS,
  MAX_TEXT_WINDOW_CHARS,
} from './file-tools'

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

vi.mock('../shared/session-storage', () => ({
  appendSessionArtifact: vi.fn(),
  getSession: vi.fn(),
}))

const mockedGetFileHandle = vi.mocked(getFileHandle)
const mockedGetReadableFile = vi.mocked(getReadableFile)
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

async function readFile(args: Record<string, unknown>): Promise<ToolResult> {
  const tool = createFileTools('session-1').find((item) => item.name === 'read_file')
  if (!tool) throw new Error('missing tool: read_file')
  return tool.execute(args, context)
}

interface WindowData {
  content: string
  offset: number
  endOffset: number
  size: number
  nextOffset?: number
  truncated?: boolean
}

function windowData(result: ToolResult): WindowData {
  return result.data as WindowData
}

/** 按 nextOffset 一页页读完，返回拼接结果与每页长度，验证没有丢字/重字 */
async function readAll(
  fileName: string,
  maxChars?: number,
): Promise<{ text: string; pages: WindowData[] }> {
  let offset: number | undefined
  let text = ''
  const pages: WindowData[] = []
  for (let guard = 0; guard < 50; guard += 1) {
    const result = await readFile({
      file_name: fileName,
      ...(offset === undefined ? {} : { offset }),
      ...(maxChars === undefined ? {} : { max_chars: maxChars }),
    })
    expect(result.ok).toBe(true)
    const data = windowData(result)
    pages.push(data)
    text += data.content
    if (data.nextOffset === undefined) break
    offset = data.nextOffset
  }
  return { text, pages }
}

beforeEach(() => {
  mockedGetFileHandle.mockReset()
})

describe('read_file pagination', () => {
  it('returns a small file in one window and reports the end', async () => {
    mockBoundFile(new File(['hello window'], 'notes.txt'))

    const result = await readFile({ file_name: 'notes.txt' })

    expect(result.ok).toBe(true)
    expect(windowData(result)).toMatchObject({
      content: 'hello window',
      size: 12,
      offset: 0,
      endOffset: 12,
    })
    expect(windowData(result).nextOffset).toBeUndefined()
    expect(result.message).toContain('已到文末')
  })

  it('stops at the default window and hands back nextOffset instead of the whole file', async () => {
    const text = '0123456789abcdef'.repeat(1250) // 20k ASCII characters
    mockBoundFile(new File([text], 'big.txt'))

    const result = await readFile({ file_name: 'big.txt' })

    const data = windowData(result)
    expect(data.content).toHaveLength(DEFAULT_TEXT_WINDOW_CHARS)
    expect(data.content).toBe(text.slice(0, DEFAULT_TEXT_WINDOW_CHARS))
    expect(data.offset).toBe(0)
    expect(data.endOffset).toBe(DEFAULT_TEXT_WINDOW_CHARS)
    expect(data.nextOffset).toBe(DEFAULT_TEXT_WINDOW_CHARS)
    expect(data.truncated).toBe(true)
    expect(result.message).toContain(`offset = ${DEFAULT_TEXT_WINDOW_CHARS}`)
  })

  it('reassembles the file exactly by following nextOffset across several pages', async () => {
    const text = '0123456789abcdef'.repeat(1250)
    mockBoundFile(new File([text], 'big.txt'))

    const { text: assembled, pages } = await readAll('big.txt')

    expect(assembled).toBe(text)
    expect(pages).toHaveLength(3) // 8000 + 8000 + 4000
    expect(pages[0]?.content).toHaveLength(8000)
    expect(pages[1]?.offset).toBe(8000)
    expect(pages[2]?.nextOffset).toBeUndefined()
  })

  it('honours max_chars and clamps it to the tool maximum', async () => {
    mockBoundFile(new File(['x'.repeat(50_000)], 'big.txt'))

    const small = await readFile({ file_name: 'big.txt', max_chars: 100 })
    expect(windowData(small).content).toHaveLength(100)

    const oversized = await readFile({ file_name: 'big.txt', max_chars: 999_999 })
    expect(windowData(oversized).content).toHaveLength(MAX_TEXT_WINDOW_CHARS)
    expect(windowData(oversized).nextOffset).toBe(MAX_TEXT_WINDOW_CHARS)
  })

  it('keeps multi-byte characters intact when a page is cut mid-character', async () => {
    const text = '中文🙂a\n'.repeat(3000) // 12k characters, 45k UTF-8 bytes
    mockBoundFile(new File([text], '混合.md'))

    const { text: assembled, pages } = await readAll('混合.md', 777)

    expect(assembled).toBe(text)
    expect(pages.length).toBeGreaterThan(1)
    expect(pages.some((page) => page.content.endsWith('\uFFFD'))).toBe(false)
  })

  it('treats an offset at the end of the file as end of file', async () => {
    const text = 'abc'
    mockBoundFile(new File([text], 'tiny.txt'))

    const result = await readFile({ file_name: 'tiny.txt', offset: 3 })

    expect(windowData(result)).toMatchObject({ content: '', offset: 3, endOffset: 3 })
    expect(windowData(result).nextOffset).toBeUndefined()
    expect(result.message).toContain('已到文末')
  })

  it('clamps offsets beyond the end and negative or fractional offsets', async () => {
    mockBoundFile(new File(['abcdefghij'], 'tiny.txt'))

    const beyond = await readFile({ file_name: 'tiny.txt', offset: 999 })
    expect(windowData(beyond)).toMatchObject({ content: '', offset: 10, endOffset: 10 })

    const negative = await readFile({ file_name: 'tiny.txt', offset: -20 })
    expect(windowData(negative).offset).toBe(0)
    expect(windowData(negative).content).toBe('abcdefghij')

    const fractional = await readFile({ file_name: 'tiny.txt', offset: 4.9 })
    expect(windowData(fractional).offset).toBe(4)
    expect(windowData(fractional).content).toBe('efghij')
  })

  it('handles an empty file without reading anything', async () => {
    mockBoundFile(new File([], 'empty.txt'))

    const result = await readFile({ file_name: 'empty.txt' })

    expect(windowData(result)).toMatchObject({ content: '', size: 0, offset: 0, endOffset: 0 })
    expect(result.message).toContain('已到文末')
  })

  it('reads a read-only copy downloaded by http_request', async () => {
    mockedGetFileHandle.mockResolvedValue(null)
    mockedGetReadableFile.mockResolvedValueOnce({
      ok: true,
      value: { file: new File(['downloaded text'], 'report.txt'), readOnly: true },
    })

    const result = await readFile({ file_name: 'report.txt' })

    expect(result.ok).toBe(true)
    expect(windowData(result).content).toBe('downloaded text')
  })

  it('reads only a bounded slice, never the whole file', async () => {
    const file = new File(['y'.repeat(5_000_000)], 'huge.log')
    mockBoundFile(file)
    const textSpy = vi.spyOn(file, 'text')
    const sliceSpy = vi.spyOn(file, 'slice')

    const result = await readFile({ file_name: 'huge.log' })

    expect(windowData(result).content).toHaveLength(DEFAULT_TEXT_WINDOW_CHARS)
    expect(textSpy).not.toHaveBeenCalled()
    // 魔数嗅探只读 8 字节；正文窗口最多 max_chars * 4 + 4 字节
    for (const [start, end] of sliceSpy.mock.calls) {
      expect(Number(end) - Number(start)).toBeLessThanOrEqual(MAX_TEXT_WINDOW_CHARS * 4 + 4)
    }
  })
})
