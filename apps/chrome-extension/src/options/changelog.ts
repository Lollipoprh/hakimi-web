// 版本日志数据：设置页「版本日志」栏目唯一的数据来源。
//
// 只放面向用户的更新内容（不写内部重构细节）。版本记录按新到旧排列，
// 渲染顺序与数组顺序一致，因此新增版本时请插到数组最前面。

import type { Lang } from '../shared/i18n'

export interface ChangelogSection {
  /** 分组标题；留空时该组条目直接作为列表项 */
  title?: string
  items: string[]
}

export interface ChangelogEntry {
  /** 版本号，例如 1.0.3；发版时与 apps/chrome-extension/package.json 的 version 对齐 */
  version: string
  /** 更新日期，格式 YYYY-MM-DD */
  date: string
  /** 面向用户的更新内容，按界面语言分别维护 */
  sections: Record<Lang, ChangelogSection[]>
}

/** 新版本在前 */
export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
  {
    version: '1.0.5',
    date: '2026-12-03',
    sections: {
      zh: [
        {
          title: '页面交互工具',
          items: [
            '新增「拖拽元素」工具：可将一个元素拖到另一个元素上，支持原生 HTML5 拖放和模拟指针事件两种模式，适用于滑块、可拖动组件等场景。',
            '新增「按坐标点击」工具：可在元素内指定像素位置点击，适用于图片点选验证码、画布组件等需要精确点击位置的场景。',
            '新增「悬浮元素」工具：可触发元素的悬浮逻辑（如下拉菜单、悬浮提示）。注意：合成事件不会激活 CSS :hover 伪类，仅触发 JavaScript 事件监听器。',
          ],
        },
      ],
      en: [
        {
          title: 'Page interaction tools',
          items: [
            'New “drag element” tool: drag one element onto another, supporting both native HTML5 drag-and-drop and synthetic pointer events, useful for sliders and draggable components.',
            'New “click at coordinates” tool: click at a specific pixel position inside an element, useful for image-click captchas, canvas widgets, and any case where the click position matters.',
            'New “hover element” tool: trigger an element’s hover logic (e.g. dropdown menus, tooltips). Note: synthetic events do not activate the CSS :hover pseudo-class — they only fire JavaScript event listeners.',
          ],
        },
      ],
    },
  },
  {
    version: '1.0.4',
    date: '2026-12-02',
    sections: {
      zh: [
        {
          title: '网络请求',
          items: [
            '新增「页面请求采集」：开启后可查看当前页面已发出的请求（地址、方法、状态码、耗时），帮助发现页面暴露的接口。',
            '新增 HTTP 请求工具：任务中可直接向指定地址发起请求；文本进入任务上下文，图片会显示在会话中并可被模型查看，其他二进制文件保存到下载目录并登记为当前会话可读取的文件。',
          ],
        },
        {
          title: '体验优化',
          items: [
            '降低扩展运行时的提示噪音，减少重复、无效的错误信息。',
            '修复「执行权限」切换后对正在运行的任务不生效的问题：运行中改为自动执行或需确认，会立即作用于后续操作。',
          ],
        },
      ],
      en: [
        {
          title: 'Network requests',
          items: [
            'New “page request capture”: when enabled, you can inspect the requests the current page has already made (URL, method, status, duration) to spot the APIs it exposes.',
            'New HTTP request tool: a task can call a specified address directly; text returns to the task context, images are shown in the conversation and visible to the model, and other binaries are saved and registered as files the session can read.',
          ],
        },
        {
          title: 'Polish',
          items: [
            'Reduced runtime prompt noise, with fewer repeated or pointless error messages.',
            'Fixed the execution-permission switch not applying to a running task: switching to auto-run or ask-first now takes effect on the following actions immediately.',
          ],
        },
      ],
    },
  },
  {
    version: '1.0.3',
    date: '2026-12-01',
    sections: {
      zh: [
        {
          title: '设置页调整',
          items: [
            '「供应商」支持为同一供应商配置多个模型，并可分别设置每个模型的可用能力（流式输出、工具调用、图片输入、图片生成）与上下文窗口。',
            '新增「多模态模型」设置项：主对话使用文本模型时，图片识别与图片生成会自动调用这里配置的模型，主对话本身仍然是文本模型。',
            '新增「版本日志」，可随时查看每个版本的更新内容。',
          ],
        },
        {
          title: '多模态能力',
          items: [
            '主对话模型支持图片理解或图片生成时，可直接在会话中识别图片、生成图片。',
            '主对话使用文本模型时，只要在「设置 → 多模态模型」中配置了对应模型，同样可以识别或生成图片。',
            '新增「自动识别媒体」开关：开启后，模型会根据任务自行判断并读取页面中的关键图片（不会读取全部图片）；关闭后，只有在你明确要求时才会读取图片。',
            '新增截图：可截取当前页面可见区域，作为图片加入会话。',
          ],
        },
        {
          items: [
            '对话气泡支持直接显示图片。',
            '任务记录不再在侧边栏拉宽时总是自动展开，可在记录区关闭自动展开。',
            '新增网页右键菜单入口：可将选中的文字发送到当前会话草稿（不会自动发送）。',
            '新增消息撤回：可在消息操作菜单中撤回已发送的消息，连同它触发的助手回答与运行记录一并从会话中移除。',
            '界面细节与交互体验优化。',
          ],
        },
      ],
      en: [
        {
          title: 'Settings page',
          items: [
            'A provider can now hold multiple models, each with its own capabilities (streaming, tool calls, image input, image generation) and context window.',
            'New “Multimodal Models” section: when the main conversation uses a text model, image recognition and image generation automatically use the model configured here, while the conversation itself stays text-only.',
            'New “Version log” section for browsing release notes.',
          ],
        },
        {
          title: 'Multimodal features',
          items: [
            'If the main model supports image understanding or image generation, you can recognize and generate images directly in the conversation.',
            'With a text-only main model, you can still recognize or generate images as long as the matching model is configured under Settings → Multimodal Models.',
            'New “Auto-recognize media” toggle: when on, the model decides which relevant images on the page to read (never all of them); when off, images are only read when you explicitly ask.',
            'New screenshot action: capture the visible part of the page and add it to the conversation as an image.',
          ],
        },
        {
          items: [
            'Chat bubbles can now display images directly.',
            'Task history no longer always auto-expands when the panel gets wide; auto-expand can be turned off in the history pane.',
            'New page context-menu entry that sends the selected text to the current conversation draft (it is never sent automatically).',
            'New message recall: recall a sent message from its action menu, and the assistant reply plus run it triggered are removed from the conversation along with it.',
            'Interface details and interaction polish.',
          ],
        },
      ],
    },
  },
]
