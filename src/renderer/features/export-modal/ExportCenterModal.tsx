import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Share, X } from 'lucide-react'
import { StudioDialog, StudioTabs } from '../../components/ui/StudioPrimitives'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

export const ExportCenterModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const open = useWorkbenchStore((s) => s.exportModalOpen)
  const setOpen = useWorkbenchStore((s) => s.setExportModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const currentProject = useProjectStore((s) => s.currentProject)
  const activeArtboardId = useProjectStore((s) => s.activeArtboardId) ?? 'ab-v1'
  const mcpServers = useSettingsStore((s) => s.mcpServers)

  const [pane, setPane] = useState<'figma' | 'png' | 'svg' | 'code'>('figma')
  const [pngScale, setPngScale] = useState<1 | 2 | 3>(2)

  const lang = i18n.language === 'en' ? 'en' : 'zh'
  const figmaServer = mcpServers.find((s) => s.id === 'figma-official')
  const figmaUsed = figmaServer?.quotaUsed ?? 0
  const figmaLimit = figmaServer?.quotaLimit ?? 20
  const figmaLeft = Math.max(0, figmaLimit - figmaUsed)
  const figmaPct = figmaLimit > 0 ? Math.min(100, Math.round((figmaLeft / figmaLimit) * 100)) : 0

  const handleRunExport = async () => {
    if (!currentProject) return
    const target = {
      projectId: currentProject.id,
      artboardId: activeArtboardId,
      ...(pane === 'png' ? { scale: pngScale } : {}),
    }
    const res =
      pane === 'figma'
        ? await window.flyApi.export.toFigmaMcp(target)
        : pane === 'png'
          ? await window.flyApi.export.toPng(target)
          : pane === 'svg'
            ? await window.flyApi.export.toSvg(target)
            : await window.flyApi.export.toProjectZip(target)
    showToast(lang === 'en' ? (res.messageEn ?? res.message) : res.message)
    setOpen(false)
  }

  return (
    <StudioDialog open={open} onOpenChange={setOpen} title={t('exp_title')}>
      <div className="modal-head">
        <div className="modal-title">
          <Share size={14} style={{ color: 'var(--accent)' }} />
          <span>{t('exp_title')}</span>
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
        <StudioTabs.Root value={pane} onValueChange={(v) => setPane(v as typeof pane)}>
          <StudioTabs.List className="export-tabs">
            <StudioTabs.Trigger className="export-tab" value="figma">
              {t('exp_tab_figma')}
            </StudioTabs.Trigger>
            <StudioTabs.Trigger className="export-tab" value="png">
              {t('exp_tab_png')}
            </StudioTabs.Trigger>
            <StudioTabs.Trigger className="export-tab" value="svg">
              {t('exp_tab_svg')}
            </StudioTabs.Trigger>
            <StudioTabs.Trigger className="export-tab" value="code">
              {t('exp_tab_code')}
            </StudioTabs.Trigger>
          </StudioTabs.List>

          <StudioTabs.Content
            value="figma"
            style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <div className="select-tile active" style={{ cursor: 'default' }}>
              <div className="tile-head">
                <span>
                  {t('exp_figma_title', {
                    name: figmaServer?.name ?? 'Figma Official MCP (mcp.figma.com)',
                  })}
                </span>
                <span className="tag accent">Phase 5 OAuth PKCE</span>
              </div>
              <div className="tile-desc">{t('exp_figma_desc')}</div>
              <div style={{ marginTop: 4 }}>
                <div className="opt-row">
                  <span style={{ color: 'var(--text-secondary)' }}>{t('exp_figma_quota')}</span>
                  <span className="tabular">
                    {figmaLeft} / {figmaLimit}
                  </span>
                </div>
                <div className="opt-meter-track">
                  <div className="opt-meter-fill" style={{ width: `${figmaPct}%` }} />
                </div>
              </div>
            </div>
          </StudioTabs.Content>

          <StudioTabs.Content value="png" style={{ marginTop: 12 }}>
            <div className="card-grid-3">
              {(
                [
                  [1, 'exp_png_1x', '1280px'],
                  [2, 'exp_png_2x', '2560px'],
                  [3, 'exp_png_3x', '3840px'],
                ] as const
              ).map(([scale, labelKey, px]) => (
                <button
                  key={scale}
                  type="button"
                  className={`select-tile ${pngScale === scale ? 'active' : ''}`}
                  onClick={() => setPngScale(scale)}
                  data-testid={`export-scale-${scale}x`}
                >
                  <div className="tile-head">
                    <span>{t(labelKey)}</span>
                    <span className="tabular">{px}</span>
                  </div>
                </button>
              ))}
            </div>
          </StudioTabs.Content>

          <StudioTabs.Content value="svg" style={{ marginTop: 12 }}>
            <div className="select-tile active" style={{ cursor: 'default' }}>
              <div className="tile-head">
                <span>{t('exp_svg_title')}</span>
                <span className="tag live">{t('exp_svg_badge')}</span>
              </div>
              <div className="tile-desc">{t('exp_svg_desc')}</div>
            </div>
          </StudioTabs.Content>

          <StudioTabs.Content value="code" style={{ marginTop: 12 }}>
            <div className="diff-box">
              <div style={{ color: 'var(--text-muted)', marginBottom: 4 }}>
                {t('exp_code_preview')}
              </div>
              <div className="diff-del">
                - &lt;button data-fly-loc="Hero.tsx:38:8" className="btn"&gt;
              </div>
              <div className="diff-add">
                + &lt;button className="btn bg-blue-600 text-white"&gt;
              </div>
            </div>
          </StudioTabs.Content>
        </StudioTabs.Root>
      </div>

      <div className="modal-foot">
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t('exp_footer_note')}</span>
        <button
          type="button"
          className="primary-btn"
          onClick={() => handleRunExport().catch(() => {})}
          data-testid="run-export-btn"
        >
          {t('exp_run_btn')}
        </button>
      </div>
    </StudioDialog>
  )
}
