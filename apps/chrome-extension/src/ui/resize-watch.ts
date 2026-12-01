// 尺寸观察的收敛封装：ResizeObserver 只负责「报告变了」，测量和应用都推到下一帧。
//
// 直接用 ResizeObserver 有两个坑：
// 1. 在回调里同步 setState 或改内联样式，会让被观察元素在「派发通知的同一帧」里
//    再次改变尺寸。浏览器的防死循环机制会把这种「本帧没派发完的通知」报成
//    "ResizeObserver loop completed with undelivered notifications"，并留到下一帧补发。
//    对数据和功能没有影响，但会刷控制台，而且本来一帧能收敛的布局会跨几帧才稳定
//    （用户能看到的抖动就是这么来的）。
// 2. 拖动面板、流式追加内容时的亚像素变化会连续触发回调，其中大部分测量值根本没变，
//    白白重渲染。
//
// 这里把「测量 → 应用」整体挪进下一帧的 requestAnimationFrame，同一帧内多次通知只跑一次，
// 并且测量值没变就不应用。写操作因此离开了通知派发阶段，上面两个问题一起消失。

export interface ResizeWatchOptions {
  /** 需要观察的元素：其中任何一个尺寸变化都触发一次重新测量 */
  targets: readonly Element[]
  /** 同步读取当前尺寸，返回值必须是可直接比较的标量（px 数、布尔量等） */
  measure: () => number
  /** 尺寸变化后的处理，在下一帧的 rAF 里执行，不会在通知派发阶段写布局 */
  apply: (value: number) => void
  /**
   * 挂载时是否立即测量并应用一次，默认 true。
   * 传 false 时只把当前值记为基线，等价于「等第一次真正的尺寸变化再动」
   * （用于那些挂载时已经由别的 effect 初始化过、不需要再写一次的场景）。
   */
  applyInitial?: boolean
}

/**
 * 开始观察，返回取消函数。组件卸载时必须调用，否则挂起的 rAF 会在卸载后写状态。
 */
export function watchResize({
  targets,
  measure,
  apply,
  applyInitial = true,
}: ResizeWatchOptions): () => void {
  let frame: number | null = null
  let baseline: number | null = null
  let disposed = false

  // 一帧跑一次：回调里只置位，真正的测量和应用都在这里
  const flush = (): void => {
    frame = null
    if (disposed) return
    const value = measure()
    if (value === baseline) return
    baseline = value
    apply(value)
  }

  // 同一帧内的多次通知共享一个 rAF，避免逐条通知排队渲染
  const schedule = (): void => {
    if (disposed || frame !== null) return
    frame = requestAnimationFrame(flush)
  }

  const observer = new ResizeObserver(schedule)
  for (const target of targets) observer.observe(target)

  if (applyInitial) flush()
  else baseline = measure()

  return () => {
    disposed = true
    observer.disconnect()
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
  }
}
