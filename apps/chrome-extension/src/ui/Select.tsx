import type { CSSProperties, ReactNode, SelectHTMLAttributes } from 'react'
import { color, inputSize, type FieldSize } from './tokens'
import { cx, mergeStyle } from './style'

export interface SelectOption {
  value: string
  label: ReactNode
  disabled?: boolean
}

/** 分组选项：渲染为 <optgroup>，用于「供应商 → 模型」这类二级列表 */
export interface SelectGroup {
  label: string
  options: SelectOption[]
}

export interface SelectProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size' | 'children'> {
  size?: FieldSize
  block?: boolean
  /** 不分组的选项，渲染在分组之前（通常放「未配置」这类占位项） */
  options?: SelectOption[]
  /** 分组选项，按传入顺序渲染 */
  groups?: SelectGroup[]
}

export function Select({
  size = 'md',
  block = true,
  options,
  groups,
  style,
  className,
  ...rest
}: SelectProps) {
  const base: CSSProperties = {
    boxSizing: 'border-box',
    width: block ? '100%' : undefined,
    ...inputSize[size],
    border: `1px solid ${color.borderStrong}`,
    background: color.surface,
    color: color.text,
    fontFamily: 'inherit',
    lineHeight: 1.5,
  }

  const renderOption = (option: SelectOption) => (
    <option key={option.value} value={option.value} disabled={option.disabled}>
      {option.label}
    </option>
  )

  return (
    <select
      {...rest}
      className={cx('ui-select', className)}
      style={mergeStyle(base, style)}
    >
      {options?.map(renderOption)}
      {groups?.map((group, index) => (
        <optgroup key={`${index}-${group.label}`} label={group.label}>
          {group.options.map(renderOption)}
        </optgroup>
      ))}
    </select>
  )
}
