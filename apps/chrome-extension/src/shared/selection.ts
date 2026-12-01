// 右键「添加到 Web Chat Helper」：把页面选中的内容送入侧边栏输入框
//
// 菜单由 Service Worker 创建；点击时优先注入脚本读取完整选区，失败时退回
// info.selectionText。Side Panel 已打开则通过广播消息追加到当前会话的输入框，
// 未打开则请求写入 chrome.storage.session，面板启动后新建会话再插入。
// 选中内容只作为引用资料进入草稿，不会被自动发送。

export const ADD_SELECTION_MENU_ID = 'webchat-helper:add-selection'

/** Service Worker 写入、Side Panel 启动时消费的待处理请求键 */
export const PENDING_SELECTION_REQUEST_KEY = 'pendingAddSelectionRequest'

/** 请求有效期：超过后视为过期，避免下次打开面板时误插入 */
export const SELECTION_REQUEST_TTL_MS = 60_000

/** 从页面带入的引用内容：输入区只读展示，随消息发送给模型 */
export interface SelectionQuote {
  /** 页面选中的纯文本；只选中图片时为空 */
  text: string
  /** 选中范围内 <img> 的 http(s) 地址，只作为链接文本引用，不下载 */
  imageUrls?: string[]
}

export interface AddSelectionRequest extends SelectionQuote {
  id: string
  tabId?: number
  /** 触发菜单的窗口；Side Panel 只处理自己窗口的请求 */
  windowId?: number
  createdAt: number
}

export function isAddSelectionRequest(value: unknown): value is AddSelectionRequest {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id.length === 0) return false
  if (typeof record.text !== 'string') return false
  if (record.imageUrls !== undefined) {
    if (!Array.isArray(record.imageUrls)) return false
    if (!record.imageUrls.every((item) => typeof item === 'string')) return false
  }
  const hasImages = Array.isArray(record.imageUrls) && record.imageUrls.length > 0
  if (!record.text && !hasImages) return false
  if (typeof record.createdAt !== 'number') return false
  if (record.tabId !== undefined && typeof record.tabId !== 'number') return false
  if (record.windowId !== undefined && typeof record.windowId !== 'number') return false
  return true
}

/**
 * 把选中文本和图片地址包装成 Markdown 引用块。
 * 文本每行加 "> "、空行保留为 ">"；图片链接单独成行追加在后面。
 */
export function formatSelectionQuote(text: string, imageUrls: string[] = []): string {
  const lines: string[] = []
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '')
  if (normalized) {
    lines.push(
      ...normalized.split('\n').map((line) => (line.length === 0 ? '>' : `> ${line}`)),
    )
  }

  const urls = imageUrls.filter((url) => url.length > 0)
  if (urls.length > 0) {
    if (lines.length > 0) lines.push('>')
    for (const url of urls) lines.push(`> ${url}`)
  }

  return lines.join('\n')
}

/** 把引用块拼到用户输入前面；模型请求与历史装配共用同一份拼接规则 */
export function mergeQuoteIntoText(text: string, quote?: SelectionQuote | null): string {
  if (!quote) return text
  const quoted = formatSelectionQuote(quote.text, quote.imageUrls)
  if (!quoted) return text
  return text ? `${quoted}\n\n${text}` : quoted
}
