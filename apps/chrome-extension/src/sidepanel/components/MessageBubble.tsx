// 单条对话消息的气泡 + 悬浮动作。只负责展示，不持有任何业务状态。

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useI18n } from '../../shared/useI18n'
import type { MessageImage } from '../../shared/message-image'
import type { SelectionQuote } from '../../shared/selection'
import { IconButton, Markdown, color, containsTable, fontSize, radius, space } from '../../ui'
import { MessageImages } from './MessageImages'
import { PageQuoteBlock } from './PageQuoteBlock'

export type MessageStatus = 'complete' | 'streaming' | 'error' | 'cancelled'

export interface MessageBubbleProps {
  role: 'user' | 'assistant'
  content: string
  status: MessageStatus
  error?: string
  /** 消息附带的图片；用户上传与助手产出都走同一套网格 */
  images?: MessageImage[]
  /** 用户从页面带入的引用块；只读展示，不参与编辑 */
  quote?: SelectionQuote
  /** 用户消息：把内容放回输入框继续编辑（不删除历史） */
  onEdit?: (content: string, quote?: SelectionQuote) => void
  /** 用户消息：撤销这一轮；只在最后一轮且空闲时由会话提供 */
  onUndo?: () => void
}

export function MessageBubble({
  role,
  content,
  status,
  error,
  images,
  quote,
  onEdit,
  onUndo,
}: MessageBubbleProps) {
  const { t } = useI18n()
  const isUser = role === 'user'
  const isError = !isUser && status === 'error'
  // 表格比普通回复更吃横向宽度，别再额外让出 12% 的侧栏宽度给气泡留白
  const hasTable = !isUser && containsTable(content)
  const bubbleSurface = isError ? color.dangerSoft : color.surfaceSubtle
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1500)
    } catch (copyError) {
      console.warn('[message] 复制失败', copyError)
    }
  }

  const bubble: CSSProperties = {
    maxWidth: '100%',
    padding: '8px 11px',
    borderRadius: radius.lg,
    fontSize: fontSize.md,
    lineHeight: 1.65,
    // 助手回复走 Markdown 渲染，块级元素自己控制换行；用户原文保留换行
    whiteSpace: isUser ? 'pre-wrap' : 'normal',
    wordBreak: 'break-word',
    background: isUser ? color.primary : bubbleSurface,
    color: isUser ? color.textInverse : color.text,
    border: isError ? `1px solid ${color.dangerBorder}` : 'none',
  }

  // 只带引用、没有正文的用户消息不再渲染空气泡
  const showBubble = !isUser || content.trim().length > 0 || (images?.length ?? 0) > 0

  const streamingCaret =
    status === 'streaming' && content ? (
      <span aria-hidden="true" style={{ color: color.textFaint }}>
        {' '}
        ▍
      </span>
    ) : null

  // 撤销键固定在气泡左侧的空白里：绝对定位，不占气泡宽度，
  // 因此回复结束时按钮出现不会让气泡突然变窄。引用块没有气泡时挂在引用块旁边。
  const undoButton =
    isUser && onUndo ? (
      <span
        className="msg-undo"
        style={{
          position: 'absolute',
          right: 'calc(100% + 2px)',
          top: '50%',
          transform: 'translateY(-50%)',
          display: 'flex',
        }}
      >
        <IconButton
          icon="undo"
          size="xs"
          label={t('message.undo')}
          tooltipPlacement="top"
          onClick={onUndo}
        />
      </span>
    ) : null

  return (
    <div
      className="msg-row"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: isUser ? 'flex-end' : 'flex-start',
        maxWidth: hasTable ? '100%' : '88%',
        minWidth: 0,
      }}
    >
      {isUser && quote && (
        <div style={{ position: 'relative', width: '100%', marginBottom: space.xs }}>
          {!showBubble && undoButton}
          <PageQuoteBlock quote={quote} />
        </div>
      )}

      {showBubble && (
        <div style={{ position: 'relative', maxWidth: '100%', minWidth: 0 }}>
          {undoButton}
          <div
            style={bubble}
            // 流式回复持续追加文本：声明为 polite 区域，读屏会在停顿处播报增量
            aria-live={status === 'streaming' ? 'polite' : undefined}
            aria-busy={status === 'streaming' ? true : undefined}
          >
            {isUser && images && images.length > 0 && <MessageImages images={images} />}
            {isUser ? content : <Markdown source={content} trailing={streamingCaret} tableSurface={bubbleSurface} />}
            {!isUser && images && images.length > 0 && <MessageImages images={images} />}
            {status === 'streaming' &&
              !content && <span style={{ color: color.textFaint }}>{t('message.generating')}</span>}
            {status === 'cancelled' && (
              <span style={{ color: color.textFaint, fontSize: fontSize.xs }}>
                {t('message.cancelled')}
              </span>
            )}
            {status === 'error' && (
              <span style={{ color: color.danger, fontSize: fontSize.xs }}>
                {content ? ' ' : ''}
                {error ?? t('message.failed')}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 悬浮或键盘聚焦时出现；空内容不显示动作 */}
      {content.trim().length > 0 && (
        <div
          className="msg-actions"
          style={{ display: 'flex', gap: space.xs, marginTop: space.xs / 2 }}
        >
          <IconButton
            icon={copied ? 'check' : 'copy'}
            size="xs"
            label={copied ? t('message.copied') : t('message.copy')}
            tooltipPlacement="bottom"
            onClick={() => void handleCopy()}
          />
          {isUser && onEdit && (
            <IconButton
              icon="pencil"
              size="xs"
              label={t('message.edit')}
              tooltipPlacement="bottom"
              onClick={() => onEdit(content, quote)}
            />
          )}
        </div>
      )}
    </div>
  )
}
