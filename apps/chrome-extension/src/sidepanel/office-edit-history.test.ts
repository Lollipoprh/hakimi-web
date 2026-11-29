import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearEditSnapshot,
  getEditSnapshot,
  hasEditSnapshot,
  recordEditSnapshot,
} from './office-edit-history'

function snapshot(name: string, bytes: number, at: number) {
  return {
    sessionId: 'session',
    name,
    before: new Uint8Array(bytes),
    beforeSize: bytes,
    writtenSize: bytes,
    writtenLastModified: at,
    at,
  }
}

describe('office edit history', () => {
  beforeEach(() => {
    for (const name of ['a.docx', 'b.docx', 'c.docx', 'd.docx', 'e.docx', 'f.docx']) {
      clearEditSnapshot('session', name)
    }
  })

  it('keeps only the latest snapshot per file', () => {
    recordEditSnapshot(snapshot('a.docx', 4, 1))
    recordEditSnapshot(snapshot('a.docx', 8, 2))
    expect(getEditSnapshot('session', 'a.docx')?.before.byteLength).toBe(8)
  })

  it('skips snapshots above the per-file limit', () => {
    expect(recordEditSnapshot(snapshot('big.docx', 26 * 1024 * 1024, 1))).toBe(false)
    expect(hasEditSnapshot('session', 'big.docx')).toBe(false)
  })

  it('evicts the oldest snapshot when the file count limit is reached', () => {
    for (const [index, name] of ['a.docx', 'b.docx', 'c.docx', 'd.docx', 'e.docx'].entries()) {
      recordEditSnapshot(snapshot(name, 4, index + 1))
    }
    recordEditSnapshot(snapshot('f.docx', 4, 6))

    expect(hasEditSnapshot('session', 'a.docx')).toBe(false)
    expect(hasEditSnapshot('session', 'f.docx')).toBe(true)
  })

  it('clears a snapshot after undo', () => {
    recordEditSnapshot(snapshot('a.docx', 4, 1))
    clearEditSnapshot('session', 'a.docx')
    expect(getEditSnapshot('session', 'a.docx')).toBeUndefined()
  })
})
