// 页面动作协议：Side Panel 与 Service Worker / Content Script 之间的唯一约定
// 该包不直接调用 chrome API，传输层由宿主（Chrome 扩展）注入，便于测试与复用

import type { ToolErrorCode } from 'agent-core'

export type BrowserAction =
  | 'get_active_tab'
  | 'get_page_snapshot'
  | 'find_elements'
  | 'list_page_media'
  | 'click_element'
  | 'click_element_at'
  | 'hover_element'
  | 'drag_element'
  | 'fill_input'
  | 'scroll_page'
  | 'wait_for_element'
  | 'verify_action'
  | 'navigate_tab'
  | 'select_option'
  | 'set_element_text'
  | 'set_element_attribute'
  | 'set_element_style'
  | 'remove_element'
  | 'insert_element'
  | 'list_tabs'
  | 'new_tab'
  | 'switch_tab'
  | 'close_tab'

export interface BrowserToolRequest {
  action: BrowserAction
  args: Record<string, unknown>
  /** 任务绑定的标签页；缺省时由 Service Worker 解析当前活动标签页 */
  tabId?: number
}

export type BrowserToolResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: { code: ToolErrorCode; message: string } }

export interface BrowserToolTransport {
  send<T = unknown>(request: BrowserToolRequest): Promise<BrowserToolResponse<T>>
  /**
   * 标签页管理工具改变任务绑定后同步给传输层。
   * 传输层未实现时，后续调用仍会使用初始标签页。
   */
  setTabId?(tabId: number | undefined): void
}

export interface ActiveTabInfo {
  tabId: number
  title: string
  url: string
}

/** 页面元素的稳定引用：仅本次页面快照内有效，页面导航后必然失效 */
export interface ElementSummary {
  ref: string
  tag: string
  role: string
  name: string
  text?: string
  type?: string
  href?: string
  /** 图片/视频的原始 src 属性（可能为懒加载占位） */
  src?: string
  /** 图片/视频实际加载的地址；响应式图片优先用这个 */
  currentSrc?: string
  /** 视频封面地址 */
  poster?: string
  width?: number
  height?: number
  disabled?: boolean
}

/** 页面上的一个媒体元素（图片 / 视频 / 音频 / canvas） */
export interface PageMediaItem extends ElementSummary {
  kind: 'image' | 'video' | 'canvas'
  /** 媒体自然尺寸；canvas 为画布像素尺寸 */
  naturalWidth?: number
  naturalHeight?: number
  alt?: string
  /** 是否在视口内可见 */
  visible: boolean
}

export interface ListPageMediaResult {
  items: PageMediaItem[]
  /** 匹配到的媒体总数（可能大于返回条数） */
  total: number
  truncated: boolean
}

export interface PageSnapshot {
  url: string
  title: string
  text: string
  textTruncated: boolean
  elements: ElementSummary[]
  elementCount: number
  elementsTruncated: boolean
  scroll: {
    y: number
    height: number
    viewportHeight: number
  }
}

export interface FindElementsResult {
  matches: ElementSummary[]
  total: number
}

export interface ClickResult {
  ref: string
  tag: string
  name: string
  url: string
  title: string
}

/** 按元素内相对坐标点击的结果 */
export interface ClickAtResult {
  ref: string
  tag: string
  name: string
  /** 请求点击的相对坐标（相对于元素左上角，CSS px） */
  offsetX: number
  offsetY: number
  /** 实际命中的元素标签（可能是目标元素或其后代） */
  hitTag: string
  /** 实际命中的元素可访问名称 */
  hitName: string
  url: string
  title: string
}

/** 悬浮元素的结果 */
export interface HoverResult {
  ref: string
  tag: string
  name: string
  /** 实际命中的元素标签（可能是目标元素或其后代） */
  hitTag: string
  /** 实际命中的元素可访问名称 */
  hitName: string
  url: string
  title: string
}

export type DragMode = 'pointer' | 'html5'

export interface DragPoint {
  x: number
  y: number
}

export interface DragBounds extends DragPoint {
  width: number
  height: number
}

export interface DragElementState {
  connected: boolean
  /** 文档坐标；节点断开后省略几何与结构字段 */
  bounds?: DragBounds
  parentRef?: string
  siblingIndex?: number
  childElementCount?: number
}

export type DragChange =
  | 'source.connected'
  | 'source.bounds'
  | 'source.parent'
  | 'source.order'
  | 'target.connected'
  | 'target.bounds'
  | 'target.parent'
  | 'target.order'
  | 'target.children'

export interface DragResult {
  sourceRef: string
  targetRef: string
  mode: DragMode
  sourceTag: string
  sourceName: string
  targetTag: string
  targetName: string
  /** 视口 CSS 坐标 */
  start: DragPoint
  end: DragPoint
  before: { source: DragElementState; target: DragElementState }
  after: { source: DragElementState; target: DragElementState }
  changes: DragChange[]
  url: string
  title: string
}

/**
 * 输入注入采用的写入策略。
 * insert-text-command 走浏览器原生编辑命令（可信事件），其余为兜底路径。
 */
export type FillStrategy =
  | 'insert-text-command'
  | 'native-value-setter'
  | 'instance-value-setter'
  | 'select-value'

export interface FillResult {
  ref: string
  tag: string
  name: string
  /** 回读到的实际字符数（按码点计），不再是入参长度 */
  valueLength: number
  /** 期望写入的字符数，供模型与回读值对比 */
  expectedLength: number
  strategy: FillStrategy
  /** 写入并经回读确认；未确认时工具会返回失败，不会走到这里 */
  committed: boolean
  /** HTML5 约束校验是否通过；非表单控件恒为 true */
  validityValid: boolean
  validationMessage?: string
  submitted: boolean
}

export interface ScrollResult {
  y: number
  height: number
  viewportHeight: number
}

export interface WaitResult {
  element: ElementSummary
}

export interface VerifyResult {
  url: string
  title: string
  matched: string[]
}

export interface NavigateResult {
  tabId: number
  url: string
  title: string
}

export interface SelectResult {
  ref: string
  tag: string
  name: string
  selectedValue: string
  selectedLabel: string
  optionCount: number
  /** 选择后回读确认；页面立即改回原值时可能为 false */
  committed: boolean
  url: string
}

/** DOM 修改类工具的公共字段：操作目标与操作后的页面地址 */
export interface MutationTarget {
  ref: string
  tag: string
  name: string
  url: string
}

export interface SetTextResult extends MutationTarget {
  /** 修改前的文本（截断预览） */
  previousText: string
  /** 修改后回读到的文本（截断预览） */
  text: string
  changed: boolean
}

export interface SetAttributeResult extends MutationTarget {
  attribute: string
  previousValue: string | null
  /** 回读到的属性值；移除属性时为 null */
  value: string | null
}

export interface SetStyleResult extends MutationTarget {
  /** 实际写入的样式声明 */
  applied: Record<string, string>
  /** 写入后从计算样式回读到的值，用于确认页面没有覆盖 */
  computed: Record<string, string>
}

export type RemoveMode = 'remove' | 'hide'

export interface RemoveElementResult extends MutationTarget {
  mode: RemoveMode
  removed: boolean
  /** 隐藏模式下回读可见性；删除模式恒为 false */
  stillVisible: boolean
}

export type InsertPosition = 'before' | 'after' | 'prepend' | 'append'

export interface InsertElementResult extends MutationTarget {
  position: InsertPosition
  /** 实际插入的元素个数（经过消毒后） */
  insertedCount: number
  /** 插入内容中的文本预览 */
  text: string
}

/** 标签页摘要：仅暴露定位所需字段，不含 DOM 内容 */
export interface TabSummary {
  tabId: number
  title: string
  url: string
  active: boolean
}

export interface TabsListResult {
  tabs: TabSummary[]
  total: number
  truncated: boolean
}

export interface TabOpenResult {
  tabId: number
  url: string
  title: string
  /** 新标签页是否已成为任务绑定页 */
  active: boolean
}

export interface SwitchTabResult {
  tabId: number
  url: string
  title: string
}

export interface CloseTabResult {
  closedTabId: number
}
