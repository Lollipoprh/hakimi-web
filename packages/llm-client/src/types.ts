// 供应商配置的数据模型
// 这是持久化到 chrome.storage.local 的结构，字段一旦发布需要考虑迁移

export interface ProviderConfig {
  /** 稳定标识，删除/切换默认项时使用 */
  id: string
  /** 展示名称，由用户填写，不参与请求 */
  name: string
  /** 用户填写的 Base URL，可能是根地址、带版本地址或完整 /chat/completions 地址 */
  baseUrl: string
  /** API 密钥，仅用于请求头，禁止写入日志 */
  apiKey: string
  /** 模型名 */
  model: string
  /** 该供应商是否支持流式输出 */
  supportsStreaming: boolean
  /** 该供应商是否支持 Tool Calls */
  supportsToolCalls: boolean
  /** 模型上下文窗口（tokens），用于侧边栏用量进度；缺省按 DEFAULT_CONTEXT_WINDOW 处理 */
  contextWindow?: number
  /** 该供应商是否接受图片输入（Vision，图片理解）；缺省 false */
  supportsVision?: boolean
  /** 该供应商是否在 Chat Completions 中返回图片（图片生成）；缺省 false。
   *  与 supportsVision 正交：可以只有"生成"没有"看图"（纯生图模型），反之亦然。
   *  路由层独立校验，绝不混用。 */
  supportsImageGeneration?: boolean
  /** 模型是否接受音频输入；缺省 false */
  supportsAudio?: boolean
  /** 模型是否接受视频输入（抽帧后走图片能力，此字段表示允许抽帧）；缺省 false */
  supportsVideo?: boolean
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

/** 遮罩密钥，仅用于展示与日志：sk-abcd…wxyz */
export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim()
  if (trimmed.length <= 8) return '••••'
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`
}
