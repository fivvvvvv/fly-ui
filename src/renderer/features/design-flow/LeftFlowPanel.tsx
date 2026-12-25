import React, { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { KeyRound, ShieldAlert, X } from 'lucide-react'
import type {
  ArtifactEngineChoice,
  PermissionOperationKind,
  SkillPresetQuickControl,
} from '@shared/types/domain'
import { SegmentedControl } from '../../components/ui/StudioPrimitives'
import { useAgentStore } from '../../stores/useAgentStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { buildVariantTreeOrder } from '../canvas/variantTreeGeometry'
import { RunTraceCard } from './RunTraceCard'
import {
  type BriefControlUpdateResult,
  computeBriefControlUpdate,
  computeBriefEngineUpdate,
  computeBriefPaletteUpdate,
} from './briefControls'

interface LeftFlowPanelProps {
  onFocusArtboard: (artboardId: string) => void
}

const BRIEF_PALETTES = [
  { hex: '#2563EB', key: 'pal_cobalt', dots: ['#FAF9F6', '#141413', '#2563EB'] },
  { hex: '#0D9488', key: 'pal_teal', dots: ['#FAF9F6', '#134E4A', '#0D9488'] },
  { hex: '#EA580C', key: 'pal_signal', dots: ['#FBF9F5', '#1C1917', '#EA580C'] },
  { hex: '#18181B', key: 'pal_mono', dots: ['#FFFFFF', '#71717A', '#18181B'] },
] as const

export const LeftFlowPanel: React.FC<LeftFlowPanelProps> = ({ onFocusArtboard }) => {
  const { t, i18n } = useTranslation()
  const feedRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const lastHandledScrollSeqRef = useRef(0)

  const layout = useWorkbenchStore((s) => s.layout)
  const leftDrawerOpen = useWorkbenchStore((s) => s.leftDrawerOpen)
  const setLeftDrawerOpen = useWorkbenchStore((s) => s.setLeftDrawerOpen)
  const setSetupModalOpen = useWorkbenchStore((s) => s.setSetupModalOpen)
  const flowScrollRequestSeq = useWorkbenchStore((s) => s.flowScrollRequestSeq)
  const focusedRunId = useWorkbenchStore((s) => s.focusedRunId)
  const flowFocusTarget = useWorkbenchStore((s) => s.flowFocusTarget)

  const currentProject = useProjectStore((s) => s.currentProject)
  const artboards = useProjectStore((s) => s.artboards)
  const activeArtboardId = useProjectStore((s) => s.activeArtboardId)
  const updateProjectTokens = useProjectStore((s) => s.updateProjectTokens)

  const messages = useAgentStore((s) => s.messages)
  const activeRunTrace = useAgentStore((s) => s.activeRunTrace)
  const briefDraft = useAgentStore((s) => s.briefDraft)
  const fastSkip = useAgentStore((s) => s.fastSkip)
  const isGenerating = useAgentStore((s) => s.isGenerating)
  const pendingPermissions = useAgentStore((s) => s.pendingPermissions)
  const runtimeProgress = useAgentStore((s) => s.runtimeProgress)
  const setBriefDraft = useAgentStore((s) => s.setBriefDraft)
  const setFastSkip = useAgentStore((s) => s.setFastSkip)
  const confirmBrief = useAgentStore((s) => s.confirmBrief)
  const resolvePermission = useAgentStore((s) => s.resolvePermission)

  const activeThinkingLen = activeRunTrace?.thinking.length ?? 0
  const activeStepsCount = activeRunTrace?.steps.length ?? 0
  const activeVisualAuditCount = activeRunTrace?.visualAudits?.length ?? (activeRunTrace?.visualAudit ? 1 : 0)
  const scrollSignal = `${messages.length}:${activeThinkingLen}:${activeStepsCount}:${activeVisualAuditCount}:${briefDraft?.id ?? ''}:${pendingPermissions.length}:${flowScrollRequestSeq}`

  useEffect(() => {
    const feed = feedRef.current
    if (!feed || !scrollSignal) return
    const isExplicitReveal = flowScrollRequestSeq !== lastHandledScrollSeqRef.current
    if (isExplicitReveal) {
      lastHandledScrollSeqRef.current = flowScrollRequestSeq
    }
    if (!nearBottomRef.current && !isExplicitReveal) return

    const rafId = requestAnimationFrame(() => {
      const container = feedRef.current
      if (!container) return
      if (isExplicitReveal) {
        if (flowFocusTarget === 'permission') {
          const permEl = container.querySelector('[data-testid^="permission-prompt-card-"]')
          if (permEl instanceof HTMLElement) {
            permEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
            return
          }
        }
        if (flowFocusTarget === 'brief') {
          const briefEl = container.querySelector('[data-testid="brief-card"]')
          if (briefEl instanceof HTMLElement) {
            briefEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
            return
          }
        }
        if (focusedRunId) {
          const target = container.querySelector(`[data-run-id="${CSS.escape(focusedRunId)}"]`)
          if (target instanceof HTMLElement) {
            target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
            return
          }
        }
      }
      container.scrollTo({
        top: container.scrollHeight,
        behavior: isExplicitReveal ? 'smooth' : 'auto',
      })
    })
    return () => cancelAnimationFrame(rafId)
  }, [scrollSignal, flowScrollRequestSeq, focusedRunId, flowFocusTarget])

  const getOperationLabel = (kind: PermissionOperationKind): string => {
    switch (kind) {
      case 'path_access':
        return t('perm_op_path_access')
      case 'shell_command':
        return t('perm_op_shell_command')
      case 'package_install':
        return t('perm_op_package_install')
      case 'network_request':
        return t('perm_op_network_request')
      case 'script_exec':
        return t('perm_op_script_exec')
    }
  }

  const isZh = i18n.language === 'zh'
  const lang = isZh ? 'zh' : 'en'
  const closedInDock = layout === 'dock' && !leftDrawerOpen

  const quickControls = briefDraft?.quickControls ?? []
  const hasPaletteControl = quickControls.some((c) => c.type === 'color-palette')
  const hasVariantControl = quickControls.some((c) => c.type === 'variant-count')

  const applyBriefUpdateResult = (result: BriefControlUpdateResult) => {
    setBriefDraft(result.briefPatch)
    if (result.tokenPatch) {
      updateProjectTokens(result.tokenPatch).catch(() => {})
    }
  }

  const selectBriefPalette = (hex: string, paletteName: string, ctrl?: SkillPresetQuickControl) => {
    if (!briefDraft) return
    const result = ctrl
      ? computeBriefControlUpdate(briefDraft, ctrl, hex, paletteName)
      : computeBriefPaletteUpdate(briefDraft, hex, paletteName)
    applyBriefUpdateResult(result)
  }

  const updateControlValue = (ctrl: SkillPresetQuickControl, val: unknown, paletteName?: string) => {
    if (!briefDraft) return
    applyBriefUpdateResult(computeBriefControlUpdate(briefDraft, ctrl, val, paletteName))
  }

  const selectArtifactEngine = (engine: ArtifactEngineChoice) => {
    if (!briefDraft) return
    applyBriefUpdateResult(computeBriefEngineUpdate(briefDraft, engine))
  }

  const renderPaletteStrip = (label: string, ctrl?: SkillPresetQuickControl, testId?: string) => {
    if (!briefDraft) return null
    return (
      <div key={ctrl?.key ?? 'fallback-palette'} className="brief-row" data-testid={testId}>
        <div className="brief-label">
          <span>{label}</span>
          <span className="tabular">{briefDraft.accent}</span>
        </div>
        <div className="palette-strip">
          {BRIEF_PALETTES.map((pal) => {
            const selected = briefDraft.accent.toUpperCase() === pal.hex
            return (
              <button
                key={pal.hex}
                type="button"
                className={`palette-opt ${selected ? 'active' : ''}`}
                onClick={() => selectBriefPalette(pal.hex, t(pal.key), ctrl)}
              >
                <div className="palette-dots">
                  {pal.dots.map((d, idx) => (
                    <span key={idx} style={{ background: d }} />
                  ))}
                </div>
                <span className="palette-name">{t(pal.key)}</span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <aside
      className={`left-panel ${closedInDock ? 'drawer-closed' : ''}`}
      data-testid="left-flow-panel"
    >
      <div className="drawer-header">
        <strong style={{ fontSize: 12.5 }}>{t('drawer_title')}</strong>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 24, height: 24 }}
          onClick={() => setLeftDrawerOpen(false)}
          aria-label={t('aria_close')}
          data-testid="close-drawer-btn"
        >
          <X size={13} />
        </button>
      </div>

      {/* Artboard & Variant Tree */}
      <div className="artboard-tree">
        <div className="tree-header">
          <span>{t('tree_artboards')}</span>
          <span className="tabular">{artboards.length}</span>
        </div>
        <div>
          {buildVariantTreeOrder(artboards).map(({ artboard: ab, depth }) => {
            const active = activeArtboardId === ab.id
            const isVariant = ab.parentId !== null
            const originText = isZh ? ab.originLabel : (ab.originLabelEn ?? ab.originLabel)
            return (
              <button
                key={ab.id}
                type="button"
                className={`tree-item ${isVariant ? 'tree-indent' : ''} ${active ? 'active' : ''}`}
                style={depth > 1 ? { paddingLeft: 10 + depth * 12 } : undefined}
                title={originText ?? (isZh ? ab.title : ab.titleEn)}
                onClick={() => onFocusArtboard(ab.id)}
              >
                <span className="tree-item-left">
                  <span style={{ opacity: isVariant ? 0.55 : 0.9 }}>
                    {isVariant ? '↳' : '◻'}
                  </span>
                  <span className="truncate">{isZh ? ab.title : ab.titleEn}</span>
                </span>
                <span className="tree-meta tabular">
                  {isVariant
                    ? ab.forkedFromSnapshotId
                      ? 'Snapshot Fork'
                      : 'Variant'
                    : `${ab.snapshots.length} ${isZh ? 'Snapshot' : 'snaps'}`}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Design Flow Feed */}
      <div
        ref={feedRef}
        className="flow-feed"
        data-testid="flow-feed"
        onScroll={(e) => {
          const el = e.currentTarget
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 56
        }}
      >
        {messages.length === 0 && !briefDraft && pendingPermissions.length === 0 ? (
          <div
            style={{
              padding: '14px 12px',
              borderRadius: 'var(--r-md)',
              border: '1px dashed var(--border-subtle)',
              fontSize: 11.5,
              color: 'var(--text-muted)',
              lineHeight: 1.5,
            }}
            data-testid="flow-empty-hint"
          >
            {t('flow_empty_hint')}
          </div>
        ) : null}

        {messages.map((m) => {
          if (m.role === 'user') {
            return (
              <div key={m.id} className="msg-user">
                {m.i18nKey ? t(m.i18nKey) : isZh ? m.text : (m.textEn ?? m.text)}
              </div>
            )
          }

          if (m.role === 'missing_key') {
            return (
              <div
                key={m.id}
                className="perm-card"
                data-testid="missing-key-guidance-card"
              >
                <div className="perm-head">
                  <span className="perm-title">
                    <KeyRound size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <span>{t('missing_key_title')}</span>
                  </span>
                  <span className="tag warn">{m.errorCode ?? 'MODEL_NOT_CONFIGURED'}</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  {t('missing_key_desc')}
                </div>
                <div className="perm-actions">
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ fontSize: 11.5, height: 28, padding: '0 12px' }}
                    onClick={() => setSetupModalOpen(true)}
                    data-testid="missing-key-connect-btn"
                  >
                    {t('missing_key_btn')}
                  </button>
                </div>
              </div>
            )
          }

          return (
            <RunTraceCard
              key={m.id}
              message={m}
              isFocused={Boolean(focusedRunId && m.runId === focusedRunId)}
            />
          )
        })}

        {/* Dynamic Interactive Design Brief Confirmation Card */}
        {briefDraft && (
          <div className="brief-card" data-testid="brief-card">
            <div className="brief-head">
              <span className="brief-title">
                <span style={{ color: 'var(--accent)' }}>✦</span>
                <span>
                  {isZh
                    ? (briefDraft.title ?? t('brief_title'))
                    : (briefDraft.titleEn ?? t('brief_title'))}
                </span>
              </span>
              <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                {briefDraft.tokenPlan ? (
                  <span
                    className={`tag ${briefDraft.tokenPlan.mode === 'reset' ? 'warn' : ''}`}
                    data-testid="brief-token-mode-badge"
                  >
                    {briefDraft.tokenPlan.mode === 'reset'
                      ? t('brief_token_reset')
                      : t('brief_token_inherit')}
                  </span>
                ) : null}
                <span className="tag accent">
                  {briefDraft.skillSlug ?? currentProject?.activeSkillSlug ?? 'superdesign'}
                </span>
              </div>
            </div>

            {briefDraft.summary || briefDraft.summaryEn ? (
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                {isZh ? (briefDraft.summary ?? briefDraft.summaryEn) : (briefDraft.summaryEn ?? briefDraft.summary)}
              </div>
            ) : null}

            {briefDraft.visionSummary ? (
              <div
                style={{
                  fontSize: 11,
                  padding: '6px 8px',
                  borderRadius: 'var(--r-sm)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <strong>{t('brief_vision_ref')}:</strong> {briefDraft.visionSummary}
              </div>
            ) : null}

            {/* Always allow quick Project Tokens palette override if not provided by preset */}
            {!hasPaletteControl && renderPaletteStrip(t('brief_palette'))}

            {/* Dynamic quickControls from SkillPresetManifest or generic 3-item fallback */}
            {quickControls.map((ctrl) => {
              const currentVal = briefDraft.controlValues?.[ctrl.key] ?? ctrl.defaultValue
              if (ctrl.type === 'color-palette') {
                return renderPaletteStrip(
                  ctrl.label[lang],
                  ctrl,
                  `brief-control-${ctrl.key}`,
                )
              }

              if (ctrl.type === 'variant-count') {
                return (
                  <div
                    key={ctrl.key}
                    className="brief-row"
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                    data-testid={`brief-control-${ctrl.key}`}
                  >
                    <span className="brief-label">{ctrl.label[lang]}</span>
                    <div className="segmented">
                      {([1, 2, 3] as const).map((vc) => (
                        <button
                          key={vc}
                          type="button"
                          className={`seg-btn ${briefDraft.variantCount === vc ? 'active' : ''}`}
                          onClick={() => updateControlValue(ctrl, vc)}
                        >
                          {vc}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              }

              return (
                <div key={ctrl.key} className="brief-row" data-testid={`brief-control-${ctrl.key}`}>
                  <div className="brief-label">
                    <span>{ctrl.label[lang]}</span>
                  </div>
                  <div className="chip-row" style={{ flexWrap: 'wrap' }}>
                    {(ctrl.options ?? []).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`style-chip ${String(currentVal) === opt.value ? 'active' : ''}`}
                        onClick={() => updateControlValue(ctrl, opt.value)}
                      >
                        {opt.label[lang]}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}

            {!hasVariantControl && (
              <div
                className="brief-row"
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span className="brief-label">{t('brief_variants')}</span>
                <div className="segmented">
                  {([1, 2, 3] as const).map((vc) => (
                    <button
                      key={vc}
                      type="button"
                      className={`seg-btn ${briefDraft.variantCount === vc ? 'active' : ''}`}
                      onClick={() => setBriefDraft({ variantCount: vc })}
                    >
                      {vc}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="brief-row" data-testid="brief-engine-row">
              <div className="brief-label">
                <span>{t('brief_engine_label')}</span>
                {currentProject?.mode === 'repo' &&
                  (briefDraft.artifactEngine ?? 'auto') === 'app-runtime' && (
                    <span className="tag" style={{ fontSize: 10 }}>
                      {t('brief_engine_repo_hint')}
                    </span>
                  )}
              </div>
              <div data-testid="brief-engine-control">
                <SegmentedControl<ArtifactEngineChoice>
                  ariaLabel={t('brief_engine_label')}
                  value={briefDraft.artifactEngine ?? 'auto'}
                  onChange={selectArtifactEngine}
                  options={[
                    { value: 'auto', label: t('brief_engine_auto') },
                    { value: 'static', label: t('brief_engine_static') },
                    { value: 'app-runtime', label: t('brief_engine_app_runtime') },
                  ]}
                />
              </div>
            </div>

            <div className="brief-footer">
              <label className="toggle-inline">
                <input
                  type="checkbox"
                  checked={fastSkip}
                  onChange={(e) => setFastSkip(e.target.checked)}
                  data-testid="brief-fast-skip"
                />
                <span>{t('brief_skip')}</span>
              </label>
              <button
                type="button"
                className="primary-btn"
                disabled={isGenerating}
                onClick={() => {
                  if (currentProject) void confirmBrief(currentProject.id)
                }}
                data-testid="brief-confirm-btn"
              >
                {t('brief_confirm', { count: briefDraft.variantCount })}
              </button>
            </div>
          </div>
        )}

        {/* Active Portable Python Runtime Progress */}
        {runtimeProgress && (
          <div className="phase-capsule" data-testid="python-runtime-progress">
            <div className="phase-head">
              <div className="phase-head-left">
                <span className="status-dot" />
                <span className="phase-title">{t('python_runtime_title')}</span>
              </div>
              <span className="phase-badge tabular">{runtimeProgress.percent}%</span>
            </div>
            <div className="phase-body">
              <div style={{ marginBottom: 6 }}>
                {isZh ? runtimeProgress.message : runtimeProgress.messageEn}
              </div>
              <div className="runtime-progress-track">
                <div
                  className="runtime-progress-fill"
                  style={{ width: `${Math.min(100, Math.max(0, runtimeProgress.percent))}%` }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Suspended L2 Permission Prompt Approval Cards */}
        {pendingPermissions.map((perm) => (
          <div
            key={perm.requestId}
            className="perm-card"
            data-testid={`permission-prompt-card-${perm.requestId}`}
          >
            <div className="perm-head">
              <span className="perm-title">
                <ShieldAlert size={14} style={{ color: 'var(--status-warn)', flexShrink: 0 }} />
                <span>{t('perm_prompt_title')}</span>
              </span>
              <span className="tag warn">{t('perm_risk_l2')}</span>
            </div>

            <div className="perm-meta">
              <span className="tag">{getOperationLabel(perm.operationKind)}</span>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                {isZh ? perm.reason : perm.reasonEn}
              </span>
            </div>

            <div className="perm-target-block">
              <div className="brief-label">
                <span>{t('perm_target_label')}</span>
              </div>
              <code className="perm-target mono">{perm.command ?? perm.target}</code>
            </div>

            <div className="perm-actions">
              <button
                type="button"
                className="outline-btn"
                style={{ fontSize: 11, height: 26, padding: '0 9px' }}
                onClick={() => resolvePermission(perm.runId, perm.requestId, 'deny').catch(() => {})}
                data-testid={`perm-deny-${perm.requestId}`}
              >
                {t('perm_deny')}
              </button>
              <button
                type="button"
                className="outline-btn"
                style={{ fontSize: 11, height: 26, padding: '0 9px' }}
                onClick={() =>
                  resolvePermission(perm.runId, perm.requestId, 'allow-session').catch(() => {})
                }
                data-testid={`perm-allow-session-${perm.requestId}`}
              >
                {t('perm_allow_session')}
              </button>
              <button
                type="button"
                className="primary-btn"
                style={{ fontSize: 11, height: 26, padding: '0 10px' }}
                onClick={() =>
                  resolvePermission(perm.runId, perm.requestId, 'allow-once').catch(() => {})
                }
                data-testid={`perm-allow-once-${perm.requestId}`}
              >
                {t('perm_allow_once')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </aside>
  )
}
