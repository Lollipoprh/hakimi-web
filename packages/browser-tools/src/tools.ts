// 浏览器工具工厂
// 只描述工具语义与参数，实际 DOM 操作通过 BrowserToolTransport 交给扩展执行
// 所有工具都基于 ref 或即时查询，不保存 DOM 节点引用

import type { AgentTool, JsonSchema, ToolResult } from 'agent-core'
import type {
  ActiveTabInfo,
  BrowserAction,
  BrowserToolResponse,
  BrowserToolTransport,
  ClickResult,
  ClickAtResult,
  HoverResult,
  CloseTabResult,
  DragResult,
  FillResult,
  FillStrategy,
  FindElementsResult,
  InsertElementResult,
  InsertPosition,
  ListPageMediaResult,
  NavigateResult,
  PageSnapshot,
  RemoveElementResult,
  ScrollResult,
  SelectResult,
  SetAttributeResult,
  SetStyleResult,
  SetTextResult,
  SwitchTabResult,
  TabOpenResult,
  TabsListResult,
  VerifyResult,
  WaitResult,
} from './types'

const EMPTY_PARAMS: JsonSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}

export function createBrowserTools(transport: BrowserToolTransport): AgentTool[] {
  // 任务绑定的标签页由传输层维护；标签页管理工具切换绑定后，后续调用自动跟随
  const send = <T>(action: BrowserAction, args: Record<string, unknown>) =>
    transport.send<T>({ action, args })
  const bindTab = (tabId: number | undefined) => transport.setTabId?.(tabId)

  return [
    {
      name: 'get_active_tab',
      description:
        'Return the browser tab this task is bound to: tabId, title and URL. Call it when you need to confirm which page you are working on.',
      parameters: EMPTY_PARAMS,
      readOnly: true,
      async execute(): Promise<ToolResult> {
        const response = await send<ActiveTabInfo>('get_active_tab', {})
        return toResult(response, (data) => `目标标签页：${data.title || '(无标题)'}（${data.url}）`)
      },
    },
    {
      name: 'get_page_snapshot',
      description:
        'Read the current page: title, URL, visible main text (truncated) and a limited list of interactive elements. Each element has a ref that click_element, drag_element and fill_input require. Call this first, and again after the page has changed.',
      parameters: EMPTY_PARAMS,
      readOnly: true,
      async execute(): Promise<ToolResult> {
        const response = await send<PageSnapshot>('get_page_snapshot', {})
        return toResult(
          response,
          (data) =>
            `页面「${data.title || '(无标题)'}」，正文 ${data.text.length} 字，可交互元素 ${data.elementCount} 个${data.elementsTruncated ? '（列表已截断）' : ''}`,
        )
      },
    },
    {
      name: 'find_elements',
      description:
        'Find elements on the current page by text, CSS selector, tag name, ARIA role or accessible label. Returns every match (bounded by limit) with a ref. When more than one element matches, inspect them and choose deliberately; never assume the first result is correct.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Case-insensitive text to look for' },
          selector: { type: 'string', description: 'CSS selector, e.g. input[type="search"]' },
          tag_name: { type: 'string', description: 'HTML tag name, e.g. button' },
          role: { type: 'string', description: 'ARIA role, e.g. button, link, searchbox' },
          label: { type: 'string', description: 'Accessible name / label text' },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: 'Maximum number of matches to return (default 10)',
          },
        },
        additionalProperties: false,
      },
      readOnly: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<FindElementsResult>('find_elements', args)
        return toResult(
          response,
          (data) =>
            data.total === 0
              ? '未找到匹配元素'
              : `找到 ${data.total} 个匹配元素，返回了 ${data.matches.length} 个`,
        )
      },
    },
    {
      name: 'list_page_media',
      description:
        'List images, videos and canvases on the current page together with their addresses (currentSrc/src/poster) and sizes. ' +
        'Use this to discover media before passing an address to read_page_media or recognize_image. ' +
        'Addresses are page-provided and untrusted.',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['image', 'video', 'canvas', 'all'],
            description: 'Media kind to list (default image)',
          },
          include_hidden: {
            type: 'boolean',
            description: 'Include media that is not visible in the viewport (default false)',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 50,
            description: 'Maximum number of items to return (default 20)',
          },
        },
        additionalProperties: false,
      },
      readOnly: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<ListPageMediaResult>('list_page_media', args)
        return toResult(
          response,
          (data) =>
            data.total === 0
              ? '页面上没有匹配的媒体元素'
              : `共 ${data.total} 个媒体元素，返回了 ${data.items.length} 个${data.truncated ? '（已截断）' : ''}`,
        )
      },
    },
    {
      name: 'click_element',
      description:
        'Click one element by its ref from get_page_snapshot or find_elements. The element is re-located and validated before clicking; stale refs fail instead of clicking the wrong node. Use verify_action afterwards to confirm the expected page change.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref, e.g. ref-12' },
        },
        required: ['ref'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<ClickResult>('click_element', args)
        return toResult(
          response,
          (data) => `已点击 ${data.tag}「${data.name || data.ref}」，当前地址：${data.url}`,
        )
      },
    },
    {
      name: 'click_element_at',
      description:
        'Click a point inside an element by its ref plus x/y offsets from the element top-left corner (CSS pixels). ' +
        'Use this for image-click captchas, canvas widgets, or any element where the click position matters. ' +
        'The element is re-located, scrolled into view and hit-tested with document.elementFromPoint before the events fire; ' +
        'the reported hit element may differ from the target when a child sits under the cursor. ' +
        'Coordinates are clamped to the element bounds. Use verify_action afterwards to confirm the expected page change.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref, e.g. ref-12' },
          x: {
            type: 'integer',
            minimum: 0,
            description: 'Horizontal offset from the element left edge, in CSS pixels',
          },
          y: {
            type: 'integer',
            minimum: 0,
            description: 'Vertical offset from the element top edge, in CSS pixels',
          },
        },
        required: ['ref', 'x', 'y'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<ClickAtResult>('click_element_at', args)
        return toResult(response, (data) => {
          const hit =
            data.hitTag === data.tag && (data.hitName === data.name || !data.hitName)
              ? '命中目标元素'
              : `命中 ${data.hitTag}「${data.hitName || data.hitTag}」`
          return `已在 ${data.tag}「${data.name || data.ref}」的 (${data.offsetX}, ${data.offsetY}) 处点击，${hit}，当前地址：${data.url}`
        })
      },
    },
    {
      name: 'hover_element',
      description:
        'Move the cursor over an element by ref (and optional x/y offsets from the element top-left, defaulting to its center) to trigger hover logic. ' +
        'Dispatches pointerover/pointerenter/mouseover/mouseenter/mousemove on the element hit-tested at that point. ' +
        'No leave event is sent, so JS hover state stays active until you hover another element or the page clears it. ' +
        'Important: synthetic events do NOT activate the CSS :hover pseudo-class — only real pointer input does. ' +
        'This tool only fires JS event listeners (e.g. dropdown menus, tooltips driven by mouseover handlers). ' +
        'For CSS-driven hover visuals, use set_element_style to apply the hover styles manually.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref, e.g. ref-12' },
          x: {
            type: 'integer',
            minimum: 0,
            description: 'Horizontal offset from the element left edge (CSS px); defaults to center',
          },
          y: {
            type: 'integer',
            minimum: 0,
            description: 'Vertical offset from the element top edge (CSS px); defaults to center',
          },
        },
        required: ['ref'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<HoverResult>('hover_element', args)
        return toResult(response, (data) => {
          const hit =
            data.hitTag === data.tag && (data.hitName === data.name || !data.hitName)
              ? '命中目标元素'
              : `命中 ${data.hitTag}「${data.hitName || data.hitTag}」`
          return `已悬浮 ${data.tag}「${data.name || data.ref}」，${hit}，当前地址：${data.url}。注意：合成事件不会激活 CSS :hover，仅触发 JS 监听器`
        })
      },
    },
    {
      name: 'drag_element',
      description:
        'Drag sourceRef to targetRef using pointer/mouse events or HTML5 drag/drop. Get both refs from the latest get_page_snapshot or find_elements result. mode=auto uses HTML5 for a draggable source or ancestor and pointer events otherwise; pointer or html5 forces one path. Events are synthetic and isTrusted=false, so sites requiring trusted input are unsupported. The result reports dispatched events and before/after evidence, not task success; always use verify_action afterwards with task-specific expectations.',
      parameters: {
        type: 'object',
        properties: {
          sourceRef: {
            type: 'string',
            minLength: 1,
            description: 'Ref of the element or drag handle to drag',
          },
          targetRef: {
            type: 'string',
            minLength: 1,
            description: 'Ref of the drop target or destination element',
          },
          mode: {
            type: 'string',
            enum: ['auto', 'pointer', 'html5'],
            default: 'auto',
            description: 'Drag event path (default auto); no automatic fallback is attempted',
          },
        },
        required: ['sourceRef', 'targetRef'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<DragResult>('drag_element', args)
        return toResult(response, describeDragResult)
      },
    },
    {
      name: 'fill_input',
      description:
        'Type text into an input, textarea, select or contenteditable element by ref. Writes go through the browser editing pipeline first, then fall back to value setters for framework-controlled fields. Every write is verified by reading the field back: if the page rejects, reformats or reverts the input, the call fails with the reason instead of reporting success. Password and sensitive fields are refused. Set submit=true to submit the surrounding form, or press Enter when the element has no form. For custom rich-text editors, click_element first to focus them, then fill.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref of the field' },
          text: { type: 'string', description: 'Text to type' },
          submit: {
            type: 'boolean',
            description: 'Submit after typing (default false)',
          },
        },
        required: ['ref', 'text'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<FillResult>('fill_input', args)
        return toResult(response, describeFillResult)
      },
    },
    {
      name: 'scroll_page',
      description:
        'Scroll the page. direction is down/up/top/bottom; amount is an optional pixel distance (default one viewport).',
      parameters: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
          amount: { type: 'integer', minimum: 50, maximum: 5000 },
        },
        required: ['direction'],
        additionalProperties: false,
      },
      readOnly: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<ScrollResult>('scroll_page', args)
        return toResult(
          response,
          (data) =>
            `已滚动到 ${Math.round(data.y)}px（页面总高 ${Math.round(data.height)}px，视口 ${data.viewportHeight}px）`,
        )
      },
    },
    {
      name: 'wait_for_element',
      description:
        'Wait until an element matching text or a CSS selector appears (default 8s, max 15s). Returns the element ref. Use it after navigation or asynchronous updates instead of polling manually.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Case-insensitive text to wait for' },
          selector: { type: 'string', description: 'CSS selector to wait for' },
          timeout_ms: { type: 'integer', minimum: 500, maximum: 15000 },
        },
        additionalProperties: false,
      },
      readOnly: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<WaitResult>('wait_for_element', args)
        return toResult(
          response,
          (data) => `已找到 ${data.element.tag}「${data.element.name || data.element.ref}」`,
        )
      },
    },
    {
      name: 'verify_action',
      description:
        'Wait until the page satisfies the given expectations (visible text, CSS selector and/or URL fragment), then return evidence. Use it after click/drag/fill/submit. A failed verification returns an error instead of pretending the action succeeded.',
      parameters: {
        type: 'object',
        properties: {
          expect_text: { type: 'string', description: 'Text that should appear on the page' },
          expect_selector: { type: 'string', description: 'CSS selector that should exist' },
          expect_url_contains: { type: 'string', description: 'Fragment that the URL should contain' },
          timeout_ms: { type: 'integer', minimum: 200, maximum: 15000 },
        },
        additionalProperties: false,
      },
      readOnly: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<VerifyResult>('verify_action', args)
        return toResult(
          response,
          (data) => `已验证：${data.matched.join('、')}；当前地址 ${data.url}`,
        )
      },
    },
    {
      name: 'navigate_tab',
      description:
        'Load an absolute http(s) URL in the task tab and wait until it finishes loading. Use it to open a site you cannot reach by clicking a link. The destination site needs its own host permission: if the next tool returns not_authorized, ask the user to grant the site from the side panel.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Absolute http:// or https:// URL' },
          wait_for_load: {
            type: 'boolean',
            description: 'Wait until the page finishes loading (default true)',
          },
        },
        required: ['url'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<NavigateResult>('navigate_tab', args)
        return toResult(
          response,
          (data) => `已打开「${data.title || '(无标题)'}」（${data.url}）`,
        )
      },
    },
    {
      name: 'list_tabs',
      description:
        'List the tabs in the same window as the task tab, with tabId, title, URL and which one is active. Call it before switch_tab or close_tab so you target a real tab instead of guessing.',
      parameters: EMPTY_PARAMS,
      readOnly: true,
      async execute(): Promise<ToolResult> {
        const response = await send<TabsListResult>('list_tabs', {})
        return toResult(
          response,
          (data) =>
            `当前窗口共 ${data.total} 个标签页${data.truncated ? `（仅返回前 ${data.tabs.length} 个）` : ''}`,
        )
      },
    },
    {
      name: 'new_tab',
      description:
        'Open a new tab in the same window. Omit url to open a blank tab, or pass an absolute http(s) URL. With active=true (default) the task binding moves to the new tab, so later page tools act on it; with active=false the current binding is kept.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Absolute http:// or https:// URL (optional)' },
          active: {
            type: 'boolean',
            description: 'Activate the new tab and bind the task to it (default true)',
          },
        },
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<TabOpenResult>('new_tab', args)
        if (response.ok && response.data.active) bindTab(response.data.tabId)
        return toResult(
          response,
          (data) =>
            `已新建标签页「${data.title || '(无标题)'}」（${data.url || '空白页'}）${data.active ? '，任务已切换至该页' : '，任务仍绑定原标签页'}`,
        )
      },
    },
    {
      name: 'switch_tab',
      description:
        'Switch the browser to another tab in the same window and bind the task to it, so later page tools act on that tab. Use list_tabs first to get the tabId. The target site still needs host permission; unapproved sites return not_authorized.',
      parameters: {
        type: 'object',
        properties: {
          tab_id: { type: 'integer', minimum: 0, description: 'tabId from list_tabs' },
        },
        required: ['tab_id'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<SwitchTabResult>('switch_tab', args)
        if (response.ok) bindTab(response.data.tabId)
        return toResult(
          response,
          (data) => `已切换到标签页「${data.title || '(无标题)'}」（${data.url}），后续操作都在该页执行`,
        )
      },
    },
    {
      name: 'close_tab',
      description:
        'Close another tab in the same window by tabId from list_tabs. The task-bound tab cannot be closed because that would close the side panel and abort the task: switch_tab to another tab first, then close the old one. The last tab of a window cannot be closed either.',
      parameters: {
        type: 'object',
        properties: {
          tab_id: {
            type: 'integer',
            minimum: 0,
            description: 'tabId from list_tabs; must not be the task-bound tab',
          },
        },
        required: ['tab_id'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<CloseTabResult>('close_tab', args)
        return toResult(response, (data) => `已关闭标签页 #${data.closedTabId}`)
      },
    },
    {
      name: 'select_option',
      description:
        'Choose an option in a native <select> element by value, visible label or zero-based index. Get the select ref from get_page_snapshot or find_elements first. For custom dropdown widgets, use click_element instead.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref of the <select> element' },
          value: { type: 'string', description: 'Option value attribute to select' },
          label: { type: 'string', description: 'Visible option text to select' },
          index: {
            type: 'integer',
            minimum: 0,
            description: 'Zero-based option index to select',
          },
        },
        required: ['ref'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        if (args.value === undefined && args.label === undefined && args.index === undefined) {
          return {
            ok: false,
            code: 'invalid_args',
            message: '必须提供 value、label 或 index 之一来指定选项',
          }
        }

        const response = await send<SelectResult>('select_option', args)
        return toResult(response, (data) => {
          const base = `已在 ${data.tag}「${data.name || data.ref}」选中「${data.selectedLabel}」（value=${data.selectedValue}，共 ${data.optionCount} 项）`
          return data.committed ? base : `${base}，但页面随后改回了原值，可能有联动校验`
        })
      },
    },
    {
      name: 'set_element_text',
      description:
        'Replace the text content of an element by ref, e.g. to correct a displayed label. Only works on display text: use fill_input for inputs, textareas and contenteditable fields. The change is local and temporary — if the page re-renders it may be reverted, so call get_page_snapshot afterwards to confirm what the user actually sees.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref from get_page_snapshot or find_elements' },
          text: { type: 'string', description: 'New text (plain text, not HTML); empty string clears it' },
        },
        required: ['ref', 'text'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<SetTextResult>('set_element_text', args)
        return toResult(response, (data) => {
          const base = `已修改 ${data.tag}「${data.name || data.ref}」的文本：「${data.previousText}」→「${data.text}」`
          return data.changed ? base : `${base}（回读值未变化，页面可能拒绝或覆盖了修改）`
        })
      },
    },
    {
      name: 'set_element_attribute',
      description:
        'Set or remove one attribute on an element by ref. Only presentational attributes are allowed (title, placeholder, aria-*, tabindex, data-*); navigation and behaviour attributes such as href, src, class, id and on* handlers are refused. Pass an empty string to remove the attribute. This is a local DOM change and may be reverted by the page.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref from get_page_snapshot or find_elements' },
          name: {
            type: 'string',
            description: 'Attribute name, e.g. title, aria-label, data-state',
            maxLength: 60,
          },
          value: {
            type: 'string',
            description: 'Attribute value; empty string removes the attribute',
            maxLength: 500,
          },
        },
        required: ['ref', 'name', 'value'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<SetAttributeResult>('set_element_attribute', args)
        return toResult(response, (data) =>
          data.value === null
            ? `已移除 ${data.tag}「${data.name || data.ref}」的 ${data.attribute} 属性（原值「${data.previousValue ?? ''}」）`
            : `已把 ${data.tag}「${data.name || data.ref}」的 ${data.attribute} 设为「${data.value}」`,
        )
      },
    },
    {
      name: 'set_element_style',
      description:
        'Apply a few inline CSS declarations to an element by ref, e.g. hide an overlay or highlight a section. Only a fixed allowlist of visual properties (display, visibility, opacity, color, spacing, borders, size, position) is accepted, and values containing url(), expression() or @import are refused. Use remove_element with mode=hide for a one-shot hide. The page may re-render and revert inline styles.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref from get_page_snapshot or find_elements' },
          styles: {
            type: 'object',
            description:
              'CSS declarations in kebab-case or camelCase, e.g. {"display":"none","font-size":"14px","borderRadius":"4px"}',
            additionalProperties: true,
          },
        },
        required: ['ref', 'styles'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<SetStyleResult>('set_element_style', args)
        return toResult(response, (data) => {
          const entries = Object.entries(data.applied)
            .map(([prop, value]) => `${prop}=${value}`)
            .join('，')
          return `已为 ${data.tag}「${data.name || data.ref}」应用 ${entries.length > 0 ? entries : '样式'}`
        })
      },
    },
    {
      name: 'remove_element',
      description:
        'Remove or hide an element by ref. mode=remove detaches the node from the DOM; mode=hide sets display:none and keeps it in place (default remove). Use it to dismiss overlays, ads or banners that block the task. The page may re-create the node on re-render, so verify with get_page_snapshot afterwards.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref from get_page_snapshot or find_elements' },
          mode: {
            type: 'string',
            enum: ['remove', 'hide'],
            description: 'remove (default) or hide via display:none',
          },
        },
        required: ['ref'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<RemoveElementResult>('remove_element', args)
        return toResult(response, (data) => {
          if (data.mode === 'hide') {
            return `已隐藏 ${data.tag}「${data.name || data.ref}」${data.stillVisible ? '，但回读仍可见，页面可能立即覆盖了样式' : ''}`
          }
          return `已从页面移除 ${data.tag}「${data.name || data.ref}」${data.removed ? '' : '，但节点仍连接在文档上'}`
        })
      },
    },
    {
      name: 'insert_element',
      description:
        'Insert a small HTML fragment next to an element by ref. position: before/after place it as a sibling, prepend/append place it as the first/last child. The HTML is sanitised first: scripts, styles, iframes, forms, media, event handlers, javascript: URLs and disallowed tags are stripped. Use it for lightweight layout aids, never to submit data or build interactive controls.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Anchor element ref from get_page_snapshot or find_elements' },
          position: {
            type: 'string',
            enum: ['before', 'after', 'prepend', 'append'] satisfies InsertPosition[],
            description: 'Where to place the fragment relative to the anchor',
          },
          html: {
            type: 'string',
            description: 'HTML fragment to insert; dangerous tags and attributes are removed',
            maxLength: 20000,
          },
        },
        required: ['ref', 'position', 'html'],
        additionalProperties: false,
      },
      requiresConfirmation: true,
      async execute(args): Promise<ToolResult> {
        const response = await send<InsertElementResult>('insert_element', args)
        return toResult(
          response,
          (data) =>
            `已在 ${data.tag}「${data.name || data.ref}」的 ${data.position} 位置插入 ${data.insertedCount} 个元素${data.text ? `，文本「${data.text}」` : ''}`,
        )
      },
    },
  ]
}

const FILL_STRATEGY_LABELS: Record<FillStrategy, string> = {
  'insert-text-command': '原生编辑命令',
  'native-value-setter': '原生赋值 + 事件',
  'instance-value-setter': '组件赋值 + 事件',
  'select-value': '下拉赋值',
}

function describeDragResult(data: DragResult): string {
  const action = `已按 ${data.mode} 模式向 ${data.sourceTag}「${data.sourceName || data.sourceRef}」到 ${data.targetTag}「${data.targetName || data.targetRef}」派发拖动事件`
  const evidence = data.changes.length
    ? `观察到直接变化：${data.changes.join('、')}`
    : '未观察到源/目标的直接位置或结构变化'
  return `${action}；${evidence}。这不等于任务成功，请使用 verify_action 验证任务预期`
}

function describeFillResult(data: FillResult): string {
  const applied =
    data.valueLength === data.expectedLength
      ? `${data.valueLength} 个字符`
      : `${data.valueLength}/${data.expectedLength} 个字符`
  const parts = [
    `已向 ${data.tag}「${data.name || data.ref}」写入 ${applied}（${FILL_STRATEGY_LABELS[data.strategy]}）`,
  ]
  if (!data.validityValid) {
    const message = data.validationMessage ? `：「${data.validationMessage}」` : ''
    parts.push(`页面校验未通过${message}，请先修正内容再提交`)
  }
  if (data.submitted) parts.push('已提交表单')
  return parts.join('；')
}

function toResult<T>(
  response: BrowserToolResponse<T>,
  describe: (data: T) => string,
): ToolResult {
  if (!response.ok) {
    return { ok: false, code: response.error.code, message: response.error.message }
  }
  return { ok: true, data: response.data, message: describe(response.data) }
}
