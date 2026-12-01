// 会话消息里的图片引用。
//
// 用户上传 / 页面截图 / 文档媒体 / 模型生成图都归一成同一种结构：
// - stored：原图在 IndexedDB 的媒体仓里，消息只带缩略图与 id；
// - remote：助手回复里的远程图片链接，只渲染不下载；
// - missing：超过会话图片上限被清理，气泡里用 [文件名] 占位。
//
// 本文件保持纯函数，不依赖 chrome.* 与 DOM，便于单测。

export type ImageSource = 'upload' | 'page' | 'document' | 'generated' | 'tool'

export interface StoredMessageImage {
  kind: 'stored'
  /** 媒体仓里的记录 id；空字符串表示只存在于本次会话内存中 */
  id: string
  name: string
  mime: string
  width?: number
  height?: number
  bytes?: number
  /** 240px WebP data URL，随消息记录一起读出，气泡无需等原图 */
  thumbnail: string
  source: ImageSource
}

export interface RemoteMessageImage {
  kind: 'remote'
  url: string
  alt?: string
}

export interface MissingMessageImage {
  kind: 'missing'
  name: string
}

export type MessageImage = StoredMessageImage | RemoteMessageImage | MissingMessageImage

/** 单条消息最多携带的图片数量（用户上传与模型产出共用） */
export const MAX_IMAGES_PER_MESSAGE = 4

const SUPPORTED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'])

const MIME_EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
}

/** 去掉 MIME 参数（image/png; charset=…）并统一小写 */
export function normalizeImageMime(mime: string): string {
  return mime.split(';')[0]?.trim().toLowerCase() ?? ''
}

export function isSupportedImageMime(mime: string): boolean {
  return SUPPORTED_MIME.has(normalizeImageMime(mime))
}

/** 补全图片文件名后缀；用户上传的 .heic 之类的非图片后缀也会被替换成实际编码 */
export function deriveImageName(name: string, mime: string): string {
  const extension = MIME_EXTENSION[normalizeImageMime(mime)] ?? 'png'
  const trimmed = name.trim()
  if (!trimmed) return `image.${extension}`
  const dot = trimmed.lastIndexOf('.')
  const hasExtension = dot > 0 && dot < trimmed.length - 1
  return hasExtension ? trimmed : `${trimmed}.${extension}`
}

/** 从 data URL 里取 MIME；格式不合法时返回空串 */
export function mimeFromDataUrl(dataUrl: string): string {
  const match = /^data:([^;,]+)[;,]/.exec(dataUrl.trim())
  return match ? normalizeImageMime(match[1]) : ''
}

/**
 * 是否允许作为图片渲染。
 * 只放行 data URL 与 https 远程链接；data:image/svg+xml 不在此列。
 */
export function isRenderableImageUrl(url: string): boolean {
  const value = url.trim()
  if (/^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i.test(value)) return true
  return /^https?:\/\//i.test(value)
}

/** 清理后出现在气泡与模型上下文里的文字占位符 */
export function imagePlaceholder(image: { name: string }): string {
  return `[${image.name}]`
}

/**
 * 模型上下文里的图片引用。
 * stored 图片附带媒体仓 id，让工具（如 generate_image 的 reference_images）
 * 能按 id 取回原图；远程图片只给链接。
 */
export function imageReference(image: MessageImage): string {
  if (image.kind === 'stored') {
    return image.id ? `[${image.name} #${image.id}]` : imagePlaceholder(image)
  }
  return image.kind === 'remote' ? `[${image.alt || image.url}]` : imagePlaceholder(image)
}

/** 把一条消息里的图片全部转成文字占位（用于模型请求窗口） */
export function imagePlaceholders(images?: MessageImage[]): string {
  if (!images || images.length === 0) return ''
  return images
    .map((image) => (image.kind === 'remote' ? `[${image.alt || image.url}]` : imagePlaceholder(image)))
    .join(' ')
}
