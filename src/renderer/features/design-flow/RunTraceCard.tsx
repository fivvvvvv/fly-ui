import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Info,
  Loader2,
  RotateCcw,
  ScanEye,
  ShieldCheck,
  Wrench,
} from 'lucide-react'
import type { VisualAuditIssueSeverity, VisualAuditSummary } from '@shared/types/domain'
import type { ChatFeedItem } from '../../stores/useAgentStore'
import { useAgentStore } from '../../stores/useAgentStore'
import { useCanvasStore } from '../../stores/useCanvasStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import {
  formatDiagnosticsClipboardText,
  formatElapsedCompact,
  formatStageLabel,
  mergeVisualAuditLists,
  summarizeVisualAuditsHeader,
} from '../../utils/runObservability'

interface RunTraceCardProps {
  message: ChatFeedItem
  isFocused?: boolean
}

export const RunTraceCard: React.FC<RunTraceCardProps> = ({ message, isFocused = false }) => {
  const { t, i18n } = useTranslation()
  const isZh = i18n.language === 'zh'

  const currentProject = useProjectStore((s) => s.currentProject)
  const isGenerating = useAgentStore((s) => s.isGenerating)
  const retryingRunId = useAgentStore((s) => s.retryingRunId)
  const retryRun = useAgentStore((s) => s.retryRun)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const trace = message.runTrace
  const diagnostics = message.diagnostics ?? trace?.diagnostics
  const isError =
    message.badge === 'ERROR' || trace?.status === 'error' || Boolean(message.errorCode && message.role === 'system')
  const isWarn =
    !isError && (message.badge === 'WARN' || trace?.status === 'warn' || message.role === 'failover')
  const isRunning = Boolean(message.isLiveTrace || trace?.status === 'running')
  const isCancelled = !isError && (message.badge === 'CANCELLED' || trace?.status === 'cancelled')

  const statusKey = isError
    ? 'error'
    : isRunning
      ? 'running'
      : isWarn
        ? 'warn'
        : isCancelled
          ? 'cancelled'
          : 'done'

  const thinkingText = trace?.thinking ?? ''
  const hasThinking = Boolean(trace?.hasNativeThinking || thinkingText.trim().length > 0)
  const steps = trace?.steps ?? message.steps ?? []
  const routeMeta = trace?.routeMeta
  const progress = trace?.progress
  const visualAudits = mergeVisualAuditLists(
    message.visualAudits,
    message.visualAudit,
    trace?.visualAudits,
    trace?.visualAudit,
  )
  const hasVisualAudit = visualAudits.length > 0
  const auditHeader = hasVisualAudit ? summarizeVisualAuditsHeader(visualAudits) : null
  const hasMeta = Boolean(
    routeMeta?.modelName ||
      routeMeta?.provider ||
      (progress &&
        (progress.textBytes > 0 ||
          progress.toolBytes > 0 ||
          (progress.activeFiles && progress.activeFiles.length > 0) ||
          (progress.preflightRetries ?? 0) > 0)),
  )
  const hasBody =
    hasThinking ||
    steps.length > 0 ||
    hasVisualAudit ||
    isError ||
    Boolean(diagnostics) ||
    hasMeta

  const [bodyExpanded, setBodyExpanded] = useState<boolean>(
    isRunning || isError || isWarn || isFocused || steps.length > 0 || hasThinking || hasVisualAudit,
  )
  const [thinkingManual, setThinkingManual] = useState<boolean | null>(null)
  const [visualAuditManual, setVisualAuditManual] = useState<boolean | null>(null)
  const [rawExpanded, setRawExpanded] = useState<boolean>(false)

  useEffect(() => {
    if (isError || isFocused) {
      setBodyExpanded(true)
    }
  }, [isError, isFocused])

  // Auto-expand Thinking Stream while running, auto-collapse upon completion unless user manually toggled
  const thinkingOpen = thinkingManual !== null ? thinkingManual : isRunning || isError
  const visualAuditOpen =
    visualAuditManual !== null
      ? visualAuditManual
      : Boolean(auditHeader?.shouldDefaultExpand || isFocused)

  const getAuditStatusLabel = (status: VisualAuditSummary['status']): string => {
    switch (status) {
      case 'passed':
        return t('va_status_passed')
      case 'healed':
        return t('va_status_healed')
      case 'warn':
        return t('va_status_warn')
      case 'failed':
        return t('va_status_failed')
      case 'skipped':
        return t('va_status_skipped')
    }
  }

  const getSeverityLabel = (severity: VisualAuditIssueSeverity): string => {
    switch (severity) {
      case 'critical':
        return t('va_sev_critical')
      case 'high':
        return t('va_sev_high')
      case 'medium':
        return t('va_sev_medium')
      case 'low':
        return t('va_sev_low')
    }
  }

  const getViewportLabel = (preset: VisualAuditSummary['viewportPreset']): string => {
    switch (preset) {
      case 'tablet':
        return t('vp_tablet')
      case 'mobile':
        return t('vp_mobile')
      default:
        return t('vp_desktop')
    }
  }

  let locIssueCounter = 0

  const badgeText =
    message.role === 'failover'
      ? t('failover_tag')
      : isRunning
        ? 'LIVE'
        : (message.badge ?? (isError ? 'ERROR' : isWarn ? 'WARN' : 'DONE'))

  const headerTitle = isZh ? message.text : (message.textEn ?? message.text)
  const totalBytes = (progress?.textBytes ?? 0) + (progress?.toolBytes ?? 0)
  const receivedKb = totalBytes > 0 ? Math.max(0.1, Math.round((totalBytes / 1024) * 10) / 10) : 0
  const durationLabel =
    typeof trace?.durationMs === 'number' && trace.durationMs >= 0
      ? formatElapsedCompact(trace.durationMs)
      : undefined
  const thinkingDurationLabel = (() => {
    if (!trace?.thinkingStartedAt) return undefined
    const startMs = Date.parse(trace.thinkingStartedAt)
    const endIso = trace.thinkingFinishedAt ?? trace.finishedAt
    const endMs = endIso ? Date.parse(endIso) : Number.NaN
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return undefined
    return formatElapsedCompact(endMs - startMs)
  })()
  const hasRetryContext = Boolean(
    trace?.retryPayload ||
      (message.runId && !message.runId.startsWith('err-')),
  )
  const canRetry = Boolean(
    currentProject &&
      (isError || isCancelled) &&
      diagnostics?.retryable !== false &&
      hasRetryContext,
  )
  const isRetryingThis = Boolean(
    retryingRunId && (retryingRunId === message.runId || retryingRunId === 'latest'),
  )

  const handleCopyDiagnostics = async () => {
    const payload = formatDiagnosticsClipboardText(trace, diagnostics, i18n.language)
    try {
      await navigator.clipboard?.writeText(payload)
      showToast(t('run_trace_diag_copied'))
    } catch {
      showToast(payload.slice(0, 140))
    }
  }

  const handleRetry = async () => {
    if (!currentProject || isGenerating) return
    const res = await retryRun(currentProject.id, message.runId, diagnostics?.routeId)
    if (res.runId && !res.code) {
      showToast(t('run_trace_retry_started'))
    }
  }

  const capsuleToneClass =
    statusKey === 'error'
      ? 'is-error'
      : statusKey === 'warn'
        ? 'is-warn'
        : statusKey === 'running'
          ? 'is-running'
          : statusKey === 'cancelled'
            ? 'is-cancelled'
            : ''

  return (
    <div
      className={`phase-capsule ${capsuleToneClass} ${isFocused ? 'is-focused' : ''}`}
      data-testid="run-trace-card"
      data-run-id={message.runId ?? message.id}
      data-status={statusKey}
    >
      <button
        type="button"
        className="phase-head"
        onClick={() => {
          if (hasBody) setBodyExpanded((prev) => !prev)
        }}
        aria-expanded={hasBody ? bodyExpanded : undefined}
        data-testid="run-trace-header"
      >
        <div className="phase-head-left">
          {isRunning ? (
            <Loader2 size={12} className="run-spin" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          ) : isError ? (
            <AlertTriangle size={12} style={{ color: 'var(--status-danger)', flexShrink: 0 }} />
          ) : (
            <span className={`status-dot ${capsuleToneClass}`} />
          )}
          <span className={`phase-title ${isError || bodyExpanded ? 'wrap-allowed' : ''}`}>
            {headerTitle}
          </span>
        </div>
        <div className="phase-head-right">
          {durationLabel && !isRunning && (
            <span className="phase-duration tabular">{durationLabel}</span>
          )}
          <span className={`phase-badge ${capsuleToneClass}`}>{badgeText}</span>
          {hasBody &&
            (bodyExpanded ? (
              <ChevronDown size={12} className="phase-chevron" />
            ) : (
              <ChevronRight size={12} className="phase-chevron" />
            ))}
        </div>
      </button>

      {hasBody && bodyExpanded && (
        <div className="phase-body">
          {hasMeta && (
            <div className="run-trace-meta-row" data-testid="run-trace-meta">
              {(routeMeta?.provider || routeMeta?.modelName) && (
                <span className="run-trace-meta-chip">
                  {t('run_trace_route_label')}: {[routeMeta.provider, routeMeta.modelName].filter(Boolean).join(' · ')}
                </span>
              )}
              {receivedKb > 0 && (
                <span className="run-trace-meta-chip tabular">
                  {t('run_trace_received_kb', { kb: receivedKb })}
                </span>
              )}
              {progress?.activeFiles && progress.activeFiles.length > 0 && (
                <span className="run-trace-meta-chip mono">
                  {t('run_trace_active_files', { files: progress.activeFiles.slice(-2).join(', ') })}
                </span>
              )}
              {(progress?.preflightRetries ?? 0) > 0 && (
                <span className="run-trace-meta-chip warn tabular">
                  {t('run_trace_preflight_retries', { count: progress?.preflightRetries ?? 0 })}
                </span>
              )}
            </div>
          )}

          {hasThinking && (
            <div
              className="run-trace-thinking"
              data-testid="run-trace-thinking"
              data-expanded={thinkingOpen ? 'true' : 'false'}
            >
              <button
                type="button"
                className="run-trace-thinking-toggle"
                onClick={() => setThinkingManual(!thinkingOpen)}
                data-testid="run-trace-thinking-toggle"
              >
                <span className="run-trace-thinking-label">
                  <Brain size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <span>
                    {isRunning ? t('run_trace_thinking_live') : t('run_trace_thinking_title')}
                  </span>
                </span>
                <span className="run-trace-thinking-meta tabular">
                  <span>{t('run_trace_thinking_chars', { count: thinkingText.length })}</span>
                  {thinkingDurationLabel && <span>· {thinkingDurationLabel}</span>}
                  {thinkingOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                </span>
              </button>
              {thinkingOpen && (
                <div className="run-trace-thinking-body" data-testid="run-trace-thinking-body">
                  <pre className="run-trace-thinking-pre">{thinkingText}</pre>
                  {trace?.thinkingTruncated && (
                    <div className="run-trace-thinking-note">
                      {t('run_trace_thinking_truncated', { bytes: trace.thinkingBytes })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {steps.length > 0 && (
            <div className="run-trace-steps" data-testid="run-trace-steps">
              {steps.map((st) => (
                <div key={st.id} className={`phase-step step-${st.status}`}>
                  <div className="phase-step-main">
                    <span className={`run-trace-step-dot status-${st.status}`} />
                    <div className="phase-step-copy">
                      <span>{isZh ? st.title : (st.titleEn ?? st.title)}</span>
                      {(st.detail || st.detailEn) && (
                        <span className="phase-step-detail">
                          {isZh ? (st.detail ?? st.detailEn) : (st.detailEn ?? st.detail)}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="tabular phase-step-dur">{st.durationLabel}</span>
                </div>
              ))}
            </div>
          )}

          {hasVisualAudit && auditHeader && (
            <div
              className={`run-trace-va tone-${auditHeader.overallStatus}`}
              data-testid="run-trace-visual-audit"
              data-expanded={visualAuditOpen ? 'true' : 'false'}
            >
              <button
                type="button"
                className="run-trace-va-toggle"
                aria-expanded={visualAuditOpen}
                onClick={() => setVisualAuditManual(!visualAuditOpen)}
                data-testid="run-trace-visual-audit-toggle"
              >
                <span className="run-trace-va-title-wrap">
                  {auditHeader.overallStatus === 'failed' ? (
                    <AlertTriangle size={11} style={{ color: 'var(--status-danger)', flexShrink: 0 }} />
                  ) : auditHeader.overallStatus === 'warn' ? (
                    <AlertTriangle size={11} style={{ color: 'var(--status-warn)', flexShrink: 0 }} />
                  ) : auditHeader.overallStatus === 'passed' ||
                    auditHeader.overallStatus === 'healed' ? (
                    <ShieldCheck size={11} style={{ color: 'var(--status-live)', flexShrink: 0 }} />
                  ) : (
                    <ScanEye size={11} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  )}
                  <span>{t('va_section_title')}</span>
                  <span className={`va-status-pill tone-${auditHeader.overallStatus}`}>
                    {getAuditStatusLabel(auditHeader.overallStatus)}
                  </span>
                </span>
                <span className="run-trace-va-meta tabular">
                  <span>
                    {t('va_rounds_compact', {
                      executed: auditHeader.roundsExecuted,
                      max: auditHeader.maxRounds,
                    })}
                  </span>
                  <span>
                    ·{' '}
                    {auditHeader.totalIssues > 0
                      ? t('va_issues_compact', {
                          total: auditHeader.totalIssues,
                          fixed: auditHeader.fixedIssues,
                        })
                      : t('va_zero_issues')}
                  </span>
                  {visualAuditOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                </span>
              </button>

              {visualAuditOpen && (
                <div className="run-trace-va-body" data-testid="run-trace-visual-audit-body">
                  {visualAudits.map((audit) => {
                    const jsCompileFaults =
                      audit.metrics.runtimeErrors +
                      audit.metrics.compileErrors +
                      audit.metrics.consoleErrors
                    const mediaNetFaults =
                      audit.metrics.brokenImages + audit.metrics.failedResources
                    const overflowFaults = audit.metrics.overflowIssues
                    const clipOverlapFaults =
                      audit.metrics.truncationIssues + audit.metrics.overlapIssues
                    const zeroSizeFaults = audit.metrics.zeroSizeElements
                    const blankTimeoutFaults =
                      (audit.metrics.blankScreen ? 1 : 0) + (audit.metrics.readyTimedOut ? 1 : 0)

                    const metricsPills = [
                      {
                        key: 'js',
                        label: t('va_metric_js_compile'),
                        count: jsCompileFaults,
                        severe: jsCompileFaults > 0,
                      },
                      {
                        key: 'media',
                        label: t('va_metric_media_net'),
                        count: mediaNetFaults,
                        severe: mediaNetFaults > 0,
                      },
                      {
                        key: 'overflow',
                        label: t('va_metric_overflow'),
                        count: overflowFaults,
                        severe: false,
                      },
                      {
                        key: 'clip',
                        label: t('va_metric_clip_overlap'),
                        count: clipOverlapFaults,
                        severe: false,
                      },
                      {
                        key: 'zero',
                        label: t('va_metric_zero_size'),
                        count: zeroSizeFaults,
                        severe: false,
                      },
                      {
                        key: 'blank',
                        label: t('va_metric_blank_timeout'),
                        count: blankTimeoutFaults,
                        severe: blankTimeoutFaults > 0,
                      },
                    ]

                    const hasDegradedVision =
                      audit.visionStatus === 'degraded_no_vision' ||
                      audit.visionStatus === 'degraded_error'
                    const visionNoticeText = isZh
                      ? (audit.visionNotice || t('va_vision_degraded_default'))
                      : (audit.visionNoticeEn || audit.visionNotice || t('va_vision_degraded_default'))
                    const rollbackText = isZh
                      ? (audit.rollbackReason || t('va_rollback_default'))
                      : (audit.rollbackReasonEn || audit.rollbackReason || t('va_rollback_default'))
                    const auditSummaryText = isZh
                      ? (audit.summary || audit.summaryEn)
                      : (audit.summaryEn || audit.summary)
                    const auditTitleText = isZh
                      ? (audit.artboardTitle || audit.artboardId)
                      : (audit.artboardTitleEn || audit.artboardTitle || audit.artboardId)
                    const hasUnresolved =
                      audit.issues.some((iss) => !iss.fixed) ||
                      (!audit.passed && audit.status !== 'skipped')

                    return (
                      <div
                        key={audit.artboardId}
                        className="va-artboard-block"
                        data-artboard-id={audit.artboardId}
                      >
                        {visualAudits.length > 1 && (
                          <div className="va-artboard-head">
                            <span className="va-artboard-name">{auditTitleText}</span>
                            <div className="va-artboard-head-right tabular">
                              <span className="va-viewport-tag">{getViewportLabel(audit.viewportPreset)}</span>
                              <span className={`va-status-pill tone-${audit.status}`}>
                                {getAuditStatusLabel(audit.status)}
                              </span>
                              <span className="va-round-mini">
                                {audit.roundsExecuted}/{audit.maxRounds}
                              </span>
                            </div>
                          </div>
                        )}

                        {auditSummaryText && (
                          <div className="va-summary-line">{auditSummaryText}</div>
                        )}

                        <div className="va-metrics-grid">
                          {metricsPills.map((pill) => (
                            <span
                              key={pill.key}
                              className={`va-metric-pill tabular ${
                                pill.count > 0 ? (pill.severe ? 'is-danger' : 'is-warn') : ''
                              }`}
                            >
                              <span>{pill.label}</span>
                              <strong>{pill.count}</strong>
                            </span>
                          ))}
                        </div>

                        {hasDegradedVision && (
                          <div className="va-vision-notice" data-testid="visual-audit-vision-notice">
                            <Info size={11} style={{ flexShrink: 0, marginTop: 1 }} />
                            <span>{visionNoticeText}</span>
                          </div>
                        )}

                        {audit.rolledBack && (
                          <div
                            className="va-rollback-banner"
                            data-testid="visual-audit-rollback-banner"
                          >
                            <div className="va-rollback-head">
                              <AlertTriangle size={11} style={{ flexShrink: 0 }} />
                              <strong>{t('va_rollback_title')}</strong>
                              {audit.rollbackSnapshotId && (
                                <span className="va-snapshot-tag mono">
                                  {audit.rollbackSnapshotId}
                                </span>
                              )}
                            </div>
                            <div className="va-rollback-reason">{rollbackText}</div>
                          </div>
                        )}

                        {audit.issues.length === 0 ? (
                          audit.status !== 'skipped' && (
                            <div className="va-empty-ok">
                              <CheckCircle2
                                size={11}
                                style={{ color: 'var(--status-live)', flexShrink: 0 }}
                              />
                              <span>{t('va_no_issues_ok')}</span>
                            </div>
                          )
                        ) : (
                          <div className="va-issue-list">
                            {audit.issues.map((issue) => {
                              const issueMsg = isZh
                                ? (issue.message || issue.messageEn)
                                : (issue.messageEn || issue.message)
                              const issueSuggestion = isZh
                                ? (issue.suggestion || issue.suggestionEn)
                                : (issue.suggestionEn || issue.suggestion)
                              const currentLocIdx = issue.loc ? locIssueCounter++ : -1

                              return (
                                <div
                                  key={issue.id}
                                  className={`va-issue-item ${issue.fixed ? 'is-fixed' : ''}`}
                                >
                                  <div className="va-issue-head">
                                    <span className={`va-sev-badge sev-${issue.severity}`}>
                                      {getSeverityLabel(issue.severity)}
                                    </span>
                                    <span className="va-src-badge">
                                      {issue.source === 'vision'
                                        ? t('va_src_vision')
                                        : t('va_src_deterministic')}
                                    </span>
                                    <span
                                      className={`va-fix-badge ${issue.fixed ? 'is-fixed' : 'is-open'}`}
                                    >
                                      {issue.fixed ? t('va_issue_fixed') : t('va_issue_open')}
                                    </span>
                                  </div>

                                  <div className="va-issue-msg">{issueMsg}</div>

                                  {issueSuggestion && (
                                    <div className="va-issue-suggestion">{issueSuggestion}</div>
                                  )}

                                  {issue.loc && (
                                    <button
                                      type="button"
                                      className="va-issue-loc-btn"
                                      data-testid={`visual-audit-issue-loc-${currentLocIdx}`}
                                      data-loc={issue.loc}
                                      data-artboard-id={audit.artboardId}
                                      onClick={() => {
                                        useCanvasStore
                                          .getState()
                                          .focusArtboardElement(audit.artboardId, issue.loc)
                                        showToast(t('toast_va_located', { loc: issue.loc }))
                                      }}
                                    >
                                      <Crosshair size={10} style={{ flexShrink: 0 }} />
                                      <span className="mono va-issue-loc-text">{issue.loc}</span>
                                      <span className="va-issue-loc-cta">{t('va_locate_cta')}</span>
                                    </button>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        )}

                        {hasUnresolved && currentProject && (
                          <div className="va-actions">
                            <button
                              type="button"
                              className="primary-btn va-self-heal-btn"
                              disabled={isGenerating}
                              data-testid="run-trace-self-heal-btn"
                              data-artboard-id={audit.artboardId}
                              onClick={() => {
                                if (!currentProject || isGenerating) return
                                void useAgentStore
                                  .getState()
                                  .runVisualSelfHeal(
                                    currentProject.id,
                                    audit.artboardId,
                                    message.runId,
                                    audit.viewportPreset,
                                  )
                              }}
                            >
                              <Wrench size={11} />
                              <span>{t('va_self_heal_btn')}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {(isError || (isWarn && diagnostics)) && (
            <div
              className={`run-trace-diag ${isError ? 'is-error' : 'is-warn'}`}
              data-testid="run-trace-error-panel"
            >
              <div className="run-trace-diag-head">
                <strong>{t('run_trace_diag_title')}</strong>
                {diagnostics?.errorCode && (
                  <span className="run-trace-diag-code mono">{diagnostics.errorCode}</span>
                )}
              </div>

              <div className="run-trace-diag-summary">
                {isZh
                  ? (diagnostics?.summary ?? message.text)
                  : (diagnostics?.summaryEn ?? message.textEn ?? message.text)}
              </div>

              {diagnostics && (
                <div className="run-trace-diag-grid">
                  {(diagnostics.provider || diagnostics.modelName) && (
                    <span className="run-trace-meta-chip">
                      {[diagnostics.provider, diagnostics.modelName].filter(Boolean).join(' / ')}
                    </span>
                  )}
                  <span className="run-trace-meta-chip">
                    {t('run_trace_diag_stage')}: {formatStageLabel(diagnostics.stage, i18n.language)}
                  </span>
                  {typeof diagnostics.httpStatus === 'number' && (
                    <span className="run-trace-meta-chip tabular">
                      {t('run_trace_diag_http')} {diagnostics.httpStatus}
                    </span>
                  )}
                  {diagnostics.finishReason && (
                    <span className="run-trace-meta-chip mono">
                      {t('run_trace_diag_finish')}: {diagnostics.finishReason}
                    </span>
                  )}
                </div>
              )}

              {diagnostics?.rawExcerpt && (
                <div className="run-trace-diag-raw">
                  <button
                    type="button"
                    className="run-trace-raw-toggle"
                    onClick={() => setRawExpanded((v) => !v)}
                  >
                    {rawExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    <span>{t('run_trace_diag_raw')}</span>
                  </button>
                  {rawExpanded && <pre className="run-trace-raw-pre mono">{diagnostics.rawExcerpt}</pre>}
                </div>
              )}

              <div className="run-trace-diag-actions">
                {canRetry && (
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ height: 26, fontSize: 11, padding: '0 10px' }}
                    disabled={isGenerating || isRetryingThis}
                    onClick={() => {
                      void handleRetry()
                    }}
                    data-testid="run-trace-retry-btn"
                  >
                    <RotateCcw size={11} />
                    <span>{isRetryingThis ? t('run_trace_retrying') : t('run_trace_retry_btn')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="outline-btn"
                  style={{ height: 26, fontSize: 11, padding: '0 10px' }}
                  onClick={() => {
                    void handleCopyDiagnostics()
                  }}
                  data-testid="run-trace-copy-btn"
                >
                  <Copy size={11} />
                  <span>{t('run_trace_copy_diag_btn')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
