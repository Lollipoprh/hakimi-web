// 供应商配置的持久化封装
// 存储位置：chrome.storage.local
// 注意：这不是密钥保险库，同机其他进程有手段读取浏览器存储；UI 中已向用户说明

import { DEFAULT_AGENT_LIMITS, type AgentLimits } from 'agent-core'
import { DEFAULT_CONTEXT_WINDOW, type ProviderConfig } from 'llm-client'
import { decryptInList, encryptInList } from './encryption'

export const PROVIDERS_STORAGE_KEY = 'providers'
export const DEFAULT_PROVIDER_STORAGE_KEY = 'defaultProviderId'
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

export type MediaRecognitionKind = 'image' | 'audio'

const ALL_MEDIA_RECOGNITION_KINDS: readonly MediaRecognitionKind[] = ['image', 'audio']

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
  const multimodalFields = [
    'image', 'audio', 'imageGeneration',
  ] as const satisfies ReadonlyArray<keyof MultimodalProviderRefs>
  for (const field of multimodalFields) {
    if (refs[field] === id) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(refs as any)[field] = null
      refsChanged = true
    }
  }
  if (refsChanged) {
    await saveMultimodalProviderRefs(refs)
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

export async function loadDefaultProviderId(): Promise<string | null> {
  const stored = await chrome.storage.local.get(DEFAULT_PROVIDER_STORAGE_KEY)
  const value = stored[DEFAULT_PROVIDER_STORAGE_KEY]
  return typeof value === 'string' && value ? value : null
}

/**
 * 读取默认供应商。若默认 id 失效（例如列表被外部清空），回退到第一个。
 * 返回 null 表示尚未配置任何供应商。
 */
export async function loadDefaultProvider(): Promise<ProviderConfig | null> {
  const [providers, defaultId] = await Promise.all([loadProviders(), loadDefaultProviderId()])
  if (providers.length === 0) return null

  const matched = providers.find((item) => item.id === defaultId)
  if (matched) return matched

  const fallback = providers[0]
  await setDefaultProvider(fallback.id)
  return fallback
}

function isProviderConfig(value: unknown): value is ProviderConfig {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    typeof item.baseUrl === 'string' &&
    typeof item.apiKey === 'string' &&
    typeof item.model === 'string'
  )
}

/** 兼容早期版本可能缺失的字段，避免读到 undefined */
function normalizeProvider(provider: ProviderConfig): ProviderConfig {
  return {
    ...provider,
    supportsStreaming: provider.supportsStreaming !== false,
    supportsToolCalls: provider.supportsToolCalls !== false,
    contextWindow: normalizeContextWindow(provider.contextWindow),
    createdAt: typeof provider.createdAt === 'number' ? provider.createdAt : Date.now(),
    updatedAt: typeof provider.updatedAt === 'number' ? provider.updatedAt : Date.now(),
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

/** 多模态面板为每个模态选择的供应商引用；每个字段独立可选 */
export interface MultimodalProviderRefs {
  /** 图片识别（识别桥）供应商 id */
  image?: string | null
  /** 音频识别（识别桥）供应商 id */
  audio?: string | null
  /** 图片生成供应商 id（generate_image 工具降级路径） */
  imageGeneration?: string | null
  updatedAt: number
}

/** 空值默认：所有字段为 null / undefined，updatedAt 为 0 */
function emptyMultimodalProviderRefs(): MultimodalProviderRefs {
  return { updatedAt: 0 }
}

function isMultimodalProviderRefs(value: unknown): value is MultimodalProviderRefs {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  const isNullableString = (v: unknown): boolean =>
    v === null || v === undefined || (typeof v === 'string' && v.length > 0)
  return (
    isNullableString(item.image) &&
    isNullableString(item.audio) &&
    isNullableString(item.imageGeneration) &&
    (item.updatedAt === undefined || typeof item.updatedAt === 'number')
  )
}

export async function loadMultimodalProviderRefs(): Promise<MultimodalProviderRefs> {
  const stored = await chrome.storage.local.get(MULTIMODAL_PROVIDERS_KEY)
  const raw = stored[MULTIMODAL_PROVIDERS_KEY]
  if (!isMultimodalProviderRefs(raw)) return emptyMultimodalProviderRefs()
  return { ...emptyMultimodalProviderRefs(), ...raw }
}

export async function saveMultimodalProviderRefs(
  refs: MultimodalProviderRefs,
): Promise<void> {
  await chrome.storage.local.set({
    [MULTIMODAL_PROVIDERS_KEY]: { ...refs, updatedAt: Date.now() },
  })
}

/**
 * 根据模态解析识别请求的 ProviderConfig；找不到返回 null。
 * 调用方据此决定图片模态回退到主模型视觉、音频提示未配置。
 */
export function resolveMultimodalProvider(
  kind: 'image' | 'audio',
  refs: MultimodalProviderRefs,
  providers: readonly ProviderConfig[],
): ProviderConfig | null {
  const id = refs[kind]
  if (!id) return null
  return providers.find((p) => p.id === id) ?? null
}

/**
 * 解析图片生成的 ProviderConfig；找不到返回 null。
 * 调用方据此决定：主模型自身能生成就走自然返回，否则拒绝或走 generate_image 工具。
 */
export function resolveImageGenerationProvider(
  refs: MultimodalProviderRefs,
  providers: readonly ProviderConfig[],
): ProviderConfig | null {
  const id = refs.imageGeneration
  if (!id) return null
  return providers.find((p) => p.id === id) ?? null
}
