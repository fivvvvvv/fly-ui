import React, { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, FolderPlus, RotateCcw, X } from 'lucide-react'
import { StudioDialog } from '../../components/ui/StudioPrimitives'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

export const NewProjectModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const nameId = useId()
  const dirId = useId()
  const lang = i18n.language === 'en' ? 'en' : 'zh'

  const open = useWorkbenchStore((s) => s.newProjectModalOpen)
  const setOpen = useWorkbenchStore((s) => s.setNewProjectModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const installedSkills = useSettingsStore((s) => s.installedSkills)
  const createProject = useProjectStore((s) => s.createProject)

  const [name, setName] = useState('')
  const [rootPath, setRootPath] = useState('')
  const [skillSlug, setSkillSlug] = useState('superdesign')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setRootPath('')
    setSkillSlug('superdesign')
    setErrorMsg(null)
    setSubmitting(false)
  }, [open])

  const handlePickDirectory = async () => {
    setErrorMsg(null)
    try {
      const res = await window.flyApi.project.pickDirectory({
        title: t('proj_dir_label'),
      })
      if (!res.canceled && res.path) {
        setRootPath(res.path)
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : t('err_unknown')
      setErrorMsg(t('proj_err_pick_failed', { reason }))
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) {
      setErrorMsg(t('proj_err_name_required'))
      return
    }
    setSubmitting(true)
    setErrorMsg(null)
    try {
      const created = await createProject({
        name: trimmedName,
        rootPath: rootPath.trim() || undefined,
        activeSkillSlug: skillSlug,
      })
      showToast(t('toast_project_created', { name: created.name }))
      setOpen(false)
    } catch (err) {
      const reason = err instanceof Error ? err.message : t('err_unknown')
      setErrorMsg(t('proj_err_create_failed', { reason }))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <StudioDialog
      open={open}
      onOpenChange={setOpen}
      title={t('proj_new_title')}
      maxWidthClass="default"
    >
      <div className="modal-head">
        <div className="modal-title">
          <FolderPlus size={14} style={{ color: 'var(--accent)' }} />
          <span>{t('proj_new_title')}</span>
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

      <form onSubmit={handleSubmit}>
        <div className="modal-body">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor={nameId} className="brief-label">
              <span>{t('proj_name_label')}</span>
            </label>
            <input
              id={nameId}
              className="prop-input"
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (errorMsg) setErrorMsg(null)
              }}
              placeholder={t('proj_name_ph')}
              data-testid="new-project-name-input"
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor={dirId} className="brief-label">
              <span>{t('proj_dir_label')}</span>
              {rootPath.trim() && (
                <button
                  type="button"
                  className="ghost-btn"
                  style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                  onClick={() => setRootPath('')}
                >
                  <RotateCcw size={11} />
                  <span>{t('proj_dir_reset')}</span>
                </button>
              )}
            </label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                id={dirId}
                className="prop-input mono"
                style={{ flex: 1 }}
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder={t('proj_dir_default_ph')}
                data-testid="new-project-dir-input"
              />
              <button
                type="button"
                className="outline-btn"
                onClick={() => void handlePickDirectory()}
                data-testid="pick-project-dir-btn"
              >
                <FolderOpen size={13} />
                <span>{t('proj_dir_pick')}</span>
              </button>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              {t('proj_dir_hint')}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="brief-label">
              <span>{t('proj_skill_label')}</span>
            </div>
            <div className="card-grid-3">
              {installedSkills.map((sk) => (
                <button
                  key={sk.slug}
                  type="button"
                  className={`select-tile ${skillSlug === sk.slug ? 'active' : ''}`}
                  onClick={() => setSkillSlug(sk.slug)}
                  data-testid={`new-project-skill-${sk.slug}`}
                >
                  <div className="tile-head">
                    <span>{sk.name}</span>
                  </div>
                  <div className="tile-desc">{sk.summary[lang]}</div>
                </button>
              ))}
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              data-testid="new-project-error"
              style={{
                fontSize: 11.5,
                color: 'var(--status-danger)',
                background: 'var(--status-danger-soft)',
                padding: '7px 10px',
                borderRadius: 'var(--r-sm)',
              }}
            >
              {errorMsg}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button
              type="button"
              className="outline-btn"
              onClick={() => setOpen(false)}
              disabled={submitting}
            >
              {t('btn_cancel')}
            </button>
            <button
              type="submit"
              className="primary-btn"
              disabled={submitting}
              data-testid="create-project-submit-btn"
            >
              <FolderPlus size={13} />
              <span>{t('proj_create_submit')}</span>
            </button>
          </div>
        </div>
      </form>
    </StudioDialog>
  )
}
