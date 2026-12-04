import React, { useEffect, useId, useRef } from 'react'
import { ContextMenu, Dialog, DropdownMenu, Popover, Switch, Tabs, Tooltip } from 'radix-ui'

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
  const descId = useId()
  const cardClass =
    maxWidthClass === 'narrow'
      ? 'modal-card narrow'
      : maxWidthClass === 'wide-editor'
        ? 'modal-card wide-editor'
        : 'modal-card'

  const contentNode = (
    <Dialog.Content
      className={cardClass}
      aria-describedby={description ? descId : undefined}
    >
      {title && <Dialog.Title className="sr-only">{title}</Dialog.Title>}
      {description && (
        <Dialog.Description id={descId} className="sr-only">
          {description}
        </Dialog.Description>
      )}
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
  const rafRef = useRef<number>(0)
  const coordsRef = useRef({ x: 0, y: 0 })

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    coordsRef.current = { x: e.clientX, y: e.clientY }
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      const el = wrapRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return
      const x = coordsRef.current.x - rect.left
      const y = coordsRef.current.y - rect.top
      el.style.setProperty('--mx', `${x.toFixed(1)}px`)
      el.style.setProperty('--my', `${y.toFixed(1)}px`)
      el.style.setProperty('--prism-prox', '1')
      const angle = Math.atan2(y - rect.height / 2, x - rect.width / 2) * (180 / Math.PI) + 90
      el.style.setProperty('--prism-angle', `${angle.toFixed(1)}deg`)
    })
  }

  return (
    <div
      ref={wrapRef}
      className="prism-modal-wrap"
      onPointerMove={handlePointerMove}
      onPointerLeave={() => {
        if (rafRef.current) {
          cancelAnimationFrame(rafRef.current)
          rafRef.current = 0
        }
        wrapRef.current?.style.setProperty('--prism-prox', '0')
      }}
    >
      {children}
    </div>
  )
}

export const StudioTabs = Tabs
export const StudioPopover = Popover
export const StudioContextMenu = ContextMenu
export const StudioDropdownMenu = DropdownMenu

export const StudioTooltip: React.FC<{
  content: string
  children: React.ReactNode
}> = ({ content, children }) => (
  <Tooltip.Root delayDuration={350}>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Content
        sideOffset={6}
        className="z-[150] rounded-[6px] border border-[var(--border-floating)] bg-[var(--bg-popover)] px-2 py-1 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-md"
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
 * Precision design-tool numeric input supporting horizontal drag scrubbing with
 * pointer capture (never drops over iframes) and tabular monospace numbers (ADR 0001).
 */
export const ScrubNumberInput: React.FC<{
  label: string
  value: number
  min?: number
  max?: number
  disabled?: boolean
  onChange: (next: number) => void
}> = ({ label, value, min = 0, max = 200, disabled, onChange }) => {
  const inputId = useId()
  const startXRef = useRef(0)
  const startValRef = useRef(value)
  const draggingRef = useRef(false)

  const handleLabelPointerDown = (e: React.PointerEvent<HTMLLabelElement>) => {
    if (disabled) return
    e.preventDefault()
    draggingRef.current = true
    startXRef.current = e.clientX
    startValRef.current = value
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handleLabelPointerMove = (e: React.PointerEvent<HTMLLabelElement>) => {
    if (!draggingRef.current) return
    const delta = Math.round((e.clientX - startXRef.current) / 3)
    const clamped = Math.min(max, Math.max(min, startValRef.current + delta))
    onChange(clamped)
  }

  const handleLabelPointerUp = (e: React.PointerEvent<HTMLLabelElement>) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  return (
    <div className="prop-row">
      <label
        htmlFor={inputId}
        className="prop-label cursor-ew-resize select-none"
        title="Drag horizontally to scrub value"
        onPointerDown={handleLabelPointerDown}
        onPointerMove={handleLabelPointerMove}
        onPointerUp={handleLabelPointerUp}
        onPointerCancel={handleLabelPointerUp}
      >
        {label}
      </label>
      <input
        id={inputId}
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
  const inputId = useId()
  const safeColor = /^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#2563EB'
  return (
    <div className="prop-row">
      <label htmlFor={inputId} className="prop-label">
        {label}
      </label>
      <div className="color-field">
        <input
          type="color"
          className="color-swatch-input"
          value={safeColor}
          disabled={disabled}
          aria-label={`${label} swatch`}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
        />
        <input
          id={inputId}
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
