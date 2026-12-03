import { describe, expect, it } from 'vitest'
import {
  validateToolArguments,
  type AgentTool,
  type AgentToolContext,
} from 'agent-core'
import { createBrowserTools } from './tools'
import type {
  BrowserToolRequest,
  BrowserToolResponse,
  BrowserToolTransport,
  DragChange,
  DragElementState,
  DragResult,
} from './types'

const context: AgentToolContext = {
  signal: new AbortController().signal,
  taskId: 'task-drag',
  round: 1,
}

function dragResult(changes: DragChange[]): DragResult {
  const source: DragElementState = {
    connected: true,
    bounds: { x: 20, y: 20, width: 40, height: 40 },
    parentRef: 'ref-parent',
    siblingIndex: 0,
    childElementCount: 0,
  }
  const target: DragElementState = {
    connected: true,
    bounds: { x: 200, y: 20, width: 60, height: 60 },
    parentRef: 'ref-parent',
    siblingIndex: 1,
    childElementCount: 0,
  }
  return {
    sourceRef: 'ref-source',
    targetRef: 'ref-target',
    mode: 'pointer',
    sourceTag: 'button',
    sourceName: 'Source',
    targetTag: 'div',
    targetName: 'Target',
    start: { x: 40, y: 40 },
    end: { x: 230, y: 50 },
    before: { source, target },
    after: { source, target },
    changes,
    url: 'https://example.com/',
    title: 'Example',
  }
}

function getDragTool(transport: BrowserToolTransport): AgentTool {
  const tool = createBrowserTools(transport).find((candidate) => candidate.name === 'drag_element')
  if (!tool) throw new Error('drag_element was not registered')
  return tool
}

function recordingTransport(result: DragResult, requests: BrowserToolRequest[]): BrowserToolTransport {
  return {
    async send<T>(request: BrowserToolRequest): Promise<BrowserToolResponse<T>> {
      requests.push(request)
      return { ok: true, data: result as T }
    },
  }
}

describe('drag_element tool', () => {
  it('requires confirmation and validates the public schema', () => {
    const tool = getDragTool(recordingTransport(dragResult([]), []))

    expect(tool.requiresConfirmation).toBe(true)
    expect(
      validateToolArguments(tool.parameters, {
        sourceRef: 'ref-source',
        targetRef: 'ref-target',
        mode: 'auto',
      }).ok,
    ).toBe(true)
    expect(validateToolArguments(tool.parameters, { sourceRef: 'ref-source' }).ok).toBe(false)
    expect(
      validateToolArguments(tool.parameters, {
        sourceRef: 'ref-source',
        targetRef: 'ref-target',
        mode: 'native',
      }).ok,
    ).toBe(false)
    expect(
      validateToolArguments(tool.parameters, {
        sourceRef: 'ref-source',
        targetRef: 'ref-target',
        x: 100,
      }).ok,
    ).toBe(false)
  })

  it('forwards refs and mode without claiming success when nothing changed', async () => {
    const requests: BrowserToolRequest[] = []
    const tool = getDragTool(recordingTransport(dragResult([]), requests))
    const args = { sourceRef: 'ref-source', targetRef: 'ref-target', mode: 'pointer' }

    const result = await tool.execute(args, context)

    expect(requests).toEqual([{ action: 'drag_element', args }])
    expect(result.ok).toBe(true)
    expect(result.message).toContain('未观察到')
    expect(result.message).toContain('verify_action')
    expect(result.message).not.toContain('任务成功。')
  })

  it('reports direct evidence but still requires semantic verification', async () => {
    const tool = getDragTool(recordingTransport(dragResult(['source.parent']), []))

    const result = await tool.execute(
      { sourceRef: 'ref-source', targetRef: 'ref-target' },
      context,
    )

    expect(result.ok).toBe(true)
    expect(result.message).toContain('source.parent')
    expect(result.message).toContain('这不等于任务成功')
    expect(result.message).toContain('verify_action')
  })
})
