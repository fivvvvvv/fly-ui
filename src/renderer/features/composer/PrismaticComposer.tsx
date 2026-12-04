import React, { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Maximize2, Plus, Sparkles, Zap } from 'lucide-react'
import { StudioPopover } from '../../components/ui/StudioPrimitives'
import { useAgentStore } from '../../stores/useAgentStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { StudioCompanion } from './StudioCompanion'

export const SAMPLE_LONG_PRD = `# Kino Audio Studio 官网改版 PRD（完整需求）

## 1. 目标用户与调性
- 目标群体：独立播客主理人、播客剪辑师、声音设计师。
- 视觉调性：克制精密的瑞士编辑排版 + 专业硬件仪器秩序感；拒绝千篇一律的紫蓝渐变、避免浮夸 3D 球体。
- 同时交付两套变体：v1 温暖纸感日间版（用于品牌官网首发），v2 暗房低眩光版（面向深夜混音用户）。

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

  const currentProject = useProjectStore((s) => s.currentProject)
  const installedSkills = useSettingsStore((s) => s.installedSkills)
  const cdpAuditEnabled = useSettingsStore((s) => s.preferences.cdpAuditEnabled)
  const toggleCdpAudit = useSettingsStore((s) => s.toggleCdpAudit)
  const modelRoutes = useSettingsStore((s) => s.modelRoutes)

  const draftText = useAgentStore((s) => s.draftText)
  const attachments = useAgentStore((s) => s.attachments)
  const isGenerating = useAgentStore((s) => s.isGenerating)
  const setDraftText = useAgentStore((s) => s.setDraftText)
  const addAttachment = useAgentStore((s) => s.addAttachment)
  const removeAttachment = useAgentStore((s) => s.removeAttachment)
  const sendPrompt = useAgentStore((s) => s.sendPrompt)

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

    const onPointerLeave = () => {
      prismRef.current?.style.setProperty('--prism-prox', '0')
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('pointerleave', onPointerLeave)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerleave', onPointerLeave)
    }
  }, [])

  // Auto-grow textarea between 44px and 200px
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(200, Math.max(44, ta.scrollHeight))}px`
  }, [draftText])

  // Sync Studio Companion mood with agent run status
  useEffect(() => {
    if (isGenerating) {
      setCompanionMood(
        'working',
        i18n.language === 'zh'
          ? `正在通过 ${activeSkill?.name ?? 'SuperDesign'} 编排生成...`
          : `Running ${activeSkill?.name ?? 'SuperDesign'} flow...`,
      )
    } else if (companionMood === 'working') {
      setCompanionMood(
        'happy',
        i18n.language === 'zh' ? 'Phase 1 演示链路执行完成 ✓' : 'Phase 1 flow completed ✓',
        2800,
      )
    }
  }, [isGenerating, activeSkill?.name, companionMood, i18n.language, setCompanionMood])

  const foldIntoChip = (content: string) => {
    const len = content.length
    addAttachment({
      kind: 'prd',
      label:
        i18n.language === 'zh'
          ? `粘贴 PRD · ${len.toLocaleString()} 字`
          : `Pasted PRD · ${len.toLocaleString()} chars`,
      content,
    })
    setCompanionMood(
      'happy',
      i18n.language === 'zh'
        ? `已将 ${len} 字长需求折叠为芯片，点击芯片可随时精编`
        : `Folded ${len} chars into chip`,
      2600,
    )
  }

  const handleInputChange = (nextVal: string) => {
    if (nextVal.length > 500) {
      foldIntoChip(nextVal)
      setDraftText('')
      return
    }
    setDraftText(nextVal)
  }

  const handleSend = async () => {
    if (!currentProject) return
    if (!draftText.trim() && attachments.length === 0) return
    await sendPrompt(currentProject.id, draftText, cdpAuditEnabled)
  }

  return (
    <div className="composer-host" data-testid="prismatic-composer">
      <StudioCompanion />

      <div
        ref={prismRef}
        className={`prism-shell ${isGenerating ? 'generating' : ''}`}
      >
        <div className="prism-inner">
          {attachments.length > 0 && (
            <div className="attachment-chips">
              {attachments.map((chip) => (
                <span
                  key={chip.id}
                  className="attach-chip"
                  onClick={() => {
                    setDraftText(chip.content)
                    setExpandedPrdOpen(true)
                  }}
                >
                  <span>{chip.kind === 'image' ? '🖼' : '📄'}</span>
                  <span>{chip.label}</span>
                  <button
                    type="button"
                    className="chip-del"
                    aria-label="Remove attachment"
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
              onChange={(e) => handleInputChange(e.target.value)}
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
              title={`${t('exp_ed_title')} (⌘⇧E)`}
              onClick={() => setExpandedPrdOpen(true)}
              data-testid="expand-composer-btn"
            >
              <Maximize2 size={13} />
            </button>
          </div>

          <div className="composer-footer">
            <div className="composer-left-pills">
              <button
                type="button"
                className="round-add-btn"
                title={i18n.language === 'zh' ? '添加长篇 PRD 示例芯片' : 'Add Sample PRD Chip'}
                onClick={() => foldIntoChip(SAMPLE_LONG_PRD)}
              >
                <Plus size={14} />
              </button>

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
                  <button
                    type="button"
                    className="compound-pill"
                    title={t('opt_router')}
                  >
                    <span className="elem-badge">10Ne</span>
                    <span className="model-name-full">
                      {activeRoute ? activeRoute.modelName : 'Claude Sonnet'}
                    </span>
                    <span className="tier-tag">High</span>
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
                      <span className="tag live">
                        {activeRoute?.hasSecret ? 'ENCRYPTED · READY' : 'DEMO · PHASE 1'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div className="opt-row">
                        <span>
                          Architect{' '}
                          <span style={{ color: 'var(--text-muted)' }}>
                            · {activeRoute?.modelName ?? 'Claude Sonnet'}
                          </span>
                        </span>
                        <span className="tabular" style={{ color: 'var(--status-live)' }}>
                          {activeRoute?.hasSecret ? activeRoute.maskedSecret : 'Mock'}
                        </span>
                      </div>
                      <div className="opt-row">
                        <span>
                          Vision CDP <span style={{ color: 'var(--text-muted)' }}>· Gemini Flash</span>
                        </span>
                        <span className="tabular" style={{ color: 'var(--text-secondary)' }}>
                          1-round audit
                        </span>
                      </div>
                      <div className="opt-row">
                        <span>{t('opt_fallback')}</span>
                        <span className="tabular" style={{ color: 'var(--text-secondary)' }}>
                          {modelRoutes.length} Configured
                        </span>
                      </div>
                    </div>
                    <div className="opt-divider" />
                    <div>
                      <div className="opt-row">
                        <span>
                          Figma Official MCP{' '}
                          <span style={{ color: 'var(--text-muted)' }}>(Starter)</span>
                        </span>
                        <span className="tabular">
                          14 / 20 <span style={{ color: 'var(--text-muted)' }}>{t('opt_left')}</span>
                        </span>
                      </div>
                      <div className="opt-meter-track">
                        <div className="opt-meter-fill" style={{ width: '70%' }} />
                      </div>
                    </div>
                    <div>
                      <div className="opt-row">
                        <span>{t('opt_ctx')}</span>
                        <span className="tabular">42.6k / 200k · 21%</span>
                      </div>
                      <div className="opt-meter-track">
                        <div className="opt-meter-fill live" style={{ width: '21%' }} />
                      </div>
                    </div>
                  </StudioPopover.Content>
                </StudioPopover.Portal>
              </StudioPopover.Root>

              <button
                type="button"
                className="drawer-pill-btn"
                onClick={toggleLeftPanel}
              >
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
                  showToast(
                    !cdpAuditEnabled
                      ? i18n.language === 'zh'
                        ? '已开启 CDP 视觉自检（1 轮自愈）'
                        : 'CDP Visual Audit enabled'
                      : i18n.language === 'zh'
                        ? '已关闭 CDP 视觉自检（极速模式）'
                        : 'CDP Visual Audit disabled',
                  )
                }}
              >
                <Zap size={12} style={{ color: cdpAuditEnabled ? 'var(--status-live)' : 'inherit' }} />
                <span className="cdp-pill-label">{t('cdp_auto')}</span>
              </button>

              <button
                type="button"
                className="send-circle-btn"
                title="Send"
                onClick={() => handleSend().catch(() => {})}
              >
                <ArrowUp size={14} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
