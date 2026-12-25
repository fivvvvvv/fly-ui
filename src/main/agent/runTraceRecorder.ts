import { MAX_PERSISTED_THINKING_BYTES } from '@shared/constants/workbench'
import type {
  AgentPhaseStep,
  AgentRunDiagnostics,
  AgentRunProgressMetrics,
  AgentRunRetryPayload,
  AgentRunRouteMeta,
  AgentRunStage,
  AgentRunTrace,
  AgentRunTraceStatus,
  AgentStreamEvent,
  DesignBriefDraft,
  VisualAuditSummary,
} from '@shared/types/domain'
import { truncateUtf8ToMaxBytes } from '../storage/projectWorkspaceStore'

function stripBase64FieldsDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripBase64FieldsDeep(item)) as unknown as T
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'dataBase64' || k === 'screenshotBase64') continue
      out[k] = stripBase64FieldsDeep(v)
    }
    return out as T
  }
  return value
}

export class RunTraceRecorder {
  public readonly runId: string
  public readonly startedAt: string
  private readonly startedAtMs: number
  private stage: AgentRunStage
  private routeMeta?: AgentRunRouteMeta
  private thinking = ''
  private thinkingBytes = 0
  private hasNativeThinking = false
  private thinkingStartedAt?: string
  private thinkingFinishedAt?: string
  private steps: AgentPhaseStep[] = []
  private progress: AgentRunProgressMetrics = {
    textBytes: 0,
    toolBytes: 0,
    thinkingBytes: 0,
    activeFiles: [],
    preflightRetries: 0,
  }
  private retryPayload?: AgentRunRetryPayload
  private visualAudits: VisualAuditSummary[] = []
  private readonly emit: (event: AgentStreamEvent) => void

  constructor(opts: {
    runId: string
    stage: AgentRunStage
    emit: (event: AgentStreamEvent) => void
    retryPayload?: AgentRunRetryPayload
  }) {
    this.runId = opts.runId
    this.stage = opts.stage
    this.emit = opts.emit
    this.retryPayload = opts.retryPayload
    this.startedAtMs = Date.now()
    this.startedAt = new Date(this.startedAtMs).toISOString()
  }

  getStage(): AgentRunStage {
    return this.stage
  }

  setStage(stage: AgentRunStage): void {
    this.stage = stage
  }

  getRouteMeta(): AgentRunRouteMeta | undefined {
    return this.routeMeta ? { ...this.routeMeta } : undefined
  }

  setRouteMeta(meta: AgentRunRouteMeta): void {
    const changed =
      this.routeMeta?.routeId !== meta.routeId ||
      this.routeMeta?.provider !== meta.provider ||
      this.routeMeta?.modelName !== meta.modelName
    this.routeMeta = { ...meta }
    if (changed) {
      const label = meta.label ?? meta.modelName ?? meta.provider ?? 'Model Route'
      this.emitTraceUpdate(
        `已连接模型通道「${label}」(${meta.modelName ?? meta.provider ?? ''})`,
        `Connected Model Route "${label}" (${meta.modelName ?? meta.provider ?? ''})`,
      )
    }
  }

  setRetryPayload(payload: AgentRunRetryPayload | undefined): void {
    this.retryPayload = payload
  }

  getRetryPayload(): AgentRunRetryPayload | undefined {
    return this.retryPayload
  }

  getSteps(): AgentPhaseStep[] {
    return this.steps.map((s) => ({ ...s }))
  }

  upsertVisualAudit(summary: VisualAuditSummary): void {
    const clean = stripBase64FieldsDeep(summary)
    const idx = this.visualAudits.findIndex((item) => item.artboardId === clean.artboardId)
    if (idx >= 0) {
      this.visualAudits[idx] = clean
    } else {
      this.visualAudits.push(clean)
    }
  }

  getVisualAudits(): VisualAuditSummary[] {
    return this.visualAudits.map((item) => stripBase64FieldsDeep(item))
  }

  getPrimaryVisualAudit(): VisualAuditSummary | undefined {
    return this.visualAudits[0] ? stripBase64FieldsDeep(this.visualAudits[0]) : undefined
  }

  getProgress(): AgentRunProgressMetrics {
    return {
      ...this.progress,
      ...(this.progress.activeFiles ? { activeFiles: [...this.progress.activeFiles] } : {}),
    }
  }

  appendThinking(delta: string, _native = true): void {
    if (!delta) return
    const now = new Date().toISOString()
    if (!this.thinkingStartedAt) {
      this.thinkingStartedAt = now
    }
    this.thinkingFinishedAt = now
    this.hasNativeThinking = true
    const deltaBytes = Buffer.byteLength(delta, 'utf8')
    this.thinkingBytes += deltaBytes
    this.progress.thinkingBytes = this.thinkingBytes
    // Keep live buffer bounded to 2x persistence cap in memory while reporting exact byte count
    if (Buffer.byteLength(this.thinking, 'utf8') < MAX_PERSISTED_THINKING_BYTES * 2) {
      this.thinking += delta
    }

    this.emit({
      runId: this.runId,
      type: 'thinking_delta',
      stage: this.stage,
      routeMeta: this.getRouteMeta(),
      thinkingDelta: delta,
      thinkingBytes: this.thinkingBytes,
      progress: this.getProgress(),
      message: '模型正在思考推理...',
      messageEn: 'Model thinking...',
    })
  }

  upsertStep(step: AgentPhaseStep): void {
    const idx = this.steps.findIndex((s) => s.id === step.id)
    if (idx >= 0) {
      this.steps[idx] = { ...this.steps[idx], ...step }
    } else {
      this.steps.push({ ...step })
    }
  }

  updateProgress(patch: Partial<AgentRunProgressMetrics>): void {
    this.progress = {
      ...this.progress,
      ...patch,
      activeFiles: patch.activeFiles
        ? [...new Set([...(this.progress.activeFiles ?? []), ...patch.activeFiles])]
        : this.progress.activeFiles,
    }
  }

  incrementPreflightRetries(): number {
    const next = (this.progress.preflightRetries ?? 0) + 1
    this.progress.preflightRetries = next
    return next
  }

  emitPhase(
    message: string,
    messageEn: string,
    extra?: Partial<Omit<AgentStreamEvent, 'runId' | 'type' | 'message' | 'messageEn'>>,
  ): void {
    const audits = this.getVisualAudits()
    this.emit({
      runId: this.runId,
      type: 'phase',
      stage: this.stage,
      routeMeta: this.getRouteMeta(),
      steps: this.getSteps(),
      progress: this.getProgress(),
      trace: this.snapshot('running'),
      ...(audits.length > 0 ? { visualAudit: audits[0], visualAudits: audits } : {}),
      message,
      messageEn,
      ...extra,
    })
  }

  emitTraceUpdate(
    message: string,
    messageEn: string,
    extra?: Partial<Omit<AgentStreamEvent, 'runId' | 'type' | 'message' | 'messageEn'>>,
  ): void {
    const audits = this.getVisualAudits()
    this.emit({
      runId: this.runId,
      type: 'trace_update',
      stage: this.stage,
      routeMeta: this.getRouteMeta(),
      steps: this.getSteps(),
      progress: this.getProgress(),
      trace: this.snapshot('running'),
      ...(audits.length > 0 ? { visualAudit: audits[0], visualAudits: audits } : {}),
      message,
      messageEn,
      ...extra,
    })
  }

  snapshot(
    status: AgentRunTraceStatus,
    opts?: {
      diagnostics?: AgentRunDiagnostics
      brief?: DesignBriefDraft
      finished?: boolean
    },
  ): AgentRunTrace {
    const trimmed = truncateUtf8ToMaxBytes(this.thinking, MAX_PERSISTED_THINKING_BYTES)
    const isFinished =
      opts?.finished ?? (status === 'complete' || status === 'warn' || status === 'error' || status === 'cancelled')
    const nowIso = new Date().toISOString()
    const durationMs = Math.max(0, Date.now() - this.startedAtMs)

    return {
      runId: this.runId,
      status,
      stage: this.stage,
      ...(this.routeMeta ? { routeMeta: { ...this.routeMeta } } : {}),
      thinking: trimmed.text,
      ...(trimmed.truncated || this.thinkingBytes > MAX_PERSISTED_THINKING_BYTES
        ? { thinkingTruncated: true }
        : {}),
      thinkingBytes: this.thinkingBytes,
      ...(this.thinkingStartedAt ? { thinkingStartedAt: this.thinkingStartedAt } : {}),
      ...(this.thinkingFinishedAt ? { thinkingFinishedAt: this.thinkingFinishedAt } : {}),
      hasNativeThinking: this.hasNativeThinking,
      steps: this.getSteps(),
      progress: this.getProgress(),
      startedAt: this.startedAt,
      ...(isFinished ? { finishedAt: nowIso, durationMs } : { durationMs }),
      ...(opts?.diagnostics ? { diagnostics: opts.diagnostics } : {}),
      ...(opts?.brief ? { brief: opts.brief } : {}),
      ...(isFinished && this.retryPayload ? { retryPayload: this.retryPayload } : {}),
      ...(this.visualAudits.length > 0
        ? {
            visualAudit: this.getPrimaryVisualAudit(),
            visualAudits: this.getVisualAudits(),
          }
        : {}),
    }
  }
}
