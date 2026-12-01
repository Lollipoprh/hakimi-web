// 模型列表查询：GET {base}/models（OpenAI 兼容约定）
// 只用于「填表辅助」：返回的列表不代表模型能力，能力开关仍需用户确认。
// 任何失败都要给出可读原因，且绝不把 API Key 写进返回消息或日志。

import { extractServerMessage, httpStatusToLLMError, type LLMErrorCode } from './errors'

export interface ProviderModelInfo {
  /** 请求时填进 model 字段的名字 */
  id: string
  /** 服务端声明的归属方，纯展示用 */
  ownedBy?: string
}

export interface ListModelsInput {
  /** 已归一化的模型列表地址，来自 parseEndpoint 的 modelsUrl */
  modelsUrl: string
  apiKey: string
  signal?: AbortSignal
  /** 默认 10 秒；列表接口比对话接口轻，不必等太久 */
  timeoutMs?: number
}

export interface ListModelsResult {
  ok: boolean
  /** ok + 空列表 = 服务端没有返回任何模型 */
  code: 'ok' | LLMErrorCode
  models: ProviderModelInfo[]
  /** 面向用户的提示，不含密钥 */
  message: string
  status?: number
  durationMs: number
}

const DEFAULT_TIMEOUT_MS = 10_000

export async function listProviderModels(input: ListModelsInput): Promise<ListModelsResult> {
  const startedAt = Date.now()
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onExternalAbort = () => controller.abort()
  input.signal?.addEventListener('abort', onExternalAbort, { once: true })

  const finish = (result: Omit<ListModelsResult, 'durationMs'>): ListModelsResult => ({
    ...result,
    durationMs: Date.now() - startedAt,
  })

  try {
    const response = await fetch(input.modelsUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${input.apiKey}`,
      },
      signal: controller.signal,
    })

    const bodyText = await response.text()

    if (!response.ok) {
      const detail = extractServerMessage(bodyText)
      if (response.status === 405) {
        return finish({
          ok: false,
          code: 'server',
          status: 405,
          models: [],
          message: '该供应商不支持模型列表接口（405），请手动填写模型名',
        })
      }
      const error = httpStatusToLLMError(response.status, detail)
      const hint =
        response.status === 404 ? '；该地址可能没有 /models 接口，请手动填写模型名' : ''
      return finish({
        ok: false,
        code: error.code,
        status: response.status,
        models: [],
        message: `${error.message}${hint}`,
      })
    }

    let payload: unknown
    try {
      payload = JSON.parse(bodyText)
    } catch {
      return finish({
        ok: false,
        code: 'protocol',
        status: response.status,
        models: [],
        message: '模型列表接口返回的不是 JSON，可能不是 OpenAI 兼容服务',
      })
    }

    const models = parseModelList(payload)
    return finish({
      ok: true,
      code: 'ok',
      status: response.status,
      models,
      message:
        models.length > 0
          ? `获取到 ${models.length} 个模型（${response.status}）`
          : '接口没有返回任何模型，请手动填写模型名',
    })
  } catch (error) {
    if (timedOut) {
      return finish({
        ok: false,
        code: 'timeout',
        models: [],
        message: `获取模型列表超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或服务地址`,
      })
    }
    if (controller.signal.aborted) {
      return finish({ ok: false, code: 'aborted', models: [], message: '请求已取消' })
    }
    return finish({
      ok: false,
      code: 'network',
      models: [],
      message: `无法连接：${error instanceof Error ? error.message : String(error)}`,
    })
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', onExternalAbort)
  }
}

/**
 * 兼容常见返回形态：
 *   { data: [{ id, owned_by }] }   标准 OpenAI
 *   { models: [{ id }] } / { models: ["a"] }
 *   ["a", "b"]                     裸数组
 */
export function parseModelList(payload: unknown): ProviderModelInfo[] {
  const entries = pickEntries(payload)
  const seen = new Set<string>()
  const out: ProviderModelInfo[] = []

  for (const entry of entries) {
    const info = toModelInfo(entry)
    if (!info || seen.has(info.id)) continue
    seen.add(info.id)
    out.push(info)
  }
  return out
}

function pickEntries(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload
  if (!payload || typeof payload !== 'object') return []
  const record = payload as Record<string, unknown>
  for (const key of ['data', 'models', 'result']) {
    const value = record[key]
    if (Array.isArray(value)) return value
  }
  return []
}

function toModelInfo(entry: unknown): ProviderModelInfo | null {
  if (typeof entry === 'string') {
    const id = entry.trim()
    return id ? { id } : null
  }
  if (!entry || typeof entry !== 'object') return null
  const record = entry as Record<string, unknown>
  // 有些网关用 name / model 代替 id
  const raw = [record.id, record.model, record.name].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  )
  if (!raw) return null
  const ownedBy = typeof record.owned_by === 'string' ? record.owned_by.trim() : ''
  return ownedBy ? { id: raw.trim(), ownedBy } : { id: raw.trim() }
}
