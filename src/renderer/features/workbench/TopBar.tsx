import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Columns3,
  FolderPlus,
  LayoutPanelTop,
  Loader2,
  MessageSquareText,
  MousePointer2,
  Palette,
  PanelLeft,
  PanelRight,
  Play,
  Search,
  Settings,
  ShieldAlert,
  Square,
  SquareDashedMousePointer,
  Upload,
} from 'lucide-react'
import {
  APP_THEME_METADATA,
  APP_THEMES,
  type ViewportPreset,
  type WorkbenchLayout,
} from '@shared/constants/workbench'
import type { CanvasToolMode } from '@shared/types/domain'
import { SegmentedControl, StudioPopover } from '../../components/ui/StudioPrimitives'
import { useAgentStore } from '../../stores/useAgentStore'
import { useCanvasStore } from '../../stores/useCanvasStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { deriveRunPillSummary } from '../../utils/runObservability'
import { formatShortcut, isMacPlatform } from '../../utils/shortcuts'

interface TopBarProps {
  onFitStage: () => void
}

export const TopBar: React.FC<TopBarProps> = ({ onFitStage }) => {
  const { t, i18n } = useTranslation()
  const [themePopoverOpen, setThemePopoverOpen] = useState(false)
  const [projectPopoverOpen, setProjectPopoverOpen] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const currentProject = useProjectStore((s) => s.currentProject)
  const recentProjects = useProjectStore((s) => s.recentProjects)
  const openProject = useProjectStore((s) => s.openProject)
  const repoDevStatus = useProjectStore((s) => s.repoDevStatus)
  const startRepoDev = useProjectStore((s) => s.startRepoDev)
  const stopRepoDev = useProjectStore((s) => s.stopRepoDev)

  const isGenerating = useAgentStore((s) => s.isGenerating)
  const activeRunTrace = useAgentStore((s) => s.activeRunTrace)
  const liveStatusMessage = useAgentStore((s) => s.liveStatusMessage)
  const liveStatusMessageEn = useAgentStore((s) => s.liveStatusMessageEn)
  const messages = useAgentStore((s) => s.messages)
  const briefDraft = useAgentStore((s) => s.briefDraft)
  const pendingPermissions = useAgentStore((s) => s.pendingPermissions)
  const lastCompletedAt = useAgentStore((s) => s.lastCompletedAt)

  const layout = useWorkbenchStore((s) => s.layout)
  const leftDrawerOpen = useWorkbenchStore((s) => s.leftDrawerOpen)
  const splitLeftOpen = useWorkbenchStore((s) => s.splitLeftOpen)
  const rightInspectorOpen = useWorkbenchStore((s) => s.rightInspectorOpen)
  const setLayout = useWorkbenchStore((s) => s.setLayout)
  const toggleLeftPanel = useWorkbenchStore((s) => s.toggleLeftPanel)
  const revealFlowPanel = useWorkbenchStore((s) => s.revealFlowPanel)
  const setRightInspectorOpen = useWorkbenchStore((s) => s.setRightInspectorOpen)
  const setCmdkOpen = useWorkbenchStore((s) => s.setCmdkOpen)
  const setNewProjectModalOpen = useWorkbenchStore((s) => s.setNewProjectModalOpen)
  const setSetupModalOpen = useWorkbenchStore((s) => s.setSetupModalOpen)
  const setExportModalOpen = useWorkbenchStore((s) => s.setExportModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const zoom = useCanvasStore((s) => s.zoom)
  const viewportPreset = useCanvasStore((s) => s.viewportPreset)
  const setViewportPreset = useCanvasStore((s) => s.setViewportPreset)
  const canvasToolMode = useCanvasStore((s) => s.canvasToolMode)
  const setCanvasToolMode = useCanvasStore((s) => s.setCanvasToolMode)

  const preferences = useSettingsStore((s) => s.preferences)
  const platform = useSettingsStore((s) => s.runtime.platform)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const setLocale = useSettingsStore((s) => s.setLocale)

  const leftActive =
    layout === 'dock' ? leftDrawerOpen : layout === 'split' ? splitLeftOpen : true
  const isMac = isMacPlatform(platform)

  useEffect(() => {
    if (isGenerating) {
      setNowMs(Date.now())
      const timer = setInterval(() => {
        setNowMs(Date.now())
      }, 1000)
      return () => clearInterval(timer)
    }
    if (lastCompletedAt) {
      const now = Date.now()
      const remainingMs = lastCompletedAt + 12_500 - now
      if (remainingMs <= 0) return
      setNowMs(now)
      const timer = setTimeout(() => {
        setNowMs(Date.now())
      }, remainingMs)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [isGenerating, lastCompletedAt])

  const runPill = deriveRunPillSummary({
    isGenerating,
    activeRunTrace,
    liveStatusMessage,
    liveStatusMessageEn,
    messages,
    briefDraft,
    pendingPermissions,
    locale: i18n.language,
    nowMs,
    lastCompletedAt,
  })

  return (
    <header className="topbar" data-testid="workbench-topbar">
      <div className="topbar-left">
        {isMac && <div className="macos-traffic-spacer" aria-hidden="true" />}

        <button
          type="button"
          className={`icon-btn ${leftActive ? 'active' : ''}`}
          aria-label={t('aria_toggle_left')}
          title={`${t('aria_toggle_left')} (${formatShortcut(platform, 'mod+[')})`}
          onClick={toggleLeftPanel}
          data-testid="toggle-left-btn"
        >
          <PanelLeft size={15} />
        </button>

        <StudioPopover.Root open={projectPopoverOpen} onOpenChange={setProjectPopoverOpen}>
          <StudioPopover.Trigger asChild>
            <button
              type="button"
              className="project-chip no-drag"
              title={currentProject?.rootPath}
              data-testid="project-switcher-trigger"
            >
              <span className="project-chip-name">{currentProject?.name ?? 'Kino Audio Studio'}</span>
              <span className="project-badge">
                {currentProject?.mode === 'repo' ? t('badge_repo') : t('badge_standalone')}
              </span>
              <span className="project-chip-caret" aria-hidden="true">▾</span>
            </button>
          </StudioPopover.Trigger>
          <StudioPopover.Portal>
            <StudioPopover.Content
              align="start"
              sideOffset={8}
              className="optical-popover"
              style={{ width: 320, padding: 8, gap: 4 }}
              data-testid="project-switcher-popover"
            >
              <div className="opt-section-label" style={{ padding: '2px 6px 4px' }}>
                {t('proj_recent_title')}
              </div>
              {recentProjects.map((proj) => {
                const isActive = proj.id === currentProject?.id
                return (
                  <button
                    key={proj.id}
                    type="button"
                    className={`cmdk-item ${isActive ? 'active' : ''}`}
                    style={{
                      padding: '6px 8px',
                      alignItems: 'center',
                      gap: 8,
                      background: isActive ? 'var(--accent-soft)' : undefined,
                    }}
                    onClick={() => {
                      setProjectPopoverOpen(false)
                      if (!isActive) {
                        openProject(proj.id)
                          .then(() => showToast(t('toast_project_opened', { name: proj.name })))
                          .catch(() => {})
                      }
                    }}
                    data-testid={`project-item-${proj.id}`}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 500,
                          color: 'var(--text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: '100%',
                        }}
                      >
                        {proj.name}
                      </span>
                      <span
                        className="mono"
                        style={{
                          fontSize: 10,
                          color: 'var(--text-muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: '100%',
                        }}
                      >
                        {proj.rootPath}
                      </span>
                    </div>
                    {isActive && <Check size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                  </button>
                )
              })}

              <div className="opt-divider" />

              <button
                type="button"
                className="cmdk-item"
                style={{ padding: '6px 8px', color: 'var(--accent)', fontWeight: 500 }}
                onClick={() => {
                  setProjectPopoverOpen(false)
                  setNewProjectModalOpen(true)
                }}
                data-testid="new-project-open-btn"
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <FolderPlus size={13} />
                  <span>{t('proj_new_btn')}</span>
                </span>
              </button>
            </StudioPopover.Content>
          </StudioPopover.Portal>
        </StudioPopover.Root>
      </div>

      <div className="topbar-center">
        <SegmentedControl<WorkbenchLayout>
          className="topbar-layout-seg"
          ariaLabel={t('aria_layout_modes')}
          value={layout}
          onChange={setLayout}
          options={[
            {
              value: 'dock',
              label: t('lay_dock'),
              title: `Canvas Dock (${formatShortcut(platform, 'mod+1')})`,
              icon: <LayoutPanelTop size={12} />,
            },
            {
              value: 'split',
              label: t('lay_split'),
              title: `Studio Split (${formatShortcut(platform, 'mod+2')})`,
              icon: <Columns3 size={12} />,
            },
            {
              value: 'focus',
              label: t('lay_focus'),
              title: `Dialogue Focus (${formatShortcut(platform, 'mod+3')})`,
              icon: <MessageSquareText size={12} />,
            },
          ]}
        />

        <div className="divider-v" />

        <SegmentedControl<ViewportPreset>
          className="topbar-viewport-seg"
          ariaLabel={t('aria_viewport_preset')}
          value={viewportPreset}
          onChange={setViewportPreset}
          options={[
            { value: 'desktop', label: t('vp_desktop') },
            { value: 'tablet', label: t('vp_tablet') },
            { value: 'mobile', label: t('vp_mobile') },
          ]}
        />

        <div className="divider-v" />

        <SegmentedControl<CanvasToolMode>
          className="topbar-tool-seg"
          testId="canvas-tool-mode-control"
          iconOnly
          ariaLabel={t('aria_canvas_tool_mode')}
          value={canvasToolMode}
          onChange={(nextMode) => {
            setCanvasToolMode(nextMode)
            showToast(t(nextMode === 'marquee' ? 'toast_marquee_mode_on' : 'toast_marquee_mode_off'))
          }}
          options={[
            {
              value: 'select',
              label: t('tool_select'),
              title: t('tool_select_title'),
              ariaLabel: t('tool_select_title'),
              icon: <MousePointer2 size={13} />,
            },
            {
              value: 'marquee',
              label: `${t('tool_marquee')} (M)`,
              title: t('tool_marquee_title'),
              ariaLabel: t('tool_marquee_title'),
              icon: <SquareDashedMousePointer size={13} />,
            },
          ]}
        />
      </div>

      <div className="topbar-right">
        {runPill && (
          <button
            type="button"
            className={`topbar-run-pill tone-${runPill.tone} no-drag`}
            aria-label={t('run_pill_aria')}
            title={t('run_pill_tooltip')}
            onClick={() =>
              revealFlowPanel({
                focusRunId: runPill.focusRunId ?? null,
                focusTarget: runPill.focusTarget,
              })
            }
            data-testid="topbar-run-pill"
            data-status={runPill.tone}
            data-kind={runPill.kind}
          >
            {runPill.tone === 'running' ? (
              <Loader2 size={12} className="run-spin" style={{ flexShrink: 0 }} />
            ) : runPill.tone === 'error' ? (
              <AlertCircle size={12} style={{ flexShrink: 0 }} />
            ) : runPill.tone === 'warn' ? (
              <AlertTriangle size={12} style={{ flexShrink: 0 }} />
            ) : (
              <CheckCircle2 size={12} style={{ flexShrink: 0 }} />
            )}
            <span className="topbar-run-pill-label">{runPill.label}</span>
            {runPill.elapsedLabel && (
              <span className="topbar-run-pill-time tabular">{runPill.elapsedLabel}</span>
            )}
          </button>
        )}

        {currentProject?.mode === 'repo' && (
          <div className="repo-dev-pill no-drag" data-testid="repo-dev-controls">
            <span
              className={`repo-dev-dot ${
                repoDevStatus?.status === 'running'
                  ? 'live'
                  : repoDevStatus?.status === 'awaiting-approval' ||
                      repoDevStatus?.status === 'starting'
                    ? 'warn'
                    : repoDevStatus?.status === 'denied' || repoDevStatus?.status === 'error'
                      ? 'danger'
                      : ''
              }`}
            />
            {repoDevStatus?.status === 'running' ||
            repoDevStatus?.status === 'awaiting-approval' ||
            repoDevStatus?.status === 'starting' ? (
              <>
                <span>
                  {repoDevStatus.status === 'running'
                    ? t('repo_dev_running')
                    : t('repo_dev_starting')}
                </span>
                <button
                  type="button"
                  className="ab-btn"
                  style={{ height: 20, padding: '0 6px' }}
                  onClick={() => {
                    stopRepoDev()
                      .then(() => showToast(t('toast_repo_dev_stopped')))
                      .catch(() => {})
                  }}
                  data-testid="repo-dev-stop-btn"
                >
                  <Square size={9} />
                  <span>{t('repo_dev_stop_btn')}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="ghost-btn"
                style={{ height: 20, padding: '0 4px', fontSize: 11 }}
                onClick={() => {
                  startRepoDev()
                    .then((res) => {
                      if (!res) return
                      if (res.status === 'running') {
                        showToast(t('toast_repo_dev_started'))
                      } else if (res.status === 'denied') {
                        showToast(t('toast_repo_dev_denied'))
                      } else if (res.status === 'error') {
                        showToast(t('repo_dev_error', { reason: res.error ?? t('err_unknown') }))
                      }
                    })
                    .catch(() => {})
                }}
                data-testid="repo-dev-start-btn"
              >
                <Play size={10} />
                <span>{t('repo_dev_start_btn')}</span>
              </button>
            )}
          </div>
        )}

        {preferences.trustMode && (
          <button
            type="button"
            className="trust-topbar-badge no-drag"
            title={t('topbar_trust_mode_title')}
            onClick={() => setSetupModalOpen(true)}
            data-testid="trust-mode-badge"
          >
            <ShieldAlert size={12} />
            <span>{t('topbar_trust_mode_badge')}</span>
          </button>
        )}

        <button
          type="button"
          className="ghost-btn tabular"
          title={`${t('fit_stage')} (${formatShortcut(platform, 'mod+0')})`}
          onClick={onFitStage}
          data-testid="zoom-reset-btn"
        >
          {Math.round(zoom * 100)}%
        </button>

        <StudioPopover.Root open={themePopoverOpen} onOpenChange={setThemePopoverOpen}>
          <StudioPopover.Trigger asChild>
            <button
              type="button"
              className="outline-btn"
              title={t('aria_app_theme')}
              aria-label={t('aria_app_theme')}
              style={{ padding: '0 8px' }}
              data-testid="theme-popover-trigger"
            >
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: APP_THEME_METADATA[preferences.theme].swatch,
                  border: '1px solid var(--border-strong)',
                }}
              />
              <Palette size={12} style={{ color: 'var(--text-secondary)' }} />
            </button>
          </StudioPopover.Trigger>
          <StudioPopover.Portal>
            <StudioPopover.Content
              align="end"
              sideOffset={8}
              className="optical-popover"
              style={{ width: 220, padding: 8, gap: 4 }}
            >
              <div className="opt-section-label" style={{ padding: '2px 6px 4px' }}>
                {t('aria_app_theme')}
              </div>
              {APP_THEMES.map((th) => {
                const meta = APP_THEME_METADATA[th]
                return (
                  <button
                    key={th}
                    type="button"
                    className={`cmdk-item ${preferences.theme === th ? 'active' : ''}`}
                    style={{
                      padding: '6px 8px',
                      background: preferences.theme === th ? 'var(--accent-soft)' : undefined,
                    }}
                    onClick={() => {
                      setTheme(th)
                      setThemePopoverOpen(false)
                    }}
                    data-testid={`quick-theme-${th}`}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: '50%',
                          background: meta.swatch,
                          border: '1px solid var(--border-strong)',
                        }}
                      />
                      <span>{t(meta.labelKey)}</span>
                    </span>
                    {preferences.theme === th && (
                      <span style={{ color: 'var(--accent)', fontSize: 11 }}>✓</span>
                    )}
                  </button>
                )
              })}
            </StudioPopover.Content>
          </StudioPopover.Portal>
        </StudioPopover.Root>

        <button
          type="button"
          className="outline-btn topbar-lang-btn"
          title={t('cmdk_lang_toggle')}
          aria-label={t('cmdk_lang_toggle')}
          onClick={() => setLocale(preferences.locale === 'zh' ? 'en' : 'zh')}
          data-testid="lang-toggle-btn"
        >
          {preferences.locale === 'zh' ? '中文' : 'EN'}
        </button>

        <button
          type="button"
          className="outline-btn topbar-cmdk-btn"
          title={`${t('cmd_palette_title')} (${formatShortcut(platform, 'mod+k')})`}
          aria-label={t('cmd_palette_title')}
          onClick={() => setCmdkOpen(true)}
          data-testid="cmdk-trigger"
        >
          <Search size={12} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
          <span className="kbd">{formatShortcut(platform, 'mod+k')}</span>
        </button>

        <button
          type="button"
          className="primary-btn topbar-export-btn"
          title={t('btn_export')}
          aria-label={t('btn_export')}
          onClick={() => setExportModalOpen(true)}
          data-testid="open-export-btn"
        >
          <Upload size={13} />
          <span>{t('btn_export')}</span>
        </button>

        <button
          type="button"
          className={`icon-btn ${rightInspectorOpen ? 'active' : ''}`}
          aria-label={t('aria_toggle_right')}
          title={`${t('aria_toggle_right')} (${formatShortcut(platform, 'mod+]')})`}
          onClick={() => setRightInspectorOpen(!rightInspectorOpen)}
          data-testid="toggle-right-btn"
        >
          <PanelRight size={15} />
        </button>

        <button
          type="button"
          className="icon-btn"
          aria-label={t('aria_open_settings')}
          title={t('setup_title')}
          onClick={() => setSetupModalOpen(true)}
          data-testid="open-settings-btn"
        >
          <Settings size={15} />
        </button>

        {!isMac && <div className="win-controls-spacer" aria-hidden="true" />}
      </div>
    </header>
  )
}
