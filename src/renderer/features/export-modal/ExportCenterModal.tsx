import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Share, X } from 'lucide-react'
import { StudioDialog, StudioTabs } from '../../components/ui/StudioPrimitives'
import { useProjectStore } from '../../stores/useProjectStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

export const ExportCenterModal: React.FC = () => {
  const { t, i18n } = useTranslation()
  const open = useWorkbenchStore((s) => s.exportModalOpen)
  const setOpen = useWorkbenchStore((s) => s.setExportModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const currentProject = useProjectStore((s) => s.currentProject)
  const activeArtboardId = useProjectStore((s) => s.activeArtboardId) ?? 'ab-v1'
  const [pane, setPane] = useState<'figma' | 'png' | 'svg' | 'code'>('figma')

  const handleRunExport = async () => {
    if (!currentProject) return
    const target = { projectId: currentProject.id, artboardId: activeArtboardId, scale: 2 as const }
    const res =
      pane === 'figma'
        ? await window.flyApi.export.toFigmaMcp(target)
        : pane === 'png'
          ? await window.flyApi.export.toPng(target)
          : pane === 'svg'
            ? await window.flyApi.export.toSvg(target)
            : await window.flyApi.export.toProjectZip(target)
    showToast(res.message)
    setOpen(false)
  }

  const lang = i18n.language === 'en' ? 'en' : 'zh'

  return (
    <StudioDialog open={open} onOpenChange={setOpen} title={t('exp_title')}>
      <div className="modal-head">
        <div className="modal-title">
          <Share size={14} style={{ color: 'var(--accent)' }} />
          <span>{t('exp_title')}</span>
        </div>
        <button type="button" className="icon-btn" onClick={() => setOpen(false)}>
          <X size={14} />
        </button>
      </div>

      <div className="modal-body">
        <StudioTabs.Root value={pane} onValueChange={(v) => setPane(v as typeof pane)}>
          <StudioTabs.List className="export-tabs">
            <StudioTabs.Trigger className="export-tab" value="figma">
              Figma MCP
            </StudioTabs.Trigger>
            <StudioTabs.Trigger className="export-tab" value="png">
              PNG {lang === 'zh' ? '高清图' : 'Retina'}
            </StudioTabs.Trigger>
            <StudioTabs.Trigger className="export-tab" value="svg">
              {lang === 'zh' ? '离线 SVG' : 'Offline SVG'}
            </StudioTabs.Trigger>
            <StudioTabs.Trigger className="export-tab" value="code">
              {lang === 'zh' ? '代码工程' : 'Code Project'}
            </StudioTabs.Trigger>
          </StudioTabs.List>

          <StudioTabs.Content value="figma" style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="select-tile active" style={{ cursor: 'default' }}>
              <div className="tile-head">
                <span>通道 1 · Figma 官方远程 MCP (mcp.figma.com)</span>
                <span className="tag accent">Phase 5 OAuth PKCE</span>
              </div>
              <div className="tile-desc">
                调用官方 <code>generate_figma_design</code> 输出可编辑 Figma 图层。
              </div>
              <div style={{ marginTop: 4 }}>
                <div className="opt-row">
                  <span style={{ color: 'var(--text-secondary)' }}>Starter 配额提醒</span>
                  <span className="tabular">14 / 20</span>
                </div>
                <div className="opt-meter-track">
                  <div className="opt-meter-fill" style={{ width: '70%' }} />
                </div>
              </div>
            </div>
          </StudioTabs.Content>

          <StudioTabs.Content value="png" style={{ marginTop: 12 }}>
            <div className="card-grid-3">
              <div className="select-tile"><div className="tile-head"><span>1x</span><span className="tabular">1280px</span></div></div>
              <div className="select-tile active"><div className="tile-head"><span>2x Retina</span><span className="tabular">2560px</span></div></div>
              <div className="select-tile"><div className="tile-head"><span>3x</span><span className="tabular">3840px</span></div></div>
            </div>
          </StudioTabs.Content>

          <StudioTabs.Content value="svg" style={{ marginTop: 12 }}>
            <div className="select-tile active">
              <div className="tile-head">
                <span>免认证离线矢量兜底</span>
                <span className="tag live">Zero Network</span>
              </div>
              <div className="tile-desc">将在 Phase 5 提取纯净矢量结构导出 .svg。</div>
            </div>
          </StudioTabs.Content>

          <StudioTabs.Content value="code" style={{ marginTop: 12 }}>
            <div className="diff-box">
              <div style={{ color: 'var(--text-muted)', marginBottom: 4 }}>
                src/components/Hero.tsx (导出预览 · 100% 剔除 data-fly-loc)
              </div>
              <div className="diff-del">- &lt;button data-fly-loc="Hero.tsx:38:8" className="btn"&gt;</div>
              <div className="diff-add">+ &lt;button className="btn bg-blue-600 text-white"&gt;</div>
            </div>
          </StudioTabs.Content>
        </StudioTabs.Root>
      </div>

      <div className="modal-foot">
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          Phase 1 类型契约已就绪 · 真实导出管线将在 Phase 5 交付
        </span>
        <button type="button" className="primary-btn" onClick={() => handleRunExport().catch(() => {})}>
          {lang === 'zh' ? '测试导出契约 (Phase 1 Stub)' : 'Run Stub Contract'}
        </button>
      </div>
    </StudioDialog>
  )
}
