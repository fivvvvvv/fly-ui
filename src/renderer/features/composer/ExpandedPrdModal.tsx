import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Maximize2, X } from 'lucide-react'
import { StudioDialog } from '../../components/ui/StudioPrimitives'
import { useAgentStore } from '../../stores/useAgentStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { SAMPLE_LONG_PRD } from './PrismaticComposer'

export const ExpandedPrdModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const open = useWorkbenchStore((s) => s.expandedPrdOpen)
  const setOpen = useWorkbenchStore((s) => s.setExpandedPrdOpen)
  const setCompanionMood = useWorkbenchStore((s) => s.setCompanionMood)

  const currentProject = useProjectStore((s) => s.currentProject)
  const installedSkills = useSettingsStore((s) => s.installedSkills)
  const cdpAuditEnabled = useSettingsStore((s) => s.preferences.cdpAuditEnabled)

  const draftText = useAgentStore((s) => s.draftText)
  const setDraftText = useAgentStore((s) => s.setDraftText)
  const addAttachment = useAgentStore((s) => s.addAttachment)
  const sendPrompt = useAgentStore((s) => s.sendPrompt)

  const [localText, setLocalText] = useState('')

  useEffect(() => {
    if (open) {
      setLocalText(draftText || SAMPLE_LONG_PRD)
    }
  }, [open, draftText])

  const activeSkillName =
    installedSkills.find((s) => s.slug === currentProject?.activeSkillSlug)?.name ?? 'SuperDesign'

  const handleFoldToChip = () => {
    const trimmed = localText.trim()
    if (trimmed) {
      addAttachment({
        kind: 'prd',
        label:
          i18n.language === 'zh'
            ? `粘贴 PRD · ${trimmed.length.toLocaleString()} 字`
            : `Pasted PRD · ${trimmed.length.toLocaleString()} chars`,
        content: trimmed,
      })
      setDraftText('')
      setCompanionMood(
        'happy',
        i18n.language === 'zh'
          ? `已折叠 ${trimmed.length} 字长需求为附件芯片`
          : `Folded ${trimmed.length} chars into chip`,
        2600,
      )
    }
    setOpen(false)
  }

  const handleSend = async () => {
    if (!currentProject || !localText.trim()) return
    setOpen(false)
    await sendPrompt(currentProject.id, localText.trim(), cdpAuditEnabled)
  }

  return (
    <StudioDialog
      open={open}
      onOpenChange={setOpen}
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
            onClick={() => setLocalText(SAMPLE_LONG_PRD)}
          >
            {t('exp_ed_tpl')}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setOpen(false)}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="modal-body" style={{ padding: '14px 18px', gap: 10 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="attach-chip">🖼 reference-editorial.png</span>
          <span className="attach-chip">📄 brand-guidelines.md · 2.4KB</span>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t('exp_ed_hint')}</span>
        </div>
        <textarea
          className="expanded-textarea"
          value={localText}
          onChange={(e) => setLocalText(e.target.value)}
          placeholder={t('composer_ph')}
        />
      </div>

      <div className="modal-foot">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="outline-btn"
            style={{ height: 26, fontSize: 11.5 }}
            onClick={handleFoldToChip}
          >
            {t('exp_ed_fold')}
          </button>
          <span className="kbd">⌘⇧E</span>
        </div>
        <button type="button" className="primary-btn" onClick={() => handleSend().catch(() => {})}>
          {t('exp_ed_send', { skill: activeSkillName })}
        </button>
      </div>
    </StudioDialog>
  )
}
