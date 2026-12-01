import {
  createChatCompletion,
  parseEndpoint,
  type ChatContentPart,
  type ChatMessage,
  type ChatRequest,
} from 'llm-client'
import type { AgentTool, ToolResult } from 'agent-core'
import type { MultimodalTarget } from '../../shared/storage'

interface GenerateImageArgs {
  prompt: string
  reference_images?: string[]
}

const MAX_REMOTE_GENERATED_IMAGES = 4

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
export function createGenerateImageTool(target: MultimodalTarget): AgentTool {
  const { provider, model } = target
  // baseUrl 可能是根地址、带版本地址或完整 /chat/completions 地址，统一走 parseEndpoint
  const parsed = parseEndpoint(provider.baseUrl)

  return {
    name: 'generate_image',
    description:
      'Generate images from a text prompt. Use when the user asks to create, draw, design, or produce an image. ' +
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
            'Optional. Data URLs of previously uploaded or generated images to use as reference/style. ' +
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

        // 构造请求消息：先放 reference_images（如果有），再放 prompt 文本
        const content: ChatContentPart[] = []

        // reference_images 是 data URL（暂不支持 attachment id，等 attachment-store 接入）
        if (Array.isArray(reference_images) && reference_images.length > 0) {
          for (const ref of reference_images) {
            if (typeof ref === 'string' && ref.startsWith('data:')) {
              content.push({ type: 'image_url', image_url: { url: ref } })
            }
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
