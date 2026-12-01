// 供应商配置的数据模型
// 这是持久化到 chrome.storage.local 的结构，字段一旦发布需要考虑迁移

/** 能力开关：这几项都属于模型本身，不同模型可以完全不同 */
export type ModelCapabilityKey =
  | 'supportsStreaming'
  | 'supportsToolCalls'
  | 'supportsVision'
  | 'supportsAudio'
  | 'supportsImageGeneration'

/**
 * 单个模型的配置。
 * 供应商只是一组模型 + 一个地址 + 一个密钥，能力与上下文窗口都挂在模型上。
 */
export interface ProviderModelConfig {
  /** 模型名，请求里的 model 字段；同一供应商内唯一 */
  id: string
  /** 是否支持流式输出 */
  supportsStreaming: boolean
  /** 是否支持 Tool Calls */
  supportsToolCalls: boolean
  /** 是否接受图片输入（Vision，图片理解） */
  supportsVision: boolean
  /** 是否接受音频输入 */
  supportsAudio: boolean
  /** 是否在 Chat Completions 中返回图片（图片生成）。
   *  与 supportsVision 正交：可以只有"生成"没有"看图"（纯生图模型），反之亦然。 */
  supportsImageGeneration: boolean
  /** 上下文窗口（tokens），用于侧边栏用量进度 */
  contextWindow: number
}

export interface ProviderConfig {
  /** 稳定标识，删除/切换默认项时使用 */
  id: string
  /** 展示名称，由用户填写，不参与请求 */
  name: string
  /** 用户填写的 Base URL，可能是根地址、带版本地址或完整 /chat/completions 地址 */
  baseUrl: string
  /** API 密钥，仅用于请求头，禁止写入日志 */
  apiKey: string
  /** 该供应商下可选的模型，顺序即界面展示顺序；空数组表示还没配好 */
  models: ProviderModelConfig[]
  /** 默认模型：新对话、连接测试、多模态识别都使用它；必须是 models 里的 id */
  defaultModel: string
  createdAt: number
  updatedAt: number
}

/** 上下文窗口默认值：用户未填写时的兜底 */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000

/** 创建新供应商时的初始值，id 与时间戳由调用方补齐 */
export type ProviderDraft = Omit<ProviderConfig, 'id' | 'createdAt' | 'updatedAt'>

export function createProviderId(): string {
  return crypto.randomUUID()
}

/** 新模型的默认能力：流式与 Tool Calls 打开，多模态关闭（按需显式开启） */
export function createModelConfig(
  id: string,
  overrides: Partial<Omit<ProviderModelConfig, 'id'>> = {},
): ProviderModelConfig {
  return {
    id: id.trim(),
    supportsStreaming: true,
    supportsToolCalls: true,
    supportsVision: false,
    supportsAudio: false,
    supportsImageGeneration: false,
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    ...overrides,
  }
}

/**
 * 模型名归一化：去首尾空白、丢弃空项、按首次出现顺序去重。
 * 供应商返回的 /models 列表常有重复或前后空格，存进配置前统一走这里。
 */
export function normalizeModelNames(input: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const value = item.trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

/**
 * 把存储/表单里的模型条目归一化成完整配置。
 * 接受字符串（只有名字）或对象（可能只写了部分字段），缺失的能力继承 fallback ——
 * 旧版本把能力写在供应商上，迁移时就把那些值当 fallback 传给每个模型。
 */
export function normalizeModelConfigs(
  input: readonly unknown[],
  fallback: Partial<Omit<ProviderModelConfig, 'id'>> = {},
): ProviderModelConfig[] {
  const seen = new Set<string>()
  const out: ProviderModelConfig[] = []
  for (const entry of input) {
    const id =
      typeof entry === 'string'
        ? entry.trim()
        : isRecord(entry) && typeof entry.id === 'string'
          ? entry.id.trim()
          : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(createModelConfig(id, { ...fallback, ...readModelOverrides(entry) }))
  }
  return out
}

/** 只接受合法值，避免脏数据把布尔/数字字段写坏 */
function readModelOverrides(entry: unknown): Partial<Omit<ProviderModelConfig, 'id'>> {
  if (!isRecord(entry)) return {}
  const out: Partial<Omit<ProviderModelConfig, 'id'>> = {}
  const capabilityKeys: readonly ModelCapabilityKey[] = [
    'supportsStreaming',
    'supportsToolCalls',
    'supportsVision',
    'supportsAudio',
    'supportsImageGeneration',
  ]
  for (const key of capabilityKeys) {
    if (typeof entry[key] === 'boolean') out[key] = entry[key]
  }
  const window = entry.contextWindow
  if (typeof window === 'number' && Number.isFinite(window) && window > 0) {
    out.contextWindow = Math.floor(window)
  }
  return out
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** 按 id 找模型配置 */
export function findModelConfig(
  models: readonly ProviderModelConfig[],
  id: string,
): ProviderModelConfig | undefined {
  return models.find((item) => item.id === id)
}

/**
 * 选出可用的默认模型：候选值在列表内就保留，否则退到第一个。
 * 列表为空时返回空串，调用方据此判断配置是否完整。
 */
export function resolveDefaultModel(
  models: readonly ProviderModelConfig[],
  candidate?: string,
): string {
  if (models.length === 0) return ''
  const trimmed = typeof candidate === 'string' ? candidate.trim() : ''
  return trimmed && models.some((item) => item.id === trimmed) ? trimmed : models[0].id
}

/**
 * 供应商「默认模型」的某项能力。
 * 多模态桥、连接测试和模型选择器都按默认模型走，所以这里统一从默认模型读。
 */
export function providerCapability(provider: ProviderConfig, key: ModelCapabilityKey): boolean {
  return findModelConfig(provider.models, provider.defaultModel)?.[key] === true
}

/** 遮罩密钥，仅用于展示与日志：sk-abcd…wxyz */
export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim()
  if (trimmed.length <= 8) return '••••'
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`
}
