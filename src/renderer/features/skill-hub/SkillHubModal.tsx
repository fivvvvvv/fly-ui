import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sparkles, X } from 'lucide-react'
import type { DesignSkillSummary } from '@shared/types/domain'
import { StudioDialog } from '../../components/ui/StudioPrimitives'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

export const SkillHubModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const open = useWorkbenchStore((s) => s.skillModalOpen)
  const setOpen = useWorkbenchStore((s) => s.setSkillModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const currentProject = useProjectStore((s) => s.currentProject)
  const switchActiveSkill = useProjectStore((s) => s.switchActiveSkill)
  const installedSkills = useSettingsStore((s) => s.installedSkills)

  const [inheritTokens, setInheritTokens] = useState(true)
  const [query, setQuery] = useState('')
  const [marketSkills, setMarketSkills] = useState<DesignSkillSummary[]>([])

  const lang = i18n.language === 'en' ? 'en' : 'zh'

  useEffect(() => {
    if (!open) return
    window.flyApi.skill
      .searchHub({ query, registry: 'skillhub.cn' })
      .then(setMarketSkills)
      .catch(() => {})
  }, [open, query])

  return (
    <StudioDialog open={open} onOpenChange={setOpen} title={t('skill_modal_title')}>
      <div className="modal-head">
        <div className="modal-title">
          <Sparkles size={14} style={{ color: 'var(--accent)' }} />
          <span>{t('skill_modal_title')}</span>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label={t('aria_close')}
          onClick={() => setOpen(false)}
        >
          <X size={14} />
        </button>
      </div>

      <div className="modal-body">
        <div className="opt-row">
          <span className="opt-section-label">{t('skill_bundled')}</span>
          <label className="toggle-inline">
            <input
              type="checkbox"
              checked={inheritTokens}
              onChange={(e) => setInheritTokens(e.target.checked)}
            />
            <span>{t('skill_inherit')}</span>
          </label>
        </div>

        <div className="card-grid-3">
          {installedSkills.map((sk) => {
            const active = currentProject?.activeSkillSlug === sk.slug
            return (
              <button
                key={sk.slug}
                type="button"
                className={`select-tile ${active ? 'active' : ''}`}
                onClick={async () => {
                  await switchActiveSkill(sk.slug, inheritTokens)
                  showToast(
                    t('toast_skill_switched', {
                      name: sk.name,
                      inherit: inheritTokens ? t('toast_skill_inherit_suffix') : '',
                    }),
                  )
                }}
              >
                <div className="tile-head">
                  <span>{sk.name}</span>
                  <span className={`tag ${active ? 'live' : ''}`}>
                    {active ? t('skill_active_tag') : t('skill_bundled_tag')}
                  </span>
                </div>
                <div className="tile-desc">{sk.summary[lang]}</div>
                <div className="chip-row">
                  {sk.tags.map((tg) => (
                    <span key={tg} className="tag">
                      {tg}
                    </span>
                  ))}
                </div>
              </button>
            )
          })}
        </div>

        <div className="opt-divider" />

        <div className="opt-row">
          <span className="opt-section-label">{t('skill_market')}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <span className="tag accent">skillhub.cn</span>
            <button
              type="button"
              className="outline-btn"
              style={{ height: 24, fontSize: 11 }}
              onClick={async () => {
                const res = await window.flyApi.skill.importLocal({ sourcePath: '~/Downloads/skill' })
                showToast(lang === 'en' ? (res.messageEn ?? res.message) : res.message)
              }}
            >
              {t('skill_import')}
            </button>
          </div>
        </div>

        <input
          className="prop-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('skill_search_ph')}
        />

        <div className="card-grid-2">
          {marketSkills.map((mk) => (
            <div key={mk.slug} className="select-tile" style={{ cursor: 'default' }}>
              <div className="tile-head">
                <span>{mk.name}</span>
                <button
                  type="button"
                  className="outline-btn"
                  style={{ height: 22, fontSize: 11, padding: '0 8px' }}
                  onClick={async () => {
                    const res = await window.flyApi.skill.install({ slug: mk.slug })
                    showToast(lang === 'en' ? (res.messageEn ?? res.message) : res.message)
                  }}
                >
                  {t('skill_install_mock')}
                </button>
              </div>
              <div className="tile-desc">{mk.summary[lang]}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="modal-foot">
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          {t('skill_footer_note')}
        </span>
        <button type="button" className="primary-btn" onClick={() => setOpen(false)}>
          {t('btn_done')}
        </button>
      </div>
    </StudioDialog>
  )
}
