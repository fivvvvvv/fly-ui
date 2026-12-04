import React, { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { StudioDialog } from '../../components/ui/StudioPrimitives'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

interface CommandPaletteModalProps {
  onFitStage: () => void
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({ onFitStage }) => {
  const { i18n } = useTranslation()
  const open = useWorkbenchStore((s) => s.cmdkOpen)
  const setOpen = useWorkbenchStore((s) => s.setCmdkOpen)
  const setLayout = useWorkbenchStore((s) => s.setLayout)
  const setExpandedPrdOpen = useWorkbenchStore((s) => s.setExpandedPrdOpen)
  const setSkillModalOpen = useWorkbenchStore((s) => s.setSkillModalOpen)
  const setExportModalOpen = useWorkbenchStore((s) => s.setExportModalOpen)
  const setSetupModalOpen = useWorkbenchStore((s) => s.setSetupModalOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const setTheme = useSettingsStore((s) => s.setTheme)
  const setLocale = useSettingsStore((s) => s.setLocale)
  const locale = useSettingsStore((s) => s.preferences.locale)
  const toggleCompanionVisible = useSettingsStore((s) => s.toggleCompanionVisible)

  const [query, setQuery] = useState('')
  const isZh = i18n.language === 'zh'

  const commands = useMemo(
    () => [
      {
        id: 'expand-prd',
        label: isZh
          ? '展开 760px 长篇 PRD / 提示词大编辑器'
          : 'Open 760px Expanded PRD Editor',
        kbd: '⌘⇧E',
        run: () => setExpandedPrdOpen(true),
      },
      {
        id: 'lay-dock',
        label: isZh
          ? '布局：Canvas Dock（满屏画布 + 底部宽坞）'
          : 'Layout: Canvas Dock (Full Canvas + Floating Dock)',
        kbd: '⌘1',
        run: () => setLayout('dock'),
      },
      {
        id: 'lay-split',
        label: isZh
          ? '布局：Studio Split（可拖拽宽度三栏）'
          : 'Layout: Studio Split (Resizable 3-Column)',
        kbd: '⌘2',
        run: () => setLayout('split'),
      },
      {
        id: 'lay-focus',
        label: isZh
          ? '布局：Dialogue Focus（宽幅长文构思模式）'
          : 'Layout: Dialogue Focus (Wide Briefing + Rail)',
        kbd: '⌘3',
        run: () => setLayout('focus'),
      },
      {
        id: 'fit-stage',
        label: isZh ? 'Canvas Stage：居中适应全部 Artboard' : 'Canvas Stage: Fit All Artboards',
        kbd: '⌘0',
        run: () => onFitStage(),
      },
      {
        id: 'theme-obsidian',
        label: isZh ? 'App Theme：冷黑曜石 (Obsidian)' : 'App Theme: Obsidian Dark',
        kbd: 'Theme',
        run: () => setTheme('obsidian'),
      },
      {
        id: 'theme-warm',
        label: isZh ? 'App Theme：暖炭灰 (Warm Charcoal)' : 'App Theme: Warm Charcoal',
        kbd: 'Theme',
        run: () => setTheme('warm'),
      },
      {
        id: 'theme-crystal',
        label: isZh ? 'App Theme：清透冰晶 (Crystal)' : 'App Theme: Daylight Crystal',
        kbd: 'Theme',
        run: () => setTheme('crystal'),
      },
      {
        id: 'theme-alabaster',
        label: isZh ? 'App Theme：暖雪花石膏 (Alabaster)' : 'App Theme: Warm Alabaster',
        kbd: 'Theme',
        run: () => setTheme('alabaster'),
      },
      {
        id: 'lang-toggle',
        label: isZh ? '切换界面语言为 English' : 'Switch Interface Language to 简体中文',
        kbd: 'i18n',
        run: () => setLocale(locale === 'zh' ? 'en' : 'zh'),
      },
      {
        id: 'toggle-pet',
        label: isZh
          ? '显示 / 隐藏像素伴侣（Studio Companion）'
          : 'Show / Hide Studio Companion',
        kbd: 'Pet',
        run: async () => {
          await toggleCompanionVisible()
          showToast(isZh ? '已切换 Studio Companion 显示状态' : 'Toggled Studio Companion')
        },
      },
      {
        id: 'setup',
        label: isZh ? '2 步连接 AI 模型与加密配置...' : '2-Step AI Model Setup & Preferences...',
        kbd: 'Key',
        run: () => setSetupModalOpen(true),
      },
      {
        id: 'skill',
        label: isZh ? '切换 Design Skill 基底...' : 'Switch Design Skill Base...',
        kbd: 'Skill',
        run: () => setSkillModalOpen(true),
      },
      {
        id: 'export',
        label: isZh ? '打开统一导出中心' : 'Open Unified Export Center',
        kbd: 'Export',
        run: () => setExportModalOpen(true),
      },
    ],
    [
      isZh,
      locale,
      onFitStage,
      setExpandedPrdOpen,
      setExportModalOpen,
      setLayout,
      setLocale,
      setSetupModalOpen,
      setSkillModalOpen,
      setTheme,
      showToast,
      toggleCompanionVisible,
    ],
  )

  const filtered = commands.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()))

  return (
    <StudioDialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (!v) setQuery('')
      }}
      title="Command Palette"
      maxWidthClass="narrow"
    >
      <input
        className="cmdk-input"
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={
          isZh
            ? '输入命令：切换布局、切换 App Theme、展开 PRD 写作、切换伴侣...'
            : 'Type a command: layout, App Theme, PRD editor, Studio Companion...'
        }
      />
      <div className="cmdk-list">
        {filtered.map((cmd) => (
          <button
            key={cmd.id}
            type="button"
            className="cmdk-item"
            onClick={() => {
              setOpen(false)
              setQuery('')
              cmd.run()
            }}
          >
            <span>{cmd.label}</span>
            <span className="kbd">{cmd.kbd}</span>
          </button>
        ))}
      </div>
    </StudioDialog>
  )
}
