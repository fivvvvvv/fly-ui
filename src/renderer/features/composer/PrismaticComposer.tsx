import React, { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, FileUp, Maximize2, Plus, Sparkles, Square, Zap } from 'lucide-react'
import {
  StudioContextMenu,
  StudioDropdownMenu,
  StudioPopover,
} from '../../components/ui/StudioPrimitives'
import { useAgentStore } from '../../stores/useAgentStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { filesToAttachmentChips } from '../../utils/attachments'
import { formatShortcut } from '../../utils/shortcuts'
import { StudioCompanion } from './StudioCompanion'

export const SAMPLE_LONG_PRD = `# Kino Audio Studio 官网改版 PRD（完整需求）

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
- 完成后经 Figma 官方 MCP 输出带 Auto Layout 的可编辑画框。`

export const PrismaticComposer: React.FC = () => {
  const { t, i18n } = useTranslation()
  const prismRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const currentProject = useProjectStore((s) => s.currentProject)
  const installedSkills = useSettingsStore((s) => s.installedSkills)
  const cdpAuditEnabled = useSettingsStore((s) => s.preferences.cdpAuditEnabled)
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
  const setDraftText = useAgentStore((s) => s.setDraftText)
  const addAttachment = useAgentStore((s) => s.addAttachment)
  const removeAttachment = useAgentStore((s) => s.removeAttachment)
  const setEditingAttachmentId = useAgentStore((s) => s.setEditingAttachmentId)
  const sendPrompt = useAgentStore((s) => s.sendPrompt)
  const cancelRun = useAgentStore((s) => s.cancelRun)

  const toggleLeftPanel = useWorkbenchStore((s) => s.toggleLeftPanel)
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
  const figmaServer = mcpServers.find((s) => s.id === 'figma-official')
  const figmaUsed = figmaServer?.quotaUsed ?? 0
  const figmaLimit = figmaServer?.quotaLimit ?? 20
  const figmaLeft = Math.max(0, figmaLimit - figmaUsed)
  const figmaPct = figmaLimit > 0 ? Math.min(100, Math.round((figmaLeft / figmaLimit) * 100)) : 0

  const totalDraftChars =
    draftText.length + attachments.reduce((sum, a) => sum + a.content.length, 0)
  const ctxPct = Math.min(100, Math.max(1, Math.round((totalDraftChars / 50000) * 100)))

  // Pointer-tracked 1.5px Prismatic Spectral Border (0fps when idle)
  useEffect(() => {
    let rafId = 0
    let lastX = 0
    let lastY = 0

    const flush = () => {
      rafId = 0
      const el = prismRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return

      const x = lastX - rect.left
      const y = lastY - rect.top
      const dx = Math.max(rect.left - lastX, 0, lastX - rect.right)
      const dy = Math.max(rect.top - lastY, 0, lastY - rect.bottom)
      const dist = Math.hypot(dx, dy)
      const prox = Math.max(0, 1 - dist / 220)

      el.style.setProperty('--prism-prox', prox.toFixed(3))
      if (prox > 0) {
        el.style.setProperty('--mx', `${x.toFixed(1)}px`)
        el.style.setProperty('--my', `${y.toFixed(1)}px`)
        const angle = Math.atan2(y - rect.height / 2, x - rect.width / 2) * (180 / Math.PI) + 90
        el.style.setProperty('--prism-angle', `${angle.toFixed(1)}deg`)
      }
    }

    const onPointerMove = (e: PointerEvent) => {
      lastX = e.clientX
      lastY = e.clientY
      if (!rafId) rafId = requestAnimationFrame(flush)
    }

    const resetProximity = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      prismRef.current?.style.setProperty('--prism-prox', '0')
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('blur', resetProximity)
    window.addEventListener('fly:reset-prism-proximity', resetProximity)
    document.addEventListener('pointerleave', resetProximity)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('blur', resetProximity)
      window.removeEventListener('fly:reset-prism-proximity', resetProximity)
      document.removeEventListener('pointerleave', resetProximity)
    }
  }, [])

  // Auto-grow textarea between 24/44px and 200px
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(200, Math.max(24, ta.scrollHeight))}px`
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

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const chips = await filesToAttachmentChips(files)
    for (const c of chips) addAttachment(c)
    if (chips.length > 0) {
      showToast(t('toast_files_attached', { count: chips.length }))
    }
  }

  const handleSend = async () => {
    if (!currentProject) return
    if (isGenerating) {
      await cancelRun()
      return
    }
    if (!draftText.trim() && attachments.length === 0) return
    await sendPrompt(currentProject.id, draftText, cdpAuditEnabled)
  }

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
              {attachments.length > 0 && (
                <div className="attachment-chips" data-testid="composer-attachment-chips">
                  {attachments.map((chip) => (
                    <span
                      key={chip.id}
                      className="attach-chip"
                      data-testid={`attach-chip-${chip.id}`}
                      onClick={() => {
                        if (chip.kind === 'image') return
                        setEditingAttachmentId(chip.id)
                        setExpandedPrdOpen(true)
                      }}
                    >
                      {chip.kind === 'image' && chip.previewDataUrl ? (
                        <img
                          src={chip.previewDataUrl}
                          alt={chip.label}
                          style={{
                            width: 16,
                            height: 16,
                            objectFit: 'cover',
                            borderRadius: 3,
                          }}
                        />
                      ) : (
                        <span>📄</span>
                      )}
                      <span>{chip.label}</span>
                      <button
                        type="button"
                        className="chip-del"
                        aria-label={t('aria_remove_attachment')}
                        onClick={(e) => {
                          e.stopPropagation()
                          removeAttachment(chip.id)
                        }}
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              )}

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
                      handleSend().catch(() => {})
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
                      <StudioDropdownMenu.Content side="top" align="start" sideOffset={8} className="studio-menu">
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
                          onSelect={() => foldPrdIntoChip(SAMPLE_LONG_PRD)}
                        >
                          <span>{t('menu_insert_sample_prd')}</span>
                        </StudioDropdownMenu.Item>
                      </StudioDropdownMenu.Content>
                    </StudioDropdownMenu.Portal>
                  </StudioDropdownMenu.Root>

                  <button
                    type="button"
                    className="compound-pill"
                    title={t('skill_modal_title')}
                    onClick={() => setSkillModalOpen(true)}
                  >
                    <Sparkles size={12} style={{ color: 'var(--accent)' }} />
                    <strong>{activeSkill?.name ?? 'SuperDesign'}</strong>
                  </button>

                  <StudioPopover.Root open={opticalPopoverOpen} onOpenChange={setOpticalPopoverOpen}>
                    <StudioPopover.Trigger asChild>
                      <button type="button" className="compound-pill" title={t('opt_router')}>
                        <span className="elem-badge">10Ne</span>
                        <span className="model-name-full">
                          {activeRoute ? activeRoute.modelName : t('opt_unconfigured')}
                        </span>
                        <span className="tier-tag">{activeRoute ? 'Ready' : 'Setup'}</span>
                        <span style={{ opacity: 0.55, fontSize: 10 }}>▾</span>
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
                            {activeRoute?.hasSecret ? 'ENCRYPTED · READY' : 'PHASE 1 MOCK'}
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
                              {cdpAuditEnabled ? t('opt_audit_on') : t('opt_audit_off')}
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

                  <button type="button" className="drawer-pill-btn" onClick={toggleLeftPanel}>
                    <span>☰</span>
                    <span>{t('pill_drawer')}</span>
                  </button>
                </div>

                <div className="composer-right-pills">
                  <button
                    type="button"
                    className="ghost-btn"
                    style={{
                      height: 26,
                      fontSize: 11,
                      padding: '0 7px',
                      color: cdpAuditEnabled ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                    onClick={async () => {
                      await toggleCdpAudit()
                      showToast(!cdpAuditEnabled ? t('toast_cdp_on') : t('toast_cdp_off'))
                    }}
                  >
                    <Zap
                      size={12}
                      style={{ color: cdpAuditEnabled ? 'var(--status-live)' : 'inherit' }}
                    />
                    <span className="cdp-pill-label">{t('cdp_auto')}</span>
                  </button>

                  <button
                    type="button"
                    className="send-circle-btn"
                    aria-label={isGenerating ? t('aria_cancel_run') : t('aria_send')}
                    title={isGenerating ? t('aria_cancel_run') : t('aria_send')}
                    onClick={() => handleSend().catch(() => {})}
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
                showToast(!companionVisible ? t('toast_companion_shown') : t('toast_companion_hidden'))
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
