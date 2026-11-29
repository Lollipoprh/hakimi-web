// Agent Loop
// 循环：模型请求 → 参数校验 → 工具执行 → 结果回传 → 下一轮，直到模型给出最终答复或触发停止条件
// 硬约束：轮次上限、单次工具超时、重复调用拦截、随时取消；所有调用留结构化日志

import {
  LLMError,
  createChatCompletion,
  streamChatCompletion,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type TokenUsage,
  type ToolCall,
} from 'llm-client'
import { ToolRegistry } from './registry'
import { validateToolArguments } from './validation'
import type {
  AgentRunResult,
  AgentTool,
  AgentToolContext,
  AgentToolEvent,
  AgentToolLog,
  ConfirmationRequest,
  ConfirmationResult,
  StopReason,
  ToolErrorCode,
  ToolResult,
} from './types'

export interface AgentChatConfig {
  chatCompletionsUrl: string
  apiKey: string
  model: string
  supportsStreaming: boolean
  supportsToolCalls: boolean
}

export interface AgentLimits {
  /** 最多几轮模型工具调用 */
  maxRounds: number
  /** 单次工具执行超时 */
  toolTimeoutMs: number
  /** 单次模型请求超时 */
  requestTimeoutMs: number
}

export const DEFAULT_AGENT_LIMITS: AgentLimits = {
  maxRounds: 50,
  toolTimeoutMs: 20_000,
  requestTimeoutMs: 120_000,
}

export interface AgentRunOptions {
  chat: AgentChatConfig
  tools: ToolRegistry
  messages: ChatMessage[]
  limits?: Partial<AgentLimits>
  signal?: AbortSignal
  tabId?: number
  /** 宿主可预先指定任务 ID，便于在任务开始前就关联日志与界面状态 */
  taskId?: string
  onTextDelta?: (delta: string) => void
  onToolEvent?: (event: AgentToolEvent) => void
  onLog?: (log: AgentToolLog) => void
  /**
   * 副作用动作执行前询问宿主是否允许。返回 true=执行，false=拒绝；
   * 返回对象时可附带保存方式 choice，loop 会注入工具 context。
   * 回调内的 signal 与外层 signal 共用；abort 时应抛出，让 loop 取消等待。
   */
  onConfirmationRequest?: (request: ConfirmationRequest) => Promise<ConfirmationResult>
  /** 每轮结束后（模型已返回 + 所有工具已执行）触发，宿主可持久化检查点 */
  onCheckpoint?: (messages: ChatMessage[], rounds: number, taskId: string) => void
}

export async function runAgentLoop(options: AgentRunOptions): Promise<AgentRunResult> {
  const limits: AgentLimits = { ...DEFAULT_AGENT_LIMITS, ...options.limits }
  const taskId = options.taskId ?? crypto.randomUUID()
  const messages: ChatMessage[] = [...options.messages]
  const logs: AgentToolLog[] = []
  const executedSignatures = new Set<string>()

  let rounds = 0
  let finalText = ''
  // 一轮任务可能包含多次模型请求，用量按轮累加；服务不返回 usage 时保持 undefined
  const usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  let hasUsage = false
  // 单次请求的输入 token，供宿主校准上下文估算；整轮累加值不能用于校准
  let lastPromptTokens: number | undefined

  const finish = (stopReason: StopReason, extra: Partial<AgentRunResult> = {}): AgentRunResult => ({
    stopReason,
    rounds,
    finalText,
    logs,
    messages,
    ...(hasUsage ? { usage: { ...usage } } : {}),
    ...(lastPromptTokens !== undefined ? { lastPromptTokens } : {}),
    ...extra,
  })

  while (rounds < limits.maxRounds) {
    if (options.signal?.aborted) return finish('cancelled')
    rounds += 1

    const request: ChatRequest = {
      chatCompletionsUrl: options.chat.chatCompletionsUrl,
      apiKey: options.chat.apiKey,
      model: options.chat.model,
      messages,
      tools: options.chat.supportsToolCalls ? options.tools.toDefinitions() : undefined,
      toolChoice: 'auto',
      signal: options.signal,
      timeoutMs: limits.requestTimeoutMs,
    }

    let result: ChatResult
    try {
      result = options.chat.supportsStreaming
        ? await streamChatCompletion(request, (delta) => options.onTextDelta?.(delta))
        : await createChatCompletion(request)
    } catch (error) {
      if (options.signal?.aborted || (error instanceof LLMError && error.code === 'aborted')) {
        return finish('cancelled')
      }
      return finish('error', { error: describeError(error) })
    }

    messages.push(result.message)
    if (result.content) finalText = result.content

    if (result.usage) {
      hasUsage = true
      lastPromptTokens = result.usage.promptTokens
      usage.promptTokens += result.usage.promptTokens
      usage.completionTokens += result.usage.completionTokens
      usage.totalTokens += result.usage.totalTokens
    }

    // 没有工具调用：模型已给出最终答复
    if (result.toolCalls.length === 0) {
      return finish('completed')
    }

    // 已到最后一轮：工具结果没有机会再交给模型。
    // 但这一轮的 tool_calls 必须各自有应答，否则消息序列不合法，
    // 后续历史回放会被服务拒绝；因此由 loop 自行合成 round_limit 应答。
    if (rounds >= limits.maxRounds) {
      for (const call of result.toolCalls) {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({
            ok: false,
            code: 'round_limit',
            message: '该调用因达到轮次上限未执行',
          }),
        })
      }
      return finish('round_limit', {
        pendingCalls: result.toolCalls,
        signatures: [...executedSignatures],
      })
    }

    for (const call of result.toolCalls) {
      if (options.signal?.aborted) return finish('cancelled')

      const executed = await executeToolCall({
        call,
        round: rounds,
        taskId,
        tools: options.tools,
        tabId: options.tabId,
        signal: options.signal,
        toolTimeoutMs: limits.toolTimeoutMs,
        executedSignatures,
        onToolEvent: options.onToolEvent,
        onConfirmationRequest: options.onConfirmationRequest,
      })

      logs.push(executed.log)
      options.onLog?.(executed.log)
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: buildToolContent(call.function.name, executed.modelPayload),
      })
    }

    // 每轮结束：持久化检查点，供中断恢复使用
    options.onCheckpoint?.(messages, rounds, taskId)
  }

  // 理论上前面的检查已覆盖，这里兜底
  return finish('round_limit')
}

interface ExecuteToolParams {
  call: ToolCall
  round: number
  taskId: string
  tools: ToolRegistry
  tabId?: number
  signal?: AbortSignal
  toolTimeoutMs: number
  executedSignatures: Set<string>
  onToolEvent?: (event: AgentToolEvent) => void
  onConfirmationRequest?: (request: ConfirmationRequest) => Promise<ConfirmationResult>
}

interface ExecutedToolCall {
  /** 回传给模型的结构化结果 */
  modelPayload: Record<string, unknown>
  log: AgentToolLog
}

async function executeToolCall(params: ExecuteToolParams): Promise<ExecutedToolCall> {
  const { call, round, taskId, toolTimeoutMs, onToolEvent } = params
  const toolName = call.function.name
  const startedAt = Date.now()
  let argsPreview = '(无法解析)'

  const baseLog = (): AgentToolLog => ({
    taskId,
    round,
    toolName,
    argsRedacted: argsPreview,
    ok: false,
    message: '',
    durationMs: Date.now() - startedAt,
  })

  const fail = (code: ToolErrorCode, message: string): ExecutedToolCall => {
    const durationMs = Date.now() - startedAt
    onToolEvent?.({
      id: call.id,
      round,
      name: toolName,
      argsPreview,
      status: 'error',
      durationMs,
      summary: message,
      errorCode: code,
    })
    return {
      modelPayload: { ok: false, code, message },
      log: { ...baseLog(), ok: false, code, message, durationMs },
    }
  }

  // 1. 参数 JSON 解析
  let parsedArgs: Record<string, unknown>
  try {
    const raw = call.function.arguments.trim()
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fail('invalid_json', '工具参数必须是 JSON 对象，调用未执行')
    }
    parsedArgs = parsed as Record<string, unknown>
    argsPreview = previewArgs(parsedArgs)
  } catch {
    return fail('invalid_json', '工具参数不是合法 JSON，调用未执行')
  }

  // 2. 工具存在性
  const tool = params.tools.get(toolName)
  if (!tool) {
    const available = params.tools.names().join('、') || '无'
    return fail('unknown_tool', `未知工具「${toolName}」，可用工具：${available}`)
  }

  // 3. 参数结构校验
  const validation = validateToolArguments(tool.parameters, parsedArgs)
  if (!validation.ok) {
    return fail('invalid_args', `参数不合法：${validation.error}`)
  }

  // 4. 重复调用拦截（同一任务内相同工具 + 相同参数）
  //    只读工具允许重复执行：页面变化后重读快照是正常操作，由轮次上限兜底
  //    签名只在调用真正成功后登记：失败或被拒绝的调用没有产生副作用，
  //    模型修正上下文后应能重试同一调用（例如先 switch_tab 再 close_tab）
  let signature: string | undefined
  if (!tool.readOnly) {
    signature = `${tool.name}:${stableStringify(validation.value)}`
    if (params.executedSignatures.has(signature)) {
      return fail('duplicate_call', '与本次任务中已执行过的调用完全相同，已跳过以避免重复副作用')
    }
  }

  // 5. 副作用动作确认：没有 onConfirmationRequest 时默认允许，保持向后兼容
  let confirmationChoice: string | undefined
  if (tool.requiresConfirmation) {
    onToolEvent?.({
      id: call.id,
      round,
      name: toolName,
      argsPreview,
      status: 'awaiting_confirmation',
      summary: '等待用户确认',
    })

    if (params.signal?.aborted) {
      return fail('cancelled', '任务已取消，调用未执行')
    }

    let allowed = true
    try {
      const decision = (await params.onConfirmationRequest?.({
        toolName,
        args: validation.value,
        argsPreview,
        tabId: params.tabId,
        signal: params.signal,
        forceConfirm: shouldForceConfirm(tool, validation.value),
        ...(tool.confirmationChoices ? { choices: tool.confirmationChoices } : {}),
        ...(tool.requiresFileWritePermission ? { requiresFileWritePermission: true } : {}),
      })) ?? true
      if (typeof decision === 'boolean') {
        allowed = decision
      } else {
        allowed = decision.allowed
        confirmationChoice = decision.choice
      }
    } catch (error) {
      const aborted =
        params.signal?.aborted ||
        error instanceof ToolCancelledError ||
        (error instanceof DOMException && error.name === 'AbortError')
      if (aborted) {
        return fail('cancelled', '确认阶段被取消')
      }
      return fail('execution_failed', `确认流程异常：${describeError(error)}`)
    }

    if (!allowed) {
      // 拒绝后也把签名加入已执行列表，防止模型反复尝试相同副作用动作
      if (signature) params.executedSignatures.add(signature)
      return fail(
        'needs_confirmation',
        `用户拒绝执行「${toolName}」。可以调整目标或选择其他动作，但再次请求完全相同的调用会被跳过。`,
      )
    }
  }

  // 6. 执行
  onToolEvent?.({
    id: call.id,
    round,
    name: toolName,
    argsPreview,
    status: 'running',
  })

  if (params.signal?.aborted) {
    return fail('cancelled', '任务已取消，调用未执行')
  }

  let result: ToolResult
  try {
    result = await runToolWithTimeout(
      tool,
      validation.value,
      {
        taskId,
        round,
        ...(confirmationChoice ? { confirmationChoice } : {}),
      },
      toolTimeoutMs,
      params.signal,
    )
  } catch (error) {
    if (error instanceof ToolTimeoutError) {
      return fail('timeout', `工具执行超时（超过 ${Math.round(toolTimeoutMs / 1000)} 秒）`)
    }
    if (error instanceof ToolCancelledError) {
      return fail('cancelled', '任务已取消')
    }
    return fail('execution_failed', `工具执行失败：${describeError(error)}`)
  }

  const durationMs = Date.now() - startedAt
  const ok = result.ok
  // 成功后才登记签名；失败的副作用调用允许在模型调整前置条件后重试
  if (ok && signature) params.executedSignatures.add(signature)
  onToolEvent?.({
    id: call.id,
    round,
    name: toolName,
    argsPreview,
    status: ok ? 'success' : 'error',
    durationMs,
    summary: result.message,
    errorCode: result.code,
  })

  return {
    modelPayload: {
      ok,
      ...(result.code ? { code: result.code } : {}),
      message: result.message,
      ...(result.data !== undefined ? { data: result.data } : {}),
    },
    log: {
      ...baseLog(),
      ok,
      ...(result.code ? { code: result.code } : {}),
      message: result.message,
      durationMs,
    },
  }
}

class ToolTimeoutError extends Error {}
class ToolCancelledError extends Error {}

function shouldForceConfirm(tool: AgentTool, args: Record<string, unknown>): boolean {
  if (typeof tool.alwaysConfirm === 'function') return tool.alwaysConfirm(args)
  return tool.alwaysConfirm === true
}

function runToolWithTimeout(
  tool: AgentTool,
  args: Record<string, unknown>,
  context: Omit<AgentToolContext, 'signal'>,
  timeoutMs: number,
  outerSignal: AbortSignal | undefined,
): Promise<ToolResult> {
  const controller = new AbortController()
  let timedOut = false

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onOuterAbort = () => controller.abort()
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true })

  return new Promise<ToolResult>((resolve, reject) => {
    const onAbort = () => {
      reject(timedOut ? new ToolTimeoutError() : new ToolCancelledError())
    }
    controller.signal.addEventListener('abort', onAbort, { once: true })

    tool
      .execute(args, { ...context, signal: controller.signal })
      .then(resolve, reject)
      .finally(() => {
        clearTimeout(timer)
        outerSignal?.removeEventListener('abort', onOuterAbort)
        controller.signal.removeEventListener('abort', onAbort)
      })
  })
}

/**
 * read_file 进上下文的上限（字符）；工具自己按 8k 窗口分页返回，
 * 这里只是最后一层保险，正常路径不会触发。
 */
export const READ_FILE_CONTENT_LIMIT = 20_000
/** 其余工具结果（message + data）进上下文的上限（字符） */
export const DEFAULT_TOOL_CONTENT_LIMIT = 8_000

/** 工具结果进上下文前的最后保险；Office 工具自身还会按更小的语义块截断 */
export const TOOL_CONTENT_LIMITS: Readonly<Record<string, number>> = {
  read_file: READ_FILE_CONTENT_LIMIT,
  read_office_content: 24_000,
  read_office_outline: DEFAULT_TOOL_CONTENT_LIMIT,
}

/**
 * 工具结果进上下文前的硬截断。
 * 保持 `{ ok, code?, message, data? }` 形状，只额外加 `truncated: true`；
 * `data` 被截断后退化为字符串，避免模型把半截 JSON 当成完整结构。
 */
export function buildToolContent(toolName: string, payload: Record<string, unknown>): string {
  const limit = TOOL_CONTENT_LIMITS[toolName] ?? DEFAULT_TOOL_CONTENT_LIMIT
  const full = safeStringify(payload)
  if (full.length <= limit) return full

  const message = typeof payload.message === 'string' ? payload.message : ''
  const data = payload.data === undefined ? undefined : safeStringify(payload.data)

  const make = (messageBudget: number, dataBudget: number): Record<string, unknown> => {
    const compact: Record<string, unknown> = {
      ok: payload.ok === true,
      ...(payload.code ? { code: payload.code } : {}),
      message: clipText(message, messageBudget),
      truncated: true,
    }
    if (data !== undefined) compact.data = clipText(data, dataBudget)
    return compact
  }

  let messageBudget = limit
  let dataBudget = data === undefined ? 0 : Math.floor(limit / 2)
  if (data !== undefined) messageBudget = limit - dataBudget

  let text = safeStringify(make(messageBudget, dataBudget))
  while (text.length > limit && (messageBudget > 0 || dataBudget > 0)) {
    if (dataBudget > 0) dataBudget = Math.floor(dataBudget / 2)
    else messageBudget = Math.floor(messageBudget / 2)
    text = safeStringify(make(messageBudget, dataBudget))
  }
  return text.length <= limit
    ? text
    : safeStringify({ ok: payload.ok === true, message: '', truncated: true })
}

function clipText(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(0, maxChars - 1))}…`
}

const SENSITIVE_KEY_PATTERN = /api[-_]?key|token|secret|password|authorization/i

/** 参数脱敏与截断：敏感字段替换为 ***，长文本截断，避免日志泄漏或爆量 */
export function previewArgs(args: Record<string, unknown>): string {
  const redacted = redactValue(args)
  const text = safeStringify(redacted)
  return text.length > 300 ? `${text.slice(0, 300)}…` : text
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '…'
  if (typeof value === 'string') {
    return value.length > 120 ? `${value.slice(0, 120)}…` : value
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactValue(item, depth + 1))
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_KEY_PATTERN.test(key) ? '***' : redactValue(child, depth + 1)
    }
    return result
  }
  return value
}

function stableStringify(value: unknown): string {
  return safeStringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortKeys((value as Record<string, unknown>)[key])
        return acc
      }, {})
  }
  return value
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

function describeError(error: unknown): string {
  if (error instanceof LLMError) return error.message
  return error instanceof Error ? error.message : String(error)
}
