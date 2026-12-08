import React, { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DEFAULT_ACCENT_COLOR } from '@shared/constants/workbench'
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

const QUICK_TOKENS = [
  { hex: '#2563EB', key: 'qt_cobalt' },
  { hex: '#0D9488', key: 'qt_teal' },
  { hex: '#EA580C', key: 'qt_signal' },
  { hex: '#18181B', key: 'qt_mono' },
] as const

export const RightInspector: React.FC = () => {
  const { t } = useTranslation()
  const textFieldId = useId()
  const radiusRangeId = useId()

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

  const isDynamic = selectedElement?.kind === 'dynamic'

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

  const targetLine = selectedElement
    ? parseInt(selectedElement.loc.split(':')[1] ?? '38', 10) || 38
    : 38
  const filePart = selectedElement ? selectedElement.loc.split(':')[0] : 'Hero.tsx'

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
                      {t('dyn_desc', { expr: selectedElement.expr ?? '{expr}' })}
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
          <div className="insp-section">
            <div className="insp-section-title">
              <span>Project Tokens</span>
              <span className="mono" style={{ fontSize: 10 }}>
                tokens.json
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              {t('tokens_desc')}
            </div>

            <ColorField
              label={t('tok_accent')}
              value={currentProject?.tokens.accent ?? DEFAULT_ACCENT_COLOR}
              onChange={(hex) => updateProjectTokens({ accent: hex }).catch(() => {})}
            />

            <div className="prop-row">
              <label htmlFor={radiusRangeId} className="prop-label">
                {t('tok_radius')}
              </label>
              <input
                id={radiusRangeId}
                type="range"
                min={0}
                max={24}
                value={currentProject?.tokens.radius ?? 10}
                style={{ width: '100%', accentColor: 'var(--accent)' }}
                onChange={(e) =>
                  updateProjectTokens({ radius: Number(e.target.value) }).catch(() => {})
                }
              />
            </div>

            <div className="chip-row" style={{ marginTop: 4 }}>
              {QUICK_TOKENS.map((qt) => (
                <button
                  key={qt.hex}
                  type="button"
                  className="style-chip"
                  onClick={() => updateProjectTokens({ accent: qt.hex }).catch(() => {})}
                >
                  {t(qt.key)} {qt.hex}
                </button>
              ))}
            </div>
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
                onClick={() => {
                  handleImportAsset().catch(() => {})
                }}
              >
                {t('assets_import_btn')}
              </button>
            </div>
            {assets.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t('assets_empty')}</div>
            ) : (
              <div className="asset-list" data-testid="inspector-asset-list">
                {assets.map((asset) => {
                  const thumbSrc = previewBaseUrl
                    ? `${previewBaseUrl}${asset.previewUrl}`
                    : asset.previewUrl
                  return (
                    <div key={asset.fileName} className="asset-item">
                      <img src={thumbSrc} alt={asset.fileName} className="asset-thumb" />
                      <div className="asset-meta">
                        <div className="asset-name">{asset.fileName}</div>
                        <div className="asset-sub mono tabular">
                          {formatAssetSize(asset.sizeBytes)} · {asset.previewUrl}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="ab-btn"
                        data-testid="copy-asset-path-btn"
                        onClick={() => {
                          handleCopyAssetPath(asset.previewUrl).catch(() => {})
                        }}
                      >
                        {t('assets_copy_path')}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </StudioTabs.Content>

        <StudioTabs.Content value="code" className="insp-body">
          <div className="insp-section">
            <div className="insp-section-title">
              <span>{`src/components/${filePart}`}</span>
              <span className="tag accent">Phase 4 AST</span>
            </div>
            <div className="code-viewer">
              {[
                { ln: targetLine - 2, code: 'export function StudioSection() {' },
                { ln: targetLine - 1, code: '  return (' },
                {
                  ln: targetLine,
                  code: `    <${selectedElement?.computed.tagName ?? 'button'}>${(selectedElement?.computed.text ?? '...').slice(0, 24)}</${selectedElement?.computed.tagName ?? 'button'}>`,
                  hl: true,
                },
                { ln: targetLine + 1, code: '  );' },
                { ln: targetLine + 2, code: '}' },
              ].map((line) => (
                <div key={line.ln} className={`code-line ${line.hl ? 'hl' : ''}`}>
                  <span className="code-ln">{line.ln}</span>
                  <span>{line.code}</span>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {t('code_clean_note')}
            </div>
          </div>
        </StudioTabs.Content>
      </StudioTabs.Root>
    </aside>
  )
}
