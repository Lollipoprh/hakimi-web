import {
  createChatCompletion,
  parseEndpoint,
  type ChatContentPart,
} from 'llm-client'
import type { AgentTool, ToolResult } from 'agent-core'
import type { BrowserToolResponse } from 'browser-tools'
import { MESSAGE_TYPES } from '../../shared/index'
import type { MultimodalTarget } from '../../shared/storage'
import { prepareAudioForModel } from './audio-codec'

interface FetchMediaData {
  dataUrl: string
  base64: string
  mimeType: string
  byteLength: number
  url: string
}

const MAX_RECOGNITION_CHARS = 6000

/**
 * recognize_audio：主模型是纯文本时，用配置好的音频模型「听」页面音频。
 *
 * 与图片链路完全同构：
 *   后台下载（no-store、魔数校验）→ 必要时转 16k 单声道 WAV
 *   → input_audio 分片发给识别供应商 → 只把文字结论交回主模型
 *
 * 识别结果是临时证据，不落库；注册条件见 sidepanel/App.tsx。
 */
export function createRecognizeAudioTool(target: MultimodalTarget): AgentTool {
  const { provider, model } = target
  const parsed = parseEndpoint(provider.baseUrl)

  return {
    name: 'recognize_audio',
    description:
      'Listen to an audio file on the current page and get a transcript or an answer about it. ' +
      'Use this when the user asks what an audio clip says, asks for a summary or action items, ' +
      'or asks a question that needs the spoken content. ' +
      'Pass the currentSrc/src value returned by list_page_media with kind "audio". ' +
      'This is the only way to understand audio with the current model, so call it instead of guessing.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Absolute http(s) audio address, from list_page_media with kind "audio"',
        },
        question: {
          type: 'string',
          description:
            'Optional specific question, e.g. "列出行动项、负责人和时间点". Omit to get a full transcript.',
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
          message: `音频识别供应商的 Base URL 无效：${parsed.error}`,
        }
      }
      if (!model.supportsAudio) {
        return {
          ok: false,
          code: 'invalid_args',
          message:
            '所选音频识别模型未开启「音频输入」。请在设置 → 供应商 → 模型列表里勾选，或改选一个音频模型。',
        }
      }
      if (!model.id) {
        return {
          ok: false,
          code: 'invalid_args',
          message: '所选音频识别模型缺少模型名。请在设置 → 供应商 → 模型列表中补全。',
        }
      }

      // 1. 后台下载（Service Worker 有 host_permissions，且不写 HTTP 缓存）
      let fetched: BrowserToolResponse<FetchMediaData> | undefined
      try {
        fetched = (await chrome.runtime.sendMessage({
          type: MESSAGE_TYPES.FETCH_MEDIA_BYTES,
          payload: { url, accept: 'audio' },
        })) as BrowserToolResponse<FetchMediaData> | undefined
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, code: 'execution_failed', message: `下载音频失败：${message}` }
      }
      if (!fetched) {
        return { ok: false, code: 'execution_failed', message: '后台没有返回音频内容' }
      }
      if (!fetched.ok) {
        return { ok: false, code: fetched.error.code, message: fetched.error.message }
      }

      // 2. 转成模型接受的 wav / mp3
      let encoded: Awaited<ReturnType<typeof prepareAudioForModel>>
      try {
        encoded = await prepareAudioForModel(fetched.data.base64, fetched.data.mimeType)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, code: 'invalid_args', message: `音频转码失败：${message}` }
      }

      // 3. 交给识别供应商，只要文字
      const question =
        typeof args.question === 'string' && args.question.trim()
          ? args.question.trim()
          : '请完整转写这段音频的语音内容；如果包含多人对话，请标注说话人。'

      const content: ChatContentPart[] = [
        { type: 'input_audio', input_audio: { data: encoded.data, format: encoded.format } },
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
          return { ok: false, code: 'execution_failed', message: '识别模型没有返回文字结果' }
        }

        const clipped =
          text.length > MAX_RECOGNITION_CHARS
            ? `${text.slice(0, MAX_RECOGNITION_CHARS)}…（已截断）`
            : text

        return {
          ok: true,
          message: `已用 ${provider.name} · ${model.id} 识别音频（${Math.round(fetched.data.byteLength / 1024)} KB${
            encoded.durationSec ? `，约 ${Math.round(encoded.durationSec)} 秒` : ''
          }）`,
          data: {
            text: clipped,
            providerName: provider.name,
            modelName: model.id,
            sourceUrl: url,
            ...(encoded.durationSec ? { durationSec: encoded.durationSec } : {}),
            // 识别结果是临时证据：不设 mediaMode，也不会注入媒体
          },
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, code: 'execution_failed', message: `音频识别失败：${message}` }
      }
    },
  }
}
