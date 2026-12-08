import React, { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DEFAULT_ACCENT_COLOR, DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import type {
  ProjectAssetItem,
  ProjectMeta,
  ProjectTokensPatch,
  SourceContextResult,
} from '@shared/types/domain'
import {
  ColorField,
  ScrubNumberInput,
  StudioTabs,
} from '../../components/ui/StudioPrimitives'
import { useCanvasStore } from '../../stores/useCanvasStore'
import { type ElementPatchValues, useHistoryStore } from '../../stores/useHistoryStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

function formatAssetSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatCleanAssetPath(fileName: string): string {
  return `./assets/${fileName}`
}

const QUICK_TOKENS = [
  { hex: '#2563EB', key: 'qt_cobalt' },
  { hex: '#0D9488', key: 'qt_teal' },
  { hex: '#EA580C', key: 'qt_signal' },
  { hex: '#18181B', key: 'qt_mono' },
] as const

const FONT_PRESETS = [
  {
    label: 'Inter / System Sans',
    value: DEFAULT_PROJECT_TOKENS.fontFamily,
  },
  {
    label: 'Plus Jakarta Sans',
    value: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
  },
  {
    label: 'Space Grotesk',
    value: "'Space Grotesk', -apple-system, BlinkMacSystemFont, sans-serif",
  },
  {
    label: 'Newsreader / Serif',
    value: "'Newsreader', Georgia, 'Songti SC', serif",
  },
  {
    label: 'JetBrains Mono',
    value: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace",
  },
] as const

const CARD_SHADOW_PRESETS = [
  { key: 'tok_shadow_none', value: 'none' },
  { key: 'tok_shadow_soft', value: DEFAULT_PROJECT_TOKENS.shadows.card },
  {
    key: 'tok_shadow_crisp',
    value: '0 1px 2px rgba(15, 23, 42, 0.14), 0 0 0 1px rgba(15, 23, 42, 0.05)',
  },
  { key: 'tok_shadow_deep', value: '0 8px 24px -6px rgba(15, 23, 42, 0.18)' },
] as const

const ELEVATED_SHADOW_PRESETS = [
  { key: 'tok_shadow_none', value: 'none' },
  { key: 'tok_shadow_soft', value: '0 8px 24px -6px rgba(15, 23, 42, 0.14)' },
  { key: 'tok_shadow_crisp', value: DEFAULT_PROJECT_TOKENS.shadows.elevated },
  { key: 'tok_shadow_deep', value: '0 24px 56px -12px rgba(15, 23, 42, 0.28)' },
] as const

const ShadowField: React.FC<{
  label: string
  value: string
  presets: readonly { key: string; value: string }[]
  testId: string
  disabled?: boolean
  onCommit: (next: string) => void
}> = ({ label, value, presets, testId, disabled, onCommit }) => {
  const { t } = useTranslation()
  const inputId = useId()
  const [draft, setDraft] = useState(value)
  const focusedRef = useRef(false)

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(value)
    }
  }, [value])

  const commitDraft = () => {
    const trimmed = draft.trim()
    if (trimmed && trimmed !== value) {
      onCommit(trimmed)
    } else {
      setDraft(value)
    }
  }

  return (
    <div className="tok-shadow-stack">
      <div className="prop-row">
        <label htmlFor={inputId} className="prop-label">
          {label}
        </label>
        <input
          id={inputId}
          type="text"
          className="prop-input mono"
          data-testid={testId}
          value={draft}
          disabled={disabled}
          onFocus={() => {
            focusedRef.current = true
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            focusedRef.current = false
            commitDraft()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur()
            }
          }}
        />
      </div>
      <div className="chip-row">
        {presets.map((preset) => (
          <button
            key={preset.key}
            type="button"
            disabled={disabled}
            className={`style-chip ${value === preset.value ? 'active' : ''}`}
            onClick={() => {
              setDraft(preset.value)
              onCommit(preset.value)
            }}
          >
            {t(preset.key)}
          </button>
        ))}
      </div>
    </div>
  )
}

export interface TokensTabPanelProps {
  currentProject: ProjectMeta | null
  assets: ProjectAssetItem[]
  previewBaseUrl: string
  importingAsset: boolean
  onImportAsset: () => void
  onCopyAssetPath: (cleanPath: string) => void
  onUpdateTokens: (patch: ProjectTokensPatch) => void
}

export const TokensTabPanel: React.FC<TokensTabPanelProps> = ({
  currentProject,
  assets,
  previewBaseUrl,
  importingAsset,
  onImportAsset,
  onCopyAssetPath,
  onUpdateTokens,
}) => {
  const { t } = useTranslation()
  const bodyFontId = useId()
  const headingFontId = useId()
  const radiusRangeId = useId()

  const tokens = currentProject?.tokens ?? DEFAULT_PROJECT_TOKENS
  const colors = tokens.colors ?? DEFAULT_PROJECT_TOKENS.colors
  const typo = tokens.typography ?? DEFAULT_PROJECT_TOKENS.typography
  const radiusTokens = tokens.radiusTokens ?? DEFAULT_PROJECT_TOKENS.radiusTokens
  const shadows = tokens.shadows ?? DEFAULT_PROJECT_TOKENS.shadows

  const hasCustomBodyFont = !FONT_PRESETS.some((p) => p.value === typo.fontFamily)
  const hasCustomHeadingFont = !FONT_PRESETS.some((p) => p.value === typo.headingFamily)
  const disabled = !currentProject

  return (
    <>
      <div className="insp-section">
        <div className="insp-section-title">
          <span>Project Tokens</span>
          <span className="mono" style={{ fontSize: 10 }}>
            tokens.json
          </span>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{t('tokens_desc')}</div>

        <div className="chip-row" style={{ marginTop: 2 }}>
          {QUICK_TOKENS.map((qt) => (
            <button
              key={qt.hex}
              type="button"
              disabled={disabled}
              className={`style-chip ${colors.accent.toUpperCase() === qt.hex ? 'active' : ''}`}
              onClick={() => onUpdateTokens({ accent: qt.hex, colors: { accent: qt.hex } })}
            >
              {t(qt.key)} {qt.hex}
            </button>
          ))}
        </div>
      </div>

      <div className="insp-section">
        <div className="insp-section-title">{t('tok_section_colors')}</div>
        <ColorField
          label={t('tok_accent')}
          value={colors.accent || tokens.accent || DEFAULT_ACCENT_COLOR}
          testId="token-color-accent"
          disabled={disabled}
          onChange={(hex) => onUpdateTokens({ accent: hex, colors: { accent: hex } })}
        />
        <ColorField
          label={t('tok_bg')}
          value={colors.background}
          testId="token-color-background"
          disabled={disabled}
          onChange={(hex) => onUpdateTokens({ colors: { background: hex } })}
        />
        <ColorField
          label={t('tok_surface')}
          value={colors.surface}
          testId="token-color-surface"
          disabled={disabled}
          onChange={(hex) => onUpdateTokens({ colors: { surface: hex } })}
        />
        <ColorField
          label={t('tok_text')}
          value={colors.text}
          testId="token-color-text"
          disabled={disabled}
          onChange={(hex) => onUpdateTokens({ colors: { text: hex } })}
        />
        <ColorField
          label={t('tok_muted')}
          value={colors.muted}
          testId="token-color-muted"
          disabled={disabled}
          onChange={(hex) => onUpdateTokens({ colors: { muted: hex } })}
        />
        <ColorField
          label={t('tok_border')}
          value={colors.border}
          testId="token-color-border"
          disabled={disabled}
          onChange={(hex) => onUpdateTokens({ colors: { border: hex } })}
        />
      </div>

      <div className="insp-section">
        <div className="insp-section-title">{t('tok_section_typo')}</div>
        <div className="prop-row">
          <label htmlFor={bodyFontId} className="prop-label">
            {t('tok_font_body')}
          </label>
          <select
            id={bodyFontId}
            className="prop-input"
            data-testid="token-font-body"
            value={typo.fontFamily}
            disabled={disabled}
            onChange={(e) =>
              onUpdateTokens({
                fontFamily: e.target.value,
                typography: { fontFamily: e.target.value },
              })
            }
          >
            {hasCustomBodyFont && (
              <option value={typo.fontFamily}>
                {t('tok_font_custom')} ({typo.fontFamily.split(',')[0].replace(/['"]/g, '')})
              </option>
            )}
            {FONT_PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>
                {preset.label}
              </option>
            ))}
          </select>
        </div>

        <div className="prop-row">
          <label htmlFor={headingFontId} className="prop-label">
            {t('tok_font_heading')}
          </label>
          <select
            id={headingFontId}
            className="prop-input"
            data-testid="token-font-heading"
            value={typo.headingFamily}
            disabled={disabled}
            onChange={(e) =>
              onUpdateTokens({
                typography: { headingFamily: e.target.value },
              })
            }
          >
            {hasCustomHeadingFont && (
              <option value={typo.headingFamily}>
                {t('tok_font_custom')} ({typo.headingFamily.split(',')[0].replace(/['"]/g, '')})
              </option>
            )}
            {FONT_PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>
                {preset.label}
              </option>
            ))}
          </select>
        </div>

        <ScrubNumberInput
          label={t('tok_base_size')}
          value={typo.baseSizePx}
          min={10}
          max={28}
          disabled={disabled}
          testId="token-base-size"
          onChange={(v) => onUpdateTokens({ typography: { baseSizePx: v } })}
        />
      </div>

      <div className="insp-section">
        <div className="insp-section-title">{t('tok_section_shape')}</div>
        <div className="prop-row">
          <label htmlFor={radiusRangeId} className="prop-label">
            {t('tok_radius')}
          </label>
          <div className="tok-range-wrap">
            <input
              id={radiusRangeId}
              type="range"
              data-testid="token-radius-range"
              min={0}
              max={32}
              value={radiusTokens.mdPx ?? tokens.radius}
              disabled={disabled}
              style={{ width: '100%', accentColor: 'var(--accent)' }}
              onChange={(e) => {
                const next = Number(e.target.value)
                onUpdateTokens({ radius: next })
              }}
            />
            <span className="tok-range-val mono tabular">{radiusTokens.mdPx ?? tokens.radius}px</span>
          </div>
        </div>

        <div className="tok-scale-grid">
          <label className="tok-scale-cell">
            <span className="tok-scale-tag">{t('tok_radius_sm')}</span>
            <input
              type="number"
              min={0}
              max={32}
              disabled={disabled}
              data-testid="token-radius-sm"
              className="prop-input tabular"
              value={radiusTokens.smPx}
              onChange={(e) => {
                const parsed = Number(e.target.value)
                if (!Number.isNaN(parsed)) {
                  onUpdateTokens({
                    radiusTokens: { smPx: Math.max(0, Math.min(32, Math.round(parsed))) },
                  })
                }
              }}
            />
          </label>
          <label className="tok-scale-cell">
            <span className="tok-scale-tag">{t('tok_radius_md')}</span>
            <input
              type="number"
              min={0}
              max={32}
              disabled={disabled}
              data-testid="token-radius-md"
              className="prop-input tabular"
              value={radiusTokens.mdPx}
              onChange={(e) => {
                const parsed = Number(e.target.value)
                if (!Number.isNaN(parsed)) {
                  const clamped = Math.max(0, Math.min(32, Math.round(parsed)))
                  onUpdateTokens({ radius: clamped, radiusTokens: { mdPx: clamped } })
                }
              }}
            />
          </label>
          <label className="tok-scale-cell">
            <span className="tok-scale-tag">{t('tok_radius_lg')}</span>
            <input
              type="number"
              min={0}
              max={48}
              disabled={disabled}
              data-testid="token-radius-lg"
              className="prop-input tabular"
              value={radiusTokens.lgPx}
              onChange={(e) => {
                const parsed = Number(e.target.value)
                if (!Number.isNaN(parsed)) {
                  onUpdateTokens({
                    radiusTokens: { lgPx: Math.max(0, Math.min(48, Math.round(parsed))) },
                  })
                }
              }}
            />
          </label>
        </div>

        <ShadowField
          label={t('tok_shadow_card')}
          value={shadows.card}
          presets={CARD_SHADOW_PRESETS}
          testId="token-shadow-card"
          disabled={disabled}
          onCommit={(card) => onUpdateTokens({ shadows: { card } })}
        />

        <ShadowField
          label={t('tok_shadow_elevated')}
          value={shadows.elevated}
          presets={ELEVATED_SHADOW_PRESETS}
          testId="token-shadow-elevated"
          disabled={disabled}
          onCommit={(elevated) => onUpdateTokens({ shadows: { elevated } })}
        />
      </div>

      <div className="insp-section" data-testid="inspector-assets-section">
        <div className="insp-section-title">
          <span>{t('assets_section_title')}</span>
          <span className="mono" style={{ fontSize: 10 }}>
            {currentProject?.mode === 'repo' ? '.fly-ui/assets/' : 'assets/'}
          </span>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          {t('assets_section_desc')}
        </div>
        <div>
          <button
            type="button"
            className="ab-btn"
            data-testid="import-asset-btn"
            disabled={!currentProject || importingAsset}
            onClick={onImportAsset}
          >
            {t('assets_import_btn')}
          </button>
        </div>
        {assets.length === 0 ? (
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t('assets_empty')}</div>
        ) : (
          <div className="asset-list" data-testid="inspector-asset-list">
            {assets.map((asset) => {
              const cleanPath = formatCleanAssetPath(asset.fileName)
              const thumbSrc = previewBaseUrl
                ? `${previewBaseUrl}${asset.previewUrl}`
                : asset.previewUrl
              return (
                <div key={asset.fileName} className="asset-item">
                  <img src={thumbSrc} alt={asset.fileName} className="asset-thumb" />
                  <div className="asset-meta">
                    <div className="asset-name">{asset.fileName}</div>
                    <div className="asset-sub mono tabular">
                      {formatAssetSize(asset.sizeBytes)} · {cleanPath}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ab-btn"
                    data-testid="copy-asset-path-btn"
                    onClick={() => onCopyAssetPath(cleanPath)}
                  >
                    {t('assets_copy_path')}
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </>
  )
}

export const RightInspector: React.FC = () => {
  const { t } = useTranslation()
  const textFieldId = useId()

  const rightInspectorOpen = useWorkbenchStore((s) => s.rightInspectorOpen)
  const inspectorTab = useWorkbenchStore((s) => s.inspectorTab)
  const setInspectorTab = useWorkbenchStore((s) => s.setInspectorTab)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const currentProject = useProjectStore((s) => s.currentProject)
  const assets = useProjectStore((s) => s.assets)
  const updateProjectTokens = useProjectStore((s) => s.updateProjectTokens)
  const importProjectAsset = useProjectStore((s) => s.importProjectAsset)
  const previewBaseUrl = useSettingsStore((s) => s.runtime.previewBaseUrl)
  const [importingAsset, setImportingAsset] = useState(false)

  const handleImportAsset = async () => {
    if (!currentProject || importingAsset) return
    setImportingAsset(true)
    try {
      const picked = await window.flyApi.project.pickImage({
        title: t('assets_import_btn'),
      })
      if (picked.canceled || !picked.path) return
      const imported = await importProjectAsset(picked.path)
      if (imported) {
        showToast(t('toast_asset_imported', { name: imported.fileName }))
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : t('err_unknown')
      showToast(t('toast_asset_import_failed', { reason }))
    } finally {
      setImportingAsset(false)
    }
  }

  const handleCopyAssetPath = async (previewUrl: string) => {
    try {
      await navigator.clipboard.writeText(previewUrl)
    } catch {
      // ignore clipboard unavailability in headless environments
    }
    showToast(t('toast_asset_copied', { path: previewUrl }))
  }

  const selectedElement = useCanvasStore((s) => s.selectedElement)
  const applyElementPatchToCanvas = useCanvasStore((s) => s.applyElementPatch)
  const setInlineAiOpen = useCanvasStore((s) => s.setInlineAiOpen)

  const [sourceContext, setSourceContext] = useState<SourceContextResult | null>(null)
  const [sourceContextLoading, setSourceContextLoading] = useState(false)

  useEffect(() => {
    if (!selectedElement || !currentProject || inspectorTab !== 'code') {
      if (!selectedElement) {
        setSourceContext(null)
      }
      return
    }
    let active = true
    setSourceContextLoading(true)
    window.flyApi.canvas
      .readSourceContext({
        projectId: currentProject.id,
        artboardId: selectedElement.artboardId,
        loc: selectedElement.loc,
        contextLines: 12,
      })
      .then((res) => {
        if (!active) return
        setSourceContext(res)
      })
      .catch(() => {
        if (!active) return
        setSourceContext(null)
      })
      .finally(() => {
        if (active) setSourceContextLoading(false)
      })

    return () => {
      active = false
    }
  }, [currentProject, inspectorTab, selectedElement])

  const isDynamic = Boolean(selectedElement?.textDynamic || selectedElement?.kind === 'dynamic')
  const dynamicExprDisplay = selectedElement?.textExpr ?? selectedElement?.expr ?? '{expr}'

  const handleCopySourceText = async (text: string, toastMessage: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // ignore clipboard unavailability in headless environments
    }
    showToast(toastMessage)
  }

  const applyElementPatch = (patch: ElementPatchValues) => {
    if (!selectedElement || !currentProject) return

    const before: ElementPatchValues = {
      ...(patch.text !== undefined ? { text: selectedElement.computed.text } : {}),
      ...(patch.color !== undefined ? { color: selectedElement.computed.color } : {}),
      ...(patch.backgroundColor !== undefined
        ? { backgroundColor: selectedElement.computed.backgroundColor }
        : {}),
      ...(patch.fontSize !== undefined ? { fontSize: selectedElement.computed.fontSize } : {}),
      ...(patch.borderRadius !== undefined
        ? { borderRadius: selectedElement.computed.borderRadius }
        : {}),
      ...(patch.padding !== undefined ? { padding: selectedElement.computed.paddingTop } : {}),
    }

    useHistoryStore.getState().push({
      kind: 'element-patch',
      projectId: currentProject.id,
      artboardId: selectedElement.artboardId,
      loc: selectedElement.loc,
      before,
      after: patch,
    })

    applyElementPatchToCanvas({
      projectId: currentProject.id,
      artboardId: selectedElement.artboardId,
      loc: selectedElement.loc,
      patch,
    }).catch(() => {})
  }

  const lineRangeLabel = sourceContext?.ok
    ? sourceContext.startLine === sourceContext.endLine
      ? `L${sourceContext.startLine}`
      : `L${sourceContext.startLine}-${sourceContext.endLine}`
    : selectedElement
      ? `L${parseInt(selectedElement.loc.split(':')[1] ?? '1', 10) || 1}`
      : ''

  const codeStatusBadge = (() => {
    const inLoop = sourceContext?.ok ? sourceContext.inLoop : Boolean(selectedElement?.inLoop)
    const isDyn = sourceContext?.ok
      ? sourceContext.textDynamic || sourceContext.classDynamic || sourceContext.srcDynamic
      : Boolean(
          selectedElement?.textDynamic ||
            selectedElement?.classDynamic ||
            selectedElement?.srcDynamic ||
            selectedElement?.kind === 'dynamic',
        )
    if (inLoop) {
      return { className: 'tag warn', label: t('code_badge_loop') }
    }
    if (isDyn) {
      return { className: 'tag accent', label: t('code_badge_dynamic') }
    }
    return { className: 'tag live', label: t('code_badge_static') }
  })()

  return (
    <aside
      className={`right-panel ${!rightInspectorOpen ? 'collapsed' : ''}`}
      data-testid="right-inspector"
    >
      <StudioTabs.Root
        value={inspectorTab}
        onValueChange={(v) => setInspectorTab(v as typeof inspectorTab)}
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
      >
        <StudioTabs.List className="insp-tabs">
          <StudioTabs.Trigger className="insp-tab" value="style">
            {t('tab_style')}
          </StudioTabs.Trigger>
          <StudioTabs.Trigger className="insp-tab" value="tokens">
            {t('tab_tokens')}
          </StudioTabs.Trigger>
          <StudioTabs.Trigger className="insp-tab" value="code">
            {t('tab_code')}
          </StudioTabs.Trigger>
        </StudioTabs.List>

        <StudioTabs.Content value="style" className="insp-body">
          {!selectedElement ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
              {t('insp_empty')}
            </div>
          ) : (
            <>
              <div className="insp-section">
                <div className="insp-section-title">
                  <span>{t('insp_target')}</span>
                  <span className="mono tabular" style={{ color: 'var(--accent)' }}>
                    {selectedElement.loc}
                  </span>
                </div>

                {isDynamic && (
                  <div className="dynamic-guard">
                    <div style={{ fontWeight: 600, color: 'var(--status-warn)' }}>
                      {t('dyn_title')}
                    </div>
                    <div style={{ color: 'var(--text-secondary)' }}>
                      {t('dyn_desc', { expr: dynamicExprDisplay })}
                    </div>
                    <button
                      type="button"
                      className="accent-btn"
                      style={{ height: 25, fontSize: 11 }}
                      onClick={() => setInlineAiOpen(true)}
                    >
                      ✨ {t('dyn_btn')}
                    </button>
                  </div>
                )}

                <div className="prop-row">
                  <label htmlFor={textFieldId} className="prop-label">
                    {t('prop_text')}
                  </label>
                  <input
                    id={textFieldId}
                    className="prop-input"
                    data-testid="inspector-text-input"
                    value={selectedElement.computed.text}
                    disabled={isDynamic}
                    onChange={(e) => applyElementPatch({ text: e.target.value })}
                  />
                </div>

                <ColorField
                  label={t('prop_color')}
                  value={selectedElement.computed.color}
                  onChange={(hex) => applyElementPatch({ color: hex })}
                />

                <ColorField
                  label={t('prop_bg')}
                  value={selectedElement.computed.backgroundColor}
                  onChange={(hex) => applyElementPatch({ backgroundColor: hex })}
                />
              </div>

              <div className="insp-section">
                <div className="insp-section-title">{t('insp_typo')}</div>
                <ScrubNumberInput
                  label={t('prop_size')}
                  value={selectedElement.computed.fontSize}
                  min={10}
                  max={72}
                  onChange={(v) => applyElementPatch({ fontSize: v })}
                />
                <ScrubNumberInput
                  label={t('prop_radius')}
                  value={selectedElement.computed.borderRadius}
                  min={0}
                  max={48}
                  onChange={(v) => applyElementPatch({ borderRadius: v })}
                />
                <ScrubNumberInput
                  label={t('prop_pad')}
                  value={selectedElement.computed.paddingTop}
                  min={0}
                  max={64}
                  onChange={(v) => applyElementPatch({ padding: v })}
                />
              </div>

              <div className="insp-section">
                <div className="insp-section-title">{t('insp_sync')}</div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>{t('sync_ast')}</span>
                  <span className="tag live">SYNC</span>
                </div>
              </div>
            </>
          )}
        </StudioTabs.Content>

        <StudioTabs.Content value="tokens" className="insp-body">
          <TokensTabPanel
            currentProject={currentProject}
            assets={assets}
            previewBaseUrl={previewBaseUrl}
            importingAsset={importingAsset}
            onImportAsset={() => {
              handleImportAsset().catch(() => {})
            }}
            onCopyAssetPath={(cleanPath) => {
              handleCopyAssetPath(cleanPath).catch(() => {})
            }}
            onUpdateTokens={(patch) => {
              updateProjectTokens(patch).catch(() => {})
            }}
          />
        </StudioTabs.Content>

        <StudioTabs.Content value="code" className="insp-body">
          {!selectedElement ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
              {t('code_empty')}
            </div>
          ) : (
            <div className="insp-section">
              <div className="code-toolbar">
                <div className="code-path-pill" title={sourceContext?.relPath || selectedElement.loc}>
                  <span className="code-path-text" data-testid="code-rel-path">
                    {sourceContext?.ok ? sourceContext.relPath : selectedElement.loc.split(':')[0]}
                  </span>
                  <span className="mono tabular" style={{ color: 'var(--accent)', flexShrink: 0 }}>
                    {lineRangeLabel}
                  </span>
                </div>
                <span className={codeStatusBadge.className} data-testid="code-status-badge">
                  {codeStatusBadge.label}
                </span>
              </div>

              {sourceContext?.ok && (sourceContext.textExpr || sourceContext.classExpr) && (
                <div className="code-expr-note" title={sourceContext.textExpr ?? sourceContext.classExpr}>
                  {sourceContext.textExpr ?? sourceContext.classExpr}
                </div>
              )}

              <div className="code-actions">
                <button
                  type="button"
                  className="ab-btn"
                  data-testid="code-copy-path-btn"
                  disabled={!sourceContext?.ok}
                  onClick={() => {
                    if (!sourceContext?.ok) return
                    handleCopySourceText(
                      sourceContext.relPath,
                      t('toast_code_path_copied', { path: sourceContext.relPath }),
                    ).catch(() => {})
                  }}
                >
                  {t('code_copy_path')}
                </button>
                <button
                  type="button"
                  className="ab-btn"
                  data-testid="code-copy-snippet-btn"
                  disabled={!sourceContext?.ok || !sourceContext.snippet}
                  onClick={() => {
                    if (!sourceContext?.ok || !sourceContext.snippet) return
                    handleCopySourceText(
                      sourceContext.snippet,
                      t('toast_code_snippet_copied'),
                    ).catch(() => {})
                  }}
                >
                  {t('code_copy_snippet')}
                </button>
              </div>

              {sourceContextLoading ? (
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', padding: '8px 0' }}>
                  {t('code_loading')}
                </div>
              ) : sourceContext?.ok ? (
                <div className="code-viewer" data-testid="code-source-viewer">
                  {sourceContext.lines.map((line) => (
                    <div
                      key={line.lineNumber}
                      className={`code-line ${line.highlighted ? 'hl' : ''}`}
                      data-highlighted={line.highlighted ? 'true' : 'false'}
                    >
                      <span className="code-ln">{line.lineNumber}</span>
                      <span>{line.text || ' '}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  {t('code_unavailable')}
                </div>
              )}

              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {t('code_clean_note')}
              </div>
            </div>
          )}
        </StudioTabs.Content>
      </StudioTabs.Root>
    </aside>
  )
}
