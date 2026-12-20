import React, { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { StudioDialog } from '../../components/ui/StudioPrimitives'
import { useCanvasStore } from '../../stores/useCanvasStore'
import { useHistoryStore } from '../../stores/useHistoryStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { formatShortcut } from '../../utils/shortcuts'

interface CommandPaletteModalProps {
  onFitStage: () => void
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({ onFitStage }) => {
  const { t } = useTranslation()
  const open = useWorkbenchStore((s) => s.cmdkOpen)
  const setOpen = useWorkbenchStore((s) => s.setCmdkOpen)
  const setLayout = useWorkbenchStore((s) => s.setLayout)
  const setExpandedPrdOpen = useWorkbenchStore((s) => s.setExpandedPrdOpen)
  const setSkillModalOpen = useWorkbenchStore((s) => s.setSkillModalOpen)
  const setNewProjectModalOpen = useWorkbenchStore((s) => s.setNewProjectModalOpen)
  const setExportModalOpen = useWorkbenchStore((s) => s.setExportModalOpen)
  const setSetupModalOpen = useWorkbenchStore((s) => s.setSetupModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const setTheme = useSettingsStore((s) => s.setTheme)
  const setLocale = useSettingsStore((s) => s.setLocale)
  const locale = useSettingsStore((s) => s.preferences.locale)
  const companionVisible = useSettingsStore((s) => s.preferences.companionVisible)
  const platform = useSettingsStore((s) => s.runtime.platform)
  const toggleCompanionVisible = useSettingsStore((s) => s.toggleCompanionVisible)

  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const commands = useMemo(
    () => [
      {
        id: 'expand-prd',
        label: t('cmdk_expand_prd'),
        kbd: formatShortcut(platform, 'mod+shift+e'),
        run: () => setExpandedPrdOpen(true),
      },
      {
        id: 'lay-dock',
        label: t('cmdk_lay_dock'),
        kbd: formatShortcut(platform, 'mod+1'),
        run: () => setLayout('dock'),
      },
      {
        id: 'lay-split',
        label: t('cmdk_lay_split'),
        kbd: formatShortcut(platform, 'mod+2'),
        run: () => setLayout('split'),
      },
      {
        id: 'lay-focus',
        label: t('cmdk_lay_focus'),
        kbd: formatShortcut(platform, 'mod+3'),
        run: () => setLayout('focus'),
      },
      {
        id: 'fit-stage',
        label: t('cmdk_fit_stage'),
        kbd: formatShortcut(platform, 'mod+0'),
        run: () => onFitStage(),
      },
      {
        id: 'toggle-marquee',
        label: t('cmdk_toggle_marquee'),
        kbd: 'M',
        run: () => {
          useCanvasStore.getState().toggleCanvasToolMode()
          const next = useCanvasStore.getState().canvasToolMode
          showToast(t(next === 'marquee' ? 'toast_marquee_mode_on' : 'toast_marquee_mode_off'))
        },
      },
      {
        id: 'undo',
        label: t('cmdk_undo'),
        kbd: formatShortcut(platform, 'mod+z'),
        run: () => {
          useHistoryStore
            .getState()
            .undo()
            .then((ok) => {
              if (ok) showToast(t('toast_undone'))
            })
            .catch(() => {})
        },
      },
      {
        id: 'redo',
        label: t('cmdk_redo'),
        kbd: formatShortcut(platform, 'mod+shift+z'),
        run: () => {
          useHistoryStore
            .getState()
            .redo()
            .then((ok) => {
              if (ok) showToast(t('toast_redone'))
            })
            .catch(() => {})
        },
      },
      {
        id: 'theme-obsidian',
        label: t('cmdk_theme_obsidian'),
        kbd: 'Theme',
        run: () => setTheme('obsidian'),
      },
      {
        id: 'theme-warm',
        label: t('cmdk_theme_warm'),
        kbd: 'Theme',
        run: () => setTheme('warm'),
      },
      {
        id: 'theme-crystal',
        label: t('cmdk_theme_crystal'),
        kbd: 'Theme',
        run: () => setTheme('crystal'),
      },
      {
        id: 'theme-alabaster',
        label: t('cmdk_theme_alabaster'),
        kbd: 'Theme',
        run: () => setTheme('alabaster'),
      },
      {
        id: 'lang-toggle',
        label: t('cmdk_lang_toggle'),
        kbd: 'i18n',
        run: () => setLocale(locale === 'zh' ? 'en' : 'zh'),
      },
      {
        id: 'toggle-companion',
        label: t('cmdk_toggle_companion'),
        kbd: 'Companion',
        run: async () => {
          await toggleCompanionVisible()
          showToast(
            !companionVisible
              ? t('toast_companion_shown')
              : t('toast_companion_hidden', { shortcut: formatShortcut(platform, 'mod+k') }),
          )
        },
      },
      {
        id: 'new-project',
        label: t('cmdk_new_project'),
        kbd: 'Project',
        run: () => setNewProjectModalOpen(true),
      },
      {
        id: 'setup',
        label: t('cmdk_setup'),
        kbd: 'Key',
        run: () => setSetupModalOpen(true),
      },
      {
        id: 'skill',
        label: t('cmdk_skill'),
        kbd: 'Skill',
        run: () => setSkillModalOpen(true),
      },
      {
        id: 'export',
        label: t('cmdk_export'),
        kbd: 'Export',
        run: () => setExportModalOpen(true),
      },
    ],
    [
      companionVisible,
      locale,
      onFitStage,
      platform,
      setExpandedPrdOpen,
      setExportModalOpen,
      setLayout,
      setLocale,
      setNewProjectModalOpen,
      setSetupModalOpen,
      setSkillModalOpen,
      setTheme,
      showToast,
      t,
      toggleCompanionVisible,
    ],
  )

  const filtered = commands.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()))

  const executeIndex = (idx: number) => {
    const cmd = filtered[idx]
    if (!cmd) return
    setOpen(false)
    setQuery('')
    setActiveIndex(0)
    cmd.run()
  }

  return (
    <StudioDialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        setActiveIndex(0)
        if (!v) setQuery('')
      }}
      title="Command Palette"
      maxWidthClass="narrow"
    >
      <input
        className="cmdk-input"
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setActiveIndex(0)
        }}
        placeholder={t('cmdk_ph')}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActiveIndex((i) =>
              filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0,
            )
          } else if (e.key === 'Enter') {
            e.preventDefault()
            executeIndex(activeIndex)
          }
        }}
        data-testid="cmdk-input"
      />
      <div className="cmdk-list">
        {filtered.map((cmd, idx) => (
          <button
            key={cmd.id}
            type="button"
            className={`cmdk-item ${idx === activeIndex ? 'active' : ''}`}
            onMouseEnter={() => setActiveIndex(idx)}
            onClick={() => executeIndex(idx)}
            data-testid={`cmdk-item-${cmd.id}`}
          >
            <span>{cmd.label}</span>
            <span className="kbd">{cmd.kbd}</span>
          </button>
        ))}
      </div>
    </StudioDialog>
  )
}
