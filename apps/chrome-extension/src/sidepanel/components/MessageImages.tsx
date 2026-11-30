// 消息气泡里的图片网格：用户上传、模型生成与远程图片共用。
// 只有缩略图参与首屏渲染；点开大图时再按 id 从媒体仓读原图。

import { useEffect, useState } from 'react'
import { useI18n } from '../../shared/useI18n'
import { imagePlaceholder, type MessageImage } from '../../shared/message-image'
import { loadImageDataUrl } from '../../shared/session-images'
import { Dialog } from '../../ui/Dialog'
import { color, fontSize, radius, space } from '../../ui/tokens'
import { Icon } from '../../ui/Icon'

export interface MessageImagesProps {
  images: MessageImage[]
}

export function MessageImages({ images }: MessageImagesProps) {
  const { t } = useI18n()
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  if (images.length === 0) return null

  const columns = images.length === 1 ? 1 : 2
  const single = images.length === 1
  const active = openIndex !== null ? images[openIndex] : null

  return (
    <>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gap: 4,
          width: '100%',
          maxWidth: single ? 220 : 264,
          marginBottom: space.xs,
        }}
      >
        {images.map((image, index) =>
          image.kind === 'missing' ? (
            <div
              key={`missing-${index}`}
              title={imagePlaceholder(image)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minHeight: 44,
                padding: '6px 8px',
                border: `1px dashed ${color.borderStrong}`,
                borderRadius: radius.md,
                background: color.surfaceMuted,
                color: color.textFaint,
                fontSize: fontSize.xs,
                wordBreak: 'break-all',
                textAlign: 'center',
              }}
            >
              {imagePlaceholder(image)}
            </div>
          ) : (
            <button
              key={`${image.kind}-${index}`}
              type="button"
              aria-label={t('message.openImage')}
              onClick={() => setOpenIndex(index)}
              style={{
                display: 'block',
                padding: 0,
                border: 'none',
                borderRadius: radius.md,
                overflow: 'hidden',
                background: color.surfaceMuted,
                cursor: 'zoom-in',
                aspectRatio:
                  image.kind === 'stored' && image.width && image.height
                    ? `${image.width} / ${image.height}`
                    : '4 / 3',
              }}
            >
              {image.kind === 'remote' ? (
                <RemoteImage url={image.url} alt={image.alt ?? ''} />
              ) : (
                <img
                  src={image.thumbnail}
                  alt={image.name}
                  loading="lazy"
                  decoding="async"
                  style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
                />
              )}
            </button>
          ),
        )}
      </div>

      <ImageLightbox image={active} closeLabel={t('common.close')} onClose={() => setOpenIndex(null)} />
    </>
  )
}

function RemoteImage({ url, alt }: { url: string; alt: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      <span
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
          height: '100%',
          padding: 6,
          color: color.textFaint,
          fontSize: fontSize.xs,
          wordBreak: 'break-all',
          textAlign: 'center',
        }}
      >
        {alt || url}
      </span>
    )
  }
  return (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
    />
  )
}

interface ImageLightboxProps {
  image: MessageImage | null
  closeLabel: string
  onClose: () => void
}

function ImageLightbox({ image, closeLabel, onClose }: ImageLightboxProps) {
  const { t } = useI18n()
  const [original, setOriginal] = useState<string | null>(null)

  useEffect(() => {
    setOriginal(null)
    if (!image || image.kind !== 'stored' || !image.id) return
    let cancelled = false
    void loadImageDataUrl(image.id)
      .then((dataUrl) => {
        if (!cancelled) setOriginal(dataUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [image])

  if (!image || image.kind === 'missing') return null

  const src = image.kind === 'remote' ? image.url : original ?? image.thumbnail
  const title = image.kind === 'remote' ? image.alt || image.url : image.name

  return (
    <Dialog open title={title} closeLabel={closeLabel} onClose={onClose} width={560}>
      <img
        src={src}
        alt={title}
        referrerPolicy="no-referrer"
        style={{
          display: 'block',
          maxWidth: '100%',
          maxHeight: '70vh',
          margin: '0 auto',
          objectFit: 'contain',
          borderRadius: radius.md,
        }}
      />
      {image.kind === 'stored' && !original && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: space.xs,
            marginTop: space.sm,
            color: color.textFaint,
            fontSize: fontSize.xs,
          }}
        >
          <Icon name="info" size={12} />
          {t('message.imageMissing')}
        </div>
      )}
    </Dialog>
  )
}
