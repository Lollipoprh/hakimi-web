import {
  createChatCompletion,
  parseEndpoint,
  type ChatContentPart,
} from 'llm-client'
import type { AgentTool, ToolResult } from 'agent-core'
import type { BrowserToolResponse } from 'browser-tools'
import { MESSAGE_TYPES } from '../../shared/index'
import type { MultimodalTarget } from '../../shared/storage'

interface FetchMediaData {
  dataUrl: string
  mimeType: string
  byteLength: number
  url: string
}

const MAX_RECOGNITION_CHARS = 4000

/**
 * recognize_image：主模型是纯文本时，用配置好的视觉模型「看」页面图片。
 *
 * 与 read_page_media 的区别：
 *   - read_page_media 把图片字节注入主模型上下文（仅主模型有视觉时可用）
 *   - recognize_image 让另一个视觉模型看图，只把文字结论交回主模型（识别桥）
 *
 * 注册条件见 sidepanel/App.tsx：主模型不具备视觉能力，且多模态面板配置了
 * 支持图片输入的供应商。识别结果属于临时证据，不落库。
 */
export function createRecognizeImageTool(target: MultimodalTarget): AgentTool {
  const { provider, model } = target
  const parsed = parseEndpoint(provider.baseUrl)

  return {
    name: 'recognize_image',
    description:
      'Look at an image on the current page and get a textual description or answer about it. ' +
      'Use this whenever the user asks what an image shows, asks to read text inside an image, or asks a question that needs visual details. ' +
      'Pass the currentSrc/src value returned by list_page_media. ' +
      'This is the only way to understand images with the current model, so call it instead of guessing.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Absolute http(s) image address, usually from list_page_media',
        },
        question: {
          type: 'string',
          description:
            'Optional specific question about the image, e.g. "这个图表里 2024 年的销售额是多少？". ' +
            'Omit to get a general description.',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    readOnly: true,
    timeoutMs: 120_000,
    execute: async (args, context): Promise<ToolResult> => {
      const url = typeof args.url === 'string' ? args.url.trim() : ''
      if (!url) {
        return { ok: false, code: 'invalid_args', message: '缺少 url' }
      }
      if (!parsed.ok) {
        return {
          ok: false,
          code: 'invalid_args',
          message: `图片识别供应商的 Base URL 无效：${parsed.error}`,
        }
      }
      if (!model.supportsVision) {
        return {
          ok: false,
          code: 'invalid_args',
          message:
            '所选图片识别模型未开启「图片输入」。请在设置 → 供应商 → 模型列表里勾选，或改选一个视觉模型。',
        }
      }
      if (!model.id) {
        return {
          ok: false,
          code: 'invalid_args',
          message: '所选图片识别模型缺少模型名。请在设置 → 供应商 → 模型列表中补全。',
        }
      }

      // 1. 由 Service Worker 代为下载（受 host_permissions 保护，不落缓存）
      let fetched: BrowserToolResponse<FetchMediaData> | undefined
      try {
        fetched = (await chrome.runtime.sendMessage({
          type: MESSAGE_TYPES.FETCH_MEDIA_BYTES,
          payload: { url },
        })) as BrowserToolResponse<FetchMediaData> | undefined
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, code: 'execution_failed', message: `下载图片失败：${message}` }
      }
      if (!fetched) {
        return { ok: false, code: 'execution_failed', message: '后台没有返回图片内容' }
      }
      if (!fetched.ok) {
        return { ok: false, code: fetched.error.code, message: fetched.error.message }
      }

      // 2. 交给识别供应商，只要文字结论
      const question =
        typeof args.question === 'string' && args.question.trim()
          ? args.question.trim()
          : '请详细描述这张图片的内容；如果图片中包含文字、表格或数据，请完整转录。'

      const content: ChatContentPart[] = [
        { type: 'image_url', image_url: { url: fetched.data.dataUrl } },
        { type: 'text', text: question },
      ]

      try {
        const result = await createChatCompletion({
          chatCompletionsUrl: parsed.endpoint.chatCompletionsUrl,
          apiKey: provider.apiKey,
          model: model.id,
          messages: [{ role: 'user', content }],
          signal: context.signal,
          timeoutMs: 110_000,
        })

        const text = result.content.trim()
        if (!text) {
          return {
            ok: false,
            code: 'execution_failed',
            message: '识别模型没有返回文字结果',
          }
        }

        const clipped =
          text.length > MAX_RECOGNITION_CHARS
            ? `${text.slice(0, MAX_RECOGNITION_CHARS)}…（已截断）`
            : text

        return {
          ok: true,
          message: `已用 ${provider.name} · ${model.id} 识别图片（${Math.round(fetched.data.byteLength / 1024)} KB）`,
          data: {
            text: clipped,
            providerName: provider.name,
            modelName: model.id,
            sourceUrl: url,
            // 识别结果是临时证据，不设置 mediaMode: 'persist'，也不会注入图片
          },
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, code: 'execution_failed', message: `图片识别失败：${message}` }
      }
    },
  }
}
