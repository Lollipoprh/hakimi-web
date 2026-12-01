// 会话级图片持久化与上限淘汰。
//
// 规则（与产品约定一致）：
// 1. 用户上传 / 截图 / 文档媒体 / 模型产出的图片都写进媒体仓，按会话归集；
// 2. 只有超过「每会话图片上限」或 96MB 字节上限时才允许丢失；
// 3. 丢失时删除原图并保留消息里的缩略图吗？——不保留，消息条目改成 missing，
//    气泡与模型上下文都显示 [文件名.后缀]。

import {
  deleteSavedMediaRecord,
  getSavedMedia,
  listSessionMedia,
  saveMediaRecords,
  type SavedMediaRecord,
} from './media-store'
import type { ImageSource, MessageImage, StoredMessageImage } from './message-image'
import { loadSessionMessages, updateSessionMessageImages } from './session-storage'

/** 单会话图片总字节硬上限 */
const MAX_SESSION_IMAGE_BYTES = 96 * 1024 * 1024

export interface PendingImage {
  name: string
  mime: string
  width: number
  height: number
  bytes: number
  dataUrl: string
  thumbnail: string
  source: ImageSource
}

export function storedImageFromRecord(record: SavedMediaRecord): StoredMessageImage {
  return {
    kind: 'stored',
    id: record.id,
    name: record.name ?? record.label ?? 'image',
    mime: record.mimeType,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    thumbnail: record.thumbnail ?? record.dataUrl,
    source: record.source,
  }
}

export function toEphemeralImage(image: PendingImage): StoredMessageImage {
  return {
    kind: 'stored',
    id: '',
    name: image.name,
    mime: image.mime,
    width: image.width,
    height: image.height,
    bytes: image.bytes,
    thumbnail: image.thumbnail,
    source: image.source,
  }
}

/**
 * 写入一批图片并返回可直接挂到消息上的引用。
 * limit 为 0 表示用户关闭了保存：图片只在当前内存里显示，刷新后变成占位。
 */
export async function persistMessageImages(params: {
  sessionId: string
  messageId: string
  images: PendingImage[]
  limit: number
}): Promise<MessageImage[]> {
  const { sessionId, messageId, images, limit } = params
  if (images.length === 0) return []
  if (limit <= 0) return images.map(toEphemeralImage)

  const records = await saveMediaRecords(
    images.map((image) => ({
      sessionId,
      messageId,
      kind: 'image' as const,
      mimeType: image.mime,
      dataUrl: image.dataUrl,
      source: image.source,
      name: image.name,
      width: image.width,
      height: image.height,
      bytes: image.bytes,
      thumbnail: image.thumbnail,
      label: image.name,
    })),
  )

  await enforceSessionImageLimit(sessionId, limit)

  const remaining = new Set(
    (await listSessionMedia(sessionId))
      .filter((record) => record.kind === 'image')
      .map((record) => record.id),
  )

  return records.map((record) =>
    remaining.has(record.id)
      ? storedImageFromRecord(record)
      : { kind: 'missing' as const, name: record.name ?? record.label ?? 'image' },
  )
}

/**
 * 按会话裁剪图片：从最旧的开始删，直到数量与字节都回到上限内。
 * 删除后同步把引用这些图片的消息条目改成 missing。
 */
export async function enforceSessionImageLimit(sessionId: string, limit: number): Promise<void> {
  const images = (await listSessionMedia(sessionId)).filter((record) => record.kind === 'image')
  if (images.length === 0) return

  const evicted: SavedMediaRecord[] = []
  const kept: SavedMediaRecord[] = []
  let bytes = 0

  // 从新到旧保留，保证最新的图片优先留下
  for (let index = images.length - 1; index >= 0; index -= 1) {
    const record = images[index]
    const size = record.bytes ?? 0
    if (kept.length >= limit || bytes + size > MAX_SESSION_IMAGE_BYTES) {
      evicted.push(record)
      continue
    }
    kept.push(record)
    bytes += size
  }

  if (evicted.length === 0) return

  const evictedIds = new Set(evicted.map((record) => record.id))
  for (const record of evicted) await deleteSavedMediaRecord(record.id)

  const messages = await loadSessionMessages(sessionId)
  for (const message of messages) {
    if (!message.images?.length) continue
    let changed = false
    const next: MessageImage[] = message.images.map((image) => {
      if (image.kind === 'stored' && evictedIds.has(image.id)) {
        changed = true
        return { kind: 'missing', name: image.name }
      }
      return image
    })
    if (changed) await updateSessionMessageImages(message.id, next)
  }
}

/**
 * 删除若干条消息名下的图片（原图 + 缩略图记录）。
 * 撤销一轮对话时调用：消息删了但媒体仓还留着原图，会一直占着会话上限与空间。
 */
export async function deleteImagesForMessages(
  sessionId: string,
  messageIds: ReadonlySet<string>,
): Promise<void> {
  if (messageIds.size === 0) return
  const records = await listSessionMedia(sessionId)
  for (const record of records) {
    if (record.messageId && messageIds.has(record.messageId)) {
      await deleteSavedMediaRecord(record.id)
    }
  }
}

/** 读原图 data URL；已被清理时返回 null，由调用方降级成文字占位 */
export async function loadImageDataUrl(id: string): Promise<string | null> {
  if (!id) return null
  const record = await getSavedMedia(id)
  return record?.kind === 'image' ? record.dataUrl : null
}
