import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseOfficeFile, type ParsedOffice } from 'office-parser'
import { parseCachedOffice } from './office-cache'

vi.mock('office-parser', () => ({ parseOfficeFile: vi.fn() }))

const mockedParse = vi.mocked(parseOfficeFile)

function emptyParsed(sourceBytes: number): ParsedOffice {
  return {
    format: 'docx',
    kind: 'document',
    meta: {},
    warnings: [],
    document: { blocks: [], markdown: '', outline: [], charCount: 0 },
    sourceBytes,
  }
}

beforeEach(() => {
  mockedParse.mockReset()
})

describe('parseCachedOffice', () => {
  it('shares concurrent parsing and reuses the successful result', async () => {
    let finish: ((value: ParsedOffice) => void) | undefined
    mockedParse.mockReturnValue(
      new Promise<ParsedOffice>((resolve) => {
        finish = resolve
      }),
    )
    const file = new File(['office'], '并发.docx', { lastModified: 10 })
    const bytes = new TextEncoder().encode('office')
    const input = { sessionId: 'single-flight', file, bytes }

    const first = parseCachedOffice(input)
    const second = parseCachedOffice(input)
    expect(mockedParse).toHaveBeenCalledTimes(1)

    const parsed = emptyParsed(bytes.length)
    finish?.(parsed)
    await expect(first).resolves.toBe(parsed)
    await expect(second).resolves.toBe(parsed)

    await expect(parseCachedOffice(input)).resolves.toBe(parsed)
    expect(mockedParse).toHaveBeenCalledTimes(1)
  })

  it('uses size and modification time to invalidate an old version', async () => {
    mockedParse.mockImplementation(async ({ bytes }) => emptyParsed(bytes.length))
    const bytes = new Uint8Array([1, 2, 3])
    const original = new File([bytes], '版本.docx', { lastModified: 10 })
    const modified = new File([bytes], '版本.docx', { lastModified: 20 })

    const first = await parseCachedOffice({ sessionId: 'versions', file: original, bytes })
    const second = await parseCachedOffice({ sessionId: 'versions', file: modified, bytes })

    expect(first).not.toBe(second)
    expect(mockedParse).toHaveBeenCalledTimes(2)
  })
})
