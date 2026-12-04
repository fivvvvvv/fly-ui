import React, { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Lock, ShieldCheck, X, Zap } from 'lucide-react'
import {
  APP_THEME_METADATA,
  APP_THEMES,
  PROVIDER_PRESETS,
  type ModelProviderId,
} from '@shared/constants/workbench'
import { SegmentedControl, StudioDialog, StudioSwitch } from '../../components/ui/StudioPrimitives'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

export const SettingsSetupModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const keyInputId = useId()
  const baseUrlId = useId()
  const modelIdInputId = useId()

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
  const saveModelConnection = useSettingsStore((s) => s.saveModelConnection)
  const testModelConnection = useSettingsStore((s) => s.testModelConnection)

  const [selectedProvider, setSelectedProvider] = useState<ModelProviderId>('anthropic')
  const [baseUrl, setBaseUrl] = useState('https://api.anthropic.com')
  const [modelName, setModelName] = useState('claude-sonnet-4-5')
  const [apiKey, setApiKey] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null)
  const [saving, setSaving] = useState(false)

  const currentRoute = modelRoutes.find(
    (r) => r.roleSlot === 'architect' && r.provider === selectedProvider,
  )

  useEffect(() => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === selectedProvider)!
    setBaseUrl(currentRoute?.baseUrl ?? preset.defaultBaseUrl)
    setModelName(currentRoute?.modelName ?? preset.defaultModel)
    setApiKey('')
    setTestStatus(null)
  }, [selectedProvider, currentRoute?.baseUrl, currentRoute?.modelName, open])

  const lang = i18n.language === 'en' ? 'en' : 'zh'
  const selectedPreset = PROVIDER_PRESETS.find((p) => p.id === selectedProvider)!

  const handleTest = async () => {
    const res = await testModelConnection({
      provider: selectedProvider,
      baseUrl,
      modelName,
      secretRef: currentRoute?.secretRef,
      candidateApiKey: apiKey || undefined,
    })
    setTestStatus({
      ok: res.ok,
      msg: lang === 'en' ? (res.messageEn ?? res.message) : res.message,
    })
  }

  const handleSave = async () => {
    const trimmedKey = apiKey.trim()
    const hasExistingSecret = Boolean(currentRoute?.hasSecret)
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
        provider: selectedProvider,
        roleSlot: 'architect',
        label: selectedPreset.name,
        baseUrl,
        modelName,
        apiKey: trimmedKey || undefined,
      })
      showToast(t('toast_saved_encrypted'))
      setOpen(false)
    } catch (err) {
      setTestStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Failed to save configuration',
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
        {/* Step 1: Choose Provider */}
        <div>
          <div className="brief-label" style={{ marginBottom: 6 }}>
            <span>{t('setup_step1')}</span>
          </div>
          <div className="card-grid-2">
            {PROVIDER_PRESETS.map((preset) => {
              const saved = modelRoutes.find(
                (r) => r.roleSlot === 'architect' && r.provider === preset.id,
              )
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`select-tile ${selectedProvider === preset.id ? 'active' : ''}`}
                  onClick={() => setSelectedProvider(preset.id)}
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
            {currentRoute?.hasSecret && (
              <span className="tag live">
                <ShieldCheck size={10} style={{ marginRight: 3 }} />
                {currentRoute.maskedSecret}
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
              currentRoute?.hasSecret
                ? t('setup_key_stored_ph', { masked: currentRoute.maskedSecret ?? '' })
                : selectedPreset.placeholderKey
            }
            data-testid="api-key-input"
          />

          <div>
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

            {showAdvanced && (
              <div className="card-grid-2" style={{ marginTop: 6 }}>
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
            )}
          </div>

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
          <button type="button" className="outline-btn" onClick={() => handleTest().catch(() => {})}>
            {t('btn_test')}
          </button>
          <button
            type="button"
            className="primary-btn"
            disabled={saving}
            onClick={() => handleSave().catch(() => {})}
            data-testid="save-model-btn"
          >
            {t('btn_start_design')}
          </button>
        </div>
      </div>
    </StudioDialog>
  )
}
