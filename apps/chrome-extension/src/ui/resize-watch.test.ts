import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchResize } from './resize-watch'

/** 手动驱动的 ResizeObserver 替身：trigger() 模拟浏览器派发一次通知 */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  readonly observed: Element[] = []
  private readonly callback: ResizeObserverCallback

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    FakeResizeObserver.instances.push(this)
  }

  observe(target: Element): void {
    this.observed.push(target)
  }

  unobserve(target: Element): void {
    const index = this.observed.indexOf(target)
    if (index >= 0) this.observed.splice(index, 1)
  }

  disconnect(): void {
    this.observed.length = 0
  }

  trigger(): void {
    this.callback([], this as unknown as ResizeObserver)
  }
}

// rAF 队列：测试里手动推进一帧，避免依赖真实计时器
let frameQueue: Map<number, FrameRequestCallback>
let nextFrameId: number

function flushFrame(): void {
  const pending = [...frameQueue.entries()]
  frameQueue.clear()
  for (const [, callback] of pending) callback(0)
}

beforeEach(() => {
  FakeResizeObserver.instances = []
  frameQueue = new Map()
  nextFrameId = 1
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
    const id = nextFrameId++
    frameQueue.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
    frameQueue.delete(id)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const target = {} as Element

describe('watchResize', () => {
  it('挂载时立即测量并应用一次', () => {
    const applied: number[] = []
    watchResize({ targets: [target], measure: () => 120, apply: (value) => applied.push(value) })

    expect(applied).toEqual([120])
  })

  it('观察所有传入的元素', () => {
    const second = {} as Element
    watchResize({ targets: [target, second], measure: () => 0, apply: () => {} })

    expect(FakeResizeObserver.instances[0].observed).toEqual([target, second])
  })

  it('同一帧内的多次通知合并成一个 rAF，只应用最新值', () => {
    let width = 100
    const applied: number[] = []
    watchResize({ targets: [target], measure: () => width, apply: (value) => applied.push(value) })
    const observer = FakeResizeObserver.instances[0]

    width = 200
    observer.trigger()
    width = 300
    observer.trigger()

    // 通知阶段不应用任何东西，也不逐条排队
    expect(applied).toEqual([100])
    expect(frameQueue.size).toBe(1)

    flushFrame()
    expect(applied).toEqual([100, 300])
  })

  it('测量值没变时不重复应用', () => {
    let width = 100
    const applied: number[] = []
    watchResize({ targets: [target], measure: () => width, apply: (value) => applied.push(value) })
    const observer = FakeResizeObserver.instances[0]

    observer.trigger()
    flushFrame()

    expect(applied).toEqual([100])
  })

  it('applyInitial: false 只记基线，第一次真正的变化才应用', () => {
    let width = 240
    const applied: number[] = []
    watchResize({
      targets: [target],
      measure: () => width,
      apply: (value) => applied.push(value),
      applyInitial: false,
    })
    const observer = FakeResizeObserver.instances[0]

    expect(applied).toEqual([])

    observer.trigger()
    flushFrame()
    expect(applied).toEqual([])

    width = 300
    observer.trigger()
    flushFrame()
    expect(applied).toEqual([300])
  })

  it('卸载时取消挂起的帧并断开观察，之后的通知不再应用', () => {
    let width = 100
    const applied: number[] = []
    const stop = watchResize({
      targets: [target],
      measure: () => width,
      apply: (value) => applied.push(value),
    })
    const observer = FakeResizeObserver.instances[0]

    width = 200
    observer.trigger()
    expect(frameQueue.size).toBe(1)

    stop()
    expect(frameQueue.size).toBe(0)
    expect(observer.observed).toEqual([])

    flushFrame()
    expect(applied).toEqual([100])
  })
})
