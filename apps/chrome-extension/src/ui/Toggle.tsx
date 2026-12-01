// 开关控件：二元状态的紧凑开关。
//
// 与 Checkbox 的分工：Checkbox 是「多选勾选」语义（多个可以同时 true），
// Toggle 是「开关」语义（单个布尔状态）。视觉上 iOS 风格的轨道 + 滑块，
// 比原生 checkbox 更能表达「切换」而非「选中」的操作。
//
// 交互伪类（hover / active）写在 theme.css 的 .ui-toggle 里，因为内联样式
// 无法描述伪类过渡；这里只管基础的 checked/unchecked 形态。

import type { CSSProperties } from 'react'
import { color, motion, radius, shadow } from './tokens'
import { cx, mergeStyle } from './style'

export interface ToggleProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  /** 可访问名称，用于 aria-label；屏幕阅读器会把它念成「开/关」 */
  ariaLabel?: string
  /** 轨道宽度，默认 28px。需要更宽的行内开关时才传大值 */
  width?: number
  style?: CSSProperties
  className?: string
}

/**
 * 小尺寸：轨道 28×16 + 滑块 12，跟 font-xs(11px) 的行内控件协调。
 * 视觉刻意做小，所以可点击范围不靠轨道本身：调用方（任务记录门控）
 * 会把整行做成开关的点击区，轨道缩到 16px 高也不会让目标变小。 */
const TRACK_HEIGHT = 16
const THUMB_SIZE = 12
const TRACK_PADDING = 2 // 滑块左右各留 2px，上下也各 2px
const DEFAULT_WIDTH = 28

export function Toggle({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  width = DEFAULT_WIDTH,
  style,
  className,
}: ToggleProps) {
  // 滑块位置：从轨道内左边 padding → 右边（width - thumb - padding）
  const thumbX = checked ? width - THUMB_SIZE - TRACK_PADDING : TRACK_PADDING

  const trackStyle: CSSProperties = {
    position: 'relative',
    width,
    height: TRACK_HEIGHT,
    padding: TRACK_PADDING,
    borderRadius: radius.pill,
    // 未激活用实体背景 + 细描边，跟 Segmented 的外壳一致；
    // 激活时纯色填满，让 primary 色完全显示，不加描边以免视觉上出现一圈边
    background: checked ? color.primary : color.surface,
    border: checked ? '1px solid transparent' : `1px solid ${color.borderStrong}`,
    boxSizing: 'border-box',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
  }

  const thumbStyle: CSSProperties = {
    position: 'absolute',
    top: TRACK_PADDING,
    left: thumbX,
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: radius.pill,
    // 滑块始终用 surface（白底）+ 轻阴影，让它在轨道上始终有立体感，
    // 不会因为轨道从灰色变成蓝色就"消失"在背景里；12px 的小滑块用 sm，
    // 用 md 会显得发灰、发胀。
    background: color.surface,
    boxShadow: shadow.sm,
    transition: `left 180ms cubic-bezier(0.32, 0.72, 0, 1)`,
    pointerEvents: 'none',
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={cx('ui-toggle', className)}
      data-checked={checked}
      style={mergeStyle(trackStyle, style)}
    >
      <span aria-hidden style={thumbStyle} />
    </button>
  )
}
