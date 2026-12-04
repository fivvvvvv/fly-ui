import React from 'react'
import { useTranslation } from 'react-i18next'
import {
  Columns3,
  LayoutPanelTop,
  MessageSquareText,
  Palette,
  PanelLeft,
  PanelRight,
  Settings,
  Upload,
} from 'lucide-react'
import {
  APP_THEMES,
  type AppTheme,
  type ViewportPreset,
  type WorkbenchLayout,
} from '@shared/constants/workbench'
import { SegmentedControl, StudioPopover } from '../../components/ui/StudioPrimitives'
import { useCanvasStore } from '../../stores/useCanvasStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

interface TopBarProps {
  onFitStage: () => void
}

const THEME_SWATCHES: Record<AppTheme, string> = {
  obsidian: '#0E0E11',
  warm: '#1B1B19',
  crystal: '#E8EEF6',
  alabaster: '#EBE6DC',
}

export const TopBar: React.FC<TopBarProps> = ({ onFitStage }) => {
  const { t } = useTranslation()
  const [themePopoverOpen, setThemePopoverOpen] = React.useState(false)
  const currentProject = useProjectStore((s) => s.currentProject)

  const layout = useWorkbenchStore((s) => s.layout)
  const leftDrawerOpen = useWorkbenchStore((s) => s.leftDrawerOpen)
  const splitLeftOpen = useWorkbenchStore((s) => s.splitLeftOpen)
  const rightInspectorOpen = useWorkbenchStore((s) => s.rightInspectorOpen)
  const setLayout = useWorkbenchStore((s) => s.setLayout)
  const toggleLeftPanel = useWorkbenchStore((s) => s.toggleLeftPanel)
  const setRightInspectorOpen = useWorkbenchStore((s) => s.setRightInspectorOpen)
  const setCmdkOpen = useWorkbenchStore((s) => s.setCmdkOpen)
  const setSetupModalOpen = useWorkbenchStore((s) => s.setSetupModalOpen)
  const setExportModalOpen = useWorkbenchStore((s) => s.setExportModalOpen)

  const zoom = useCanvasStore((s) => s.zoom)
  const viewportPreset = useCanvasStore((s) => s.viewportPreset)
  const setViewportPreset = useCanvasStore((s) => s.setViewportPreset)

  const preferences = useSettingsStore((s) => s.preferences)
  const platform = useSettingsStore((s) => s.runtime.platform)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const setLocale = useSettingsStore((s) => s.setLocale)

  const leftActive =
    layout === 'dock' ? leftDrawerOpen : layout === 'split' ? splitLeftOpen : true

  const themeLabels: Record<AppTheme, string> = {
    obsidian: t('theme_obsidian'),
    warm: t('theme_warm'),
    crystal: t('theme_crystal'),
    alabaster: t('theme_alabaster'),
  }

  return (
    <header className="topbar" data-testid="workbench-topbar">
      <div className="topbar-left">
        {platform === 'darwin' && <div className="macos-traffic-spacer" aria-hidden="true" />}

        <button
          type="button"
          className={`icon-btn ${leftActive ? 'active' : ''}`}
          title="Toggle Flow Drawer / Sidebar (⌘[)"
          onClick={toggleLeftPanel}
          data-testid="toggle-left-btn"
        >
          <PanelLeft size={15} />
        </button>

        <button
          type="button"
          className="project-chip no-drag"
          onClick={() => setCmdkOpen(true)}
          title={currentProject?.rootPath}
        >
          <span>{currentProject?.name ?? 'Kino Audio Studio'}</span>
          <span className="project-badge">
            {currentProject?.mode === 'repo' ? t('badge_repo') : t('badge_standalone')}
          </span>
          <span style={{ opacity: 0.5, fontSize: 10 }}>▾</span>
        </button>
      </div>

      <div className="topbar-center">
        <SegmentedControl<WorkbenchLayout>
          ariaLabel="Workbench Layout Modes"
          value={layout}
          onChange={setLayout}
          options={[
            {
              value: 'dock',
              label: t('lay_dock'),
              title: 'Canvas Dock (⌘1)',
              icon: <LayoutPanelTop size={13} />,
            },
            {
              value: 'split',
              label: t('lay_split'),
              title: 'Studio Split (⌘2)',
              icon: <Columns3 size={13} />,
            },
            {
              value: 'focus',
              label: t('lay_focus'),
              title: 'Dialogue Focus (⌘3)',
              icon: <MessageSquareText size={13} />,
            },
          ]}
        />

        <div className="divider-v" />

        <SegmentedControl<ViewportPreset>
          ariaLabel="Viewport Preset"
          value={viewportPreset}
          onChange={setViewportPreset}
          options={[
            { value: 'desktop', label: t('vp_desktop') },
            { value: 'tablet', label: t('vp_tablet') },
            { value: 'mobile', label: t('vp_mobile') },
          ]}
        />
      </div>

      <div className="topbar-right">
        <button
          type="button"
          className="ghost-btn tabular"
          title={`${t('fit_stage')} (⌘0)`}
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
              title="App Theme"
              style={{ padding: '0 8px' }}
              data-testid="theme-popover-trigger"
            >
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: THEME_SWATCHES[preferences.theme],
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
                App Theme
              </div>
              {APP_THEMES.map((th) => (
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
                        background: THEME_SWATCHES[th],
                        border: '1px solid var(--border-strong)',
                      }}
                    />
                    <span>{themeLabels[th]}</span>
                  </span>
                  {preferences.theme === th && (
                    <span style={{ color: 'var(--accent)', fontSize: 11 }}>✓</span>
                  )}
                </button>
              ))}
            </StudioPopover.Content>
          </StudioPopover.Portal>
        </StudioPopover.Root>

        <button
          type="button"
          className="outline-btn"
          style={{ padding: '0 8px', fontSize: 11 }}
          onClick={() => setLocale(preferences.locale === 'zh' ? 'en' : 'zh')}
          data-testid="lang-toggle-btn"
        >
          {preferences.locale === 'zh' ? 'EN / 中文' : '中文 / EN'}
        </button>

        <button
          type="button"
          className="outline-btn"
          title="Command Palette (⌘K)"
          onClick={() => setCmdkOpen(true)}
          data-testid="cmdk-trigger"
        >
          <span style={{ color: 'var(--text-secondary)' }}>{t('cmd_search')}</span>
          <span className="kbd">⌘K</span>
        </button>

        <button
          type="button"
          className="primary-btn"
          onClick={() => setExportModalOpen(true)}
        >
          <Upload size={13} />
          <span>{t('btn_export')}</span>
        </button>

        <button
          type="button"
          className={`icon-btn ${rightInspectorOpen ? 'active' : ''}`}
          title="Toggle Inspector (⌘])"
          onClick={() => setRightInspectorOpen(!rightInspectorOpen)}
          data-testid="toggle-right-btn"
        >
          <PanelRight size={15} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title={t('setup_title')}
          onClick={() => setSetupModalOpen(true)}
          data-testid="open-settings-btn"
        >
          <Settings size={15} />
        </button>
      </div>
    </header>
  )
}
