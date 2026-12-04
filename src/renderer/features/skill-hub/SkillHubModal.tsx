import React, { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderUp, RefreshCw, Search, Sparkles, Trash2, X } from 'lucide-react'
import { SKILL_REGISTRIES, type SkillRegistryId } from '@shared/constants/workbench'
import type { DesignSkillSummary } from '@shared/types/domain'
import { StudioDialog } from '../../components/ui/StudioPrimitives'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

interface BilingualError {
  message: string
  messageEn: string
}

export const SkillHubModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const open = useWorkbenchStore((s) => s.skillModalOpen)
  const setOpen = useWorkbenchStore((s) => s.setSkillModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const currentProject = useProjectStore((s) => s.currentProject)
  const switchActiveSkill = useProjectStore((s) => s.switchActiveSkill)
  const installedSkills = useSettingsStore((s) => s.installedSkills)
  const refreshInstalledSkills = useSettingsStore((s) => s.refreshInstalledSkills)
  const platform = useSettingsStore((s) => s.runtime.platform)

  const [inheritTokens, setInheritTokens] = useState(true)
  const [registry, setRegistry] = useState<SkillRegistryId>('skillhub.cn')
  const [customBaseUrl, setCustomBaseUrl] = useState('')
  const [query, setQuery] = useState('')
  const [marketSkills, setMarketSkills] = useState<DesignSkillSummary[]>([])
  const [searching, setSearching] = useState(false)
  const [busySlug, setBusySlug] = useState<string | null>(null)
  const [errorBanner, setErrorBanner] = useState<BilingualError | null>(null)

  const lang = i18n.language === 'en' ? 'en' : 'zh'
  const normalizedBaseUrl = customBaseUrl.trim().length > 0 ? customBaseUrl.trim() : undefined

  const runSearch = useCallback(
    async (targetRegistry: SkillRegistryId, targetQuery: string, baseUrlOverride?: string) => {
      setSearching(true)
      setErrorBanner(null)
      try {
        const res = await window.flyApi.skill.searchHub({
          query: targetQuery,
          registry: targetRegistry,
          baseUrl: baseUrlOverride,
        })
        setMarketSkills(res.items)
        if (!res.ok && res.error) {
          setErrorBanner({ message: res.error.message, messageEn: res.error.messageEn })
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        setErrorBanner({
          message: `检索 Skill Registry 失败：${detail}`,
          messageEn: `Failed to query Skill Registry: ${detail}`,
        })
        setMarketSkills([])
      } finally {
        setSearching(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (!open) return
    refreshInstalledSkills().catch(() => {})
  }, [open, refreshInstalledSkills])

  const handleInstallOrUpdate = async (
    item: Pick<DesignSkillSummary, 'slug' | 'downloadUrl'>,
    isUpdate: boolean,
  ) => {
    setBusySlug(item.slug)
    setErrorBanner(null)
    try {
      const res = isUpdate
        ? await window.flyApi.skill.update({
            slug: item.slug,
            registry,
            baseUrl: normalizedBaseUrl,
          })
        : await window.flyApi.skill.install({
            slug: item.slug,
            registry,
            baseUrl: normalizedBaseUrl,
            downloadUrl: item.downloadUrl,
          })

      if (!res.ok) {
        setErrorBanner({ message: res.message, messageEn: res.messageEn })
        showToast(lang === 'en' ? res.messageEn : res.message)
        return
      }
      await refreshInstalledSkills()
      await runSearch(registry, query, normalizedBaseUrl)
      showToast(lang === 'en' ? res.messageEn : res.message)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const errMsg = {
        message: `操作失败：${detail}`,
        messageEn: `Operation failed: ${detail}`,
      }
      setErrorBanner(errMsg)
      showToast(lang === 'en' ? errMsg.messageEn : errMsg.message)
    } finally {
      setBusySlug(null)
    }
  }

  const handleLocalImport = async (mode: 'auto' | 'file' | 'directory') => {
    setErrorBanner(null)
    try {
      const picked = await window.flyApi.skill.pickImportSource({ mode })
      if (picked.canceled || !picked.path) return

      setBusySlug('__local_import__')
      const res = await window.flyApi.skill.importLocal({ sourcePath: picked.path })
      if (!res.ok) {
        setErrorBanner({ message: res.message, messageEn: res.messageEn })
        showToast(lang === 'en' ? res.messageEn : res.message)
        return
      }
      await refreshInstalledSkills()
      showToast(lang === 'en' ? res.messageEn : res.message)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      setErrorBanner({
        message: `导入失败：${detail}`,
        messageEn: `Import failed: ${detail}`,
      })
    } finally {
      setBusySlug(null)
    }
  }

  const handleUninstall = async (slug: string) => {
    setBusySlug(slug)
    setErrorBanner(null)
    try {
      const res = await window.flyApi.skill.uninstall({ slug })
      if (!res.ok) {
        setErrorBanner({ message: res.message, messageEn: res.messageEn })
        showToast(lang === 'en' ? res.messageEn : res.message)
        return
      }
      if (currentProject?.activeSkillSlug === slug) {
        await switchActiveSkill('superdesign', true)
      }
      await refreshInstalledSkills()
      showToast(lang === 'en' ? res.messageEn : res.message)
    } finally {
      setBusySlug(null)
    }
  }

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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="opt-section-label">{t('skill_bundled')}</span>
            {currentProject?.pendingTokenReset ? (
              <span className="tag warn">{t('skill_pending_reset_badge')}</span>
            ) : null}
          </div>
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
            const canUpdate = !sk.bundled && sk.source !== 'local'
            return (
              <div
                key={sk.slug}
                className={`select-tile ${active ? 'active' : ''}`}
                style={{ justifyContent: 'space-between' }}
              >
                <button
                  type="button"
                  onClick={async () => {
                    await switchActiveSkill(sk.slug, inheritTokens)
                    showToast(
                      inheritTokens
                        ? t('toast_skill_switched', {
                            name: sk.name,
                            inherit: t('toast_skill_inherit_suffix'),
                          })
                        : t('toast_skill_switched_pending', { name: sk.name }),
                    )
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    textAlign: 'left',
                    color: 'inherit',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    width: '100%',
                  }}
                >
                  <div className="tile-head">
                    <span>{sk.name}</span>
                    <span className={`tag ${active ? 'live' : ''}`}>
                      {active
                        ? t('skill_active_tag')
                        : sk.bundled
                          ? t('skill_bundled_tag')
                          : t('skill_installed_tag')}
                    </span>
                  </div>
                  <div className="tile-desc">{sk.summary[lang]}</div>
                </button>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    marginTop: 4,
                  }}
                >
                  <div className="chip-row" style={{ flexWrap: 'wrap' }}>
                    {sk.version ? <span className="tag">v{sk.version}</span> : null}
                    {sk.tags.map((tg) => (
                      <span key={tg} className="tag">
                        {tg}
                      </span>
                    ))}
                  </div>
                  {!sk.bundled ? (
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      {canUpdate ? (
                        <button
                          type="button"
                          className="outline-btn"
                          disabled={busySlug === sk.slug}
                          aria-label={`${t('skill_update')} ${sk.name}`}
                          style={{ height: 22, fontSize: 11, padding: '0 6px' }}
                          onClick={() => handleInstallOrUpdate(sk, true)}
                        >
                          <RefreshCw size={11} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="outline-btn"
                        disabled={busySlug === sk.slug}
                        aria-label={`${t('skill_uninstall')} ${sk.name}`}
                        style={{ height: 22, fontSize: 11, padding: '0 6px' }}
                        onClick={() => handleUninstall(sk.slug)}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>

        <div className="opt-divider" />

        <div className="opt-row">
          <span className="opt-section-label">{t('skill_market')}</span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className="seg-group" role="tablist" aria-label={t('skill_market')}>
              {SKILL_REGISTRIES.map((reg) => (
                <button
                  key={reg}
                  type="button"
                  className={`seg-btn ${registry === reg ? 'active' : ''}`}
                  onClick={() => {
                    setRegistry(reg)
                    setErrorBanner(null)
                  }}
                >
                  {reg === 'clawhub' ? 'ClawHub' : reg === 'github' ? 'GitHub' : 'skillhub.cn'}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="outline-btn"
              disabled={busySlug === '__local_import__'}
              style={{ height: 26, fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}
              onClick={() => handleLocalImport(platform === 'darwin' ? 'auto' : 'file')}
            >
              <FolderUp size={12} />
              <span>{t('skill_import')}</span>
            </button>
            {platform !== 'darwin' ? (
              <button
                type="button"
                className="outline-btn"
                disabled={busySlug === '__local_import__'}
                style={{ height: 26, fontSize: 11 }}
                onClick={() => handleLocalImport('directory')}
              >
                {t('skill_import_dir')}
              </button>
            ) : null}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="prop-input"
            style={{ flex: 1 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                void runSearch(registry, query, normalizedBaseUrl)
              }
            }}
            placeholder={registry === 'github' ? t('skill_github_ph') : t('skill_search_ph')}
          />
          <button
            type="button"
            className="primary-btn"
            disabled={searching}
            style={{
              height: 30,
              padding: '0 12px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
            onClick={() => void runSearch(registry, query, normalizedBaseUrl)}
          >
            <Search size={12} />
            <span>{t('skill_search_btn')}</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            {t('skill_mirror_label')}
          </span>
          <input
            className="prop-input"
            style={{ flex: 1, height: 26, fontSize: 11 }}
            value={customBaseUrl}
            onChange={(e) => setCustomBaseUrl(e.target.value)}
            placeholder={t('skill_mirror_ph')}
          />
        </div>

        {errorBanner ? (
          <div
            role="alert"
            style={{
              padding: '8px 10px',
              borderRadius: 'var(--r-sm)',
              background: 'var(--status-warn-soft)',
              color: 'var(--status-warn)',
              fontSize: 12,
              border: '1px solid var(--border-subtle)',
            }}
          >
            {lang === 'en' ? errorBanner.messageEn : errorBanner.message}
          </div>
        ) : null}

        {searching ? (
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t('skill_searching')}</div>
        ) : marketSkills.length > 0 ? (
          <div className="card-grid-2">
            {marketSkills.map((mk) => {
              const isAlreadyInstalled = installedSkills.some((sk) => sk.slug === mk.slug)
              const busy = busySlug === mk.slug
              return (
                <div key={mk.slug} className="select-tile" style={{ cursor: 'default' }}>
                  <div className="tile-head">
                    <span>{mk.name}</span>
                    <button
                      type="button"
                      className="outline-btn"
                      disabled={busy}
                      style={{ height: 22, fontSize: 11, padding: '0 8px' }}
                      onClick={() => handleInstallOrUpdate(mk, isAlreadyInstalled)}
                    >
                      {isAlreadyInstalled ? t('skill_update') : t('skill_install')}
                    </button>
                  </div>
                  <div className="tile-desc">{mk.summary[lang]}</div>
                  <div className="chip-row">
                    {mk.version ? <span className="tag">v{mk.version}</span> : null}
                    {mk.tags.map((tg) => (
                      <span key={tg} className="tag">
                        {tg}
                      </span>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {t('skill_empty_results')}
          </div>
        )}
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
