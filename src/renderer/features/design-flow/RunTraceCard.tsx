import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Brain,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  RotateCcw,
} from 'lucide-react'
import type { ChatFeedItem } from '../../stores/useAgentStore'
import { useAgentStore } from '../../stores/useAgentStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import {
  formatDiagnosticsClipboardText,
  formatElapsedCompact,
  formatStageLabel,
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
  const hasMeta = Boolean(
    routeMeta?.modelName ||
      routeMeta?.provider ||
      (progress &&
        (progress.textBytes > 0 ||
          progress.toolBytes > 0 ||
          (progress.activeFiles && progress.activeFiles.length > 0) ||
          (progress.preflightRetries ?? 0) > 0)),
  )
  const hasBody = hasThinking || steps.length > 0 || isError || Boolean(diagnostics) || hasMeta

  const [bodyExpanded, setBodyExpanded] = useState<boolean>(
    isRunning || isError || isWarn || isFocused || steps.length > 0 || hasThinking,
  )
  const [thinkingManual, setThinkingManual] = useState<boolean | null>(null)
  const [rawExpanded, setRawExpanded] = useState<boolean>(false)

  useEffect(() => {
    if (isError || isFocused) {
      setBodyExpanded(true)
    }
  }, [isError, isFocused])

  // Auto-expand Thinking Stream while running, auto-collapse upon completion unless user manually toggled
  const thinkingOpen = thinkingManual !== null ? thinkingManual : isRunning || isError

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
