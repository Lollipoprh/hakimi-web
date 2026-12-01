import { describe, expect, it } from 'vitest'
import {
  deriveImageName,
  imagePlaceholders,
  imageReference,
  isRenderableImageUrl,
  isSupportedImageMime,
  mimeFromDataUrl,
  normalizeImageMime,
} from './message-image'

describe('message-image', () => {
  it('统一 MIME 大小写并去掉参数', () => {
    expect(normalizeImageMime('Image/PNG; charset=binary')).toBe('image/png')
    expect(isSupportedImageMime('image/jpeg')).toBe(true)
    expect(isSupportedImageMime('image/svg+xml')).toBe(false)
  })

  it('补全文件名后缀', () => {
    expect(deriveImageName('架构图.png', 'image/png')).toBe('架构图.png')
    expect(deriveImageName('架构图', 'image/webp')).toBe('架构图.webp')
    expect(deriveImageName('', 'image/jpeg')).toBe('image.jpg')
  })

  it('从 data URL 读取 MIME', () => {
    expect(mimeFromDataUrl('data:image/webp;base64,AAAA')).toBe('image/webp')
    expect(mimeFromDataUrl('https://example.com/a.png')).toBe('')
  })

  it('只渲染 data 图片与 http(s) 链接，拒绝 svg 与脚本协议', () => {
    expect(isRenderableImageUrl('data:image/png;base64,AAAA')).toBe(true)
    expect(isRenderableImageUrl('https://example.com/a.png')).toBe(true)
    expect(isRenderableImageUrl('data:image/svg+xml;base64,AAAA')).toBe(false)
    expect(isRenderableImageUrl('javascript:alert(1)')).toBe(false)
  })

  it('图片占位使用 [文件名]', () => {
    expect(
      imagePlaceholders([
        { kind: 'missing', name: '架构图.png' },
        { kind: 'remote', url: 'https://example.com/b.png' },
      ]),
    ).toBe('[架构图.png] [https://example.com/b.png]')
  })

  it('模型上下文里的图片引用带上媒体 id，供工具取回原图', () => {
    expect(
      imageReference({
        kind: 'stored',
        id: 'media-lx3k9-ab12cd',
        name: 'generate_image.png',
        mime: 'image/png',
        thumbnail: 'data:image/png;base64,AAAA',
        source: 'tool',
      }),
    ).toBe('[generate_image.png #media-lx3k9-ab12cd]')
    expect(
      imageReference({
        kind: 'stored',
        id: '',
        name: 'inline.png',
        mime: 'image/png',
        thumbnail: '',
        source: 'upload',
      }),
    ).toBe('[inline.png]')
  })
})
