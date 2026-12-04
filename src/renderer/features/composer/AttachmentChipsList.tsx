import React from 'react'
import { useTranslation } from 'react-i18next'
import type { PromptAttachmentChip } from '../../stores/useAgentStore'

interface AttachmentChipsListProps {
  attachments: PromptAttachmentChip[]
  onRemove: (id: string) => void
  onSelect?: (chip: PromptAttachmentChip) => void
  className?: string
  testId?: string
}

export const AttachmentChipsList: React.FC<AttachmentChipsListProps> = ({
  attachments,
  onRemove,
  onSelect,
  className,
  testId,
}) => {
  const { t } = useTranslation()
  if (attachments.length === 0) return null

  return (
    <div className={className} data-testid={testId}>
      {attachments.map((chip) => (
        <span
          key={chip.id}
          className="attach-chip"
          data-testid={`attach-chip-${chip.id}`}
          role={onSelect ? 'button' : undefined}
          tabIndex={onSelect ? 0 : undefined}
          onClick={onSelect ? () => onSelect(chip) : undefined}
          onKeyDown={
            onSelect
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelect(chip)
                  }
                }
              : undefined
          }
        >
          {chip.kind === 'image' && chip.previewDataUrl ? (
            <img
              src={chip.previewDataUrl}
              alt={chip.label}
              style={{ width: 16, height: 16, objectFit: 'cover', borderRadius: 3 }}
            />
          ) : (
            <span>📄</span>
          )}
          <span>{chip.label}</span>
          <button
            type="button"
            className="chip-del"
            aria-label={t('aria_remove_attachment')}
            onClick={(e) => {
              e.stopPropagation()
              onRemove(chip.id)
            }}
          >
            ✕
          </button>
        </span>
      ))}
    </div>
  )
}
