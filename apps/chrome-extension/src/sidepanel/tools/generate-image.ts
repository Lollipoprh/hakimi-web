import {
  createChatCompletion,
  parseEndpoint,
  type ChatContentPart,
  type ChatRequest,
} from 'llm-client'
import type { AgentTool, ToolResult } from 'agent-core'
import { getSavedMedia, listSessionMedia } from '../../shared/media-store'
import type { MultimodalTarget } from '../../shared/storage'

interface GenerateImageArgs {
  prompt: string
  reference_images?: string[]
}

export interface GenerateImageOptions {
  /** 会话 id：用于把对话里的图片占位符 id 解析回媒体仓里的原图 */
  sessionId?: string
}

const MAX_REMOTE_GENERATED_IMAGES = 4
const MAX_REFERENCE_IMAGES = 4
/** 媒体仓 id：media-<时间戳>-<随机后缀> */
const MEDIA_ID_PATTERN = /media-[a-z0-9]+-[a-z0-9]+/i

/**
 * 把 reference_images 的一项解析成 data URL：
 * - 本轮 generate_image 返回的本地引用（gen-1）→ 直接从内存取；
 * - data:image/... 直接使用；
 * - 含 #media-... 的占位符、或裸 id → 从会话媒体仓取原图；
 * - 文件名 / [文件名] → 在会话媒体里找同名图片，取最新一张。
 */
async function resolveReferenceImage(
  reference: string,
  sessionId: string | undefined,
  localReferences: ReadonlyMap<string, string>,
): Promise<{ dataUrl: string; label: string } | null> {
  const value = reference.trim()
  if (!value) return null
  const local = localReferences.get(value)
  if (local) return { dataUrl: local, label: value }
  if (value.startsWith('data:image/')) return { dataUrl: value, label: 'data URL' }
  if (!sessionId) return null

  const id = MEDIA_ID_PATTERN.exec(value)?.[0].toLowerCase()
  if (id) {
    const record = await getSavedMedia(id)
    if (record && record.kind === 'image' && record.sessionId === sessionId) {
      return { dataUrl: record.dataUrl, label: record.name ?? id }
    }
    return null
  }

  // 兼容模型只回传占位符文本或文件名：同名图片取最新一张
  const name = value.replace(/^\[/, '').replace(/\]$/, '').trim()
  if (!name) return null
  const records = (await listSessionMedia(sessionId)).filter((item) => item.kind === 'image')
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index]
    if (record.name === name || record.label === name) {
      return { dataUrl: record.dataUrl, label: record.name ?? name }
    }
  }
  return null
}

/** 从模型回复里收集 https 图片链接：image_url 分片 + markdown / HTML / 裸链接 */
function collectRemoteImageUrls(
  remoteImages: readonly string[],
  textParts: readonly string[],
): string[] {
  const out: string[] = []
  const push = (url: string) => {
    const value = url.trim()
    if (!/^https?:\/\//i.test(value)) return
    if (out.includes(value) || out.length >= MAX_REMOTE_GENERATED_IMAGES) return
    out.push(value)
  }
  for (const url of remoteImages) push(url)
  for (const text of textParts) {
    // markdown 图片语法
    for (const match of text.matchAll(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/g)) push(match[1])
    // HTML <img src="...">
    for (const match of text.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) push(match[1])
    // 裸图片链接（带常见图片扩展名）
    for (const match of text.matchAll(
      /https?:\/\/[^\s"'<>()]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s"'<>)]*)?/gi,
    )) {
      push(match[0])
    }
  }
  return out
}

/**
 * 根据已配置的生成目标创建 generate_image 工具。
 * 仅当主模型不支持自然返回图片（supportsImageGeneration !== true）且
 * 多模态面板已配置 imageGeneration 模型时才注册（见 sidepanel/App.tsx 工具注册条件）。
 */
export function createGenerateImageTool(
  target: MultimodalTarget,
  options: GenerateImageOptions = {},
): AgentTool {
  const { provider, model } = target
  // baseUrl 可能是根地址、带版本地址或完整 /chat/completions 地址，统一走 parseEndpoint
  const parsed = parseEndpoint(provider.baseUrl)
  // 本轮生成的图片：模型还没拿到媒体仓 id 前，可以用 gen-N 引用同一轮刚生成的图
  const localReferences = new Map<string, string>()
  let localSequence = 0

  return {
    name: 'generate_image',
    description:
      'Generate images from a text prompt. Use when the user asks to create, draw, design, or produce an image. ' +
      'To edit, restyle or vary an image, pass its reference through reference_images: use the referenceIds returned by an earlier generate_image call in this turn (e.g. "gen-1"), or for an image from an earlier turn the "#media-..." token in its placeholder. ' +
      'The images will be shown inline in the conversation. ' +
      'Do NOT use this tool for questions about existing images — use the model\'s native image understanding instead.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description:
            'Detailed description of the image to generate. Be specific about style, subject, colors, composition, lighting, mood.',
        },
        reference_images: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional. Images to edit or use as reference/style. Each item is either a referenceId returned earlier in this turn (e.g. "gen-1"), ' +
            'a media id from an image placeholder in the conversation (the token after "#", e.g. "media-lx3k9-ab12cd"), or a data URL. ' +
            'Only include when the user explicitly references prior images.',
        },
      },
      required: ['prompt'],
    },
    readOnly: false,
    // 生图请求通常远慢于普通工具；不声明时会被全局 20s 工具超时中断
    timeoutMs: 120_000,
    execute: async (args, context) => {
      const { prompt, reference_images } = args as unknown as GenerateImageArgs

      if (typeof prompt !== 'string' || prompt.trim().length === 0) {
        return {
          ok: false,
          code: 'invalid_args',
          message: 'prompt 不能为空',
        }
      }

      try {
        if (!parsed.ok) {
          return {
            ok: false,
            code: 'invalid_args',
            message: `图片生成供应商的 Base URL 无效：${parsed.error}`,
          }
        }
        if (!model.supportsImageGeneration) {
          return {
            ok: false,
            code: 'invalid_args',
            message:
              '所选图片生成模型未开启「图片生成」。请在设置 → 供应商 → 模型列表里勾选，或改选其他模型。',
          }
        }
        if (!model.id) {
          return {
            ok: false,
            code: 'invalid_args',
            message: '所选图片生成模型缺少模型名。请在设置 → 供应商 → 模型列表中补全。',
          }
        }

        // 构造请求消息：先放参考图（解析自媒体仓），再放 prompt 文本
        const content: ChatContentPart[] = []
        const unresolved: string[] = []

        if (Array.isArray(reference_images) && reference_images.length > 0) {
          for (const ref of reference_images.slice(0, MAX_REFERENCE_IMAGES)) {
            if (typeof ref !== 'string' || ref.trim().length === 0) continue
            const resolved = await resolveReferenceImage(ref, options.sessionId, localReferences)
            if (resolved) content.push({ type: 'image_url', image_url: { url: resolved.dataUrl } })
            else unresolved.push(ref.trim())
          }
        }

        if (unresolved.length > 0) {
          return {
            ok: false,
            code: 'invalid_args',
            message:
              `参考图找不到原图：${unresolved.join('、')}。` +
              '请传入同一轮 generate_image 返回的 referenceId（如 gen-1），或对话里图片占位符的 id（占位符形如 [文件名 #media-…]，取 # 后面的值），' +
              '或重新上传图片；超过会话图片保存上限的图片会被清理。',
          }
        }

        content.push({ type: 'text', text: prompt.trim() })

        const request: ChatRequest = {
          chatCompletionsUrl: parsed.endpoint.chatCompletionsUrl,
          apiKey: provider.apiKey,
          model: model.id,
          messages: [{ role: 'user', content }],
          signal: context.signal,
          // 留出 10s 余量，让供应商超时先以可读错误返回，而不是撞上工具硬超时
          timeoutMs: 110_000,
        }

        const result = await createChatCompletion(request)

        // 从 content parts 里提取 data URL 图片
        const dataUrls: string[] = []
        const textParts: string[] = []

        const rawContent = result.message.content
        if (typeof rawContent === 'string') {
          textParts.push(rawContent)
        } else if (Array.isArray(rawContent)) {
          for (const part of rawContent) {
            if (part.type === 'text') {
              textParts.push(part.text)
            } else if (part.type === 'image_url' && part.image_url?.url.startsWith('data:')) {
              dataUrls.push(part.image_url.url)
            }
          }
        }

        // 也从 result.generatedImages 拿一份（chat.ts 已提取好的）
        for (const img of result.generatedImages) {
          if (!dataUrls.includes(img.dataUrl)) dataUrls.push(img.dataUrl)
        }

        // 不少供应商在 Chat Completions 里只返回 https 图片链接而不是 data URL。
        // 远程链接交给 Agent Loop 透传到界面渲染；markdown 图片语法也按同样方式兜底。
        const remoteImageUrls = collectRemoteImageUrls(result.remoteImages, textParts)

        if (dataUrls.length === 0 && remoteImageUrls.length === 0) {
          const textLength = textParts.join('').trim().length
          return {
            ok: false,
            code: 'execution_failed',
            message:
              `生成供应商没有返回图片（finish_reason: ${result.finishReason ?? '未知'}，文本 ${textLength} 字）。` +
              '当前支持 data URL、https 图片链接、markdown / HTML 图片语法和 message.images 字段；' +
              '如果供应商用了其他字段，请把原始响应贴出来。',
          }
        }

        const images = dataUrls.length + remoteImageUrls.length
        // 本轮生成图的本地引用：模型可在同一轮下一次 generate_image 里传 gen-N 修改原图
        const referenceIds = dataUrls.map((dataUrl) => {
          const reference = `gen-${(localSequence += 1)}`
          localReferences.set(reference, dataUrl)
          return reference
        })
        return {
          ok: true,
          message: `已生成 ${images} 张图片，来自 ${provider.name} · ${model.id}。`,
          data: {
            count: images,
            providerName: provider.name,
            modelName: model.id,
            providerNote: textParts.join('').trim(),
            // data URL 交给 Agent Loop 注入为 user 消息并持久化；不进工具文本，避免 base64 撑爆上下文
            ...(dataUrls.length > 0 ? { imageParts: dataUrls, mediaMode: 'persist' } : {}),
            // 远程链接由 Agent Loop 透传到界面直接渲染，不下载、不落库
            ...(remoteImageUrls.length > 0 ? { remoteImageUrls } : {}),
            // 同一轮内修改原图时用这些引用，无需等媒体仓落库
            ...(referenceIds.length > 0 ? { referenceIds } : {}),
          },
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return {
          ok: false,
          code: 'execution_failed',
          message: `生成图片失败：${msg}`,
        }
      }
    },
  }
}
