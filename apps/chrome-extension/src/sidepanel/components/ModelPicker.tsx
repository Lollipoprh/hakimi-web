import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { createPortal } from 'react-dom'
import type { ProviderConfig } from 'llm-client'
import { useI18n } from '../../shared/useI18n'
import { Icon, Tooltip, color, fontSize, radius, shadow, space } from '../../ui'

/** 当前选中的「供应商 + 模型」组合 */
export interface ModelSelection {
  providerId: string
  /** 模型名，必须属于该供应商的 models 列表 */
  model: string
}

interface ModelGroup {
  providerId: string
  providerName: string
  models: string[]
}

interface AnchorRect {
  left: number
  width: number
  /** 相对视口底部的偏移，用于把面板贴在触发按钮上方 */
  bottom: number
}

export interface ModelPickerProps {
  providers: ProviderConfig[]
  value: ModelSelection | null
  disabled?: boolean
  onChange: (selection: ModelSelection) => void
  /** 外层容器的尺寸约束；默认按内容收缩，输入区里可改成撑满剩余宽度 */
  style?: CSSProperties
  /** 输出方式说明（流式 / 非流式），只出现在触发按钮的悬浮提示里 */
  streamingLabel?: string
}

const TRIGGER_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  width: '100%',
  boxSizing: 'border-box',
  border: 'none',
  outline: 'none',
  background: color.surfaceSubtle,
  borderRadius: radius.sm,
  padding: '4px 8px',
  fontSize: fontSize.sm,
  fontFamily: 'inherit',
  lineHeight: 1.5,
  textAlign: 'left',
  overflow: 'hidden',
}

/**
 * 底部输入区的模型选择器。
 * 触发按钮无边框、无展开箭头、浅灰底色；点击后向上弹出。
 * 选项为「供应商 → 模型」二级数组，全部展开，仅模型可点选。
 * 没有配置模型的供应商不会出现（选了也没法发请求）。
 */
export function ModelPicker({
  providers,
  value,
  disabled = false,
  onChange,
  style,
  streamingLabel,
}: ModelPickerProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<AnchorRect | null>(null)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  // 二级数组：一级是供应商分组，二级是该供应商下的模型，渲染时全部展开。
  // 分组按供应商 id 走，同名供应商不会被合并成一个不可选的分组。
  const groups = useMemo<ModelGroup[]>(() => {
    const out: ModelGroup[] = []
    for (const item of providers) {
      if (item.models.length === 0) continue
      out.push({
        providerId: item.id,
        providerName: item.name.trim(),
        models: item.models.map((model) => model.id),
      })
    }
    return out
  }, [providers])

  const selectedProvider = providers.find((item) => item.id === value?.providerId) ?? null

  useEffect(() => {
    if (!open) return

    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }

    function close(event?: Event) {
      // 面板自身滚动（模型很多时）不应该把面板关掉
      const target = event?.target
      if (target instanceof Node && panelRef.current?.contains(target)) return
      setOpen(false)
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [open])

  function toggle() {
    if (disabled) return
    if (open) {
      setOpen(false)
      return
    }

    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    setAnchor({
      left: rect.left,
      width: rect.width,
      bottom: window.innerHeight - rect.top + space.xs,
    })
    setOpen(true)
  }

  function select(selection: ModelSelection) {
    onChange(selection)
    setOpen(false)
  }

  const panelStyle: CSSProperties | null =
    open && anchor
      ? {
          position: 'fixed',
          left: anchor.left,
          bottom: anchor.bottom,
          width: anchor.width,
          zIndex: 100,
          boxSizing: 'border-box',
          maxHeight: 260,
          overflowY: 'auto',
          padding: space.xs,
          background: color.surfaceMuted,
          border: `1px solid ${color.border}`,
          borderRadius: radius.md,
          boxShadow: shadow.md,
        }
      : null

  return (
    <div style={{ flex: '0 1 33%', minWidth: 0, ...style }}>
      <Tooltip
        content={
          selectedProvider && value
            ? [selectedProvider.name, value.model, streamingLabel].filter(Boolean).join(' · ')
            : t('picker.switchModel')
        }
        placement="bottom"
        style={{ display: 'block', width: '100%' }}
      >
        <button
          ref={triggerRef}
          type="button"
          onClick={toggle}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          style={{
            ...TRIGGER_STYLE,
            color: disabled ? color.textFaint : color.textSecondary,
            cursor: disabled ? 'not-allowed' : 'pointer',
          }}
        >
          <span
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {value?.model ?? t('picker.selectModel')}
          </span>
          <Icon
            name="chevron-down"
            size={12}
            style={{ color: color.textFaint, marginLeft: space.xs }}
          />
        </button>
      </Tooltip>

      {panelStyle &&
        createPortal(
          <div ref={panelRef} role="listbox" style={panelStyle}>
            {groups.map((group) => (
              <div key={group.providerId} style={{ padding: `${space.xs}px 0` }}>
                <div
                  style={{
                    padding: `2px ${space.md}px`,
                    fontSize: fontSize.xs,
                    color: color.textFaint,
                    userSelect: 'none',
                  }}
                >
                  {group.providerName || t('picker.unnamed')}
                </div>
                {group.models.map((model) => {
                  const key = `${group.providerId}::${model}`
                  const isSelected =
                    value?.providerId === group.providerId && value?.model === model
                  const isHovered = key === hoveredKey
                  return (
                    <button
                      key={key}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => select({ providerId: group.providerId, model })}
                      onMouseEnter={() => setHoveredKey(key)}
                      onMouseLeave={() => setHoveredKey(null)}
                      style={{
                        display: 'block',
                        width: '100%',
                        boxSizing: 'border-box',
                        border: 'none',
                        borderRadius: radius.sm,
                        padding: '5px 8px',
                        background: isSelected
                          ? color.primarySoft
                          : isHovered
                            ? color.surface
                            : 'transparent',
                        color: isSelected ? color.primarySoftText : color.text,
                        fontWeight: isSelected ? 500 : 400,
                        fontSize: fontSize.sm,
                        fontFamily: 'inherit',
                        lineHeight: 1.5,
                        textAlign: 'left',
                        cursor: 'pointer',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {model}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  )
}
