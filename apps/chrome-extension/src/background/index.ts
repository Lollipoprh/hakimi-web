// Service Worker（后台脚本）——Manifest V3 扩展的核心后台进程
// 职责：标签页管理、权限校验、Content Script 注入、消息路由
// 注意：Service Worker 是事件驱动的，Chrome 会在 30 秒无事件后挂起它
//       不能在此运行长循环；Agent Loop 跑在 Side Panel

import type { ToolErrorCode } from 'agent-core'
import type {
  ActiveTabInfo,
  BrowserAction,
  BrowserToolResponse,
  CloseTabResult,
  NavigateResult,
  SwitchTabResult,
  TabOpenResult,
  TabsListResult,
  TabSummary,
} from 'browser-tools'
import { BROWSER_ACTION_MESSAGE_TYPES, MESSAGE_TYPES } from '../shared/index'
import { originPatternFromUrl } from '../shared/permissions'
import { startRegionOverlay } from './region-overlay'
import { type CapturedResourceType } from '../shared/network-types'
import { sniffImageMime } from '../shared/image-magic'
import { saveMediaRecords } from '../shared/media-store'
import { installNetworkCapture, type CaptureQuery } from './network-capture'
import { executeHttpRequest, toBase64, type ImageSaveInput } from './http-executor'
import {
  PENDING_TRANSLATE_REQUEST_KEY,
  TRANSLATE_PAGE_MENU_ID,
  resolveBrowserLanguage,
  type TranslatePageRequest,
} from '../shared/translation'
import {
  ADD_SELECTION_MENU_ID,
  PENDING_SELECTION_REQUEST_KEY,
  type AddSelectionRequest,
} from '../shared/selection'
import { readSelection } from './selection-text'

// 阶段 1：点击工具栏图标时，打开当前活动标签页的 Side Panel
// Side Panel 需要 Chrome 114+，且需要 sidePanel 权限
// chrome://、chrome-extension:// 等受保护页面无法注入 Content Script，
// 也无法可靠地绑定 Side Panel 到 tabId，直接跳过
chrome.action.onClicked.addListener(async (tab) => {
  try {
    const canBindTab =
      tab.id !== undefined &&
      tab.url &&
      !tab.url.startsWith('chrome://') &&
      !tab.url.startsWith('chrome-extension://') &&
      !tab.url.startsWith('chrome-remote-desktop://') &&
      !tab.url.startsWith('edge://')

    if (canBindTab) {
      await chrome.sidePanel.open({ tabId: tab.id! })
    } else {
      console.warn(
        '[background] 当前页面不支持绑定 Side Panel:',
        tab.url ?? '(未知 URL)',
      )
    }
  } catch (error) {
    console.error('[background] 打开 Side Panel 失败:', error)
  }
})

// ---------------------------------------------------------------------------
// 右键菜单：翻译当前页面
// 菜单在安装/更新时创建；点击后先打开 Side Panel（需用户手势），
// 再把请求写入 session storage 并广播，尚未加载的面板启动后会消费该请求。
// ---------------------------------------------------------------------------

const TRANSLATE_MENU_TITLE_FALLBACK = '翻译当前页面(WebChatHelper)'
const ADD_SELECTION_MENU_TITLE_FALLBACK = '添加到 Web Chat Helper'

/** 创建右键菜单；已有同 id 菜单时忽略 duplicate 错误 */
function createContextMenu(
  id: string,
  title: string,
  contexts: chrome.contextMenus.ContextType[],
): void {
  chrome.contextMenus.create(
    {
      id,
      title,
      contexts,
      // 受保护页面无法注入脚本，菜单只在可操作的 http(s) 页面出现
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    },
    () => {
      const error = chrome.runtime.lastError
      if (error && !error.message?.includes('duplicate')) {
        console.warn(`[background] 创建右键菜单 ${id} 失败:`, error.message)
      }
    },
  )
}

chrome.runtime.onInstalled.addListener(() => {
  createContextMenu(
    TRANSLATE_PAGE_MENU_ID,
    chrome.i18n.getMessage('contextMenuTranslatePage') || TRANSLATE_MENU_TITLE_FALLBACK,
    ['page'],
  )
  createContextMenu(
    ADD_SELECTION_MENU_ID,
    chrome.i18n.getMessage('contextMenuAddSelection') || ADD_SELECTION_MENU_TITLE_FALLBACK,
    ['selection'],
  )
})

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === TRANSLATE_PAGE_MENU_ID) {
    void requestPageTranslation(tab)
    return
  }
  if (info.menuItemId === ADD_SELECTION_MENU_ID) {
    void addSelectionToPanel(info, tab)
  }
})

async function requestPageTranslation(tab?: chrome.tabs.Tab): Promise<void> {
  const tabId = tab?.id
  if (tabId === undefined) return

  // sidePanel.open 必须在用户手势中调用，因此放在所有 await 之前
  let panelOpened = false
  try {
    await chrome.sidePanel.open({ tabId })
    panelOpened = true
  } catch (error) {
    console.warn('[background] 打开 Side Panel 失败:', error)
  }

  const request: TranslatePageRequest = {
    id: crypto.randomUUID(),
    tabId,
    windowId: tab?.windowId,
    language: resolveBrowserLanguage(),
    createdAt: Date.now(),
  }

  if (panelOpened) {
    try {
      await chrome.storage.session.set({ [PENDING_TRANSLATE_REQUEST_KEY]: request })
    } catch (error) {
      console.warn('[background] 暂存翻译请求失败:', error)
    }
  }

  try {
    await chrome.runtime.sendMessage({
      type: MESSAGE_TYPES.TRANSLATE_PAGE_REQUEST,
      payload: request,
    })
  } catch {
    // 没有接收方说明 Side Panel 尚未加载；session storage 中的请求会在加载后消费
  }
}

/**
 * 右键「添加到 Web Chat Helper」：把选中内容交给 Side Panel 输入框。
 * 已打开的面板通过广播消息追加到当前会话；未打开时先打开面板，
 * 请求留在 session storage，面板启动后新建会话再插入。两种路径都不自动发送。
 */
async function addSelectionToPanel(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab,
): Promise<void> {
  const tabId = tab?.id
  if (tabId === undefined) return

  // 时间戳在打开面板之前取：面板据此判断自己是「早已打开」还是「这次才打开」
  const id = crypto.randomUUID()
  const createdAt = Date.now()

  // sidePanel.open 必须在用户手势中、await 之前调用；面板已打开时只是聚焦
  try {
    await chrome.sidePanel.open({ tabId })
  } catch (error) {
    console.warn('[background] 打开 Side Panel 失败:', error)
  }

  const selection = await resolveSelection(tabId, info.selectionText)
  if (!selection.text && selection.imageUrls.length === 0) return

  const request: AddSelectionRequest = {
    id,
    tabId,
    windowId: tab?.windowId,
    text: selection.text,
    imageUrls: selection.imageUrls,
    createdAt,
  }

  // 先落盘再广播：已打开的面板消费消息并清掉暂存；未打开的面板启动后消费暂存
  try {
    await chrome.storage.session.set({ [PENDING_SELECTION_REQUEST_KEY]: request })
  } catch (error) {
    console.warn('[background] 暂存选中内容失败:', error)
  }

  try {
    await chrome.runtime.sendMessage({
      type: MESSAGE_TYPES.ADD_SELECTION_REQUEST,
      payload: request,
    })
  } catch {
    // 没有接收方说明 Side Panel 尚未加载；session storage 中的请求会在加载后消费
  }
}

/**
 * 读取完整选区：右键菜单自带的 selectionText 会被 Chrome 截断，
 * 优先注入页面读取文本与选中范围内的图片地址；
 * 受保护页面或未授权站点失败时退回菜单文本（此时没有图片地址）。
 */
async function resolveSelection(
  tabId: number,
  fallback: string | undefined,
): Promise<{ text: string; imageUrls: string[] }> {
  const fallbackText = typeof fallback === 'string' ? fallback.trim() : ''
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: readSelection,
    })
    const result = injection?.result
    if (isPlainObject(result)) {
      const text = typeof result.text === 'string' ? result.text.trim() : ''
      const imageUrls = Array.isArray(result.imageUrls)
        ? result.imageUrls.filter(
            (item): item is string => typeof item === 'string' && /^https?:\/\//i.test(item),
          )
        : []
      if (text || imageUrls.length > 0) return { text, imageUrls }
    }
  } catch {
    // 无法注入时使用菜单提供的文本
  }
  return { text: fallbackText, imageUrls: [] }
}

// ---------------------------------------------------------------------------
// Browser Tools 消息路由
// Side Panel -> Service Worker（权限/注入/标签页）-> Content Script（DOM 操作）
// ---------------------------------------------------------------------------

const ACTION_BY_MESSAGE_TYPE: Record<string, BrowserAction> = {}
for (const [action, type] of Object.entries(BROWSER_ACTION_MESSAGE_TYPES)) {
  ACTION_BY_MESSAGE_TYPE[type] = action as BrowserAction
}

const RESTRICTED_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'chrome-search://',
  'chrome-untrusted://',
  'devtools://',
  'edge://',
  'about:',
  'view-source:',
  'file://',
]

const RESTRICTED_HOSTS = new Set(['chrome.google.com', 'chromewebstore.google.com'])

const TOOL_ERROR_CODES: readonly string[] = [
  'unknown_tool',
  'invalid_json',
  'invalid_args',
  'duplicate_call',
  'timeout',
  'cancelled',
  'not_authorized',
  'unsupported_page',
  'element_not_found',
  'stale_element',
  'execution_failed',
  'needs_confirmation',
] satisfies ToolErrorCode[]

// 页面请求观察：监听器必须常驻注册（handler 首行判断开关），
// 冷启动时由该调用恢复开关与上次会话的缓冲
const networkCapture = installNetworkCapture()

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isPlainObject(message) || typeof message.type !== 'string') return undefined

  // 媒体字节抓取：扩展页面（有 host_permissions）代为跨域下载，
  // Content Script 受页面 CORS 限制，不能承担这一步
  if (message.type === MESSAGE_TYPES.FETCH_MEDIA_BYTES) {
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined
    const payload = isPlainObject(message.payload) ? message.payload : {}
    void fetchMediaBytes(payload).then(sendResponse)
    return true
  }

  // 区域截图：Side Panel 发起选区，Content Script 选完后自行广播结果
  if (message.type === MESSAGE_TYPES.START_REGION_SELECTION) {
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined
    const payload = isPlainObject(message.payload) ? message.payload : {}
    void startRegionSelection(payload).then(sendResponse)
    return true
  }

  // 区域截图第二步：Content Script 隐藏遮罩后，由扩展页面请求截取当前可见区域
  if (message.type === MESSAGE_TYPES.CAPTURE_VISIBLE_TAB) {
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined
    const payload = isPlainObject(message.payload) ? message.payload : {}
    void captureVisibleTab(payload).then(sendResponse)
    return true
  }

  // 网络能力：只接受扩展页面（Side Panel）发起的调用，
  // Content Script / 网页不能自行触发采集或主动请求
  if (isNetworkMessageType(message.type)) {
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined
    const payload = isPlainObject(message.payload) ? message.payload : {}
    handleNetworkMessage(message.type, payload, sendResponse)
    return true
  }

  const action = ACTION_BY_MESSAGE_TYPE[message.type]
  if (!action) return undefined

  // 只接受扩展页面（Side Panel / 设置页）的请求：
  // 网页里的 Content Script 不能自行发起浏览器工具调用，避免网页提升权限
  if (sender.id !== chrome.runtime.id || sender.tab) return undefined

  const payload = isPlainObject(message.payload) ? message.payload : {}
  const args = isPlainObject(payload.args) ? payload.args : {}
  const tabId = typeof payload.tabId === 'number' ? payload.tabId : undefined

  void handleAction(action, args, tabId).then(sendResponse)
  return true
})

async function handleAction(
  action: BrowserAction,
  args: Record<string, unknown>,
  tabId: number | undefined,
): Promise<BrowserToolResponse<unknown>> {
  // 标签页管理动作由 Service Worker 直接执行：不读取页面内容，也不要求站点授权。
  // 放在 resolveTab 之前，保证绑定页被关闭后仍能新建/切换到可用标签页。
  if (action === 'list_tabs') return listTabs(tabId)
  if (action === 'new_tab') return createTab(tabId, args)
  if (action === 'switch_tab') return switchTab(tabId, args)
  if (action === 'close_tab') return closeTab(tabId, args)

  let tab: chrome.tabs.Tab
  try {
    tab = await resolveTab(tabId)
  } catch (error) {
    return fail('execution_failed', `无法确定目标标签页：${describeError(error)}`)
  }

  if (action === 'get_active_tab') {
    const info: ActiveTabInfo = {
      tabId: tab.id ?? -1,
      title: tab.title ?? '',
      url: tab.url ?? '',
    }
    return { ok: true, data: info }
  }

  // 导航直接由 Service Worker 执行：不读取页面内容，因此不做当前站点权限校验；
  // 目标站点仍需单独授权，后续工具会返回 not_authorized 提示用户授权
  if (action === 'navigate_tab') {
    return navigateTab(tab, args)
  }

  const targetTabId = tab.id
  if (targetTabId === undefined) return fail('execution_failed', '目标标签页不可用')

  const url = tab.url ?? ''
  if (isRestrictedUrl(url)) {
    return fail('unsupported_page', `当前页面（${url || '未知地址'}）是受保护页面，无法读取或操作`)
  }

  const originPattern = originPatternFromUrl(url)
  if (!originPattern) {
    return fail('unsupported_page', `当前页面地址不受支持：${url || '(未知)'}`)
  }

  // 站点权限必须在用户手势中申请；这里只做校验，不触发弹窗
  let granted: boolean
  try {
    granted = await chrome.permissions.contains({ origins: [originPattern] })
  } catch (error) {
    return fail('execution_failed', `权限校验失败：${describeError(error)}`)
  }
  if (!granted) {
    return fail(
      'not_authorized',
      `尚未获得 ${originPattern} 的网页访问权限。请在侧边栏点击「授权当前站点」，然后重新发送任务`,
    )
  }

  try {
    await ensureContentScript(targetTabId)
  } catch (error) {
    return fail(
      'unsupported_page',
      `无法在当前页面注入脚本：${describeError(error)}。请确认页面已加载完成后重试`,
    )
  }

  let response: unknown
  try {
    response = await chrome.tabs.sendMessage(targetTabId, {
      type: BROWSER_ACTION_MESSAGE_TYPES[action],
      payload: { args },
    })
  } catch (error) {
    return fail('execution_failed', `页面脚本没有响应：${describeError(error)}`)
  }

  return normalizeContentResponse(response)
}

const NAVIGATE_TIMEOUT_MS = 20_000
const NAVIGATE_POLL_MS = 300

/**
 * 在任务标签页里打开一个绝对 http(s) 地址。
 * 只做导航，不读取页面内容；失败与超时都必须如实返回，不能把「已发出导航」当成「页面已就绪」。
 */
async function navigateTab(
  tab: chrome.tabs.Tab,
  args: Record<string, unknown>,
): Promise<BrowserToolResponse<NavigateResult>> {
  const tabId = tab.id
  if (tabId === undefined) return fail('execution_failed', '目标标签页不可用')

  const rawUrl = args.url
  const input = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!input) return fail('invalid_args', '缺少参数 url')

  let target: URL
  try {
    target = new URL(input)
  } catch {
    return fail('invalid_args', `url 不是合法的绝对地址：${input}`)
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return fail('invalid_args', `只支持 http 或 https 地址，收到 ${target.protocol}`)
  }

  try {
    await chrome.tabs.update(tabId, { url: target.href })
  } catch (error) {
    return fail('execution_failed', `导航失败：${describeError(error)}`)
  }

  if (args.wait_for_load === false) {
    return { ok: true, data: { tabId, url: target.href, title: '' } }
  }

  const loaded = await waitForTabComplete(tabId, NAVIGATE_TIMEOUT_MS)
  if (!loaded) {
    return fail(
      'timeout',
      `页面在 ${Math.round(NAVIGATE_TIMEOUT_MS / 1000)} 秒内未完成加载，请用 wait_for_element 或 verify_action 确认当前状态`,
    )
  }

  try {
    const updated = await chrome.tabs.get(tabId)
    return {
      ok: true,
      data: { tabId, url: updated.url ?? target.href, title: updated.title ?? '' },
    }
  } catch (error) {
    return fail('execution_failed', `读取标签页状态失败：${describeError(error)}`)
  }
}

/** 轮询等待标签页进入 complete 状态 */
async function waitForTabComplete(tabId: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const current = await chrome.tabs.get(tabId)
      if (current.status === 'complete') return true
    } catch {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, NAVIGATE_POLL_MS))
  }
  return false
}

const MAX_LISTED_TABS = 30

/**
 * 解析任务标签页；绑定页已被关闭时回退到当前窗口的活动标签页，
 * 让模型仍能通过标签页管理工具恢复工作。
 */
async function resolveTaskTab(tabId: number | undefined): Promise<chrome.tabs.Tab | undefined> {
  if (tabId !== undefined) {
    try {
      return await chrome.tabs.get(tabId)
    } catch {
      // 绑定页已关闭，继续尝试活动标签页
    }
  }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  return tab
}

async function listTabs(
  taskTabId: number | undefined,
): Promise<BrowserToolResponse<TabsListResult>> {
  const taskTab = await resolveTaskTab(taskTabId)
  if (!taskTab) return fail('execution_failed', '没有可用的标签页')

  try {
    const tabs = await chrome.tabs.query({ windowId: taskTab.windowId })
    const withId = tabs.filter(
      (tab): tab is chrome.tabs.Tab & { id: number } => tab.id !== undefined,
    )
    const summaries: TabSummary[] = withId.slice(0, MAX_LISTED_TABS).map((tab) => ({
      tabId: tab.id,
      title: tab.title ?? '',
      url: tab.url ?? tab.pendingUrl ?? '',
      active: tab.active === true,
    }))
    return {
      ok: true,
      data: {
        tabs: summaries,
        total: withId.length,
        truncated: withId.length > summaries.length,
      },
    }
  } catch (error) {
    return fail('execution_failed', `读取标签页列表失败：${describeError(error)}`)
  }
}

/**
 * 在任务所在窗口新建标签页。
 * active=true（默认）时新页成为绑定页；只创建不读页面，因此不需要站点授权。
 */
async function createTab(
  taskTabId: number | undefined,
  args: Record<string, unknown>,
): Promise<BrowserToolResponse<TabOpenResult>> {
  let url: string | undefined
  if (args.url !== undefined) {
    const rawUrl = typeof args.url === 'string' ? args.url.trim() : ''
    if (!rawUrl) return fail('invalid_args', 'url 必须是非空字符串，或直接省略')
    let target: URL
    try {
      target = new URL(rawUrl)
    } catch {
      return fail('invalid_args', `url 不是合法的绝对地址：${rawUrl}`)
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return fail('invalid_args', `只支持 http 或 https 地址，收到 ${target.protocol}`)
    }
    url = target.href
  }

  if (args.active !== undefined && typeof args.active !== 'boolean') {
    return fail('invalid_args', 'active 必须是布尔值')
  }
  const active = args.active !== false

  let windowId: number | undefined
  if (taskTabId !== undefined) {
    try {
      windowId = (await chrome.tabs.get(taskTabId)).windowId
    } catch {
      // 绑定页已关闭时退回当前窗口
    }
  }

  let created: chrome.tabs.Tab
  try {
    created = await chrome.tabs.create({ windowId, url, active })
  } catch (error) {
    return fail('execution_failed', `新建标签页失败：${describeError(error)}`)
  }

  const createdId = created.id
  if (createdId === undefined) return fail('execution_failed', '新标签页没有可用的 tabId')

  if (url && args.wait_for_load !== false) {
    const loaded = await waitForTabComplete(createdId, NAVIGATE_TIMEOUT_MS)
    if (!loaded) {
      return fail(
        'timeout',
        `新标签页在 ${Math.round(NAVIGATE_TIMEOUT_MS / 1000)} 秒内未完成加载，请用 wait_for_element 确认当前状态`,
      )
    }
  }

  let current = created
  try {
    current = await chrome.tabs.get(createdId)
  } catch {
    // 保持创建时返回的快照
  }

  return {
    ok: true,
    data: {
      tabId: createdId,
      url: current.url ?? current.pendingUrl ?? url ?? '',
      title: current.title ?? '',
      active,
    },
  }
}

/** 切换到同窗口的另一个标签页，后续页面工具在调用方重新绑定后作用于该页 */
async function switchTab(
  taskTabId: number | undefined,
  args: Record<string, unknown>,
): Promise<BrowserToolResponse<SwitchTabResult>> {
  const tabId = args.tab_id
  if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) {
    return fail('invalid_args', '缺少合法的 tab_id')
  }

  let target: chrome.tabs.Tab
  try {
    target = await chrome.tabs.get(tabId)
  } catch (error) {
    return fail('execution_failed', `标签页 #${tabId} 不存在或已关闭：${describeError(error)}`)
  }

  const taskTab = await resolveTaskTab(taskTabId)
  if (taskTab && target.windowId !== taskTab.windowId) {
    return fail('invalid_args', '只能切换到当前任务所在窗口的标签页')
  }

  try {
    await chrome.tabs.update(tabId, { active: true })
  } catch (error) {
    return fail('execution_failed', `切换标签页失败：${describeError(error)}`)
  }

  try {
    const updated = await chrome.tabs.get(tabId)
    return {
      ok: true,
      data: {
        tabId,
        url: updated.url ?? updated.pendingUrl ?? '',
        title: updated.title ?? '',
      },
    }
  } catch (error) {
    return fail('execution_failed', `读取标签页状态失败：${describeError(error)}`)
  }
}

/**
 * 关闭同窗口内的另一个标签页。
 * 任务绑定页不允许关闭——侧边栏挂在该页上，关闭会中断任务；
 * 窗口里最后一个标签页也不允许关闭，避免直接销毁用户窗口。
 */
async function closeTab(
  taskTabId: number | undefined,
  args: Record<string, unknown>,
): Promise<BrowserToolResponse<CloseTabResult>> {
  const tabId = args.tab_id
  if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) {
    return fail('invalid_args', '缺少合法的 tab_id')
  }

  if (taskTabId !== undefined && tabId === taskTabId) {
    return fail(
      'invalid_args',
      '不能关闭任务绑定页（会关闭侧边栏并中断任务），请先用 switch_tab 绑定其他标签页',
    )
  }

  let target: chrome.tabs.Tab
  try {
    target = await chrome.tabs.get(tabId)
  } catch (error) {
    return fail('execution_failed', `标签页 #${tabId} 不存在或已关闭：${describeError(error)}`)
  }

  let taskTab: chrome.tabs.Tab | undefined
  if (taskTabId !== undefined) {
    try {
      taskTab = await chrome.tabs.get(taskTabId)
    } catch {
      // 绑定页已关闭时不再限制窗口
    }
  }
  if (taskTab && target.windowId !== taskTab.windowId) {
    return fail('invalid_args', '只能关闭当前任务所在窗口的标签页')
  }

  let tabsInWindow: chrome.tabs.Tab[]
  try {
    tabsInWindow = await chrome.tabs.query({ windowId: target.windowId })
  } catch (error) {
    return fail('execution_failed', `读取窗口标签页失败：${describeError(error)}`)
  }
  if (tabsInWindow.length <= 1) {
    return fail('invalid_args', '不能关闭窗口里的最后一个标签页')
  }

  try {
    await chrome.tabs.remove(tabId)
  } catch (error) {
    return fail('execution_failed', `关闭标签页失败：${describeError(error)}`)
  }

  return { ok: true, data: { closedTabId: tabId } }
}

async function resolveTab(tabId: number | undefined): Promise<chrome.tabs.Tab> {
  if (tabId !== undefined) return chrome.tabs.get(tabId)

  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (!tab) throw new Error('没有活动的标签页')
  return tab
}

function isRestrictedUrl(url: string): boolean {
  if (!url) return true
  if (RESTRICTED_PREFIXES.some((prefix) => url.startsWith(prefix))) return true
  try {
    return RESTRICTED_HOSTS.has(new URL(url).hostname)
  } catch {
    return true
  }
}

/** 先探测已有脚本；没有则按需注入（manifest 中的 content_scripts 只用于产出构建文件） */
async function ensureContentScript(tabId: number): Promise<void> {
  if (await isContentScriptAlive(tabId)) return

  await injectContentScript(tabId)

  // 构建产物是 loader + 动态 import 的 chunk，监听器要等模块加载完才注册
  if (!(await waitForContentScript(tabId, 1500))) {
    throw new Error('Content Script 注入后仍未响应')
  }
}

async function injectContentScript(tabId: number): Promise<void> {
  const files = chrome.runtime.getManifest().content_scripts?.[0]?.js ?? []
  if (files.length === 0) {
    throw new Error('未找到 Content Script 构建产物')
  }
  await chrome.scripting.executeScript({ target: { tabId }, files })
}

async function waitForContentScript(tabId: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await isContentScriptAlive(tabId)) return true
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
  }
  return false
}

async function isContentScriptAlive(tabId: number): Promise<boolean> {
  try {
    const response: unknown = await chrome.tabs.sendMessage(tabId, { type: MESSAGE_TYPES.PING })
    return isPlainObject(response) && response.ok === true
  } catch {
    return false
  }
}

function normalizeContentResponse(value: unknown): BrowserToolResponse<unknown> {
  if (!isPlainObject(value)) {
    return fail('execution_failed', '页面返回了无法识别的结果')
  }
  if (value.ok === true) {
    return { ok: true, data: value.data }
  }
  if (value.ok === false && isPlainObject(value.error)) {
    const code = value.error.code
    const message = value.error.message
    if (typeof code === 'string' && typeof message === 'string') {
      return {
        ok: false,
        error: {
          code: TOOL_ERROR_CODES.includes(code) ? (code as ToolErrorCode) : 'execution_failed',
          message,
        },
      }
    }
  }
  return fail('execution_failed', '页面返回了无法识别的结果')
}

function fail(code: ToolErrorCode, message: string): BrowserToolResponse<never> {
  return { ok: false, error: { code, message } }
}

// ---------------------------------------------------------------------------
// 区域截图
// ---------------------------------------------------------------------------

async function startRegionSelection(
  payload: Record<string, unknown>,
): Promise<BrowserToolResponse<{ started: boolean }>> {
  const requestId = typeof payload.requestId === 'string' ? payload.requestId : ''
  const hint = typeof payload.hint === 'string' ? payload.hint : ''
  if (!requestId) return fail('invalid_args', '缺少截图会话 id')

  const tabId = typeof payload.tabId === 'number' ? payload.tabId : undefined
  let tab: chrome.tabs.Tab
  try {
    tab = await resolveTab(tabId)
  } catch (error) {
    return fail('execution_failed', `无法确定目标标签页：${describeError(error)}`)
  }
  if (tab.id === undefined) return fail('execution_failed', '无法确定目标标签页')
  if (!tab.active) return fail('execution_failed', '请先切换到要截图的标签页')
  if (isRestrictedUrl(tab.url ?? '')) {
    return fail('unsupported_page', '当前页面不支持截图，请切换到普通网页')
  }

  try {
    // 直接用 scripting 注入自包含的遮罩函数：
    // 不依赖页面里是否已有 Content Script，也不受旧版本监听器影响
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: startRegionOverlay,
      args: [requestId, hint, MESSAGE_TYPES.REGION_SELECTION_RESULT],
    })
    const result = isPlainObject(injection?.result) ? injection.result : null
    if (result?.started !== true) {
      return fail('execution_failed', '遮罩未成功创建，请刷新页面后重试')
    }
    return { ok: true, data: { started: true } }
  } catch (error) {
    return fail('execution_failed', `无法在页面中启动选区：${describeError(error)}`)
  }
}

async function captureVisibleTab(
  payload: Record<string, unknown>,
): Promise<BrowserToolResponse<{ dataUrl: string }>> {
  const tabId = typeof payload.tabId === 'number' ? payload.tabId : undefined
  let tab: chrome.tabs.Tab
  try {
    tab = await resolveTab(tabId)
  } catch (error) {
    return fail('execution_failed', `无法确定目标标签页：${describeError(error)}`)
  }
  if (tab.id === undefined) return fail('execution_failed', '无法确定目标标签页')
  if (!tab.active) return fail('execution_failed', '目标标签页不在前台，请切回后再截图')
  if (isRestrictedUrl(tab.url ?? '')) {
    return fail('unsupported_page', '当前页面不支持截图，请切换到普通网页')
  }

  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
    return { ok: true, data: { dataUrl } }
  } catch (error) {
    return fail('execution_failed', `截图失败：${describeError(error)}`)
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// ---------------------------------------------------------------------------
// 媒体字节抓取
// 只允许 http(s)、按文件头校验图片类型、限制体积；返回 data URL 供侧边栏图片管线使用。
// 这里刻意不做「远程 URL 直接交给模型」——那会让模型服务端二次抓取，绕过本机权限。
// ---------------------------------------------------------------------------

const IMAGE_MAX_BYTES = 6 * 1024 * 1024

interface FetchedMedia {
  /** data URL，图片管线直接可用 */
  dataUrl: string
  mimeType: string
  byteLength: number
  url: string
}

async function fetchMediaBytes(
  payload: Record<string, unknown>,
): Promise<BrowserToolResponse<FetchedMedia>> {
  const rawUrl = typeof payload.url === 'string' ? payload.url.trim() : ''
  if (!rawUrl) return fail('invalid_args', '缺少 url')

  const maxAllowed = IMAGE_MAX_BYTES

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return fail('invalid_args', 'url 不是合法地址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return fail('invalid_args', '只支持 http/https 地址')
  }

  const maxBytes =
    typeof payload.maxBytes === 'number' && payload.maxBytes > 0
      ? Math.min(payload.maxBytes, maxAllowed)
      : maxAllowed

  let response: Response
  try {
    response = await fetch(parsed.toString(), {
      credentials: 'omit',
      redirect: 'follow',
      // 不写 HTTP 缓存：媒体只在本次请求内用一次，落盘会长期占空间
      cache: 'no-store',
    })
  } catch (error) {
    return fail('execution_failed', `下载媒体失败：${describeError(error)}`)
  }

  if (!response.ok) {
    return fail('execution_failed', `下载媒体失败：HTTP ${response.status}`)
  }

  const declaredLength = Number(response.headers.get('content-length') ?? '0')
  if (declaredLength > maxBytes) {
    return fail('invalid_args', `媒体体积超过上限（${Math.round(maxBytes / 1024 / 1024)} MB）`)
  }

  let buffer: ArrayBuffer
  try {
    buffer = await response.arrayBuffer()
  } catch (error) {
    return fail('execution_failed', `读取媒体内容失败：${describeError(error)}`)
  }

  if (buffer.byteLength > maxBytes) {
    return fail('invalid_args', `媒体体积超过上限（${Math.round(maxBytes / 1024 / 1024)} MB）`)
  }

  const bytes = new Uint8Array(buffer)
  // 以文件头为准，不信任响应的 Content-Type 与页面给的扩展名
  const sniffed = sniffImageMime(bytes)
  if (!sniffed) {
    return fail(
      'invalid_args',
      '该地址不是受支持的图片格式（支持 JPEG / PNG / GIF / WebP）；SVG 与视频请改用其他方式',
    )
  }

  const base64 = toBase64(bytes)
  return {
    ok: true,
    data: {
      dataUrl: `data:${sniffed};base64,${base64}`,
      mimeType: sniffed,
      byteLength: bytes.byteLength,
      url: parsed.toString(),
    },
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

// ---------------------------------------------------------------------------
// 网络能力：请求观察的查询/清空/开关，以及主动 HTTP 请求
// ---------------------------------------------------------------------------

/** 进行中的主动请求：取消消息据此中断 fetch */
const pendingHttpRequests = new Map<string, AbortController>()

const CAPTURED_RESOURCE_TYPES: ReadonlySet<string> = new Set<CapturedResourceType>([
  'xhr',
  'fetch',
  'document',
  'script',
  'stylesheet',
  'image',
  'font',
  'media',
  'websocket',
  'other',
])

function isNetworkMessageType(type: string): boolean {
  return (
    type === MESSAGE_TYPES.NETWORK_CAPTURE_START ||
    type === MESSAGE_TYPES.NETWORK_CAPTURE_STOP ||
    type === MESSAGE_TYPES.NETWORK_GET_CAPTURED ||
    type === MESSAGE_TYPES.NETWORK_CLEAR_CAPTURED ||
    type === MESSAGE_TYPES.NETWORK_HTTP_REQUEST ||
    type === MESSAGE_TYPES.NETWORK_HTTP_ABORT
  )
}

function handleNetworkMessage(
  type: string,
  payload: Record<string, unknown>,
  sendResponse: (response?: unknown) => void,
): void {
  if (
    type === MESSAGE_TYPES.NETWORK_CAPTURE_START ||
    type === MESSAGE_TYPES.NETWORK_CAPTURE_STOP
  ) {
    const enabled = type === MESSAGE_TYPES.NETWORK_CAPTURE_START
    networkCapture.setEnabled(enabled)
    sendResponse({ ok: true, data: { enabled } })
    return
  }

  if (type === MESSAGE_TYPES.NETWORK_GET_CAPTURED) {
    sendResponse({
      ok: true,
      data: {
        requests: networkCapture.list(readCaptureQuery(payload)),
        captureEnabled: networkCapture.isEnabled(),
      },
    })
    return
  }

  if (type === MESSAGE_TYPES.NETWORK_CLEAR_CAPTURED) {
    const tabId = typeof payload.tabId === 'number' ? payload.tabId : undefined
    sendResponse({ ok: true, data: { cleared: networkCapture.clear(tabId) } })
    return
  }

  if (type === MESSAGE_TYPES.NETWORK_HTTP_ABORT) {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : ''
    const controller = requestId ? pendingHttpRequests.get(requestId) : undefined
    controller?.abort()
    if (requestId) pendingHttpRequests.delete(requestId)
    sendResponse({ ok: true, data: { aborted: Boolean(controller) } })
    return
  }

  if (type === MESSAGE_TYPES.NETWORK_HTTP_REQUEST) {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : ''
    if (!requestId) {
      sendResponse({ ok: false, error: { code: 'invalid_args', message: '缺少 requestId' } })
      return
    }
    const args = isPlainObject(payload.args) ? payload.args : {}
    const controller = new AbortController()
    pendingHttpRequests.set(requestId, controller)
    void executeHttpRequest(args, { signal: controller.signal, saveImage: saveHttpImage })
      .then((outcome) => {
        if (outcome.ok) {
          sendResponse({ ok: true, data: outcome.result })
          return
        }
        sendResponse({ ok: false, error: { code: outcome.code, message: outcome.message } })
      })
      .catch((error) =>
        sendResponse({ ok: false, error: { code: 'http_error', message: describeError(error) } }),
      )
      .finally(() => pendingHttpRequests.delete(requestId))
  }
}

/** 采集查询参数来自 Side Panel，仍按白名单逐项收敛 */
function readCaptureQuery(payload: Record<string, unknown>): CaptureQuery {
  const query: CaptureQuery = {}
  if (typeof payload.tabId === 'number' && Number.isInteger(payload.tabId)) {
    query.tabId = payload.tabId
  }
  if (typeof payload.urlFilter === 'string' && payload.urlFilter.trim()) {
    query.urlFilter = payload.urlFilter
  }
  if (payload.resourceType === 'api') {
    query.resourceType = 'api'
  } else if (
    typeof payload.resourceType === 'string' &&
    CAPTURED_RESOURCE_TYPES.has(payload.resourceType)
  ) {
    query.resourceType = payload.resourceType as CapturedResourceType
  }
  if (typeof payload.onlyFailed === 'boolean') query.onlyFailed = payload.onlyFailed
  if (typeof payload.limit === 'number') query.limit = payload.limit
  return query
}

/** 图片响应写入媒体仓；P0 只保证可被引用，不自动注入模型视觉上下文 */
async function saveHttpImage(input: ImageSaveInput): Promise<{ mediaId: string }> {
  if (!input.sessionId) throw new Error('缺少会话 id，无法保存图片')
  const dataUrl = `data:${input.mimeType};base64,${toBase64(input.bytes)}`
  const [record] = await saveMediaRecords([
    {
      sessionId: input.sessionId,
      kind: 'image',
      mimeType: input.mimeType,
      dataUrl,
      source: 'tool',
      name: input.name,
      label: input.url,
      bytes: input.bytes.byteLength,
    },
  ])
  if (!record) throw new Error('媒体仓没有返回记录')
  return { mediaId: record.id }
}
