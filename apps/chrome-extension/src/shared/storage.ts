// 供应商配置的持久化封装
// 存储位置：chrome.storage.local
// 注意：这不是密钥保险库，同机其他进程有手段读取浏览器存储；UI 中已向用户说明

import { DEFAULT_AGENT_LIMITS, type AgentLimits } from 'agent-core'
import {
  DEFAULT_CONTEXT_WINDOW,
  findModelConfig,
  normalizeModelConfigs,
  resolveDefaultModel,
  type ProviderConfig,
  type ProviderModelConfig,
} from 'llm-client'
import { decryptInList, encryptInList } from './encryption'
import { NETWORK_CAPTURE_ENABLED_KEY } from './network-types'

export const PROVIDERS_STORAGE_KEY = 'providers'
export const DEFAULT_PROVIDER_STORAGE_KEY = 'defaultProviderId'
/**
 * 侧边栏上次选用的模型：{ [providerId]: model }。
 * 它和供应商的 defaultModel 是两件事 —— defaultModel 是配置里的默认值（也供多模态识别使用），
 * 这里只是让用户「上次切换到哪个模型」在重开侧边栏后还留着。
 */
export const LAST_MODEL_STORAGE_KEY = 'lastModelByProvider'
export const MULTIMODAL_PROVIDERS_KEY = 'multimodalProviders'
/**
 * 是否跳过副作用动作的用户确认弹窗。
 * 默认 false：每次 click/fill 等改页面动作都要用户点「确认执行」。
 * 设为 true 时全局自动放行，风险自担 —— 切换到 true 需在 UI 上二次确认。
 */
export const UNSAFE_SKIP_CONFIRM_KEY = 'unsafeSkipConfirm'
export const AGENT_LIMITS_KEY = 'agentLimits'
/**
 * 输入区「自动识别媒体」勾选的媒体类型。
 * 勾选表示允许主模型在任务需要时主动读取该类型；未勾选不取消工具，
 * 只是限制为「用户明确要求读取时才可以读」。
 */
export const MEDIA_RECOGNITION_KINDS_KEY = 'mediaRecognitionKinds'
/**
 * 侧边栏宽度拉开到 WIDE_BREAKPOINT 以上时，任务记录面板是否自动常驻右列。
 * 默认 true（保持现有行为）；设为 false 时宽栏也不自动展开，需手动侧拉。
 */
export const HISTORY_AUTO_EXPAND_KEY = 'historyAutoExpand'

export type MediaRecognitionKind = 'image'

const ALL_MEDIA_RECOGNITION_KINDS: readonly MediaRecognitionKind[] = ['image']

/** 默认全部关闭：识别工具仍然注册，但只有用户明确要求时才读取 */
const DEFAULT_MEDIA_RECOGNITION_KINDS: readonly MediaRecognitionKind[] = []

export async function loadProviders(): Promise<ProviderConfig[]> {
  const stored = await chrome.storage.local.get(PROVIDERS_STORAGE_KEY)
  const raw = stored[PROVIDERS_STORAGE_KEY]
  if (!Array.isArray(raw)) return []

  const normalized = raw.filter(isProviderConfig).map(normalizeProvider)
  const decrypted = await decryptInList(normalized)
  return decrypted.sort((a, b) => a.createdAt - b.createdAt)
}

/** 新增或更新（按 id 匹配），返回更新后的完整列表 */
export async function saveProvider(provider: ProviderConfig): Promise<ProviderConfig[]> {
  const providers = await loadProviders()
  const index = providers.findIndex((item) => item.id === provider.id)

  if (index >= 0) {
    providers[index] = { ...provider, createdAt: providers[index].createdAt }
  } else {
    providers.push(provider)
  }

  await chrome.storage.local.set({ [PROVIDERS_STORAGE_KEY]: await encryptInList(providers) })
  return providers
}

/** 删除供应商；若删除的是默认项，自动切到剩下的第一个；清理多模态引用 */
export async function deleteProvider(id: string): Promise<{
  providers: ProviderConfig[]
  defaultProviderId: string | null
}> {
  const providers = (await loadProviders()).filter((item) => item.id !== id)
  const currentDefault = await loadDefaultProviderId()
  const defaultProviderId =
    currentDefault === id ? (providers[0]?.id ?? null) : currentDefault

  // 清理多模态面板中对已删除供应商的引用
  const refs = await loadMultimodalProviderRefs()
  let refsChanged = false
  if (refs.image?.providerId === id) {
    refs.image = null
    refsChanged = true
  }
  if (refs.imageGeneration?.providerId === id) {
    refs.imageGeneration = null
    refsChanged = true
  }
  if (refsChanged) {
    await saveMultimodalProviderRefs(refs)
  }

  // 清掉该供应商「上次选用模型」的记录，避免 id 复用时串到别的供应商
  const lastModels = await loadLastModels()
  if (id in lastModels) {
    delete lastModels[id]
    await chrome.storage.local.set({ [LAST_MODEL_STORAGE_KEY]: lastModels })
  }

  await chrome.storage.local.set({
    [PROVIDERS_STORAGE_KEY]: await encryptInList(providers),
    [DEFAULT_PROVIDER_STORAGE_KEY]: defaultProviderId,
  })

  return { providers, defaultProviderId }
}

export async function setDefaultProvider(id: string): Promise<void> {
  await chrome.storage.local.set({ [DEFAULT_PROVIDER_STORAGE_KEY]: id })
}

/** 读取「上次选用模型」映射；脏数据静默丢弃 */
async function loadLastModels(): Promise<Record<string, string>> {
  const stored = await chrome.storage.local.get(LAST_MODEL_STORAGE_KEY)
  const raw = stored[LAST_MODEL_STORAGE_KEY]
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}

  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value) out[key] = value
  }
  return out
}

/** 读取某个供应商上次选用的模型；没有记录或记录失效时返回 null */
export async function loadLastModel(providerId: string): Promise<string | null> {
  const all = await loadLastModels()
  return all[providerId] ?? null
}

/** 记住某个供应商最近一次在侧边栏选用的模型 */
export async function saveLastModel(providerId: string, model: string): Promise<void> {
  const all = await loadLastModels()
  if (all[providerId] === model) return
  all[providerId] = model
  await chrome.storage.local.set({ [LAST_MODEL_STORAGE_KEY]: all })
}

/**
 * 侧边栏进入某个供应商时该用哪个模型：
 * 上次选用的（仍需在该供应商的模型列表里）优先，否则回落到 defaultModel。
 */
export async function resolveInitialModel(provider: ProviderConfig): Promise<string> {
  const last = await loadLastModel(provider.id)
  if (last && findModelConfig(provider.models, last)) return last
  return provider.defaultModel
}

export async function loadDefaultProviderId(): Promise<string | null> {
  const stored = await chrome.storage.local.get(DEFAULT_PROVIDER_STORAGE_KEY)
  const value = stored[DEFAULT_PROVIDER_STORAGE_KEY]
  return typeof value === 'string' && value ? value : null
}

/**
 * 读取默认供应商。若默认 id 失效（例如列表被外部清空），回退到第一个。
 * 返回 null 表示尚未配置任何可用供应商：没有任何供应商，或全都还没有模型。
 */
export async function loadDefaultProvider(): Promise<ProviderConfig | null> {
  const [providers, defaultId] = await Promise.all([loadProviders(), loadDefaultProviderId()])
  const usable = providers.filter((item) => item.models.length > 0)
  if (usable.length === 0) return null

  const matched = usable.find((item) => item.id === defaultId)
  if (matched) return matched

  const fallback = usable[0]
  await setDefaultProvider(fallback.id)
  return fallback
}

/**
 * 兼容早期版本：字段缺失由 normalizeProvider 补齐。
 * 最早一版只有 `model`，后来把能力与上下文窗口挂在供应商上，现在都搬到了模型上 ——
 * 旧记录读出来时，那些供应商级的值会作为 fallback 复制给它的每个模型。
 */
function isProviderConfig(value: unknown): value is ProviderConfig {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  const hasModels = Array.isArray(item.models)
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    typeof item.baseUrl === 'string' &&
    typeof item.apiKey === 'string' &&
    (hasModels || typeof item.model === 'string')
  )
}

/** 兼容早期版本可能缺失的字段，避免读到 undefined */
function normalizeProvider(stored: ProviderConfig): ProviderConfig {
  // 旧结构在供应商上放了能力与上下文窗口，这里读出来当模型的默认值
  const legacy = stored as ProviderConfig & {
    model?: unknown
    supportsStreaming?: unknown
    supportsToolCalls?: unknown
    supportsVision?: unknown
    supportsImageGeneration?: unknown
    contextWindow?: unknown
  }

  const fallback = {
    supportsStreaming: legacy.supportsStreaming !== false,
    supportsToolCalls: legacy.supportsToolCalls !== false,
    supportsVision: legacy.supportsVision === true,
    supportsImageGeneration: legacy.supportsImageGeneration === true,
    contextWindow: normalizeContextWindow(legacy.contextWindow),
  }

  const rawModels: unknown[] = Array.isArray(stored.models) ? [...stored.models] : []
  if (typeof legacy.model === 'string' && legacy.model.trim()) rawModels.push(legacy.model)
  const models = normalizeModelConfigs(rawModels, fallback)

  return {
    id: stored.id,
    name: stored.name,
    baseUrl: stored.baseUrl,
    apiKey: stored.apiKey,
    models,
    defaultModel: resolveDefaultModel(models, stored.defaultModel),
    createdAt: typeof stored.createdAt === 'number' ? stored.createdAt : Date.now(),
    updatedAt: typeof stored.updatedAt === 'number' ? stored.updatedAt : Date.now(),
  }
}

function normalizeContextWindow(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : DEFAULT_CONTEXT_WINDOW
}

/** 读取副作用动作的确认豁免开关；默认 false（仍需用户确认） */
export async function loadSkipConfirm(): Promise<boolean> {
  const stored = await chrome.storage.local.get(UNSAFE_SKIP_CONFIRM_KEY)
  return stored[UNSAFE_SKIP_CONFIRM_KEY] === true
}

/** 写入副作用动作的确认豁免开关 */
export async function saveSkipConfirm(skip: boolean): Promise<void> {
  await chrome.storage.local.set({ [UNSAFE_SKIP_CONFIRM_KEY]: skip })
}

/**
 * 读取「页面请求采集」开关；默认 false（不采集）。
 * 采集只发生在用户显式开启后，关闭时保留已捕获的历史。
 */
export async function loadNetworkCaptureEnabled(): Promise<boolean> {
  const stored = await chrome.storage.local.get(NETWORK_CAPTURE_ENABLED_KEY)
  return stored[NETWORK_CAPTURE_ENABLED_KEY] === true
}

/** 写入「页面请求采集」开关 */
export async function saveNetworkCaptureEnabled(enabled: boolean): Promise<void> {
  await chrome.storage.local.set({ [NETWORK_CAPTURE_ENABLED_KEY]: enabled })
}

/** 读取自动识别媒体的类型；未配置时默认全部关闭 */
export async function loadMediaRecognitionKinds(): Promise<MediaRecognitionKind[]> {
  const stored = await chrome.storage.local.get(MEDIA_RECOGNITION_KINDS_KEY)
  const raw = stored[MEDIA_RECOGNITION_KINDS_KEY]
  if (!Array.isArray(raw)) return [...DEFAULT_MEDIA_RECOGNITION_KINDS]
  return normalizeMediaRecognitionKinds(raw)
}

/** 写入自动识别媒体的类型；丢弃非法值并按固定顺序存盘 */
export async function saveMediaRecognitionKinds(
  kinds: readonly MediaRecognitionKind[],
): Promise<void> {
  await chrome.storage.local.set({
    [MEDIA_RECOGNITION_KINDS_KEY]: normalizeMediaRecognitionKinds(kinds),
  })
}

/** 读取任务记录面板自动常驻开关；默认 true（宽栏自动展开） */
export async function loadHistoryAutoExpand(): Promise<boolean> {
  const stored = await chrome.storage.local.get(HISTORY_AUTO_EXPAND_KEY)
  // 未配置或非法值时默认 true，保持宽栏自动展开的现有行为
  const raw = stored[HISTORY_AUTO_EXPAND_KEY]
  return raw !== false
}

/** 写入任务记录面板自动常驻开关 */
export async function saveHistoryAutoExpand(auto: boolean): Promise<void> {
  await chrome.storage.local.set({ [HISTORY_AUTO_EXPAND_KEY]: auto })
}

function normalizeMediaRecognitionKinds(raw: readonly unknown[]): MediaRecognitionKind[] {
  const picked = new Set(raw)
  return ALL_MEDIA_RECOGNITION_KINDS.filter((kind) => picked.has(kind))
}

/**
 * 读取应用级 Agent 限额；未配置或字段缺失时回退到 agent-core 默认值。
 * 所有限额字段必须是正整数，非法值会被丢弃对应字段。
 */
export async function loadAgentLimits(): Promise<AgentLimits> {
  const stored = await chrome.storage.local.get(AGENT_LIMITS_KEY)
  const raw = stored[AGENT_LIMITS_KEY]
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AGENT_LIMITS }
  const partial = raw as Record<string, unknown>
  const next: AgentLimits = { ...DEFAULT_AGENT_LIMITS }
  if (isPositiveInt(partial.maxRounds)) next.maxRounds = partial.maxRounds
  if (isPositiveInt(partial.toolTimeoutMs)) next.toolTimeoutMs = partial.toolTimeoutMs
  if (isPositiveInt(partial.requestTimeoutMs))
    next.requestTimeoutMs = partial.requestTimeoutMs
  return next
}

/** 写入 Agent 限额；会覆盖全部字段 */
export async function saveAgentLimits(limits: AgentLimits): Promise<void> {
  await chrome.storage.local.set({ [AGENT_LIMITS_KEY]: limits })
}

/** 清除用户配置，恢复到 agent-core 内置默认值 */
export async function resetAgentLimits(): Promise<void> {
  await chrome.storage.local.remove(AGENT_LIMITS_KEY)
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

// ---------- 多模态面板引用 ----------

/** 多模态面板为某个模态选中的「供应商 + 模型」 */
export interface MultimodalModelRef {
  providerId: string
  model: string
}

/** 每个模态独立可选；字段为 null 表示未配置 */
export interface MultimodalProviderRefs {
  /** 图片识别（识别桥） */
  image?: MultimodalModelRef | null
  /** 图片生成（generate_image 工具降级路径） */
  imageGeneration?: MultimodalModelRef | null
  updatedAt: number
}

/** 解析结果：调用方同时需要供应商（地址、密钥）和模型（名称、能力） */
export interface MultimodalTarget {
  provider: ProviderConfig
  model: ProviderModelConfig
}

/** 空值默认：所有字段为 null / undefined，updatedAt 为 0 */
function emptyMultimodalProviderRefs(): MultimodalProviderRefs {
  return { updatedAt: 0 }
}

/**
 * 读取多模态引用。旧结构只存供应商 id，这里按该供应商的默认模型迁移；
 * 供应商或模型已不存在时收敛为 null，界面上显示「未配置」，下次保存写回新结构。
 */
export async function loadMultimodalProviderRefs(): Promise<MultimodalProviderRefs> {
  const [stored, providers] = await Promise.all([
    chrome.storage.local.get(MULTIMODAL_PROVIDERS_KEY),
    loadProviders(),
  ])
  const raw = stored[MULTIMODAL_PROVIDERS_KEY]
  if (!raw || typeof raw !== 'object') return emptyMultimodalProviderRefs()

  const item = raw as Record<string, unknown>
  return {
    image: normalizeMultimodalRef(item.image, providers),
    imageGeneration: normalizeMultimodalRef(item.imageGeneration, providers),
    updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
  }
}

function normalizeMultimodalRef(
  raw: unknown,
  providers: readonly ProviderConfig[],
): MultimodalModelRef | null {
  // 旧结构：只有供应商 id，模型取该供应商的默认模型
  if (typeof raw === 'string' && raw) {
    const provider = providers.find((item) => item.id === raw)
    if (!provider || !provider.defaultModel) return null
    return { providerId: provider.id, model: provider.defaultModel }
  }
  if (!raw || typeof raw !== 'object') return null

  const record = raw as Record<string, unknown>
  if (typeof record.providerId !== 'string' || !record.providerId) return null
  const provider = providers.find((item) => item.id === record.providerId)
  if (!provider) return null

  const model =
    typeof record.model === 'string' && record.model ? record.model : provider.defaultModel
  return findModelConfig(provider.models, model) ? { providerId: provider.id, model } : null
}

export async function saveMultimodalProviderRefs(
  refs: MultimodalProviderRefs,
): Promise<void> {
  await chrome.storage.local.set({
    [MULTIMODAL_PROVIDERS_KEY]: { ...refs, updatedAt: Date.now() },
  })
}

function resolveTargetFromRef(
  ref: MultimodalModelRef | null | undefined,
  providers: readonly ProviderConfig[],
): MultimodalTarget | null {
  if (!ref) return null
  const provider = providers.find((item) => item.id === ref.providerId)
  if (!provider) return null
  const model = findModelConfig(provider.models, ref.model)
  return model ? { provider, model } : null
}

/**
 * 解析图片识别使用的目标；找不到返回 null。
 * 调用方据此决定图片模态是否回退到主模型视觉。
 */
export function resolveImageRecognitionTarget(
  refs: MultimodalProviderRefs,
  providers: readonly ProviderConfig[],
): MultimodalTarget | null {
  return resolveTargetFromRef(refs.image, providers)
}

/**
 * 解析图片生成使用的目标；找不到返回 null。
 * 调用方据此决定：主模型自身能生成就走自然返回，否则拒绝或走 generate_image 工具。
 */
export function resolveImageGenerationTarget(
  refs: MultimodalProviderRefs,
  providers: readonly ProviderConfig[],
): MultimodalTarget | null {
  return resolveTargetFromRef(refs.imageGeneration, providers)
}
