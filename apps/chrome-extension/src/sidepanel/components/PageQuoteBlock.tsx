// 页面引用块：只读展示从网页右键带入的选中内容。
// 输入区里可移除；对话气泡里只读，只用来标明这段引用的来源。

import { useI18n } from '../../shared/useI18n'
import type { SelectionQuote } from '../../shared/selection'
import { IconButton, color, fontSize, fontWeight, radius, space } from '../../ui'

export interface PageQuoteBlockProps {
  quote: SelectionQuote
  /** 传入时显示移除按钮 */
  onRemove?: () => void
}

export function PageQuoteBlock({ quote, onRemove }: PageQuoteBlockProps) {
  const { t } = useI18n()
  const imageCount = quote.imageUrls?.length ?? 0
  const preview = quote.text || (quote.imageUrls ?? []).join('\n')

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: space.sm,
        minWidth: 0,
        padding: '7px 9px',
        background: color.surfaceSubtle,
        borderRadius: radius.md,
        borderLeft: `3px solid ${color.primary}`,
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: space.xs,
            fontSize: fontSize.xs,
            color: color.textMuted,
          }}
        >
          <span style={{ fontWeight: fontWeight.medium }}>{t('sidepanel.pageQuoteLabel')}</span>
          {imageCount > 0 && (
            <span style={{ color: color.textFaint }}>
              {t('sidepanel.pageQuoteImages', { count: imageCount })}
            </span>
          )}
        </div>
        <div
          style={{
            marginTop: 2,
            maxHeight: 84,
            overflowY: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            fontSize: fontSize.xs,
            lineHeight: 1.5,
            color: color.textSecondary,
          }}
        >
          {preview}
        </div>
      </div>
      {onRemove && (
        <IconButton
          icon="x"
          size="xs"
          label={t('sidepanel.pageQuoteRemove')}
          onClick={onRemove}
        />
      )}
    </div>
  )
}
