// 把界面消息里的图片转换成模型请求分片。
//
// 请求只带「当前轮 + 最近一条带图历史消息」的图片（合计最多 4 张），
// 更早的图片用 [文件名] 文字占位，避免每轮 token 随历史线性增长。

import type { AgentMediaItem } from 'agent-core'
import type { ChatContentPart } from 'llm-client'
import {
  MAX_IMAGES_PER_MESSAGE,
  imagePlaceholder,
  type MessageImage,
} from '../shared/message-image'
import { mergeQuoteIntoText, type SelectionQuote } from '../shared/selection'
import { prepareImageDataUrl } from '../shared/image-pipeline'
import {
  loadImageDataUrl,
  persistMessageImages,
  type PendingImage,
} from '../shared/session-images'

export interface RequestImageMessage {
  role: 'user' | 'assistant'
  content: string
  status?: string
  images?: MessageImage[]
  /** 用户从页面带入的引用块；装配请求时拼到文字前面 */
  quote?: SelectionQuote
}

interface BuiltContent {
  content: string | ChatContentPart[]
  /** 实际带上的图片张数 */
  used: number
}

async function buildContent(
  text: string,
  images: MessageImage[] | undefined,
  budget: number,
): Promise<BuiltContent> {
  if (!images || images.length === 0) return { content: text, used: 0 }

  const parts: ChatContentPart[] = []
  if (text) parts.push({ type: 'text', text })
  const placeholders: string[] = []
  let used = 0

  for (const image of images) {
    if (used >= budget) {
      placeholders.push(image.kind === 'remote' ? `[${image.alt || image.url}]` : imagePlaceholder(image))
      continue
    }

    if (image.kind === 'remote') {
      parts.push({ type: 'image_url', image_url: { url: image.url } })
      used += 1
      continue
    }

    if (image.kind === 'missing') {
      placeholders.push(imagePlaceholder(image))
      continue
    }

    const dataUrl = await loadImageDataUrl(image.id)
    if (!dataUrl) {
      placeholders.push(imagePlaceholder(image))
      continue
    }
    parts.push({ type: 'image_url', image_url: { url: dataUrl } })
    used += 1
  }

  if (placeholders.length > 0) {
    const suffix = placeholders.join(' ')
    const textPart = parts.find((part): part is Extract<ChatContentPart, { type: 'text' }> => part.type === 'text')
    if (textPart) textPart.text = `${textPart.text}\n${suffix}`
    else parts.push({ type: 'text', text: suffix })
  }

  if (parts.length === 1 && parts[0].type === 'text') return { content: parts[0].text, used }
  return { content: parts, used }
}

/** 当前用户消息：文字 + 最多 4 张图。pending 是刚归一化、尚未从媒体仓读回的草稿图 */
export async function buildUserContent(
  text: string,
  images: MessageImage[] | undefined,
  pending?: PendingImage[],
): Promise<string | ChatContentPart[]> {
  if (pending && pending.length > 0) {
    const parts: ChatContentPart[] = []
    if (text) parts.push({ type: 'text', text })
    for (const image of pending.slice(0, MAX_IMAGES_PER_MESSAGE)) {
      parts.push({ type: 'image_url', image_url: { url: image.dataUrl } })
    }
    return parts
  }
  const built = await buildContent(text, images, MAX_IMAGES_PER_MESSAGE)
  return built.content
}

/**
 * 历史消息装配：只给最近一条带图消息保留预算，其余消息的图片转成占位文本。
 * 返回的 remaining 可用于后续工具图片注入时的额度提示。
 */
export async function buildHistoryMessages(
  messages: RequestImageMessage[],
  budget = MAX_IMAGES_PER_MESSAGE,
): Promise<{ messages: Array<{ role: 'user' | 'assistant'; content: string | ChatContentPart[] }>; remaining: number }> {
  const lastImageIndex = messages.reduce(
    (last, message, index) =>
      message.role === 'user' && message.images?.length ? index : last,
    -1,
  )

  let remaining = budget
  const result: Array<{ role: 'user' | 'assistant'; content: string | ChatContentPart[] }> = []

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    const text = mergeQuoteIntoText(message.content, message.quote)
    if (index === lastImageIndex && message.role === 'user') {
      const built = await buildContent(text, message.images, remaining)
      remaining = Math.max(0, remaining - built.used)
      result.push({ role: message.role, content: built.content })
      continue
    }

    const placeholders = (message.images ?? [])
      .map((image) =>
        image.kind === 'remote' ? `[${image.alt || image.url}]` : imagePlaceholder(image),
      )
      .join(' ')
    const content = placeholders
      ? `${text ? `${text}\n` : ''}${placeholders}`
      : text
    result.push({ role: message.role, content })
  }

  return { messages: result, remaining }
}

/**
 * 处理一轮任务产出的助手图片：
 * - data URL（模型直接生成 / 工具产出）→ 归一化后写媒体仓；
 * - 远程链接 → 只保留 URL，由界面直接渲染。
 */
export async function prepareAssistantImages(params: {
  sessionId: string
  messageId: string
  media: AgentMediaItem[] | undefined
  remoteImages: string[] | undefined
  limit: number
}): Promise<MessageImage[]> {
  const pending: PendingImage[] = []

  for (const item of params.media ?? []) {
    if (item.kind !== 'image') continue
    try {
      pending.push(
        await prepareImageDataUrl(item.dataUrl, {
          name: item.label ?? 'image',
          source: item.source,
        }),
      )
    } catch (error) {
      console.warn('[image] 助手图片处理失败', error)
    }
  }

  const stored = pending.length > 0
    ? await persistMessageImages({
        sessionId: params.sessionId,
        messageId: params.messageId,
        images: pending,
        limit: params.limit,
      })
    : []

  const remote: MessageImage[] = (params.remoteImages ?? []).map((url) => ({
    kind: 'remote',
    url,
  }))

  return [...stored, ...remote]
}
