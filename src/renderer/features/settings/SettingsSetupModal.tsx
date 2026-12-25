import React, { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Lock,
  Pencil,
  Plus,
  ScanEye,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
  Zap,
} from 'lucide-react'
import {
  APP_THEME_METADATA,
  APP_THEMES,
  isHttpOrHttpsUrl,
  PROVIDER_PRESETS,
  type ModelProviderId,
  type ModelRoleSlot,
} from '@shared/constants/workbench'
import type { ModelRouteConfig } from '@shared/types/domain'
import { SegmentedControl, StudioDialog, StudioSwitch } from '../../components/ui/StudioPrimitives'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

export const SettingsSetupModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const keyInputId = useId()
  const baseUrlId = useId()
  const modelIdInputId = useId()
  const routeLabelInputId = useId()
  const pythonMirrorInputId = useId()

  const open = useWorkbenchStore((s) => s.setupModalOpen)
  const setOpen = useWorkbenchStore((s) => s.setSetupModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const preferences = useSettingsStore((s) => s.preferences)
  const modelRoutes = useSettingsStore((s) => s.modelRoutes)
  const runtime = useSettingsStore((s) => s.runtime)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const setLocale = useSettingsStore((s) => s.setLocale)
  const toggleCompanionVisible = useSettingsStore((s) => s.toggleCompanionVisible)
  const setCompanionSpecies = useSettingsStore((s) => s.setCompanionSpecies)
  const setCdpAuditEnabled = useSettingsStore((s) => s.setCdpAuditEnabled)
  const setCdpAuditMaxRounds = useSettingsStore((s) => s.setCdpAuditMaxRounds)
  const setTrustMode = useSettingsStore((s) => s.setTrustMode)
  const setPythonMirrorUrl = useSettingsStore((s) => s.setPythonMirrorUrl)
  const saveModelConnection = useSettingsStore((s) => s.saveModelConnection)
  const toggleModelRouteEnabled = useSettingsStore((s) => s.toggleModelRouteEnabled)
  const moveModelRoutePriority = useSettingsStore((s) => s.moveModelRoutePriority)
  const deleteModelRoute = useSettingsStore((s) => s.deleteModelRoute)
  const testModelConnection = useSettingsStore((s) => s.testModelConnection)

  const [activeSlot, setActiveSlot] = useState<ModelRoleSlot>('architect')
  const [selectedProvider, setSelectedProvider] = useState<ModelProviderId>('anthropic')
  const [editingRouteId, setEditingRouteId] = useState<string | 'new' | null>(null)
  const [routeLabel, setRouteLabel] = useState('')
  const [baseUrl, setBaseUrl] = useState('https://api.anthropic.com')
  const [modelName, setModelName] = useState('claude-sonnet-4-5')
  const [apiKey, setApiKey] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pythonMirrorDraft, setPythonMirrorDraft] = useState('')
  const [pythonMirrorError, setPythonMirrorError] = useState<string | null>(null)

  const slotRoutes = modelRoutes
    .filter((r) => r.roleSlot === activeSlot)
    .sort((a, b) => a.priority - b.priority)

  const activeEditingRoute: ModelRouteConfig | undefined =
    editingRouteId === 'new'
      ? undefined
      : editingRouteId
        ? modelRoutes.find((r) => r.id === editingRouteId)
        : slotRoutes.find((r) => r.provider === selectedProvider)

  const activeEditingLabel = activeEditingRoute?.label
  const activeEditingBaseUrl = activeEditingRoute?.baseUrl
  const activeEditingModelName = activeEditingRoute?.modelName
  const slotRouteCount = slotRoutes.length

  useEffect(() => {
    if (!open) return
    setPythonMirrorDraft(preferences.pythonMirrorUrl ?? '')
    setPythonMirrorError(null)
  }, [open, preferences.pythonMirrorUrl])

  useEffect(() => {
    if (!open) return
    const preset = PROVIDER_PRESETS.find((p) => p.id === selectedProvider)!
    if (editingRouteId === 'new') {
      setRouteLabel(`${preset.name} #${slotRouteCount + 1}`)
      setBaseUrl(preset.defaultBaseUrl)
      setModelName(preset.defaultModel)
      setApiKey('')
      setTestStatus(null)
      return
    }
    setRouteLabel(activeEditingLabel ?? preset.name)
    setBaseUrl(activeEditingBaseUrl ?? preset.defaultBaseUrl)
    setModelName(activeEditingModelName ?? preset.defaultModel)
    setApiKey('')
    setTestStatus(null)
  }, [
    open,
    selectedProvider,
    editingRouteId,
    activeEditingLabel,
    activeEditingBaseUrl,
    activeEditingModelName,
    slotRouteCount,
  ])

  const lang = i18n.language === 'en' ? 'en' : 'zh'
  const selectedPreset = PROVIDER_PRESETS.find((p) => p.id === selectedProvider)!
  const hasEnabledInSlot = slotRoutes.some((r) => r.enabled)

  const handleSelectProvider = (provider: ModelProviderId) => {
    if (editingRouteId && editingRouteId !== 'new') {
      setEditingRouteId(null)
    }
    setSelectedProvider(provider)
  }

  const handleStartAddBackup = () => {
    setEditingRouteId('new')
    setShowAdvanced(true)
    setApiKey('')
    setTestStatus(null)
  }

  const handleEditRoute = (route: ModelRouteConfig) => {
    setActiveSlot(route.roleSlot)
    setSelectedProvider(route.provider)
    setEditingRouteId(route.id)
    setShowAdvanced(true)
    setApiKey('')
    setTestStatus(null)
  }

  const handleTest = async () => {
    setTesting(true)
    try {
      const res = await testModelConnection({
        provider: selectedProvider,
        baseUrl,
        modelName,
        secretRef: activeEditingRoute?.secretRef,
        candidateApiKey: apiKey || undefined,
      })
      setTestStatus({
        ok: res.ok,
        msg: lang === 'en' ? (res.messageEn ?? res.message) : res.message,
      })
    } finally {
      setTesting(false)
    }
  }

  const persistRoute = async (closeAfterSave: boolean) => {
    const trimmedKey = apiKey.trim()
    const hasExistingSecret = Boolean(activeEditingRoute?.hasSecret)
    if (selectedPreset.requiresKey && !trimmedKey && !hasExistingSecret) {
      setTestStatus({
        ok: false,
        msg: t('setup_key_required_err'),
      })
      return
    }

    setSaving(true)
    try {
      await saveModelConnection({
        id: activeEditingRoute?.id,
        secretRef: activeEditingRoute?.secretRef,
        provider: selectedProvider,
        roleSlot: activeSlot,
        label: routeLabel.trim() || selectedPreset.name,
        baseUrl,
        modelName,
        priority: activeEditingRoute?.priority,
        enabled: activeEditingRoute?.enabled ?? true,
        apiKey: trimmedKey || undefined,
      })
      setApiKey('')
      setEditingRouteId(null)
      if (closeAfterSave) {
        showToast(t('toast_saved_encrypted'))
        setOpen(false)
      } else {
        showToast(t('toast_route_saved_slot'))
      }
    } catch (err) {
      setTestStatus({
        ok: false,
        msg: err instanceof Error ? err.message : t('setup_err_save_failed'),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <StudioDialog
      open={open}
      onOpenChange={setOpen}
      title={t('setup_title')}
      maxWidthClass="default"
    >
      <div className="modal-head">
        <div className="modal-title">
          <Zap size={14} style={{ color: 'var(--accent)' }} />
          <span>{t('setup_title')}</span>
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
        {/* Model Slot Switcher */}
        <div className="opt-row">
          <span className="brief-label">{t('setup_slot_label')}</span>
          <div data-testid="model-slot-control">
            <SegmentedControl
              value={activeSlot}
              onChange={(slot) => {
                setActiveSlot(slot)
                setEditingRouteId(null)
              }}
              options={[
                { value: 'architect', label: t('setup_slot_architect') },
                { value: 'vision', label: t('setup_slot_vision') },
                { value: 'fast', label: t('setup_slot_fast') },
              ]}
            />
          </div>
        </div>

        {activeSlot !== 'architect' && !hasEnabledInSlot && (
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            {t('setup_slot_fallback_hint')}
          </div>
        )}

        {/* Editing Banner when adding/editing a specific backup route */}
        {editingRouteId && (
          <div className="opt-row">
            <span className="tag accent">
              {editingRouteId === 'new'
                ? t('setup_editing_new')
                : t('setup_editing_route', { label: routeLabel || selectedPreset.name })}
            </span>
            <button
              type="button"
              className="ghost-btn"
              style={{ height: 22, fontSize: 11 }}
              onClick={() => setEditingRouteId(null)}
            >
              {t('setup_cancel_edit')}
            </button>
          </div>
        )}

        {/* Step 1: Choose Provider */}
        <div>
          <div className="brief-label" style={{ marginBottom: 6 }}>
            <span>{t('setup_step1')}</span>
          </div>
          <div className="card-grid-2">
            {PROVIDER_PRESETS.map((preset) => {
              const saved = slotRoutes.find((r) => r.provider === preset.id)
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`select-tile ${selectedProvider === preset.id ? 'active' : ''}`}
                  onClick={() => handleSelectProvider(preset.id)}
                  data-testid={`provider-tile-${preset.id}`}
                >
                  <div className="tile-head">
                    <span>{preset.displayName[lang]}</span>
                    <span
                      className={`tag ${saved?.hasSecret ? 'live' : preset.recommended ? 'accent' : ''}`}
                    >
                      {saved?.hasSecret ? saved.maskedSecret : preset.badge[lang]}
                    </span>
                  </div>
                  <div className="tile-desc">{preset.desc[lang]}</div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Step 2: API Key encrypted via async safeStorage */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label htmlFor={keyInputId} className="brief-label">
            <span>{t('setup_step2')}</span>
            {activeEditingRoute?.hasSecret && (
              <span className="tag live">
                <ShieldCheck size={10} style={{ marginRight: 3 }} />
                {activeEditingRoute.maskedSecret}
              </span>
            )}
          </label>

          <input
            id={keyInputId}
            className="prop-input mono"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              activeEditingRoute?.hasSecret
                ? t('setup_key_stored_ph', { masked: activeEditingRoute.maskedSecret ?? '' })
                : selectedPreset.placeholderKey
            }
            data-testid="api-key-input"
          />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <button
              type="button"
              className="ghost-btn"
              style={{ height: 22, padding: '0 4px', fontSize: 11, color: 'var(--text-secondary)' }}
              onClick={() => setShowAdvanced(!showAdvanced)}
            >
              <ChevronDown
                size={12}
                style={{
                  transform: showAdvanced ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 150ms ease',
                }}
              />
              <span>{t('setup_advanced')}</span>
            </button>

            {editingRouteId && (
              <button
                type="button"
                className="outline-btn"
                style={{ height: 24, fontSize: 11 }}
                disabled={saving}
                onClick={() => persistRoute(false).catch(() => {})}
                data-testid="save-route-inline-btn"
              >
                {t('setup_route_save_inline')}
              </button>
            )}
          </div>

          {showAdvanced && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label
                  htmlFor={routeLabelInputId}
                  style={{ fontSize: 11, color: 'var(--text-secondary)' }}
                >
                  {t('setup_route_label')}
                </label>
                <input
                  id={routeLabelInputId}
                  className="prop-input"
                  value={routeLabel}
                  onChange={(e) => setRouteLabel(e.target.value)}
                />
              </div>
              <div className="card-grid-2">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label
                    htmlFor={baseUrlId}
                    style={{ fontSize: 11, color: 'var(--text-secondary)' }}
                  >
                    {t('setup_baseurl')}
                  </label>
                  <input
                    id={baseUrlId}
                    className="prop-input mono"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label
                    htmlFor={modelIdInputId}
                    style={{ fontSize: 11, color: 'var(--text-secondary)' }}
                  >
                    {t('setup_model')}
                  </label>
                  <input
                    id={modelIdInputId}
                    className="prop-input mono"
                    value={modelName}
                    onChange={(e) => setModelName(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}

          {testStatus && (
            <div
              data-testid="setup-test-status"
              style={{
                fontSize: 11.5,
                fontWeight: 500,
                color: testStatus.ok ? 'var(--status-live)' : 'var(--status-danger)',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              {testStatus.ok && <Check size={13} />}
              <span>{testStatus.msg}</span>
            </div>
          )}
        </div>

        {/* Multi-Model Route Failover Chain Management */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="opt-row">
            <span className="opt-section-label">{t('setup_routes_title')}</span>
            <button
              type="button"
              className="outline-btn"
              style={{ height: 24, fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}
              onClick={handleStartAddBackup}
              data-testid="add-backup-route-btn"
            >
              <Plus size={12} />
              <span>{t('setup_add_backup')}</span>
            </button>
          </div>

          {slotRoutes.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              {t('setup_routes_empty')}
            </div>
          ) : (
            <div className="route-chain-list">
              {slotRoutes.map((route, idx) => (
                <div
                  key={route.id}
                  data-testid={`route-row-${route.id}`}
                  className={`route-chain-row ${editingRouteId === route.id ? 'active' : ''} ${
                    !route.enabled ? 'disabled' : ''
                  }`}
                >
                  <div className="route-chain-meta">
                    <div className="route-chain-title">
                      <span className="tag tabular">#{idx + 1}</span>
                      <span>{route.label}</span>
                      <span className={`tag ${route.hasSecret ? 'live' : ''}`}>
                        {route.hasSecret ? route.maskedSecret : t('setup_route_no_key')}
                      </span>
                      {!route.enabled && <span className="tag warn">{t('setup_route_disabled')}</span>}
                    </div>
                    <div className="route-chain-sub mono">
                      {route.provider} · {route.modelName} · {route.baseUrl}
                    </div>
                  </div>
                  <div className="route-chain-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={idx === 0}
                      aria-label={t('setup_route_move_up')}
                      title={t('setup_route_move_up')}
                      onClick={() => moveModelRoutePriority(route.id, 'up').catch(() => {})}
                      data-testid={`route-up-${route.id}`}
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={idx === slotRoutes.length - 1}
                      aria-label={t('setup_route_move_down')}
                      title={t('setup_route_move_down')}
                      onClick={() => moveModelRoutePriority(route.id, 'down').catch(() => {})}
                      data-testid={`route-down-${route.id}`}
                    >
                      <ArrowDown size={12} />
                    </button>
                    <StudioSwitch
                      checked={route.enabled}
                      onCheckedChange={() => toggleModelRouteEnabled(route.id).catch(() => {})}
                      ariaLabel={`${t('setup_route_toggle')} ${route.label}`}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('setup_route_edit')}
                      title={t('setup_route_edit')}
                      onClick={() => handleEditRoute(route)}
                      data-testid={`route-edit-${route.id}`}
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('setup_route_delete')}
                      title={t('setup_route_delete')}
                      onClick={() => {
                        deleteModelRoute(route.id)
                          .then(() => {
                            if (editingRouteId === route.id) setEditingRouteId(null)
                            showToast(t('toast_route_deleted'))
                          })
                          .catch(() => {})
                      }}
                      data-testid={`route-delete-${route.id}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="opt-divider" />

        {/* Workbench Chrome Appearance */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="opt-section-label">{t('settings_appearance')}</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
            {APP_THEMES.map((th) => {
              const meta = APP_THEME_METADATA[th]
              return (
                <button
                  key={th}
                  type="button"
                  className={`select-tile ${preferences.theme === th ? 'active' : ''}`}
                  style={{ padding: '8px 10px', flexDirection: 'row', alignItems: 'center', gap: 7 }}
                  onClick={() => setTheme(th)}
                  data-testid={`theme-option-${th}`}
                >
                  <span
                    style={{
                      width: 11,
                      height: 11,
                      borderRadius: '50%',
                      background: meta.swatch,
                      border: '1px solid var(--border-strong)',
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ fontSize: 11.5, fontWeight: 500 }}>{t(meta.labelKey)}</span>
                </button>
              )
            })}
          </div>

          <div className="opt-row">
            <span>{t('settings_lang')}</span>
            <SegmentedControl
              value={preferences.locale}
              onChange={(loc) => setLocale(loc)}
              options={[
                { value: 'zh', label: lang === 'en' ? 'Chinese (ZH)' : '简体中文' },
                { value: 'en', label: 'English' },
              ]}
            />
          </div>

          <div className="opt-row">
            <span>{t('settings_companion')}</span>
            <StudioSwitch
              checked={preferences.companionVisible}
              onCheckedChange={() => toggleCompanionVisible()}
              ariaLabel={t('settings_companion')}
            />
          </div>

          <div className="opt-row">
            <span>{t('settings_species')}</span>
            <SegmentedControl
              value={preferences.companionSpecies}
              onChange={(sp) => setCompanionSpecies(sp)}
              options={[
                { value: 'swift', label: t('species_swift') },
                { value: 'cat', label: t('species_cat') },
              ]}
            />
          </div>
        </div>

        <div className="opt-divider" />

        {/* Offscreen CDP Engine & Visual Audit */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="opt-section-label">{t('settings_va_title')}</div>

          <div className="opt-row">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingRight: 12 }}>
              <span style={{ fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <ScanEye
                  size={13}
                  style={{
                    color: preferences.cdpAuditEnabled
                      ? 'var(--status-live)'
                      : 'var(--text-secondary)',
                  }}
                />
                <span>{t('settings_cdp_audit_enabled')}</span>
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                {t('settings_cdp_audit_enabled_desc')}
              </span>
            </div>
            <StudioSwitch
              checked={preferences.cdpAuditEnabled}
              onCheckedChange={(checked) => {
                void setCdpAuditEnabled(checked).catch((err) => {
                  showToast(err instanceof Error ? err.message : t('setup_err_save_failed'))
                })
              }}
              ariaLabel={t('settings_cdp_audit_enabled')}
              testId="settings-cdp-audit-toggle"
            />
          </div>

          <div className="opt-row">
            <span
              style={{
                color: preferences.cdpAuditEnabled
                  ? 'var(--text-primary)'
                  : 'var(--text-muted)',
              }}
            >
              {t('settings_cdp_audit_rounds')}
            </span>
            <SegmentedControl<'0' | '1' | '2' | '3'>
              value={
                String(
                  Math.min(3, Math.max(0, preferences.cdpAuditMaxRounds ?? 1)),
                ) as '0' | '1' | '2' | '3'
              }
              disabled={!preferences.cdpAuditEnabled}
              ariaLabel={t('settings_cdp_audit_rounds')}
              testId="settings-cdp-audit-rounds"
              onChange={(val) => {
                void setCdpAuditMaxRounds(Number(val)).catch((err) => {
                  showToast(err instanceof Error ? err.message : t('setup_err_save_failed'))
                })
              }}
              options={[
                { value: '0', label: '0', title: t('settings_cdp_audit_rounds_0_title') },
                { value: '1', label: '1' },
                { value: '2', label: '2' },
                { value: '3', label: '3' },
              ]}
            />
          </div>

          <div className="settings-va-hint" data-testid="settings-cdp-audit-hint">
            {!preferences.cdpAuditEnabled
              ? t('settings_cdp_audit_disabled_hint')
              : (preferences.cdpAuditMaxRounds ?? 1) === 0
                ? t('settings_cdp_audit_readonly_hint')
                : t('settings_cdp_audit_rounds_hint', {
                    count: preferences.cdpAuditMaxRounds ?? 1,
                  })}
          </div>
        </div>

        <div className="opt-divider" />

        {/* Sandbox Tier & Trust Mode */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="opt-section-label">{t('settings_sandbox_title')}</div>
          <div className="opt-row">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingRight: 12 }}>
              <span style={{ fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <ShieldAlert
                  size={13}
                  style={{
                    color: preferences.trustMode ? 'var(--status-warn)' : 'var(--text-secondary)',
                  }}
                />
                <span>{t('settings_trust_mode')}</span>
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                {t('settings_trust_mode_desc')}
              </span>
            </div>
            <div data-testid="trust-mode-switch">
              <StudioSwitch
                checked={preferences.trustMode}
                onCheckedChange={(checked) => {
                  setTrustMode(checked).catch(() => {})
                }}
                ariaLabel={t('settings_trust_mode')}
              />
            </div>
          </div>
          <div className="trust-warn-box" data-testid="trust-mode-warning">
            {t('settings_trust_mode_warn')}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
            <label htmlFor={pythonMirrorInputId} className="brief-label">
              <span>{t('settings_python_mirror')}</span>
            </label>
            <input
              id={pythonMirrorInputId}
              className="prop-input mono"
              value={pythonMirrorDraft}
              onChange={(e) => {
                setPythonMirrorDraft(e.target.value)
                if (pythonMirrorError) setPythonMirrorError(null)
              }}
              onBlur={() => {
                const trimmed = pythonMirrorDraft.trim()
                if (trimmed && !isHttpOrHttpsUrl(trimmed)) {
                  setPythonMirrorError(t('settings_python_mirror_err'))
                  return
                }
                if (trimmed !== (preferences.pythonMirrorUrl ?? '')) {
                  setPythonMirrorUrl(trimmed)
                    .then(() => showToast(t('toast_python_mirror_saved')))
                    .catch((err) => {
                      setPythonMirrorError(
                        err instanceof Error ? err.message : t('setup_err_save_failed'),
                      )
                    })
                }
              }}
              placeholder={t('settings_python_mirror_ph')}
              data-testid="python-mirror-input"
            />
            {pythonMirrorError && (
              <div style={{ fontSize: 11, color: 'var(--status-danger)' }}>
                {pythonMirrorError}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="modal-foot">
        <span
          style={{
            fontSize: 11,
            color: 'var(--text-muted)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          <Lock size={12} />
          {t('setup_safestorage_footer', {
            status: runtime.encryptionAvailable
              ? t('setup_safestorage_active')
              : t('setup_safestorage_unavail'),
          })}
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="outline-btn"
            disabled={testing}
            onClick={() => handleTest().catch(() => {})}
            data-testid="test-connection-btn"
          >
            {t('btn_test')}
          </button>
          <button
            type="button"
            className="primary-btn"
            disabled={saving}
            onClick={() => persistRoute(true).catch(() => {})}
            data-testid="save-model-btn"
          >
            {t('btn_start_design')}
          </button>
        </div>
      </div>
    </StudioDialog>
  )
}
