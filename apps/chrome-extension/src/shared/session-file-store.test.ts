import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SESSION_FILE_LIMITS,
  MAX_SESSION_FILE_TOTAL_BYTES,
  MAX_SESSION_FILES_PER_SESSION,
  planSessionFileEviction,
  type SessionFileMeta,
} from './session-file-store'

function meta(id: string, size: number, createdAt: number): SessionFileMeta {
  return {
    id,
    sessionId: 's1',
    name: `${id}.bin`,
    mimeType: 'application/octet-stream',
    size,
    createdAt,
  }
}

describe('planSessionFileEviction', () => {
  it('keeps everything while under both limits', () => {
    const metas = [meta('a', 100, 1), meta('b', 100, 2), meta('c', 100, 3)]
    expect(
      planSessionFileEviction(metas, { maxFiles: 5, maxTotalBytes: 1_000 }),
    ).toEqual([])
  })

  it('evicts the oldest records when the file count is exceeded', () => {
    // 数组顺序故意打乱：淘汰必须按 createdAt，而不是写入顺序
    const metas = [meta('c', 10, 3), meta('a', 10, 1), meta('b', 10, 2)]
    const removed = planSessionFileEviction(metas, { maxFiles: 1, maxTotalBytes: 1_000 })
    expect(removed).toEqual(['a', 'b'])
  })

  it('evicts by total bytes across the whole session', () => {
    const metas = [meta('a', 400, 1), meta('b', 400, 2), meta('c', 400, 3)]
    const removed = planSessionFileEviction(metas, { maxFiles: 10, maxTotalBytes: 800 })
    // 删掉最旧的一份后正好落在上限内（800 ≤ 800），不再继续删
    expect(removed).toEqual(['a'])
  })

  it('never evicts the record that was just written', () => {
    const metas = [meta('old', 100, 1), meta('fresh', 100, 2)]
    const removed = planSessionFileEviction(
      metas,
      { maxFiles: 10, maxTotalBytes: 150 },
      'fresh',
    )
    expect(removed).toEqual(['old'])
  })

  it('handles an empty buffer', () => {
    expect(planSessionFileEviction([])).toEqual([])
  })

  it('exposes sane defaults', () => {
    expect(DEFAULT_SESSION_FILE_LIMITS.maxFiles).toBe(MAX_SESSION_FILES_PER_SESSION)
    expect(DEFAULT_SESSION_FILE_LIMITS.maxTotalBytes).toBe(MAX_SESSION_FILE_TOTAL_BYTES)
    expect(MAX_SESSION_FILES_PER_SESSION).toBeGreaterThan(0)
    expect(MAX_SESSION_FILE_TOTAL_BYTES).toBeGreaterThan(0)
  })
})
