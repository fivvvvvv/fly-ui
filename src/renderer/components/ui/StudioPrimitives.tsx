import React, { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ContextMenu, Dialog, DropdownMenu, Popover, Switch, Tabs } from 'radix-ui'
import { DEFAULT_ACCENT_COLOR } from '@shared/constants/workbench'
import { normalizeCompleteHexColor } from '@shared/utils/workbenchMath'
import { createThrottledPrismUpdater, resetPrismPointer } from '../../utils/prismPointer'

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
  const updaterRef = useRef<ReturnType<typeof createThrottledPrismUpdater> | null>(null)

  useEffect(() => {
    updaterRef.current = createThrottledPrismUpdater(() => wrapRef.current, 0)
    return () => updaterRef.current?.cancel()
  }, [])

  return (
    <div
      ref={wrapRef}
      className="prism-modal-wrap"
      onPointerMove={(e) => updaterRef.current?.onPointerMove(e)}
      onPointerLeave={() => {
        updaterRef.current?.cancel()
        resetPrismPointer(wrapRef.current)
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

export const StudioSwitch: React.FC<{
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  ariaLabel?: string
  disabled?: boolean
  testId?: string
}> = ({ checked, onCheckedChange, ariaLabel, disabled, testId }) => (
  <Switch.Root
    checked={checked}
    onCheckedChange={onCheckedChange}
    aria-label={ariaLabel}
    disabled={disabled}
    data-testid={testId}
    className="relative inline-flex h-[18px] w-[32px] shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-strong)] transition-colors disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-[var(--accent)] data-[state=checked]:bg-[var(--accent)] data-[state=unchecked]:bg-[var(--bg-elevated)]"
  >
    <Switch.Thumb className="block h-[12px] w-[12px] translate-x-[2px] rounded-full bg-[var(--switch-thumb-bg)] shadow transition-transform data-[state=checked]:translate-x-[16px]" />
  </Switch.Root>
)

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  icon?: React.ReactNode
  title?: string
  ariaLabel?: string
  iconOnly?: boolean
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
  testId,
  className,
  iconOnly,
}: {
  value: T
  options: SegmentedOption<T>[]
  onChange: (value: T) => void
  ariaLabel?: string
  disabled?: boolean
  testId?: string
  className?: string
  iconOnly?: boolean
}): React.ReactElement {
  return (
    <div
      className={`segmented no-drag ${disabled ? 'is-disabled' : ''} ${className ?? ''}`.trim()}
      role="tablist"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      data-testid={testId}
    >
      {options.map((opt) => {
        const isActive = value === opt.value
        const isIconOnly = Boolean(iconOnly || opt.iconOnly)
        const accessibleLabel = opt.ariaLabel ?? opt.title ?? opt.label
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-label={isIconOnly ? accessibleLabel : opt.ariaLabel}
            title={opt.title}
            disabled={disabled}
            data-value={opt.value}
            className={`seg-btn ${isIconOnly ? 'seg-btn-icon' : ''} ${isActive ? 'active' : ''}`.trim()}
            onClick={() => {
              if (!disabled) onChange(opt.value)
            }}
          >
            {opt.icon}
            {!isIconOnly && <span>{opt.label}</span>}
          </button>
        )
      })}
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
  testId?: string
  onChange: (next: number) => void
}> = ({ label, value, min = 0, max = 200, disabled, testId, onChange }) => {
  const { t } = useTranslation()
  const inputId = useId()
  const startXRef = useRef(0)
  const startValRef = useRef(value)
  const latestScrubRef = useRef(value)
  const draggingRef = useRef(false)
  const rafRef = useRef<number | null>(null)
  const [scrubDraft, setScrubDraft] = useState<number | null>(null)

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [])

  const handleLabelPointerDown = (e: React.PointerEvent<HTMLLabelElement>) => {
    if (disabled) return
    e.preventDefault()
    draggingRef.current = true
    startXRef.current = e.clientX
    startValRef.current = value
    latestScrubRef.current = value
    setScrubDraft(value)
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handleLabelPointerMove = (e: React.PointerEvent<HTMLLabelElement>) => {
    if (!draggingRef.current) return
    const delta = Math.round((e.clientX - startXRef.current) / 3)
    const clamped = Math.min(max, Math.max(min, startValRef.current + delta))
    latestScrubRef.current = clamped
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null
        if (draggingRef.current) {
          setScrubDraft(latestScrubRef.current)
        }
      })
    }
  }

  const finishScrub = (e: React.PointerEvent<HTMLLabelElement>, commit: boolean) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const finalValue = latestScrubRef.current
    setScrubDraft(null)
    if (commit && finalValue !== startValRef.current) {
      onChange(finalValue)
    }
  }

  return (
    <div className="prop-row">
      <label
        htmlFor={inputId}
        className="prop-label cursor-ew-resize select-none"
        title={t('scrub_hint')}
        onPointerDown={handleLabelPointerDown}
        onPointerMove={handleLabelPointerMove}
        onPointerUp={(e) => finishScrub(e, true)}
        onPointerCancel={(e) => finishScrub(e, false)}
      >
        {label}
      </label>
      <input
        id={inputId}
        type="number"
        data-testid={testId}
        className="prop-input tabular"
        value={scrubDraft ?? value}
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
  testId?: string
  onChange: (hex: string) => void
}> = ({ label, value, disabled, testId, onChange }) => {
  const { t } = useTranslation()
  const inputId = useId()
  const [draft, setDraft] = useState(value)
  const focusedRef = useRef(false)
  const normalizedHex = normalizeCompleteHexColor(value)
  const isTransparent = !normalizedHex
  const safeColor = normalizedHex ?? DEFAULT_ACCENT_COLOR

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(value)
    }
  }, [value])

  return (
    <div className="prop-row">
      <label htmlFor={inputId} className="prop-label">
        {label}
      </label>
      <div className="color-field">
        <span className={`color-swatch-wrap ${isTransparent ? 'is-transparent' : ''}`}>
          <input
            type="color"
            className="color-swatch-input"
            value={safeColor}
            disabled={disabled}
            aria-label={t('color_swatch_aria', { label })}
            onChange={(e) => {
              const next = e.target.value.toUpperCase()
              setDraft(next)
              onChange(next)
            }}
          />
        </span>
        <input
          id={inputId}
          type="text"
          data-testid={testId}
          className="prop-input tabular"
          value={draft}
          disabled={disabled}
          onFocus={() => {
            focusedRef.current = true
          }}
          onChange={(e) => {
            const nextRaw = e.target.value.toUpperCase()
            setDraft(nextRaw)
            const complete = normalizeCompleteHexColor(nextRaw)
            if (complete) {
              onChange(complete)
            }
          }}
          onBlur={() => {
            focusedRef.current = false
            const complete = normalizeCompleteHexColor(draft)
            if (complete) {
              setDraft(complete)
              if (complete !== value.toUpperCase()) {
                onChange(complete)
              }
            } else {
              setDraft(value)
            }
          }}
        />
      </div>
    </div>
  )
}
