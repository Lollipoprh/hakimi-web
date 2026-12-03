// 扩展内部共享类型和常量
// 跨模块引用：Side Panel / Background / Content Script 都可以从这里导入

import type { BrowserAction } from 'browser-tools'

// Agent 任务状态枚举（阶段 6 完善生命周期管理）
export type TaskStatus =
  | 'idle'
  | 'running'
  | 'waiting_for_approval'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

// 扩展内部消息类型（Service Worker 消息路由协议）
export interface ExtensionMessage {
  type: string
  payload?: unknown
}

// 消息类型常量
export const MESSAGE_TYPES = {
  // Browser Tools 消息（Side Panel -> Service Worker -> Content Script）
  GET_ACTIVE_TAB: 'browser-tools:get_active_tab',
  GET_PAGE_SNAPSHOT: 'browser-tools:get_page_snapshot',
  FIND_ELEMENTS: 'browser-tools:find_elements',
  LIST_PAGE_MEDIA: 'browser-tools:list_page_media',
  CLICK_ELEMENT: 'browser-tools:click_element',
  CLICK_ELEMENT_AT: 'browser-tools:click_element_at',
  HOVER_ELEMENT: 'browser-tools:hover_element',
  DRAG_ELEMENT: 'browser-tools:drag_element',
  FILL_INPUT: 'browser-tools:fill_input',
  SCROLL_PAGE: 'browser-tools:scroll_page',
  WAIT_FOR_ELEMENT: 'browser-tools:wait_for_element',
  VERIFY_ACTION: 'browser-tools:verify_action',
  NAVIGATE_TAB: 'browser-tools:navigate_tab',
  SELECT_OPTION: 'browser-tools:select_option',
  SET_ELEMENT_TEXT: 'browser-tools:set_element_text',
  SET_ELEMENT_ATTRIBUTE: 'browser-tools:set_element_attribute',
  SET_ELEMENT_STYLE: 'browser-tools:set_element_style',
  REMOVE_ELEMENT: 'browser-tools:remove_element',
  INSERT_ELEMENT: 'browser-tools:insert_element',
  LIST_TABS: 'browser-tools:list_tabs',
  NEW_TAB: 'browser-tools:new_tab',
  SWITCH_TAB: 'browser-tools:switch_tab',
  CLOSE_TAB: 'browser-tools:close_tab',
  /** Service Worker 探测标签页里是否已有可用的 Content Script */
  PING: 'browser-tools:ping',

  // 权限消息
  REQUEST_HOST_PERMISSION: 'permissions:request_host',

  // 媒体字节抓取（Side Panel -> Service Worker）：跨域下载图片并转 data URL
  FETCH_MEDIA_BYTES: 'media:fetch_bytes',

  // 网络能力（Side Panel -> Service Worker）
  // 采集开关：Service Worker 收到后立即开始/停止写入缓冲
  NETWORK_CAPTURE_START: 'network:capture_start',
  NETWORK_CAPTURE_STOP: 'network:capture_stop',
  // 查询 / 清空已捕获的请求元数据
  NETWORK_GET_CAPTURED: 'network:get_captured',
  NETWORK_CLEAR_CAPTURED: 'network:clear_captured',
  // 主动发起 HTTP 请求；abort 用于任务取消时中断仍在进行的请求
  NETWORK_HTTP_REQUEST: 'network:http_request',
  NETWORK_HTTP_ABORT: 'network:http_abort',

  // 区域截图：Side Panel -> Service Worker -> Content Script，
  // Content Script 选完区域后把结果广播给 Side Panel
  START_REGION_SELECTION: 'capture:start_region',
  CAPTURE_VISIBLE_TAB: 'capture:visible_tab',
  REGION_SELECTION_RESULT: 'capture:region_result',

  // 配置消息
  GET_PROVIDER_CONFIG: 'config:get_provider',
  SAVE_PROVIDER_CONFIG: 'config:save_provider',

  // 右键菜单 -> Side Panel：请求就地翻译当前页面
  TRANSLATE_PAGE_REQUEST: 'translate:page',

  // 右键菜单 -> Side Panel：把页面选中内容插入输入框
  ADD_SELECTION_REQUEST: 'selection:add',
} as const

/** 视口坐标系（CSS px）下的矩形，用于区域截图 */
export interface RegionRect {
  x: number
  y: number
  width: number
  height: number
}

/** Content Script 选完区域后广播给 Side Panel 的结果 */
export interface RegionSelectionResult {
  requestId: string
  cancelled: boolean
  rect?: RegionRect
  dpr?: number
}

/** 工具动作 -> 消息类型，避免在两处硬编码字符串 */
export const BROWSER_ACTION_MESSAGE_TYPES: Record<BrowserAction, string> = {
  get_active_tab: MESSAGE_TYPES.GET_ACTIVE_TAB,
  get_page_snapshot: MESSAGE_TYPES.GET_PAGE_SNAPSHOT,
  find_elements: MESSAGE_TYPES.FIND_ELEMENTS,
  list_page_media: MESSAGE_TYPES.LIST_PAGE_MEDIA,
  click_element: MESSAGE_TYPES.CLICK_ELEMENT,
  click_element_at: MESSAGE_TYPES.CLICK_ELEMENT_AT,
  hover_element: MESSAGE_TYPES.HOVER_ELEMENT,
  drag_element: MESSAGE_TYPES.DRAG_ELEMENT,
  fill_input: MESSAGE_TYPES.FILL_INPUT,
  scroll_page: MESSAGE_TYPES.SCROLL_PAGE,
  wait_for_element: MESSAGE_TYPES.WAIT_FOR_ELEMENT,
  verify_action: MESSAGE_TYPES.VERIFY_ACTION,
  navigate_tab: MESSAGE_TYPES.NAVIGATE_TAB,
  select_option: MESSAGE_TYPES.SELECT_OPTION,
  set_element_text: MESSAGE_TYPES.SET_ELEMENT_TEXT,
  set_element_attribute: MESSAGE_TYPES.SET_ELEMENT_ATTRIBUTE,
  set_element_style: MESSAGE_TYPES.SET_ELEMENT_STYLE,
  remove_element: MESSAGE_TYPES.REMOVE_ELEMENT,
  insert_element: MESSAGE_TYPES.INSERT_ELEMENT,
  list_tabs: MESSAGE_TYPES.LIST_TABS,
  new_tab: MESSAGE_TYPES.NEW_TAB,
  switch_tab: MESSAGE_TYPES.SWITCH_TAB,
  close_tab: MESSAGE_TYPES.CLOSE_TAB,
}
