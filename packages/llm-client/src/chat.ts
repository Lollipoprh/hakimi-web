// OpenAI 兼容 Chat Completions 客户端
// 支持非流式与 SSE 流式、多轮消息、Tool Calls、超时与可取消请求
// 不硬编码任何厂商地址或模型名，全部由调用方传入

import { LLMError, extractServerMessage, httpStatusToLLMError } from './errors'
import { consumeSseStream } from './sse'

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

/** 多模态消息分片类型；v1 图片生成响应会用到 image_url part */
export interface ChatTextPart {
  type: 'text'
  text: string
}

export interface ChatImageUrlPart {
  type: 'image_url'
  image_url: { url: string }
}

/** 音频输入分片：OpenAI 兼容协议只接受 base64 + 格式 */
export interface ChatInputAudioPart {
  type: 'input_audio'
  input_audio: { data: string; format: 'wav' | 'mp3' }
}

export type ChatContentPart = ChatTextPart | ChatImageUrlPart | ChatInputAudioPart

/** 模型在 Chat Completions 中返回的生成图片（仅 data URL 形式） */
export interface GeneratedImage {
  mimeType: string
  /** data:...;base64, 前缀完整 URL */
  dataUrl: string
}

export interface ToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    /** JSON 字符串，可能被模型写坏，执行前必须校验 */
    arguments: string
  }
}

export interface ToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    /** JSON Schema 子集，由工具提供方定义 */
    parameters: Record<string, unknown>
  }
}

export interface ChatMessage {
  role: ChatRole
  /** assistant 只调用工具时可以为 null。
   *  多模态 assistant 消息可能是 ChatContentPart 数组；历史存储时可统一成 string。 */
  content: string | ChatContentPart[] | null
  /** assistant 消息中的工具调用 */
  tool_calls?: ToolCall[]
  /** role=tool 时对应的调用 id */
  tool_call_id?: string
}

export interface ChatRequest {
  /** 归一化后的完整 Chat Completions 地址 */
  chatCompletionsUrl: string
  apiKey: string
  model: string
  messages: ChatMessage[]
  /** 提供的工具；为空则不参与请求体，兼容不支持工具的服务 */
  tools?: ToolDefinition[]
  /** 默认 auto */
  toolChoice?: 'auto' | 'none'
  /** 外部取消信号（用户点击停止） */
  signal?: AbortSignal
  /** 整体超时，默认 120 秒 */
  timeoutMs?: number
}

export interface ChatResult {
  /** 拼接后的文本（只收集 type===text 的 parts） */
  content: string
  finishReason: string | null
  /** 完整消息，可直接追加到对话历史；content 可能是 ChatContentPart 数组 */
  message: ChatMessage
  toolCalls: ToolCall[]
  /** 主模型自然返回的 data URL 图片；仅当 provider.supportsImageGeneration 时填充 */
  generatedImages: GeneratedImage[]
  /** 主模型直接返回的远程图片链接（http/https），由界面渲染，不自动下载 */
  remoteImages: string[]
  /** 本次请求的 token 用量；服务未返回时为 undefined */
  usage?: TokenUsage
}

/** OpenAI 兼容接口的 usage 字段，统一成 camelCase */
export interface TokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

const DEFAULT_CHAT_TIMEOUT_MS = 120_000

export async function createChatCompletion(request: ChatRequest): Promise<ChatResult> {
  const context = createRequestContext(request)

  try {
    const response = await fetch(request.chatCompletionsUrl, {
      method: 'POST',
      headers: buildHeaders(request.apiKey),
      body: JSON.stringify(buildRequestBody(request, false)),
      signal: context.signal,
    })

    const bodyText = await response.text()

    if (!response.ok) {
      throw httpStatusToLLMError(response.status, extractServerMessage(bodyText))
    }

    let payload: unknown
    try {
      payload = JSON.parse(bodyText)
    } catch {
      throw new LLMError('protocol', '接口返回的不是 JSON，可能不是 Chat Completions 兼容服务')
    }

    const choice = getFirstChoice(payload)
    const { text, generatedImages, remoteImages, parts } = extractResponseContent(choice)
    const toolCalls = normalizeToolCalls(getChoiceMessageToolCalls(choice))
    const usage = parseUsage(payload)

    if (
      !text &&
      generatedImages.length === 0 &&
      remoteImages.length === 0 &&
      toolCalls.length === 0
    ) {
      throw new LLMError('protocol', '返回结构缺少 message.content')
    }

    return {
      content: text,
      finishReason: getFinishReason(choice),
      message: {
        role: 'assistant',
        content: parts ?? (text || null),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      },
      toolCalls,
      generatedImages,
      remoteImages,
      ...(usage ? { usage } : {}),
    }
  } catch (error) {
    throw normalizeError(error, context)
  } finally {
    context.cleanup()
  }
}

/**
 * 流式对话。每次收到文本增量时调用 onDelta，返回累计结果。
 * tool_calls 是按下标分片的增量：id / name / arguments 会散落在多个事件里，
 * 因此这里按 index 建缓冲，全部事件结束后才组装成完整调用。
 */
export async function streamChatCompletion(
  request: ChatRequest,
  onDelta: (delta: string) => void,
): Promise<ChatResult> {
  const context = createRequestContext(request)

  try {
    const response = await fetch(request.chatCompletionsUrl, {
      method: 'POST',
      headers: buildHeaders(request.apiKey),
      body: JSON.stringify(buildRequestBody(request, true)),
      signal: context.signal,
    })

    if (!response.ok) {
      const bodyText = await response.text()
      throw httpStatusToLLMError(response.status, extractServerMessage(bodyText))
    }

    if (!response.body) {
      throw new LLMError('protocol', '流式响应缺少 body，请尝试关闭流式输出')
    }

    let content = ''
    let finishReason: string | null = null
    let malformedEvents = 0
    let usage: TokenUsage | null = null
    const toolCallBuffers = new Map<number, ToolCallBuffer>()
    let lastFullChoice: NormalizedChoice | null = null

    await consumeSseStream(response.body, (data) => {
      const trimmed = data.trim()
      if (!trimmed) return
      if (trimmed === '[DONE]') return

      let chunk: unknown
      try {
        chunk = JSON.parse(trimmed)
      } catch {
        malformedEvents += 1
        return
      }

      // include_usage 时，用量会在最后一个 choices 为空的分片里返回
      usage = parseUsage(chunk) ?? usage

      const choice = getFirstChoice(chunk)
      if (!choice) return

      // 记录最后一个完整 choice（SSE 通常在最后一个事件把完整 message 放回来）
      lastFullChoice = choice

      const delta = getChoiceDeltaContent(choice)
      if (delta) {
        content += delta
        onDelta(delta)
      }

      accumulateToolCallDeltas(toolCallBuffers, getChoiceDeltaToolCalls(choice))

      const reason = getFinishReason(choice)
      if (reason) finishReason = reason
    })

    const toolCalls = buildToolCallsFromBuffers(toolCallBuffers)

    // 流式结束后，尝试从最后一个完整 choice 里提取多模态 parts（图像生成的 data URL 通常在此）
    let generatedImages: GeneratedImage[] = []
    let remoteImages: string[] = []
    let finalMessageContent: string | ChatContentPart[] | null = content || null
    if (lastFullChoice) {
      const { text, generatedImages: images, remoteImages: remotes, parts } = extractResponseContent(lastFullChoice)
      if (text) content = text // 用服务端最终文本覆盖增量累积（服务可能修正）
      if (images.length > 0) generatedImages = images
      if (remotes.length > 0) remoteImages = remotes
      if (parts) finalMessageContent = parts
      else if (content) finalMessageContent = content
      else finalMessageContent = null
    }

    // 一条内容都没解析出来却有非法事件，说明对方不是兼容的流式实现
    if (
      !content &&
      toolCalls.length === 0 &&
      generatedImages.length === 0 &&
      remoteImages.length === 0 &&
      malformedEvents > 0
    ) {
      throw new LLMError('protocol', '流式响应格式不兼容，请在设置中关闭流式输出后重试')
    }

    return {
      content,
      finishReason,
      message: {
        role: 'assistant',
        content: finalMessageContent,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      },
      toolCalls,
      generatedImages,
      remoteImages,
      ...(usage ? { usage } : {}),
    }
  } catch (error) {
    throw normalizeError(error, context)
  } finally {
    context.cleanup()
  }
}

function buildRequestBody(request: ChatRequest, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model,
    messages: request.messages,
    stream,
  }

  // 流式请求显式索要 usage；不支持该字段的服务由 parseUsage 兜底为 undefined
  if (stream) {
    body.stream_options = { include_usage: true }
  }

  if (request.tools && request.tools.length > 0) {
    body.tools = request.tools
    body.tool_choice = request.toolChoice ?? 'auto'
  }

  return body
}

function buildHeaders(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  }
}

interface RequestContext {
  signal: AbortSignal
  timedOut: () => boolean
  cleanup: () => void
}

function createRequestContext(request: ChatRequest): RequestContext {
  if (request.signal?.aborted) {
    throw new LLMError('aborted', '请求已取消')
  }

  const timeoutMs = request.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onExternalAbort = () => controller.abort()
  request.signal?.addEventListener('abort', onExternalAbort, { once: true })

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer)
      request.signal?.removeEventListener('abort', onExternalAbort)
    },
  }
}

function normalizeError(error: unknown, context: RequestContext): LLMError {
  if (error instanceof LLMError) return error

  if (context.timedOut()) {
    return new LLMError('timeout', '请求超时，请检查网络或缩短对话长度后重试')
  }
  if (context.signal.aborted) {
    return new LLMError('aborted', '请求已取消')
  }
  if (error instanceof TypeError) {
    // fetch 在缺少站点权限、网络不可达或 CORS 失败时抛 TypeError
    return new LLMError('network', `无法连接模型服务：${error.message}`)
  }

  return new LLMError('network', error instanceof Error ? error.message : String(error))
}

interface NormalizedChoice {
  message?: { content?: unknown; tool_calls?: unknown; images?: unknown }
  delta?: { content?: unknown; tool_calls?: unknown; images?: unknown }
  finish_reason?: unknown
}

function getFirstChoice(payload: unknown): NormalizedChoice | null {
  if (!payload || typeof payload !== 'object') return null
  const choices = (payload as Record<string, unknown>).choices
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0]
  if (!first || typeof first !== 'object') return null
  return first as NormalizedChoice
}

function getChoiceMessageContent(choice: NormalizedChoice | null): string | null {
  const content = choice?.message?.content
  return typeof content === 'string' ? content : null
}

function getChoiceMessageToolCalls(choice: NormalizedChoice | null): unknown {
  return choice?.message?.tool_calls
}

function getChoiceDeltaContent(choice: NormalizedChoice): string {
  const content = choice.delta?.content
  return typeof content === 'string' ? content : ''
}

function getChoiceDeltaToolCalls(choice: NormalizedChoice): unknown {
  return choice.delta?.tool_calls
}

function getFinishReason(choice: NormalizedChoice | null): string | null {
  const reason = choice?.finish_reason
  return typeof reason === 'string' && reason ? reason : null
}

function toTokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null
}

/** 解析 OpenAI 兼容的 usage 字段；缺失或非法时返回 null，不影响主流程 */
function parseUsage(payload: unknown): TokenUsage | null {
  if (!payload || typeof payload !== 'object') return null
  const usage = (payload as Record<string, unknown>).usage
  if (!usage || typeof usage !== 'object') return null

  const record = usage as Record<string, unknown>
  const promptTokens = toTokenCount(record.prompt_tokens)
  const completionTokens = toTokenCount(record.completion_tokens)
  if (promptTokens === null && completionTokens === null) return null

  return {
    promptTokens: promptTokens ?? 0,
    completionTokens: completionTokens ?? 0,
    totalTokens:
      toTokenCount(record.total_tokens) ?? (promptTokens ?? 0) + (completionTokens ?? 0),
  }
}

/** 解析非流式返回中的完整 tool_calls */
function normalizeToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return []

  const calls: ToolCall[] = []
  raw.forEach((entry, index) => {
    const call = normalizeToolCallEntry(entry, index)
    if (call) calls.push(call)
  })
  return calls
}

function normalizeToolCallEntry(entry: unknown, index: number, fallbackId?: string): ToolCall | null {
  if (!entry || typeof entry !== 'object') return null
  const item = entry as Record<string, unknown>
  const fn = item.function
  if (!fn || typeof fn !== 'object') return null

  const fnRecord = fn as Record<string, unknown>
  if (typeof fnRecord.name !== 'string' || !fnRecord.name) return null

  return {
    id: typeof item.id === 'string' && item.id ? item.id : (fallbackId ?? `call_${index}`),
    type: 'function',
    function: {
      name: fnRecord.name,
      arguments: typeof fnRecord.arguments === 'string' ? fnRecord.arguments : '',
    },
  }
}

interface ToolCallBuffer {
  id?: string
  name?: string
  arguments: string
}

/** 流式增量：按下标累积 id / name / arguments，arguments 逐字符拼接 */
function accumulateToolCallDeltas(
  buffers: Map<number, ToolCallBuffer>,
  raw: unknown,
): void {
  if (!Array.isArray(raw)) return

  raw.forEach((entry, arrayIndex) => {
    if (!entry || typeof entry !== 'object') return
    const item = entry as Record<string, unknown>

    const index =
      typeof item.index === 'number' && Number.isInteger(item.index) ? item.index : arrayIndex

    const buffer = buffers.get(index) ?? { arguments: '' }
    const fn = item.function
    if (fn && typeof fn === 'object') {
      const fnRecord = fn as Record<string, unknown>
      // name 通常只出现一次，取最后一个非空值，避免重复拼接
      if (typeof fnRecord.name === 'string' && fnRecord.name) {
        buffer.name = fnRecord.name
      }
      if (typeof fnRecord.arguments === 'string') {
        buffer.arguments += fnRecord.arguments
      }
    }
    if (typeof item.id === 'string' && item.id) {
      buffer.id = item.id
    }

    buffers.set(index, buffer)
  })
}

function buildToolCallsFromBuffers(buffers: Map<number, ToolCallBuffer>): ToolCall[] {
  return [...buffers.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, buffer]) => {
      if (!buffer.name) return null
      const call: ToolCall = {
        id: buffer.id ?? `call_${index}`,
        type: 'function',
        function: { name: buffer.name, arguments: buffer.arguments },
      }
      return call
    })
    .filter((call): call is ToolCall => call !== null)
}

/**
 * 从 choice 的 message.content 里提取文本和生成图片。
 * 既处理传统的 string content，也处理 ChatContentPart 数组。
 * parts 返回完整数组（若原始为数组），供上层保留历史上下文；
 * 若原始为字符串则 parts 为 null。
 */
function extractResponseContent(choice: NormalizedChoice | null): {
  text: string
  generatedImages: GeneratedImage[]
  remoteImages: string[]
  parts: ChatContentPart[] | null
} {
  const content = choice?.message?.content
  const generatedImages: GeneratedImage[] = []
  const remoteImages: string[] = []

  // 部分网关（New API / One API 等）把生成图片放在非标准的 message.images 里，
  // 而不是 message.content 的 image_url 分片；两种位置都要解析。
  extractMessageImages(choice?.message?.images, generatedImages, remoteImages)

  // 传统字符串路径
  if (typeof content === 'string') {
    let text = extractInlineImages(content, generatedImages, remoteImages)
    const rawImage = maybeRawBase64Image(text)
    if (rawImage) {
      addResponseImage(rawImage, generatedImages, remoteImages)
      text = ''
    }
    return { text, generatedImages, remoteImages, parts: null }
  }

  // 数组路径（多模态响应：文本 + 图片 混合）
  if (Array.isArray(content)) {
    let text = ''
    const parts: ChatContentPart[] = []

    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const record = part as Record<string, unknown>
      const type = record.type
      if (type === 'text' && typeof record.text === 'string') {
        // 有些网关把图片以 data URL 或裸 base64 塞进 text 分片，先抽出来，避免撑爆上下文
        let partText = extractInlineImages(record.text, generatedImages, remoteImages)
        const rawImage = maybeRawBase64Image(partText)
        if (rawImage) {
          addResponseImage(rawImage, generatedImages, remoteImages)
          partText = ''
        }
        if (partText) {
          text += partText
          parts.push({ type: 'text', text: partText })
        }
      } else if (type === 'image_url' && typeof record.image_url === 'object') {
        const urlObj = record.image_url as Record<string, unknown>
        const url = urlObj.url
        if (typeof url === 'string') {
          parts.push({ type: 'image_url', image_url: { url } })
          addResponseImage(url, generatedImages, remoteImages)
        }
      }
      // 其他 part 类型（如 input_audio）忽略
    }

    return { text, generatedImages, remoteImages, parts }
  }

  return { text: '', generatedImages, remoteImages, parts: null }
}

/** text 里内联的 data URL 图片：抽到生成图并从文本中移除 */
const INLINE_DATA_URL_IMAGE = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+/gi

function extractInlineImages(
  text: string,
  generatedImages: GeneratedImage[],
  remoteImages: string[],
): string {
  if (!text.includes('data:image/')) return text
  return text.replace(INLINE_DATA_URL_IMAGE, (match) => {
    addResponseImage(match.trim(), generatedImages, remoteImages)
    return ''
  })
}

/**
 * 有些供应商直接把裸 base64 当文本返回（长度通常几十万字符）。
 * 只在整段文本几乎全是 base64 字符时兜底，避免误伤正常回答。
 */
function maybeRawBase64Image(text: string): string | null {
  const value = text.trim()
  if (value.length < 1000) return null
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(value)) return null
  const base64 = value.replace(/\s+/g, '')
  if (base64.length < 1000) return null
  return `data:image/png;base64,${base64}`
}

/** 单个图片地址：data URL 归为生成图，http(s) 归为远程图；重复项忽略 */
function addResponseImage(
  url: string,
  generatedImages: GeneratedImage[],
  remoteImages: string[],
): void {
  const value = url.trim()
  if (/^data:image\//i.test(value)) {
    if (generatedImages.some((image) => image.dataUrl === value)) return
    const mimeTypeMatch = value.match(/^data:([^;]+);/)
    generatedImages.push({ mimeType: mimeTypeMatch?.[1] ?? 'image/png', dataUrl: value })
    return
  }
  if (/^https?:\/\//i.test(value) && !remoteImages.includes(value)) remoteImages.push(value)
}

/** 解析 message.images：兼容字符串、image_url 对象、url / b64_json / data 字段 */
function extractMessageImages(
  raw: unknown,
  generatedImages: GeneratedImage[],
  remoteImages: string[],
): void {
  if (!Array.isArray(raw)) return

  for (const entry of raw) {
    if (typeof entry === 'string') {
      addResponseImage(entry, generatedImages, remoteImages)
      continue
    }
    if (!entry || typeof entry !== 'object') continue

    const record = entry as Record<string, unknown>
    const imageUrl = record.image_url
    if (typeof imageUrl === 'string') {
      addResponseImage(imageUrl, generatedImages, remoteImages)
    } else if (imageUrl && typeof imageUrl === 'object') {
      const url = (imageUrl as Record<string, unknown>).url
      if (typeof url === 'string') addResponseImage(url, generatedImages, remoteImages)
    }
    if (typeof record.url === 'string') addResponseImage(record.url, generatedImages, remoteImages)
    if (typeof record.data === 'string' && record.data.startsWith('data:')) {
      addResponseImage(record.data, generatedImages, remoteImages)
    }
    if (typeof record.b64_json === 'string' && record.b64_json) {
      addResponseImage(`data:image/png;base64,${record.b64_json}`, generatedImages, remoteImages)
    }
  }
}
