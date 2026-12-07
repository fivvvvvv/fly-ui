import React, { useCallback, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CheckCircle2,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react'
import type { RepoFrameworkId, RepoInspectionResult } from '@shared/types/domain'
import {
  SegmentedControl,
  StudioDialog,
  StudioSwitch,
} from '../../components/ui/StudioPrimitives'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

const FRAMEWORK_LABELS: Record<Exclude<RepoFrameworkId, 'unknown'>, string> = {
  nextjs: 'Next.js',
  'vite-react': 'Vite + React',
  react: 'React',
  vue: 'Vue',
  svelte: 'Svelte',
  astro: 'Astro',
  nuxt: 'Nuxt',
  angular: 'Angular',
  vite: 'Vite',
}

export const NewProjectModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const nameId = useId()
  const dirId = useId()
  const repoDirId = useId()
  const repoNameId = useId()
  const lang = i18n.language === 'en' ? 'en' : 'zh'

  const open = useWorkbenchStore((s) => s.newProjectModalOpen)
  const setOpen = useWorkbenchStore((s) => s.setNewProjectModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const installedSkills = useSettingsStore((s) => s.installedSkills)
  const createProject = useProjectStore((s) => s.createProject)
  const mountRepo = useProjectStore((s) => s.mountRepo)

  const [mode, setMode] = useState<'standalone' | 'repo'>('standalone')
  const [name, setName] = useState('')
  const [rootPath, setRootPath] = useState('')
  const [repoPath, setRepoPath] = useState('')
  const [repoName, setRepoName] = useState('')
  const [addToGitignore, setAddToGitignore] = useState(true)
  const [inspecting, setInspecting] = useState(false)
  const [inspection, setInspection] = useState<RepoInspectionResult | null>(null)
  const [skillSlug, setSkillSlug] = useState('superdesign')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    setMode('standalone')
    setName('')
    setRootPath('')
    setRepoPath('')
    setRepoName('')
    setAddToGitignore(true)
    setInspecting(false)
    setInspection(null)
    setSkillSlug('superdesign')
    setErrorMsg(null)
    setSubmitting(false)
  }, [open])

  const runInspectRepo = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim()
      if (!trimmed) {
        setInspection(null)
        return
      }
      setInspecting(true)
      setErrorMsg(null)
      try {
        const res = await window.flyApi.project.inspectRepo({ repoPath: trimmed })
        setInspection(res)
      } catch (err) {
        setInspection(null)
        const reason = err instanceof Error ? err.message : t('err_unknown')
        setErrorMsg(t('repo_err_inspect_failed', { reason }))
      } finally {
        setInspecting(false)
      }
    },
    [t],
  )

  useEffect(() => {
    if (!open || mode !== 'repo') return
    const trimmed = repoPath.trim()
    if (!trimmed) {
      setInspection(null)
      return
    }
    const timer = setTimeout(() => {
      void runInspectRepo(trimmed)
    }, 180)
    return () => clearTimeout(timer)
  }, [mode, open, repoPath, runInspectRepo])

  const handlePickDirectory = async () => {
    setErrorMsg(null)
    try {
      const res = await window.flyApi.project.pickDirectory({
        title: mode === 'repo' ? t('repo_dir_label') : t('proj_dir_label'),
      })
      if (!res.canceled && res.path) {
        if (mode === 'repo') {
          setRepoPath(res.path)
          await runInspectRepo(res.path)
        } else {
          setRootPath(res.path)
        }
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : t('err_unknown')
      setErrorMsg(t('proj_err_pick_failed', { reason }))
    }
  }

  const handleEnsureGitignoreNow = async () => {
    if (!inspection) return
    setErrorMsg(null)
    try {
      await window.flyApi.project.ensureGitignore({ repoPath: inspection.repoPath })
      showToast(t('repo_gitignore_added'))
      await runInspectRepo(inspection.repoPath)
    } catch (err) {
      const reason = err instanceof Error ? err.message : t('err_unknown')
      setErrorMsg(t('repo_err_mount_failed', { reason }))
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (mode === 'repo') {
      const trimmedRepo = repoPath.trim()
      if (!trimmedRepo) {
        setErrorMsg(t('repo_err_dir_required'))
        return
      }
      setSubmitting(true)
      setErrorMsg(null)
      try {
        const mounted = await mountRepo({
          repoPath: trimmedRepo,
          name: repoName.trim() || undefined,
          activeSkillSlug: skillSlug,
          addToGitignore: inspection?.hasFlyUiIgnore ? false : addToGitignore,
        })
        showToast(t('toast_repo_mounted', { name: mounted.name }))
        setOpen(false)
      } catch (err) {
        const reason = err instanceof Error ? err.message : t('err_unknown')
        setErrorMsg(t('repo_err_mount_failed', { reason }))
      } finally {
        setSubmitting(false)
      }
      return
    }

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
      title={mode === 'repo' ? t('proj_mode_repo') : t('proj_new_title')}
      maxWidthClass="default"
    >
      <div className="modal-head">
        <div className="modal-title">
          {mode === 'repo' ? (
            <FolderGit2 size={14} style={{ color: 'var(--accent)' }} />
          ) : (
            <FolderPlus size={14} style={{ color: 'var(--accent)' }} />
          )}
          <span>{mode === 'repo' ? t('proj_mode_repo') : t('proj_new_title')}</span>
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="brief-label">{t('proj_mode_label')}</span>
            <SegmentedControl<'standalone' | 'repo'>
              ariaLabel={t('proj_mode_label')}
              value={mode}
              onChange={(nextMode) => {
                setMode(nextMode)
                setErrorMsg(null)
              }}
              options={[
                {
                  value: 'standalone',
                  label: t('proj_mode_standalone'),
                  icon: <FolderPlus size={12} />,
                },
                {
                  value: 'repo',
                  label: t('proj_mode_repo'),
                  icon: <FolderGit2 size={12} />,
                },
              ]}
            />
          </div>

          {mode === 'standalone' ? (
            <>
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
            </>
          ) : (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor={repoDirId} className="brief-label">
                  <span>{t('repo_dir_label')}</span>
                </label>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    id={repoDirId}
                    className="prop-input mono"
                    style={{ flex: 1 }}
                    autoFocus
                    value={repoPath}
                    onChange={(e) => {
                      setRepoPath(e.target.value)
                      if (errorMsg) setErrorMsg(null)
                    }}
                    placeholder={t('repo_dir_ph')}
                    data-testid="mount-repo-dir-input"
                  />
                  <button
                    type="button"
                    className="outline-btn"
                    onClick={() => void handlePickDirectory()}
                    data-testid="mount-repo-pick-btn"
                  >
                    <FolderOpen size={13} />
                    <span>{t('proj_dir_pick')}</span>
                  </button>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                  {t('repo_dir_hint')}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor={repoNameId} className="brief-label">
                  <span>{t('repo_name_label')}</span>
                </label>
                <input
                  id={repoNameId}
                  className="prop-input"
                  value={repoName}
                  onChange={(e) => setRepoName(e.target.value)}
                  placeholder={inspection?.repoName ?? t('repo_name_ph')}
                  data-testid="mount-repo-name-input"
                />
              </div>

              {inspecting && (
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {t('repo_inspecting')}
                </div>
              )}

              {inspection && (
                <div className="repo-probe-card" data-testid="repo-inspection-summary">
                  <div className="repo-probe-row">
                    <span className="brief-label">{t('repo_inspect_title')}</span>
                    <span className="tag">{inspection.repoName}</span>
                  </div>

                  <div className="repo-probe-badges">
                    <span className="tag" data-testid="repo-probe-framework">
                      {t('repo_inspect_framework')}:{' '}
                      {inspection.framework === 'unknown'
                        ? t('repo_framework_unknown')
                        : FRAMEWORK_LABELS[inspection.framework]}
                    </span>
                    <span className="tag" data-testid="repo-probe-pm">
                      {t('repo_inspect_pm')}: {inspection.packageManager}
                    </span>
                    <span className="tag" data-testid="repo-probe-script">
                      {t('repo_inspect_script')}:{' '}
                      {inspection.recommendedScript
                        ? `${inspection.packageManager} run ${inspection.recommendedScript}`
                        : t('repo_inspect_none')}
                    </span>
                  </div>

                  <div className="repo-probe-row">
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {t('repo_inspect_tokens')}
                    </span>
                    <div className="repo-token-preview" data-testid="repo-probe-tokens">
                      <span
                        className="repo-token-swatch"
                        style={{ background: inspection.previewTokens.accent }}
                      />
                      <span className="mono">{inspection.previewTokens.accent}</span>
                      <span className="mono" style={{ color: 'var(--text-muted)' }}>
                        {inspection.previewTokens.radius}px
                      </span>
                    </div>
                  </div>

                  <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {inspection.tokenSources.length > 0
                      ? t('repo_inspect_sources', {
                          sources: inspection.tokenSources.join(', '),
                        })
                      : t('repo_inspect_default_tokens')}
                  </div>

                  <div
                    className="repo-probe-row"
                    style={{ paddingTop: 4, borderTop: '1px solid var(--border-subtle)' }}
                    data-testid="repo-gitignore-status"
                  >
                    {inspection.hasFlyUiIgnore ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          color: 'var(--status-live)',
                          fontSize: 11.5,
                        }}
                      >
                        <CheckCircle2 size={13} />
                        <span>{t('repo_gitignore_ok')}</span>
                      </span>
                    ) : (
                      <>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              color: 'var(--status-warn)',
                              fontSize: 11.5,
                            }}
                          >
                            <ShieldCheck size={13} />
                            <span>{t('repo_gitignore_missing')}</span>
                          </span>
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 11,
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <StudioSwitch
                              checked={addToGitignore}
                              onCheckedChange={setAddToGitignore}
                              ariaLabel={t('repo_gitignore_switch')}
                            />
                            <span>{t('repo_gitignore_switch')}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="outline-btn"
                          style={{ height: 26, fontSize: 11 }}
                          onClick={() => void handleEnsureGitignoreNow()}
                          data-testid="ensure-gitignore-btn"
                        >
                          {t('repo_gitignore_add_now')}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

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
              data-testid={
                mode === 'repo' ? 'mount-repo-submit-btn' : 'create-project-submit-btn'
              }
            >
              {mode === 'repo' ? <FolderGit2 size={13} /> : <FolderPlus size={13} />}
              <span>{mode === 'repo' ? t('repo_mount_submit') : t('proj_create_submit')}</span>
            </button>
          </div>
        </div>
      </form>
    </StudioDialog>
  )
}
