// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserToolResponse, DragResult, PageSnapshot } from 'browser-tools'
import { MESSAGE_TYPES } from '../shared/index'

type SendResponse = (response?: unknown) => void
type ContentListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse,
) => boolean | undefined

interface RecordedEvent {
  type: string
  targetId: string
  event: Event
}

interface RectSpec {
  left: number
  top: number
  width: number
  height: number
}

class PointerEventStub extends MouseEvent {
  readonly pointerId: number
  readonly pointerType: string
  readonly isPrimary: boolean

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerId = init.pointerId ?? 0
    this.pointerType = init.pointerType ?? ''
    this.isPrimary = init.isPrimary ?? false
  }
}

class DataTransferStub {
  effectAllowed = 'all'
  dropEffect = 'move'
  private readonly values = new Map<string, string>()

  setData(format: string, value: string): void {
    this.values.set(format, value)
  }

  getData(format: string): string {
    return this.values.get(format) ?? ''
  }
}

class DragEventStub extends MouseEvent {
  readonly dataTransfer: DataTransfer | null

  constructor(type: string, init: DragEventInit = {}) {
    super(type, init)
    this.dataTransfer = init.dataTransfer ?? null
  }
}

const contentScope = globalThis as typeof globalThis & {
  __webChatHelperContentVersion?: number
  __webChatHelperContentListener?: ContentListener
}

let currentListener: ContentListener | undefined
const cleanups: Array<() => void> = []

beforeEach(async () => {
  document.body.innerHTML = ''
  currentListener = undefined
  delete contentScope.__webChatHelperContentVersion
  delete contentScope.__webChatHelperContentListener

  vi.stubGlobal('PointerEvent', PointerEventStub)
  vi.stubGlobal('DataTransfer', DataTransferStub)
  vi.stubGlobal('DragEvent', DragEventStub)
  document.elementFromPoint = (x: number, y: number) => {
    let found: Element | null = null
    for (const element of Array.from(document.querySelectorAll('*'))) {
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue
      found = element
    }
    return found
  }
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage: {
        addListener: vi.fn((listener: ContentListener) => {
          currentListener = listener
        }),
        removeListener: vi.fn(),
      },
    },
  })

  await import('./index')
  if (!currentListener) throw new Error('Content listener was not installed')
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  document.body.innerHTML = ''
  currentListener = undefined
  delete contentScope.__webChatHelperContentVersion
  delete contentScope.__webChatHelperContentListener
  vi.unstubAllGlobals()
  vi.resetModules()
})

function callMessage<T>(type: string, args: Record<string, unknown> = {}): Promise<BrowserToolResponse<T>> {
  const listener = currentListener
  if (!listener) return Promise.reject(new Error('Content listener is unavailable'))

  return new Promise((resolve, reject) => {
    const asynchronous = listener(
      { type, payload: { args } },
      {} as chrome.runtime.MessageSender,
      (response) => {
        if (response === undefined) reject(new Error('No content response'))
        else resolve(response as BrowserToolResponse<T>)
      },
    )
    if (asynchronous !== true) reject(new Error(`No handler for ${type}`))
  })
}

function setRect(element: Element, spec: RectSpec): void {
  element.getBoundingClientRect = () => ({
    x: spec.left,
    y: spec.top,
    left: spec.left,
    top: spec.top,
    width: spec.width,
    height: spec.height,
    right: spec.left + spec.width,
    bottom: spec.top + spec.height,
    toJSON: () => ({}),
  })
}

function mountElements(sourceHtml: string, targetHtml: string): { source: HTMLElement; target: HTMLElement } {
  document.body.innerHTML = `<div id="container">${sourceHtml}${targetHtml}</div>`
  const source = document.getElementById('source')
  const target = document.getElementById('target')
  if (!source || !target) throw new Error('Test elements are missing')

  setRect(source, { left: 20, top: 20, width: 40, height: 40 })
  setRect(target, { left: 200, top: 20, width: 60, height: 60 })
  source.scrollIntoView = () => {}
  target.scrollIntoView = () => {}
  return { source, target }
}

function recordEvents(types: string[]): RecordedEvent[] {
  const records: RecordedEvent[] = []
  const listeners = types.map((type) => {
    const listener = (event: Event) => {
      records.push({
        type,
        targetId: event.target instanceof Element ? event.target.id : '',
        event,
      })
    }
    document.addEventListener(type, listener)
    return { type, listener }
  })
  cleanups.push(() => {
    for (const { type, listener } of listeners) document.removeEventListener(type, listener)
  })
  return records
}

async function readRefs(): Promise<{ sourceRef: string; targetRef: string }> {
  const response = await callMessage<PageSnapshot>(MESSAGE_TYPES.GET_PAGE_SNAPSHOT)
  if (!response.ok) throw new Error(response.error.message)
  const sourceRef = response.data.elements.find((element) => element.name === 'Source')?.ref
  const targetRef = response.data.elements.find((element) => element.name === 'Target')?.ref
  if (!sourceRef || !targetRef) throw new Error('Snapshot did not expose both test refs')
  return { sourceRef, targetRef }
}

async function runDrag(
  args: Record<string, unknown>,
): Promise<BrowserToolResponse<DragResult>> {
  return callMessage<DragResult>(MESSAGE_TYPES.DRAG_ELEMENT, args)
}

function successfulDrag(response: BrowserToolResponse<DragResult>): DragResult {
  if (!response.ok) throw new Error(response.error.message)
  return response.data
}

describe('content drag_element', () => {
  it('uses pointer/mouse events with coordinates and no click for a slider', async () => {
    mountElements(
      '<div id="source" role="slider" aria-label="Source">Source</div>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    const { sourceRef, targetRef } = await readRefs()
    const records = recordEvents([
      'pointerdown',
      'mousedown',
      'pointermove',
      'mousemove',
      'pointerover',
      'pointerup',
      'mouseup',
      'click',
      'dragstart',
      'drop',
    ])

    const result = successfulDrag(await runDrag({ sourceRef, targetRef }))

    expect(result.mode).toBe('pointer')
    expect(result.start).toEqual({ x: 40, y: 40 })
    expect(result.end).toEqual({ x: 230, y: 50 })
    expect(records.slice(0, 2).map(({ type }) => type)).toEqual(['pointerover', 'pointerdown'])
    const downIndex = records.findIndex(({ type }) => type === 'pointerdown')
    expect(records[downIndex].type).toBe('pointerdown')
    expect(records[downIndex + 1].type).toBe('mousedown')
    expect(records.slice(-2).map(({ type }) => type)).toEqual(['pointerup', 'mouseup'])
    expect(records.filter(({ type }) => type === 'pointermove')).toHaveLength(8)
    expect(records.filter(({ type }) => type === 'pointermove').at(-1)?.targetId).toBe('target')
    // 移动事件按坐标命中目标，否则页面无法从 event.target 判断落点
    expect(records.some(({ type, targetId }) => type === 'pointerover' && targetId === 'target')).toBe(true)
    expect(records.some(({ type }) => ['click', 'dragstart', 'drop'].includes(type))).toBe(false)

    const down = records.find(({ type }) => type === 'pointerdown')?.event as MouseEvent
    const move = records.find(({ type }) => type === 'pointermove')?.event as MouseEvent
    const up = records.find(({ type }) => type === 'pointerup')?.event as MouseEvent
    expect([down.clientX, down.clientY, down.buttons]).toEqual([40, 40, 1])
    expect(move.buttons).toBe(1)
    expect([up.clientX, up.clientY, up.buttons]).toEqual([230, 50, 0])
  })

  it('honours explicit HTML5 mode without also sending pointer events', async () => {
    mountElements(
      '<button id="source" aria-label="Source">Source</button>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    const { sourceRef, targetRef } = await readRefs()
    const records = recordEvents(['dragstart', 'drop', 'pointerdown'])

    const result = successfulDrag(await runDrag({ sourceRef, targetRef, mode: 'html5' }))

    expect(result.mode).toBe('html5')
    expect(records.filter(({ type }) => type === 'dragstart')).toHaveLength(1)
    expect(records.filter(({ type }) => type === 'drop')).toHaveLength(1)
    expect(records.some(({ type }) => type === 'pointerdown')).toBe(false)
  })

  it('shares DataTransfer and returns re-parenting evidence for HTML5 drop', async () => {
    const { source, target } = mountElements(
      '<div id="source" draggable="true" aria-label="Source">Source</div>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    target.addEventListener('dragover', (event) => event.preventDefault())
    target.addEventListener('drop', (event) => {
      event.preventDefault()
      target.appendChild(source)
    })
    const { sourceRef, targetRef } = await readRefs()
    const records = recordEvents(['dragstart', 'drag', 'dragenter', 'dragover', 'drop', 'dragend'])

    const result = successfulDrag(await runDrag({ sourceRef, targetRef, mode: 'auto' }))

    expect(result.mode).toBe('html5')
    expect(result.changes).toContain('source.parent')
    expect(result.changes).toContain('target.children')
    expect(result.after.source.parentRef).not.toBe(result.before.source.parentRef)
    expect(result.after.target.childElementCount).toBe(1)

    const sequence = records.map(({ type }) => type)
    expect(sequence.indexOf('dragstart')).toBeLessThan(sequence.indexOf('dragenter'))
    expect(sequence.indexOf('dragenter')).toBeLessThan(sequence.indexOf('dragover'))
    expect(sequence.indexOf('dragover')).toBeLessThan(sequence.indexOf('drop'))
    expect(sequence.indexOf('drop')).toBeLessThan(sequence.lastIndexOf('dragend'))
    const transfers = records.map(({ event }) => (event as DragEvent).dataTransfer)
    expect(new Set(transfers).size).toBe(1)
    expect(transfers[0]?.getData('text/plain')).toBe('Source')
  })

  it('dispatches HTML5 events from the closest draggable ancestor', async () => {
    mountElements(
      '<div id="drag-root" draggable="true"><button id="source" aria-label="Source">Source</button></div>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    const { sourceRef, targetRef } = await readRefs()
    const records = recordEvents(['dragstart'])

    const result = successfulDrag(await runDrag({ sourceRef, targetRef }))

    expect(result.mode).toBe('html5')
    expect(records).toHaveLength(1)
    expect(records[0].targetId).toBe('drag-root')
  })

  it('stops a cancelled dragstart without dropping or falling back to pointer', async () => {
    const { source } = mountElements(
      '<div id="source" draggable="true" aria-label="Source">Source</div>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    source.addEventListener('dragstart', (event) => event.preventDefault())
    const { sourceRef, targetRef } = await readRefs()
    const records = recordEvents(['drop', 'pointerdown', 'dragend'])

    const response = await runDrag({ sourceRef, targetRef })

    expect(response.ok).toBe(false)
    if (response.ok) return
    expect(response.error.code).toBe('execution_failed')
    expect(records.some(({ type }) => type === 'drop' || type === 'pointerdown')).toBe(false)
    expect(records.filter(({ type }) => type === 'dragend')).toHaveLength(1)
  })

  it('returns disconnection evidence when drop removes the source', async () => {
    const { source, target } = mountElements(
      '<div id="source" draggable="true" aria-label="Source">Source</div>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    target.addEventListener('drop', () => source.remove())
    const { sourceRef, targetRef } = await readRefs()

    const result = successfulDrag(await runDrag({ sourceRef, targetRef }))

    expect(result.after.source).toEqual({ connected: false })
    expect(result.changes).toContain('source.connected')
    expect(result.changes).not.toContain('source.parent')
  })

  it('stops on a mid-action stale target and cleans up the active pointer', async () => {
    const { source, target } = mountElements(
      '<button id="source" aria-label="Source">Source</button>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    let removed = false
    source.addEventListener('pointermove', () => {
      if (!removed) {
        removed = true
        target.remove()
      }
    })
    const { sourceRef, targetRef } = await readRefs()
    const records = recordEvents(['pointercancel', 'pointerup', 'mouseup'])

    const response = await runDrag({ sourceRef, targetRef })

    expect(response.ok).toBe(false)
    if (response.ok) return
    expect(response.error.code).toBe('stale_element')
    expect(records.filter(({ type }) => type === 'pointercancel')).toHaveLength(1)
    expect(records.filter(({ type }) => type === 'pointerup')).toHaveLength(0)
    const cleanup = records.find(({ type }) => type === 'mouseup')?.event as MouseEvent
    expect(cleanup.buttons).toBe(0)
  })

  it('rejects the same source and target before dispatching events', async () => {
    mountElements(
      '<button id="source" aria-label="Source">Source</button>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    const { sourceRef, targetRef } = await readRefs()
    const records = recordEvents(['pointerdown', 'dragstart'])

    const response = await runDrag({ sourceRef, targetRef: sourceRef })

    expect(response.ok).toBe(false)
    if (response.ok) return
    expect(response.error.code).toBe('invalid_args')
    expect(records).toHaveLength(0)
    expect(targetRef).not.toBe(sourceRef)
  })

  it('scrolls an initially offscreen target into view before finishing', async () => {
    const { target } = mountElements(
      '<button id="source" aria-label="Source">Source</button>',
      '<button id="target" aria-label="Target">Target</button>',
    )
    setRect(target, { left: 200, top: 1000, width: 60, height: 60 })
    const scroll = vi.fn(() => {
      setRect(target, { left: 200, top: 100, width: 60, height: 60 })
    })
    target.scrollIntoView = scroll
    const { sourceRef, targetRef } = await readRefs()

    const result = successfulDrag(await runDrag({ sourceRef, targetRef }))

    expect(scroll).toHaveBeenCalled()
    expect(result.end).toEqual({ x: 230, y: 130 })
    expect(result.changes).toContain('target.bounds')
  })
})
