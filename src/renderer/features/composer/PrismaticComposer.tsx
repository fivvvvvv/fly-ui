import React, { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowUp,
  FastForward,
  FileUp,
  Loader2,
  Maximize2,
  Plus,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react'
import { computeMcpQuotaStats } from '@shared/utils/workbenchMath'
import {
  StudioContextMenu,
  StudioDropdownMenu,
  StudioPopover,
} from '../../components/ui/StudioPrimitives'
import { useAgentStore } from '../../stores/useAgentStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { attachSelectedFiles } from '../../utils/attachments'
import { createThrottledPrismUpdater } from '../../utils/prismPointer'
import { deriveComposerProgressText } from '../../utils/runObservability'
import { formatShortcut } from '../../utils/shortcuts'
import { AttachmentChipsList } from './AttachmentChipsList'
import { StudioCompanion } from './StudioCompanion'

const SAMPLE_LONG_PRD_BY_LOCALE = {
  zh: `# Kino Audio Studio 官网改版 PRD（完整需求）

## 1. 目标用户与调性
- 目标群体：独立播客主理人、播客剪辑师、声音设计师。
- 视觉调性：克制精密的瑞士编辑排版 + 专业硬件仪器秩序感；拒绝千篇一律的紫蓝渐变、避免浮夸 3D 球体。
- 同时交付两套 Variant：v1 温暖纸感日间版（用于品牌官网首发），v2 暗房低眩光版（面向深夜混音用户）。

## 2. 首屏结构与信息层级
1. 顶部极简导航：Brand Mark + 3 个核心入口（工作流 / 音频引擎 / 定价）。
2. Hero 区域：
   - 版本徽章（Studio Release 2.4 · 无损多轨实时剪辑）
   - 极具力量感的一句话主标 + 两行克制价值说明
   - 主次双按钮（免费下载桌面端 + 听一段母带对比）
3. 交互式声学规格 Tabs：支持切换「声学指标 / 多轨延迟 / 导出规格」，下方双栏卡片展示动态响度指标（-16.0 LUFS）与实时延迟（0.8 ms）。

## 3. 验收与导出约束
- 所有数值统一采用等宽数字 tabular-nums；
- 移动端 340px 视口不可出现横向滚动条与按钮文字折行溢出；
- 完成后经 Figma 官方 MCP 输出带 Auto Layout 的可编辑画框。`,
  en: `# Kino Audio Studio Landing Revamp PRD (Full Spec)

## 1. Audience & Aesthetic Direction
- Target users: independent podcasters, dialogue editors, and sound designers.
- Aesthetic posture: restrained Swiss editorial typography + hardware studio discipline; no cliché purple gradients or bloated 3D orbs.
- Deliver two parallel Variants: v1 Editorial Paper Daylight (launch homepage) and v2 Darkroom Low-Glare (late-night mastering).

## 2. Above-the-Fold Hierarchy
1. Minimal Top Bar: Brand Mark + 3 concise links (Workflow / Engine / Pricing).
2. Hero Block:
   - Version pill (Studio Release 2.4 · Lossless Multitrack Editing)
   - High-contrast single headline + two restrained value lines
   - Primary + secondary CTA buttons (Download Desktop + Listen A/B Master)
3. Interactive Acoustic Spec Tabs: Acoustics / Latency / Export Spec, backed by two tabular-nums cards (-16.0 LUFS loudness and 0.8 ms roundtrip).

## 3. Acceptance & Export Constraints
- Force tabular-nums across every numeric indicator and metric;
- Zero horizontal overflow or button label wrapping on 340px Mobile viewport;
- Export editable Figma Auto Layout layers via Figma Official MCP.`,
} as const

export function getSampleLongPrd(locale: string): string {
  return locale === 'en' ? SAMPLE_LONG_PRD_BY_LOCALE.en : SAMPLE_LONG_PRD_BY_LOCALE.zh
}

export const PrismaticComposer: React.FC = () => {
  const { t, i18n } = useTranslation()
  const prismRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const currentProject = useProjectStore((s) => s.currentProject)
  const installedSkills = useSettingsStore((s) => s.installedSkills)
  const cdpAuditEnabled = useSettingsStore((s) => s.preferences.cdpAuditEnabled)
  const cdpAuditMaxRounds = useSettingsStore((s) => s.preferences.cdpAuditMaxRounds ?? 1)
  const companionVisible = useSettingsStore((s) => s.preferences.companionVisible)
  const companionSpecies = useSettingsStore((s) => s.preferences.companionSpecies)
  const platform = useSettingsStore((s) => s.runtime.platform)
  const toggleCdpAudit = useSettingsStore((s) => s.toggleCdpAudit)
  const toggleCompanionVisible = useSettingsStore((s) => s.toggleCompanionVisible)
  const cycleCompanionSpecies = useSettingsStore((s) => s.cycleCompanionSpecies)
  const modelRoutes = useSettingsStore((s) => s.modelRoutes)
  const mcpServers = useSettingsStore((s) => s.mcpServers)

  const draftText = useAgentStore((s) => s.draftText)
  const attachments = useAgentStore((s) => s.attachments)
  const isGenerating = useAgentStore((s) => s.isGenerating)
  const activeRunTrace = useAgentStore((s) => s.activeRunTrace)
  const liveStatusMessage = useAgentStore((s) => s.liveStatusMessage)
  const liveStatusMessageEn = useAgentStore((s) => s.liveStatusMessageEn)
  const briefDraft = useAgentStore((s) => s.briefDraft)
  const pendingPermissions = useAgentStore((s) => s.pendingPermissions)
  const messages = useAgentStore((s) => s.messages)
  const targetMode = useAgentStore((s) => s.targetMode)
  const fastSkip = useAgentStore((s) => s.fastSkip)
  const activeArtboardId = useProjectStore((s) => s.activeArtboardId)
  const setDraftText = useAgentStore((s) => s.setDraftText)
  const addAttachment = useAgentStore((s) => s.addAttachment)
  const removeAttachment = useAgentStore((s) => s.removeAttachment)
  const setEditingAttachmentId = useAgentStore((s) => s.setEditingAttachmentId)
  const setTargetMode = useAgentStore((s) => s.setTargetMode)
  const setFastSkip = useAgentStore((s) => s.setFastSkip)
  const sendPrompt = useAgentStore((s) => s.sendPrompt)
  const cancelRun = useAgentStore((s) => s.cancelRun)

  const layout = useWorkbenchStore((s) => s.layout)
  const leftDrawerOpen = useWorkbenchStore((s) => s.leftDrawerOpen)
  const splitLeftOpen = useWorkbenchStore((s) => s.splitLeftOpen)
  const hasUnreadFlowAlert = useWorkbenchStore((s) => s.hasUnreadFlowAlert)
  const unreadAlertTone = useWorkbenchStore((s) => s.unreadAlertTone)
  const toggleLeftPanel = useWorkbenchStore((s) => s.toggleLeftPanel)
  const revealFlowPanel = useWorkbenchStore((s) => s.revealFlowPanel)
  const setExpandedPrdOpen = useWorkbenchStore((s) => s.setExpandedPrdOpen)
  const setSkillModalOpen = useWorkbenchStore((s) => s.setSkillModalOpen)
  const opticalPopoverOpen = useWorkbenchStore((s) => s.opticalPopoverOpen)
  const setOpticalPopoverOpen = useWorkbenchStore((s) => s.setOpticalPopoverOpen)
  const setCompanionMood = useWorkbenchStore((s) => s.setCompanionMood)
  const showToast = useWorkbenchStore((s) => s.showToast)
  const companionMood = useWorkbenchStore((s) => s.companionMood)

  const activeSkill =
    installedSkills.find((s) => s.slug === currentProject?.activeSkillSlug) ?? installedSkills[0]
  const activeRoute = modelRoutes.find((r) => r.roleSlot === 'architect' && r.enabled)
  const visionRoute = modelRoutes.find((r) => r.roleSlot === 'vision' && r.enabled)
  const {
    server: figmaServer,
    limit: figmaLimit,
    remaining: figmaLeft,
    remainingPct: figmaPct,
  } = computeMcpQuotaStats(mcpServers, 'figma-official')

  const totalDraftChars =
    draftText.length + attachments.reduce((sum, a) => sum + a.content.length, 0)
  const ctxPct = Math.min(100, Math.max(1, Math.round((totalDraftChars / 50000) * 100)))

  // Pointer-tracked 1.5px Prismatic Spectral Border (0fps when idle)
  useEffect(() => {
    const updater = createThrottledPrismUpdater(() => prismRef.current, 220)

    window.addEventListener('pointermove', updater.onPointerMove, { passive: true })
    window.addEventListener('blur', updater.reset)
    window.addEventListener('fly:reset-prism-proximity', updater.reset)
    document.addEventListener('pointerleave', updater.reset)
    return () => {
      updater.cancel()
      window.removeEventListener('pointermove', updater.onPointerMove)
      window.removeEventListener('blur', updater.reset)
      window.removeEventListener('fly:reset-prism-proximity', updater.reset)
      document.removeEventListener('pointerleave', updater.reset)
    }
  }, [])

  // Auto-grow textarea between 24/44px and 200px
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = draftText ? `${Math.min(200, Math.max(24, ta.scrollHeight))}px` : '24px'
  }, [draftText])

  const foldPrdIntoChip = (content: string) => {
    const len = content.length
    addAttachment({
      kind: 'prd',
      label: t('chip_pasted_prd', { count: len.toLocaleString() }),
      content,
    })
    setCompanionMood('happy', t('companion_folded', { count: len }), 2600)
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = e.clipboardData.getData('text/plain')
    if (pasted && pasted.length > 500) {
      e.preventDefault()
      foldPrdIntoChip(pasted)
    }
  }

  const handleFilesSelected = (files: FileList | null) =>
    attachSelectedFiles(files, addAttachment, (count) =>
      showToast(t('toast_files_attached', { count })),
    )

  const handleSend = async () => {
    if (!currentProject) return
    if (isGenerating) {
      await cancelRun()
      return
    }
    if (!draftText.trim() && attachments.length === 0) return
    await sendPrompt(currentProject.id, draftText, cdpAuditEnabled)
  }

  const progressText = deriveComposerProgressText(
    activeRunTrace,
    i18n.language === 'en' ? liveStatusMessageEn || liveStatusMessage : liveStatusMessage,
    i18n.language,
  )

  const latestStatusMsg = [...messages]
    .reverse()
    .find((m) => m.badge === 'ERROR' || m.badge === 'DONE' || m.role === 'missing_key')
  const panelCollapsed =
    (layout === 'dock' && !leftDrawerOpen) || (layout === 'split' && !splitLeftOpen)
  const drawerAlertTone: 'none' | 'error' | 'warn' | 'info' =
    pendingPermissions.length > 0
      ? 'warn'
      : briefDraft && !briefDraft.confirmed
        ? 'warn'
        : latestStatusMsg &&
            (latestStatusMsg.badge === 'ERROR' || latestStatusMsg.role === 'missing_key') &&
            panelCollapsed
          ? 'error'
          : hasUnreadFlowAlert
            ? unreadAlertTone
            : 'none'

  return (
    <div
      className="composer-host"
      data-testid="prismatic-composer"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        handleFilesSelected(e.dataTransfer.files).catch(() => {})
      }}
    >
      <StudioCompanion />

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,image/*,text/markdown,text/plain"
        style={{ display: 'none' }}
        onChange={(e) => {
          handleFilesSelected(e.target.files).catch(() => {})
          e.target.value = ''
        }}
        data-testid="composer-file-input"
      />

      <StudioContextMenu.Root>
        <StudioContextMenu.Trigger asChild>
          <div
            ref={prismRef}
            className={`prism-shell ${isGenerating ? 'generating' : ''}`}
            data-testid="prism-shell"
          >
            <div className="prism-inner">
              {isGenerating && (
                <div className="composer-progress-strip" data-testid="composer-progress-strip">
                  <button
                    type="button"
                    className="composer-progress-main"
                    onClick={() =>
                      revealFlowPanel({
                        focusRunId: activeRunTrace?.runId ?? null,
                        focusTarget: 'latest',
                      })
                    }
                    data-testid="composer-progress-expand-btn"
                  >
                    <Loader2 size={12} className="run-spin" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <span className="composer-progress-text">{progressText}</span>
                    <span className="composer-progress-link">{t('composer_progress_expand')}</span>
                  </button>
                  <button
                    type="button"
                    className="composer-progress-stop"
                    onClick={() => {
                      void cancelRun()
                    }}
                    data-testid="composer-progress-stop-btn"
                  >
                    <Square size={9} />
                    <span>{t('composer_progress_stop')}</span>
                  </button>
                </div>
              )}

              <AttachmentChipsList
                attachments={attachments}
                className="attachment-chips"
                testId="composer-attachment-chips"
                onRemove={removeAttachment}
                onSelect={(chip) => {
                  if (chip.kind === 'image') return
                  setEditingAttachmentId(chip.id)
                  setExpandedPrdOpen(true)
                }}
              />

              <div className="composer-input-row">
                <textarea
                  ref={textareaRef}
                  className="composer-textarea"
                  rows={2}
                  value={draftText}
                  placeholder={t('composer_ph')}
                  onFocus={() => {
                    if (companionMood === 'idle') setCompanionMood('listening')
                  }}
                  onBlur={() => {
                    if (companionMood === 'listening') setCompanionMood('idle')
                  }}
                  onPaste={handlePaste}
                  onChange={(e) => setDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      if (!isGenerating) {
                        void handleSend()
                      }
                    }
                  }}
                />
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 26, height: 26, flexShrink: 0 }}
                  title={`${t('exp_ed_title')} (${formatShortcut(platform, 'mod+shift+e')})`}
                  aria-label={t('exp_ed_title')}
                  onClick={() => {
                    setEditingAttachmentId(null)
                    setExpandedPrdOpen(true)
                  }}
                  data-testid="expand-composer-btn"
                >
                  <Maximize2 size={13} />
                </button>
              </div>

              <div className="composer-footer">
                <div className="composer-left-pills">
                  <StudioDropdownMenu.Root>
                    <StudioDropdownMenu.Trigger asChild>
                      <button
                        type="button"
                        className="round-add-btn"
                        aria-label={t('composer_add_attachment')}
                        title={t('composer_add_attachment')}
                        data-testid="composer-add-btn"
                      >
                        <Plus size={14} />
                      </button>
                    </StudioDropdownMenu.Trigger>
                    <StudioDropdownMenu.Portal>
                      <StudioDropdownMenu.Content
                        side="top"
                        align="start"
                        sideOffset={8}
                        className="studio-menu"
                        data-testid="composer-add-menu"
                      >
                        <StudioDropdownMenu.Item
                          className="studio-menu-item"
                          onSelect={() => fileInputRef.current?.click()}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <FileUp size={12} />
                            <span>{t('menu_attach_files')}</span>
                          </span>
                        </StudioDropdownMenu.Item>
                        <StudioDropdownMenu.Item
                          className="studio-menu-item"
                          onSelect={() => foldPrdIntoChip(getSampleLongPrd(i18n.language))}
                        >
                          <span>{t('menu_insert_sample_prd')}</span>
                        </StudioDropdownMenu.Item>
                      </StudioDropdownMenu.Content>
                    </StudioDropdownMenu.Portal>
                  </StudioDropdownMenu.Root>

                  <button
                    type="button"
                    className="compound-pill skill-pill"
                    title={`${activeSkill?.name ?? 'SuperDesign'} · ${t('skill_modal_title')}`}
                    onClick={() => setSkillModalOpen(true)}
                  >
                    <Sparkles size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <strong>{activeSkill?.name ?? 'SuperDesign'}</strong>
                  </button>

                  <StudioPopover.Root open={opticalPopoverOpen} onOpenChange={setOpticalPopoverOpen}>
                    <StudioPopover.Trigger asChild>
                      <button
                        type="button"
                        className="compound-pill model-pill"
                        title={
                          activeRoute
                            ? `${activeRoute.modelName} · ${t('opt_router')}`
                            : t('opt_router')
                        }
                      >
                        <span className="elem-badge">10Ne</span>
                        <span className="model-name-full">
                          {activeRoute ? activeRoute.modelName : t('opt_unconfigured')}
                        </span>
                        <span className="tier-tag">
                          {activeRoute ? t('route_status_ready') : t('route_status_setup')}
                        </span>
                        <span style={{ opacity: 0.55, fontSize: 10, flexShrink: 0 }}>▾</span>
                      </button>
                    </StudioPopover.Trigger>
                    <StudioPopover.Portal>
                      <StudioPopover.Content
                        side="top"
                        align="start"
                        sideOffset={12}
                        className="optical-popover"
                      >
                        <div className="opt-row">
                          <span className="opt-section-label">{t('opt_router')}</span>
                          <span className={`tag ${activeRoute?.hasSecret ? 'live' : ''}`}>
                            {activeRoute?.hasSecret
                              ? t('opt_status_encrypted_ready')
                              : activeRoute
                                ? t('opt_status_local_ready')
                                : t('opt_status_setup_required')}
                          </span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div className="opt-row">
                            <span>
                              Architect{' '}
                              <span style={{ color: 'var(--text-muted)' }}>
                                · {activeRoute?.modelName ?? t('opt_unconfigured')}
                              </span>
                            </span>
                            <span className="tabular" style={{ color: 'var(--status-live)' }}>
                              {activeRoute?.hasSecret ? activeRoute.maskedSecret : '—'}
                            </span>
                          </div>
                          <div className="opt-row">
                            <span>
                              Vision CDP{' '}
                              <span style={{ color: 'var(--text-muted)' }}>
                                · {visionRoute?.modelName ?? t('opt_unconfigured')}
                              </span>
                            </span>
                            <span className="tabular" style={{ color: 'var(--text-secondary)' }}>
                              {cdpAuditEnabled
                                ? cdpAuditMaxRounds === 0
                                  ? t('opt_audit_readonly')
                                  : t('opt_audit_rounds', { count: cdpAuditMaxRounds })
                                : t('opt_audit_off')}
                            </span>
                          </div>
                          <div className="opt-row">
                            <span>{t('opt_fallback')}</span>
                            <span className="tabular" style={{ color: 'var(--text-secondary)' }}>
                              {t('opt_routes_count', { count: modelRoutes.length })}
                            </span>
                          </div>
                        </div>
                        <div className="opt-divider" />
                        <div>
                          <div className="opt-row">
                            <span>
                              {figmaServer?.name ?? 'Figma Official MCP'}
                            </span>
                            <span className="tabular">
                              {figmaLeft} / {figmaLimit}{' '}
                              <span style={{ color: 'var(--text-muted)' }}>{t('opt_left')}</span>
                            </span>
                          </div>
                          <div className="opt-meter-track">
                            <div className="opt-meter-fill" style={{ width: `${figmaPct}%` }} />
                          </div>
                        </div>
                        <div>
                          <div className="opt-row">
                            <span>{t('opt_ctx')}</span>
                            <span className="tabular">
                              {totalDraftChars.toLocaleString()} / 50,000 {i18n.language === 'zh' ? '字' : 'chars'}
                            </span>
                          </div>
                          <div className="opt-meter-track">
                            <div className="opt-meter-fill live" style={{ width: `${ctxPct}%` }} />
                          </div>
                        </div>
                      </StudioPopover.Content>
                    </StudioPopover.Portal>
                  </StudioPopover.Root>

                  <button
                    type="button"
                    className="drawer-pill-btn"
                    title={t('pill_drawer')}
                    onClick={toggleLeftPanel}
                    data-testid="composer-drawer-pill-btn"
                  >
                    <span>☰</span>
                    <span>{t('pill_drawer')}</span>
                    {drawerAlertTone !== 'none' && (
                      <span
                        className={`drawer-alert-dot tone-${drawerAlertTone}`}
                        data-testid="composer-drawer-alert-dot"
                        data-tone={drawerAlertTone}
                      />
                    )}
                  </button>
                </div>

                <div className="composer-right-pills">
                  <button
                    type="button"
                    className="ghost-btn composer-action-btn"
                    style={{
                      color: targetMode === 'iterate' ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                    disabled={!activeArtboardId && targetMode === 'new'}
                    title={
                      targetMode === 'iterate'
                        ? t('target_mode_iterate_title')
                        : t('target_mode_new_title')
                    }
                    onClick={() => setTargetMode(targetMode === 'new' ? 'iterate' : 'new')}
                    data-testid="composer-target-mode-toggle"
                  >
                    <span>
                      {layout === 'split' && splitLeftOpen
                        ? targetMode === 'iterate'
                          ? t('target_mode_iterate_short')
                          : t('target_mode_new_short')
                        : targetMode === 'iterate'
                          ? t('target_mode_iterate')
                          : t('target_mode_new')}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="ghost-btn composer-action-btn icon-in-split"
                    style={{
                      color: fastSkip ? 'var(--accent)' : 'var(--text-muted)',
                    }}
                    title={t('brief_fast_skip_pill')}
                    aria-label={t('brief_fast_skip_pill')}
                    onClick={() => setFastSkip(!fastSkip)}
                    data-testid="composer-fast-skip-btn"
                  >
                    <FastForward size={12} style={{ flexShrink: 0 }} />
                    <span className="cdp-pill-label">{t('brief_fast_skip_pill')}</span>
                  </button>

                  <button
                    type="button"
                    className="ghost-btn composer-action-btn icon-in-split"
                    style={{
                      color: cdpAuditEnabled ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                    title={t('cdp_auto')}
                    aria-label={t('cdp_auto')}
                    onClick={async () => {
                      const nextEnabled = !cdpAuditEnabled
                      try {
                        await toggleCdpAudit()
                        showToast(
                          nextEnabled
                            ? cdpAuditMaxRounds === 0
                              ? t('toast_cdp_on_readonly')
                              : t('toast_cdp_on', { count: cdpAuditMaxRounds })
                            : t('toast_cdp_off'),
                        )
                      } catch (err) {
                        showToast(
                          err instanceof Error ? err.message : t('setup_err_save_failed'),
                        )
                      }
                    }}
                  >
                    <Zap
                      size={12}
                      style={{
                        color: cdpAuditEnabled ? 'var(--status-live)' : 'inherit',
                        flexShrink: 0,
                      }}
                    />
                    <span className="cdp-pill-label">{t('cdp_auto')}</span>
                  </button>

                  <button
                    type="button"
                    className="send-circle-btn"
                    aria-label={isGenerating ? t('aria_cancel_run') : t('aria_send')}
                    title={isGenerating ? t('aria_cancel_run') : t('aria_send')}
                    onClick={() => {
                      void handleSend()
                    }}
                    data-testid="composer-send-btn"
                  >
                    {isGenerating ? <Square size={12} /> : <ArrowUp size={14} />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </StudioContextMenu.Trigger>

        <StudioContextMenu.Portal>
          <StudioContextMenu.Content className="studio-menu" data-testid="composer-context-menu">
            <StudioContextMenu.Item
              className="studio-menu-item"
              data-testid="ctx-toggle-companion"
              onSelect={async () => {
                await toggleCompanionVisible()
                showToast(
                  !companionVisible
                    ? t('toast_companion_shown')
                    : t('toast_companion_hidden', { shortcut: formatShortcut(platform, 'mod+k') }),
                )
              }}
            >
              <span>{companionVisible ? t('ctx_hide_companion') : t('ctx_show_companion')}</span>
            </StudioContextMenu.Item>
            <StudioContextMenu.Item
              className="studio-menu-item"
              onSelect={async () => {
                const next = await cycleCompanionSpecies()
                setCompanionMood(
                  'happy',
                  next === 'swift' ? t('companion_switched_swift') : t('companion_switched_cat'),
                  2400,
                )
              }}
            >
              <span>
                {t('ctx_switch_companion', {
                  species: companionSpecies === 'swift' ? t('species_cat') : t('species_swift'),
                })}
              </span>
            </StudioContextMenu.Item>
          </StudioContextMenu.Content>
        </StudioContextMenu.Portal>
      </StudioContextMenu.Root>
    </div>
  )
}
