import React from 'react'
import { useTranslation } from 'react-i18next'
import { ShieldAlert, X } from 'lucide-react'
import type { PermissionOperationKind } from '@shared/types/domain'
import { useAgentStore } from '../../stores/useAgentStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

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
  const layout = useWorkbenchStore((s) => s.layout)
  const leftDrawerOpen = useWorkbenchStore((s) => s.leftDrawerOpen)
  const setLeftDrawerOpen = useWorkbenchStore((s) => s.setLeftDrawerOpen)

  const currentProject = useProjectStore((s) => s.currentProject)
  const artboards = useProjectStore((s) => s.artboards)
  const activeArtboardId = useProjectStore((s) => s.activeArtboardId)
  const updateProjectTokens = useProjectStore((s) => s.updateProjectTokens)

  const messages = useAgentStore((s) => s.messages)
  const briefDraft = useAgentStore((s) => s.briefDraft)
  const cdpCapsuleOpen = useAgentStore((s) => s.cdpCapsuleOpen)
  const pendingPermissions = useAgentStore((s) => s.pendingPermissions)
  const runtimeProgress = useAgentStore((s) => s.runtimeProgress)
  const setBriefDraft = useAgentStore((s) => s.setBriefDraft)
  const confirmBrief = useAgentStore((s) => s.confirmBrief)
  const toggleCdpCapsule = useAgentStore((s) => s.toggleCdpCapsule)
  const resolvePermission = useAgentStore((s) => s.resolvePermission)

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
  const closedInDock = layout === 'dock' && !leftDrawerOpen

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
          {artboards.map((ab) => {
            const active = activeArtboardId === ab.id
            const isVariant = ab.parentId !== null
            return (
              <button
                key={ab.id}
                type="button"
                className={`tree-item ${isVariant ? 'tree-indent' : ''} ${active ? 'active' : ''}`}
                onClick={() => onFocusArtboard(ab.id)}
              >
                <span className="tree-item-left">
                  <span style={{ opacity: isVariant ? 0.55 : 0.9 }}>
                    {isVariant ? '↳' : '◻'}
                  </span>
                  <span className="truncate">{isZh ? ab.title : ab.titleEn}</span>
                </span>
                <span className="tree-meta tabular">
                  {isVariant ? 'Variant' : `${ab.snapshots.length} ${isZh ? 'Snapshot' : 'snaps'}`}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Design Flow Feed */}
      <div className="flow-feed">
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="msg-user">
              {m.i18nKey ? t(m.i18nKey) : m.text}
            </div>
          ) : (
            <div key={m.id} className="phase-capsule">
              <div className="phase-head">
                <div className="phase-head-left">
                  <span className="status-dot" />
                  <span className="phase-title">{isZh ? m.text : (m.textEn ?? m.text)}</span>
                </div>
                <span className="phase-badge">{m.badge ?? 'DONE'}</span>
              </div>
              {m.steps && (
                <div className="phase-body">
                  {m.steps.map((st) => (
                    <div key={st.id} className="phase-step">
                      <span>{isZh ? st.title : (st.titleEn ?? st.title)}</span>
                      <span className="tabular" style={{ color: 'var(--text-muted)' }}>
                        {st.durationLabel}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ),
        )}

        {/* Interactive Design Brief Confirmation Card */}
        <div className="brief-card">
          <div className="brief-head">
            <span className="brief-title">
              <span style={{ color: 'var(--accent)' }}>✦</span>
              <span>{t('brief_title')}</span>
            </span>
            <span className="tag accent">{currentProject?.activeSkillSlug ?? 'superdesign'}</span>
          </div>

          <div className="brief-row">
            <div className="brief-label">
              <span>{t('brief_palette')}</span>
              <span className="tabular">{currentProject?.tokens.accent ?? briefDraft.accent}</span>
            </div>
            <div className="palette-strip">
              {BRIEF_PALETTES.map((pal) => {
                const selected =
                  (currentProject?.tokens.accent ?? briefDraft.accent).toUpperCase() === pal.hex
                return (
                  <button
                    key={pal.hex}
                    type="button"
                    className={`palette-opt ${selected ? 'active' : ''}`}
                    onClick={() => {
                      setBriefDraft({ accent: pal.hex })
                      updateProjectTokens({ accent: pal.hex, paletteName: t(pal.key) }).catch(
                        () => {},
                      )
                    }}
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

          <div className="brief-row">
            <div className="brief-label">
              <span>{t('brief_direction')}</span>
            </div>
            <div className="chip-row">
              {(
                [
                  ['editorial', 'dir_editorial'],
                  ['hardware', 'dir_hardware'],
                  ['minimal', 'dir_minimal'],
                ] as const
              ).map(([dir, key]) => (
                <button
                  key={dir}
                  type="button"
                  className={`style-chip ${briefDraft.direction === dir ? 'active' : ''}`}
                  onClick={() => setBriefDraft({ direction: dir })}
                >
                  {t(key)}
                </button>
              ))}
            </div>
          </div>

          <div
            className="brief-row"
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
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

          <div className="brief-footer">
            <label className="toggle-inline">
              <input
                type="checkbox"
                checked={briefDraft.fastSkip}
                onChange={(e) => setBriefDraft({ fastSkip: e.target.checked })}
              />
              <span>{t('brief_skip')}</span>
            </label>
            <button
              type="button"
              className="primary-btn"
              onClick={() => {
                if (currentProject) confirmBrief(currentProject.id).catch(() => {})
              }}
            >
              {t('brief_confirm', { count: briefDraft.variantCount })}
            </button>
          </div>
        </div>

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

        {/* Low-Noise Phase Timeline Capsule */}
        <div className="phase-capsule">
          <button type="button" className="phase-head" onClick={toggleCdpCapsule}>
            <div className="phase-head-left">
              <span className="status-dot" />
              <span className="phase-title">{t('phase_summary')}</span>
            </div>
            <span className="phase-badge">PHASE 1</span>
          </button>
          {cdpCapsuleOpen && (
            <div className="phase-body">
              <div className="phase-step">
                <span>{t('step_1')}</span>
                <span className="tabular" style={{ color: 'var(--text-muted)' }}>
                  0.2s
                </span>
              </div>
              <div className="phase-step">
                <span>{t('step_2')}</span>
                <span className="tabular" style={{ color: 'var(--text-muted)' }}>
                  0.8s
                </span>
              </div>
              <div className="phase-step">
                <span>{t('step_3')}</span>
                <span className="tabular" style={{ color: 'var(--status-live)' }}>
                  READY
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}
