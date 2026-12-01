import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SESSION_TITLE,
  planSessionRemoval,
  type SessionMessageRecord,
  type SessionRecord,
} from './session-storage'

function session(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId: 's1',
    title: '已自动命名',
    createdAt: 1,
    updatedAt: 2,
    messageCount: 4,
    digest: '旧摘要',
    digestTokens: 12,
    compactedAt: 3,
    digestThroughMessageId: 'm2',
    ...overrides,
  }
}

function message(
  id: string,
  role: 'user' | 'assistant',
  overrides: Partial<SessionMessageRecord> = {},
): SessionMessageRecord {
  return {
    id,
    sessionId: 's1',
    role,
    content: id,
    status: 'complete',
    createdAt: Number(id.replace(/\D/g, '')) || 1,
    ...overrides,
  }
}

describe('planSessionRemoval', () => {
  it('recomputes the message count and keeps a digest whose cursor survives', () => {
    const remaining = [message('m1', 'user'), message('m2', 'assistant')]
    const next = planSessionRemoval(session(), remaining, new Set(['m3']))

    expect(next.messageCount).toBe(2)
    expect(next.title).toBe('已自动命名')
    expect(next.digest).toBe('旧摘要')
    expect(next.digestThroughMessageId).toBe('m2')
  })

  it('clears the digest when the deleted set contains its cursor', () => {
    const remaining = [message('m1', 'user')]
    const next = planSessionRemoval(session(), remaining, new Set(['m2']))

    expect(next.digest).toBeUndefined()
    expect(next.digestTokens).toBeUndefined()
    expect(next.compactedAt).toBeUndefined()
    expect(next.digestThroughMessageId).toBeUndefined()
  })

  it('restores the default title when the removed prompt produced it', () => {
    const remaining = [message('m2', 'assistant', { kind: 'notice' })]
    const next = planSessionRemoval(session(), remaining, new Set(['m1']), {
      autoTitle: '已自动命名',
    })

    expect(next.title).toBe(DEFAULT_SESSION_TITLE)
  })

  it('keeps a manually renamed title even when no user message remains', () => {
    const remaining = [message('m2', 'assistant', { kind: 'notice' })]
    const next = planSessionRemoval(
      session({ title: '我手动改的名字' }),
      remaining,
      new Set(['m1']),
      { autoTitle: '已自动命名' },
    )

    expect(next.title).toBe('我手动改的名字')
  })

  it('does not reset the title when the caller cannot prove it was auto-generated', () => {
    const remaining = [message('m2', 'assistant', { kind: 'notice' })]
    const next = planSessionRemoval(session(), remaining, new Set(['m1']))

    expect(next.title).toBe('已自动命名')
  })

  it('does not mutate the record it was given', () => {
    const original = session()
    planSessionRemoval(original, [message('m1', 'user')], new Set(['m2']))

    expect(original.messageCount).toBe(4)
    expect(original.digest).toBe('旧摘要')
  })
})
