import { describe, expect, it } from 'vitest'
import { findUndoableTurn } from './turn-undo'

describe('findUndoableTurn', () => {
  it('removes the last user message together with its reply and run task', () => {
    const messages = [
      { id: 'u1', role: 'user' as const },
      { id: 'a1', role: 'assistant' as const, taskId: 't1' },
      { id: 'u2', role: 'user' as const },
      { id: 'a2', role: 'assistant' as const, taskId: 't2' },
    ]

    expect(findUndoableTurn(messages)).toEqual({
      user: messages[2],
      removedIds: ['u2', 'a2'],
      taskIds: ['t2'],
    })
  })

  it('includes trailing notices so no card points at the deleted turn', () => {
    const messages = [
      { id: 'u1', role: 'user' as const },
      { id: 'a1', role: 'assistant' as const, taskId: 't1' },
      { id: 'n1', role: 'assistant' as const, kind: 'notice' as const },
    ]

    expect(findUndoableTurn(messages)?.removedIds).toEqual(['u1', 'a1', 'n1'])
  })

  it('never treats a notice as the start of a turn', () => {
    const messages = [{ id: 'n1', role: 'assistant' as const, kind: 'notice' as const }]

    expect(findUndoableTurn(messages)).toBeNull()
  })

  it('returns null when the session has no user message', () => {
    expect(findUndoableTurn([])).toBeNull()
    expect(
      findUndoableTurn([{ id: 'a1', role: 'assistant' as const, taskId: 't1' }]),
    ).toBeNull()
  })

  it('supports a user message that has no reply yet', () => {
    const messages = [{ id: 'u1', role: 'user' as const }]

    expect(findUndoableTurn(messages)).toEqual({
      user: messages[0],
      removedIds: ['u1'],
      taskIds: [],
    })
  })

  it('deduplicates task ids and ignores assistant messages without a task', () => {
    const messages = [
      { id: 'u1', role: 'user' as const },
      { id: 'a1', role: 'assistant' as const, taskId: 't1' },
      { id: 'a2', role: 'assistant' as const, taskId: 't1' },
      { id: 'a3', role: 'assistant' as const },
    ]

    expect(findUndoableTurn(messages)?.taskIds).toEqual(['t1'])
  })
})
