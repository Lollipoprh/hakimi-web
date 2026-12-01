import type { AgentTool, ToolResult } from 'agent-core'
import type { BrowserToolResponse } from 'browser-tools'
import { MESSAGE_TYPES } from '../../shared/index'

interface FetchMediaData {
  dataUrl: string
  mimeType: string
  byteLength: number
  url: string
}

/**
 * read_page_media：把一个页面媒体地址（通常来自 list_page_media）下载为图片证据。
 *
 * 分工：
 *   - Content Script 负责读地址（受页面 CORS 限制，不能跨域取字节）
 *   - Service Worker 有 host_permissions，负责下载并转 data URL
 *   - 本工具只做转发与结果整形，图片由 Agent Loop 注入为 user 消息
 */
export function createReadPageMediaTool(): AgentTool {
  return {
    name: 'read_page_media',
    description:
      'Fetch an image from the page by its address and show it to you as visual evidence. ' +
      'Pass the currentSrc/src value returned by list_page_media. ' +
      'Only http(s) images in JPEG/PNG/GIF/WebP are supported; SVG and video are rejected.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Absolute http(s) image address, usually from list_page_media',
        },
        note: {
          type: 'string',
          description: 'Optional short note about why this image matters to the task',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    readOnly: true,
    execute: async (args): Promise<ToolResult> => {
      const url = typeof args.url === 'string' ? args.url.trim() : ''
      if (!url) {
        return { ok: false, code: 'invalid_args', message: '缺少 url' }
      }
      const note = typeof args.note === 'string' ? args.note.slice(0, 200) : ''

      let response: BrowserToolResponse<FetchMediaData> | undefined
      try {
        response = (await chrome.runtime.sendMessage({
          type: MESSAGE_TYPES.FETCH_MEDIA_BYTES,
          payload: { url },
        })) as BrowserToolResponse<FetchMediaData> | undefined
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, code: 'execution_failed', message: `下载媒体失败：${message}` }
      }

      if (!response) {
        return { ok: false, code: 'execution_failed', message: '后台没有返回结果' }
      }
      if (!response.ok) {
        return { ok: false, code: response.error.code, message: response.error.message }
      }

      const { dataUrl, mimeType, byteLength } = response.data
      return {
        ok: true,
        message: `已获取图片（${mimeType}，${Math.round(byteLength / 1024)} KB）${note ? `：${note}` : ''}`,
        data: {
          mimeType,
          byteLength,
          url,
          ...(note ? { note } : {}),
          // imageParts 会被 Agent Loop 抽出注入为 user 消息，不进工具文本（避免 base64 撑爆上下文）
          imageParts: [dataUrl],
          // 识别用的页面图片只是临时证据：请求结束后释放，不落库
          mediaMode: 'temporary',
        },
      }
    },
  }
}
