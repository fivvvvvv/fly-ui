import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileUp, Maximize2, X } from 'lucide-react'
import { StudioDialog } from '../../components/ui/StudioPrimitives'
import { useAgentStore } from '../../stores/useAgentStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { filesToAttachmentChips } from '../../utils/attachments'
import { formatShortcut } from '../../utils/shortcuts'
import { SAMPLE_LONG_PRD } from './PrismaticComposer'

export const ExpandedPrdModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const open = useWorkbenchStore((s) => s.expandedPrdOpen)
  const setOpen = useWorkbenchStore((s) => s.setExpandedPrdOpen)
  const setCompanionMood = useWorkbenchStore((s) => s.setCompanionMood)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const currentProject = useProjectStore((s) => s.currentProject)
  const installedSkills = useSettingsStore((s) => s.installedSkills)
  const cdpAuditEnabled = useSettingsStore((s) => s.preferences.cdpAuditEnabled)
  const platform = useSettingsStore((s) => s.runtime.platform)

  const draftText = useAgentStore((s) => s.draftText)
  const attachments = useAgentStore((s) => s.attachments)
  const editingAttachmentId = useAgentStore((s) => s.editingAttachmentId)
  const setDraftText = useAgentStore((s) => s.setDraftText)
  const addAttachment = useAgentStore((s) => s.addAttachment)
  const updateAttachment = useAgentStore((s) => s.updateAttachment)
  const removeAttachment = useAgentStore((s) => s.removeAttachment)
  const setEditingAttachmentId = useAgentStore((s) => s.setEditingAttachmentId)
  const sendPrompt = useAgentStore((s) => s.sendPrompt)

  const [localText, setLocalText] = useState('')

  useEffect(() => {
    if (!open) return
    if (editingAttachmentId) {
      const chip = attachments.find((a) => a.id === editingAttachmentId)
      setLocalText(chip?.content ?? '')
    } else {
      setLocalText(draftText)
    }
  }, [open, editingAttachmentId, attachments, draftText])

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setEditingAttachmentId(null)
    }
  }

  const activeSkillName =
    installedSkills.find((s) => s.slug === currentProject?.activeSkillSlug)?.name ?? 'SuperDesign'

  const formatPrdLabel = (len: number) =>
    t('chip_pasted_prd', { count: len.toLocaleString() })

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const chips = await filesToAttachmentChips(files)
    for (const c of chips) addAttachment(c)
    if (chips.length > 0) {
      showToast(t('toast_files_attached', { count: chips.length }))
    }
  }

  const handleFoldToChip = () => {
    const trimmed = localText.trim()
    if (editingAttachmentId) {
      if (trimmed) {
        const existing = attachments.find((c) => c.id === editingAttachmentId)
        const nextLabel =
          existing?.kind === 'prd' ? formatPrdLabel(trimmed.length) : existing?.label
        updateAttachment(editingAttachmentId, {
          content: trimmed,
          ...(nextLabel ? { label: nextLabel } : {}),
        })
        setCompanionMood('happy', t('companion_folded', { count: trimmed.length }), 2400)
      }
    } else if (trimmed) {
      addAttachment({
        kind: 'prd',
        label: formatPrdLabel(trimmed.length),
        content: trimmed,
      })
      setDraftText('')
      setCompanionMood('happy', t('companion_folded', { count: trimmed.length }), 2600)
    }
    handleOpenChange(false)
  }

  const handleSend = async () => {
    if (!currentProject) return
    const trimmed = localText.trim()
    if (!trimmed && attachments.length === 0) return

    if (editingAttachmentId) {
      const existing = attachments.find((c) => c.id === editingAttachmentId)
      if (existing && trimmed) {
        updateAttachment(editingAttachmentId, {
          content: trimmed,
          ...(existing.kind === 'prd' ? { label: formatPrdLabel(trimmed.length) } : {}),
        })
      }
      handleOpenChange(false)
      await sendPrompt(currentProject.id, draftText, cdpAuditEnabled)
    } else {
      handleOpenChange(false)
      await sendPrompt(currentProject.id, trimmed, cdpAuditEnabled)
    }
  }

  return (
    <StudioDialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t('exp_ed_title')}
      maxWidthClass="wide-editor"
      prismatic
    >
      <div className="modal-head">
        <div className="modal-title">
          <Maximize2 size={14} style={{ color: 'var(--accent)' }} />
          <span>{t('exp_ed_title')}</span>
          <span className="tag tabular">
            {localText.length.toLocaleString()} {i18n.language === 'zh' ? '字' : 'chars'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="outline-btn"
            style={{ height: 24, fontSize: 11 }}
            onClick={() => fileInputRef.current?.click()}
          >
            <FileUp size={11} />
            <span>{t('exp_ed_attach_btn')}</span>
          </button>
          <button
            type="button"
            className="outline-btn"
            style={{ height: 24, fontSize: 11 }}
            onClick={() => setLocalText(SAMPLE_LONG_PRD)}
          >
            {t('exp_ed_tpl')}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('aria_close')}
            onClick={() => handleOpenChange(false)}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,image/*,text/markdown,text/plain"
        style={{ display: 'none' }}
        onChange={(e) => {
          handleFilesSelected(e.target.files).catch(() => {})
          e.target.value = ''
        }}
        data-testid="prd-modal-file-input"
      />

      <div
        className="modal-body"
        style={{ padding: '14px 18px', gap: 10 }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          handleFilesSelected(e.dataTransfer.files).catch(() => {})
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {attachments.map((chip) => (
            <span key={chip.id} className="attach-chip">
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
                onClick={() => removeAttachment(chip.id)}
              >
                ✕
              </button>
            </span>
          ))}
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t('exp_ed_hint')}</span>
        </div>

        <textarea
          className="expanded-textarea"
          value={localText}
          onChange={(e) => setLocalText(e.target.value)}
          placeholder={t('composer_ph')}
          data-testid="expanded-prd-textarea"
        />
      </div>

      <div className="modal-foot">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="outline-btn"
            style={{ height: 26, fontSize: 11.5 }}
            onClick={handleFoldToChip}
            data-testid="fold-to-chip-btn"
          >
            {editingAttachmentId ? t('exp_ed_update_chip') : t('exp_ed_fold')}
          </button>
          <span className="kbd">{formatShortcut(platform, 'mod+shift+e')}</span>
        </div>
        <button
          type="button"
          className="primary-btn"
          onClick={() => handleSend().catch(() => {})}
          data-testid="expanded-send-btn"
        >
          {t('exp_ed_send', { skill: activeSkillName })}
        </button>
      </div>
    </StudioDialog>
  )
}
