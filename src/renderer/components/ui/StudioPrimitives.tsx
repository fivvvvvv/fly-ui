import React, { useRef } from 'react'
import { Dialog, Popover, Switch, Tabs, Tooltip } from 'radix-ui'

export interface StudioDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: string
  description?: string
  maxWidthClass?: 'narrow' | 'default' | 'wide-editor'
  prismatic?: boolean
  children: React.ReactNode
}

export const StudioDialog: React.FC<StudioDialogProps> = ({
  open,
  onOpenChange,
  title,
  description,
  maxWidthClass = 'default',
  prismatic = false,
  children,
}) => {
  const cardClass =
    maxWidthClass === 'narrow'
      ? 'modal-card narrow'
      : maxWidthClass === 'wide-editor'
        ? 'modal-card wide-editor'
        : 'modal-card'

  const contentNode = (
    <Dialog.Content className={cardClass} aria-describedby={description ? undefined : undefined}>
      {title && <Dialog.Title className="sr-only">{title}</Dialog.Title>}
      {description && <Dialog.Description className="sr-only">{description}</Dialog.Description>}
      {children}
    </Dialog.Content>
  )

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay">
          {prismatic ? <PrismModalWrap>{contentNode}</PrismModalWrap> : contentNode}
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

const PrismModalWrap: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const wrapRef = useRef<HTMLDivElement>(null)

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = wrapRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    el.style.setProperty('--mx', `${x.toFixed(1)}px`)
    el.style.setProperty('--my', `${y.toFixed(1)}px`)
    el.style.setProperty('--prism-prox', '1')
    const angle = Math.atan2(y - rect.height / 2, x - rect.width / 2) * (180 / Math.PI) + 90
    el.style.setProperty('--prism-angle', `${angle.toFixed(1)}deg`)
  }

  return (
    <div
      ref={wrapRef}
      className="prism-modal-wrap"
      onPointerMove={handlePointerMove}
      onPointerLeave={() => wrapRef.current?.style.setProperty('--prism-prox', '0.5')}
    >
      {children}
    </div>
  )
}

export const StudioTabs = Tabs

export const StudioPopover = Popover

export const StudioTooltip: React.FC<{
  content: string
  children: React.ReactNode
}> = ({ content, children }) => (
  <Tooltip.Root delayDuration={350}>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Content
        sideOffset={6}
        className="z-[150] rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-popover)] px-2 py-1 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
      >
        {content}
      </Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>
)

export const StudioSwitch: React.FC<{
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  ariaLabel?: string
}> = ({ checked, onCheckedChange, ariaLabel }) => (
  <Switch.Root
    checked={checked}
    onCheckedChange={onCheckedChange}
    aria-label={ariaLabel}
    className="relative inline-flex h-[18px] w-[32px] shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-strong)] transition-colors data-[state=checked]:border-[var(--accent)] data-[state=checked]:bg-[var(--accent)] data-[state=unchecked]:bg-[var(--bg-elevated)]"
  >
    <Switch.Thumb className="block h-[12px] w-[12px] translate-x-[2px] rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-[16px]" />
  </Switch.Root>
)

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  icon?: React.ReactNode
  title?: string
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T
  options: SegmentedOption<T>[]
  onChange: (value: T) => void
  ariaLabel?: string
}): React.ReactElement {
  return (
    <div className="segmented no-drag" role="group" aria-label={ariaLabel}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          title={opt.title}
          className={`seg-btn ${value === opt.value ? 'active' : ''}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.icon}
          <span>{opt.label}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * Precision design-tool numeric input supporting horizontal drag scrubbing on its label
 * and tabular monospace numbers (ADR 0001).
 */
export const ScrubNumberInput: React.FC<{
  label: string
  value: number
  min?: number
  max?: number
  disabled?: boolean
  onChange: (next: number) => void
}> = ({ label, value, min = 0, max = 200, disabled, onChange }) => {
  const startXRef = useRef(0)
  const startValRef = useRef(value)

  const handleLabelPointerDown = (e: React.PointerEvent<HTMLLabelElement>) => {
    if (disabled) return
    e.preventDefault()
    startXRef.current = e.clientX
    startValRef.current = value
    const onMove = (ev: PointerEvent) => {
      const delta = Math.round((ev.clientX - startXRef.current) / 3)
      const clamped = Math.min(max, Math.max(min, startValRef.current + delta))
      onChange(clamped)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div className="prop-row">
      <label
        className="prop-label cursor-ew-resize select-none"
        title="Drag horizontally to scrub value"
        onPointerDown={handleLabelPointerDown}
      >
        {label}
      </label>
      <input
        type="number"
        className="prop-input tabular"
        value={value}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(e) => {
          const parsed = Number(e.target.value)
          if (!Number.isNaN(parsed)) {
            onChange(Math.min(max, Math.max(min, parsed)))
          }
        }}
      />
    </div>
  )
}

export const ColorField: React.FC<{
  label: string
  value: string
  disabled?: boolean
  onChange: (hex: string) => void
}> = ({ label, value, disabled, onChange }) => {
  const safeColor = /^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#2563EB'
  return (
    <div className="prop-row">
      <label className="prop-label">{label}</label>
      <div className="color-field">
        <input
          type="color"
          className="color-swatch-input"
          value={safeColor}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
        />
        <input
          type="text"
          className="prop-input tabular"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
        />
      </div>
    </div>
  )
}
