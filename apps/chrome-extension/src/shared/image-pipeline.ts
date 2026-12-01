// 图片归一化管线：解码 → 缩放 → 重编码 → 缩略图。
//
// 所有图片（用户上传、截图、文档媒体、模型生成）都先经过这里，保证：
// - 单图体积不超过 2MB，长边不超过 1568px；
// - 每条消息都有一张 240px WebP 缩略图，气泡渲染不等原图；
// - GIF 只保留首帧（扩展侧不做动画播放）。
//
// 依赖浏览器能力（createImageBitmap / OffscreenCanvas），只允许在 Side Panel 引用。

import {
  MAX_IMAGES_PER_MESSAGE,
  deriveImageName,
  isSupportedImageMime,
  mimeFromDataUrl,
  normalizeImageMime,
  type ImageSource,
} from './message-image'
import type { RegionRect } from './index'

export type ImagePipelineErrorCode = 'unsupported' | 'too_large' | 'decode_failed'

export class ImagePipelineError extends Error {
  constructor(
    readonly code: ImagePipelineErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ImagePipelineError'
  }
}

export interface PreparedImage {
  name: string
  mime: string
  width: number
  height: number
  bytes: number
  dataUrl: string
  thumbnail: string
  source: ImageSource
}

/** 原始文件上限：超过直接拒绝，避免解码时内存暴涨 */
const MAX_SOURCE_BYTES = 15 * 1024 * 1024
/** 归一化后的单图上限 */
const MAX_STORED_BYTES = 2 * 1024 * 1024
/** 长边上限：多数视觉模型的有效细节区间，再大只增加上传时间 */
const MAX_STORED_EDGE = 1568
/** 缩略图长边与目标体积 */
const THUMB_EDGE = 240
const THUMB_QUALITY = 0.7

const EXTENSION_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
}

export function mimeFromFileName(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return ''
  return EXTENSION_MIME[name.slice(dot + 1).toLowerCase()] ?? ''
}

/** 一次最多处理几张：与消息上限一致 */
export function remainingImageSlots(existing: number): number {
  return Math.max(0, MAX_IMAGES_PER_MESSAGE - existing)
}

function fitSize(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (longest <= maxEdge) return { width, height }
  const scale = maxEdge / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function loadBitmap(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' })
  } catch {
    return await createImageBitmap(blob)
  }
}

interface DrawCanvas {
  canvas: OffscreenCanvas | HTMLCanvasElement
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
}

function createDrawCanvas(width: number, height: number): DrawCanvas {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (!context) throw new ImagePipelineError('decode_failed', '无法创建离屏画布')
    return { canvas, context }
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new ImagePipelineError('decode_failed', '无法创建画布')
  return { canvas, context }
}

async function canvasToBlob(
  draw: DrawCanvas,
  type: string,
  quality?: number,
): Promise<Blob> {
  const canvas = draw.canvas
  if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type, quality })
  }
  const htmlCanvas = canvas as HTMLCanvasElement
  return new Promise<Blob>((resolve, reject) => {
    htmlCanvas.toBlob(
      (blob: Blob | null) =>
        blob ? resolve(blob) : reject(new ImagePipelineError('decode_failed', '图片重编码失败')),
      type,
      quality,
    )
  })
}

async function drawAndEncode(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  type: string,
  quality?: number,
): Promise<Blob> {
  const draw = createDrawCanvas(width, height)
  draw.context.drawImage(bitmap, 0, 0, width, height)
  return canvasToBlob(draw, type, quality)
}

async function encodeWithinLimit(
  bitmap: ImageBitmap,
  preferPng: boolean,
): Promise<{ blob: Blob; mime: string; width: number; height: number }> {
  let size = fitSize(bitmap.width, bitmap.height, MAX_STORED_EDGE)

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const usePng = preferPng && attempt === 0
    const mime = usePng ? 'image/png' : 'image/jpeg'
    const quality = usePng ? undefined : attempt === 0 ? 0.85 : attempt === 1 ? 0.75 : 0.65
    const blob = await drawAndEncode(bitmap, size.width, size.height, mime, quality)
    if (blob.size <= MAX_STORED_BYTES) return { blob, mime, width: size.width, height: size.height }
    // 降质后仍超限：按 0.85 继续缩小
    size = fitSize(Math.round(size.width * 0.85), Math.round(size.height * 0.85), MAX_STORED_EDGE)
  }

  throw new ImagePipelineError('too_large', '图片压缩后仍超过 2MB')
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(new ImagePipelineError('decode_failed', '读取图片数据失败'))
    reader.readAsDataURL(blob)
  })
}

/** 手动解码 data URL：扩展页里避免为了拿 Blob 再发一次 fetch */
function dataUrlToBlob(dataUrl: string, mime: string): Blob {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new ImagePipelineError('decode_failed', '图片 data URL 格式不合法')
  const meta = dataUrl.slice(0, comma)
  const payload = dataUrl.slice(comma + 1)

  if (!/;base64/i.test(meta)) {
    return new Blob([decodeURIComponent(payload)], { type: mime })
  }

  const binary = atob(payload.replace(/\s/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return new Blob([bytes], { type: mime })
}

async function prepareBitmap(
  bitmap: ImageBitmap,
  name: string,
  sourceMime: string,
  source: ImageSource,
): Promise<PreparedImage> {
  const preferPng = normalizeImageMime(sourceMime) === 'image/png'
  const encoded = await encodeWithinLimit(bitmap, preferPng)
  const thumbSize = fitSize(bitmap.width, bitmap.height, THUMB_EDGE)
  const thumbBlob = await drawAndEncode(bitmap, thumbSize.width, thumbSize.height, 'image/webp', THUMB_QUALITY)
  const dataUrl = await blobToDataUrl(encoded.blob)
  const thumbnail = await blobToDataUrl(thumbBlob)

  return {
    name: deriveImageName(name, encoded.mime),
    mime: encoded.mime,
    width: encoded.width,
    height: encoded.height,
    bytes: encoded.blob.size,
    dataUrl,
    thumbnail,
    source,
  }
}

/** 用户上传 / 拖拽 / 粘贴的图片文件 */
export async function prepareImageFile(file: File, source: ImageSource = 'upload'): Promise<PreparedImage> {
  const mime = normalizeImageMime(file.type) || mimeFromFileName(file.name)
  if (!isSupportedImageMime(mime)) {
    throw new ImagePipelineError('unsupported', `不支持的图片格式：${mime || '未知'}`)
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new ImagePipelineError('too_large', '图片超过 15MB')
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await loadBitmap(file)
  } catch {
    throw new ImagePipelineError('decode_failed', '图片解码失败')
  }
  return prepareBitmap(bitmap, file.name, mime, source)
}

interface DataUrlImageOptions {
  name?: string
  source?: ImageSource
}

/** 模型 / 工具返回的 data URL 图片 */
export async function prepareImageDataUrl(
  dataUrl: string,
  options: DataUrlImageOptions = {},
): Promise<PreparedImage> {
  const mime = mimeFromDataUrl(dataUrl)
  if (!isSupportedImageMime(mime)) {
    throw new ImagePipelineError('unsupported', `不支持的图片格式：${mime || '未知'}`)
  }

  let blob: Blob
  try {
    blob = dataUrlToBlob(dataUrl, mime)
  } catch {
    throw new ImagePipelineError('decode_failed', '读取图片数据失败')
  }
  if (blob.size > MAX_SOURCE_BYTES) {
    throw new ImagePipelineError('too_large', '图片超过 15MB')
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await loadBitmap(blob)
  } catch {
    throw new ImagePipelineError('decode_failed', '图片解码失败')
  }
  return prepareBitmap(bitmap, options.name ?? 'image', mime, options.source ?? 'generated')
}

/**
 * 裁剪可见区域截图：rect 是 Content Script 量到的视口 CSS 像素，
 * 截图本身是物理像素，按 devicePixelRatio 换算后再走统一的归一化管线。
 */
export async function prepareRegionScreenshot(
  dataUrl: string,
  rect: RegionRect,
  dpr: number,
  options: DataUrlImageOptions = {},
): Promise<PreparedImage> {
  const mime = mimeFromDataUrl(dataUrl) || 'image/png'
  if (!isSupportedImageMime(mime)) {
    throw new ImagePipelineError('unsupported', `不支持的截图格式：${mime}`)
  }

  let blob: Blob
  try {
    blob = dataUrlToBlob(dataUrl, mime)
  } catch {
    throw new ImagePipelineError('decode_failed', '读取截图数据失败')
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await loadBitmap(blob)
  } catch {
    throw new ImagePipelineError('decode_failed', '截图解码失败')
  }

  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const sx = Math.max(0, Math.round(rect.x * scale))
  const sy = Math.max(0, Math.round(rect.y * scale))
  const sw = Math.min(bitmap.width - sx, Math.round(rect.width * scale))
  const sh = Math.min(bitmap.height - sy, Math.round(rect.height * scale))
  if (sx >= bitmap.width || sy >= bitmap.height || sw < 1 || sh < 1) {
    throw new ImagePipelineError('decode_failed', '截图区域超出画面')
  }

  const draw = createDrawCanvas(sw, sh)
  draw.context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh)
  const cropped = await canvasToBlob(draw, 'image/png')
  const croppedBitmap = await loadBitmap(cropped)

  return prepareBitmap(
    croppedBitmap,
    options.name ?? `screenshot-${Date.now()}`,
    'image/png',
    options.source ?? 'page',
  )
}
