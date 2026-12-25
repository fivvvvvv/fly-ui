import type {
  AgentRunDiagnostics,
  AgentRunStage,
  AgentRunTrace,
  DesignBriefDraft,
  PermissionPromptRequest,
} from '@shared/types/domain'
import type { ChatFeedItem } from '../stores/useAgentStore'

export type RunPillTone = 'running' | 'warn' | 'error' | 'done'
export type RunPillKind = 'running' | 'brief' | 'permission' | 'error' | 'warn' | 'complete'

export interface RunPillSummary {
  tone: RunPillTone
  kind: RunPillKind
  label: string
  elapsedLabel?: string
  focusRunId?: string
  focusTarget: 'latest' | 'brief' | 'permission'
}

const COMPLETE_PILL_TTL_MS = 12_000

const STAGE_LABELS: Record<AgentRunStage, { zh: string; en: string }> = {
  idle: { zh: '处理中', en: 'Working' },
  stage1_brief: { zh: '规划 Design Brief', en: 'Planning Brief' },
  stage2_generate: { zh: '生成 Artboard', en: 'Generating Artboard' },
  scoped_iteration: { zh: '局部 AI 迭代', en: 'Scoped Iteration' },
  vision_analysis: { zh: '解析参考图', en: 'Analyzing Reference' },
  preflight: { zh: '代码质量预检', en: 'Preflight Check' },
  visual_audit: { zh: '视觉自检', en: 'Visual Audit' },
  committing: { zh: '写入工程文件', en: 'Writing Workspace' },
}

export function formatStageLabel(stage: AgentRunStage | undefined, locale: string): string {
  const entry = STAGE_LABELS[stage ?? 'idle'] ?? STAGE_LABELS.idle
  return locale === 'en' ? entry.en : entry.zh
}

export function formatElapsedCompact(ms: number): string {
  const safeSec = Math.max(0, Math.floor(ms / 1000))
  if (safeSec < 60) return `${safeSec}s`
  const mins = Math.floor(safeSec / 60)
  const secs = safeSec % 60
  return `${mins}m ${String(secs).padStart(2, '0')}s`
}

export function sanitizeClientDiagnosticText(raw: string): string {
  return raw
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{12,}\b/g, '[REDACTED]')
    .replace(
      /((?:x-api-key|x-goog-api-key|api[_-]?key|authorization|access[_-]?token|secret)\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{6,}/gi,
      '$1[REDACTED]',
    )
    .replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
}

export function formatDiagnosticsClipboardText(
  trace: AgentRunTrace | undefined,
  diagnostics: AgentRunDiagnostics | undefined,
  locale: string,
): string {
  const isEn = locale === 'en'
  const lines: string[] = []
  lines.push(isEn ? '=== Fly-UI Run Diagnostics ===' : '=== Fly-UI 执行诊断报告 ===')
  if (trace?.runId) lines.push(`Run ID: ${trace.runId}`)
  const provider = diagnostics?.provider ?? trace?.routeMeta?.provider
  const modelName = diagnostics?.modelName ?? trace?.routeMeta?.modelName
  const routeLabel = diagnostics?.routeLabel ?? trace?.routeMeta?.label
  if (provider || modelName) {
    lines.push(
      `Model Route: ${[provider, modelName, routeLabel ? `(${routeLabel})` : ''].filter(Boolean).join(' / ')}`,
    )
  }
  const stage = diagnostics?.stage ?? trace?.stage
  if (stage) lines.push(`Stage: ${stage}`)
  if (diagnostics?.errorCode) lines.push(`Error Code: ${diagnostics.errorCode}`)
  if (typeof diagnostics?.httpStatus === 'number') {
    lines.push(`HTTP Status: ${diagnostics.httpStatus}`)
  }
  if (diagnostics?.finishReason) lines.push(`Finish Reason: ${diagnostics.finishReason}`)
  if (typeof diagnostics?.stepsExecuted === 'number') {
    lines.push(`Steps Executed: ${diagnostics.stepsExecuted}`)
  }
  if (diagnostics?.toolCalls && diagnostics.toolCalls.length > 0) {
    lines.push(`Tool Calls: ${diagnostics.toolCalls.join(', ')}`)
  }
  if (diagnostics?.occurredAt) lines.push(`Occurred At: ${diagnostics.occurredAt}`)
  const summary = isEn
    ? (diagnostics?.summaryEn ?? diagnostics?.summary ?? '')
    : (diagnostics?.summary ?? diagnostics?.summaryEn ?? '')
  if (summary) {
    lines.push(`Summary: ${sanitizeClientDiagnosticText(summary)}`)
  }
  if (diagnostics?.rawExcerpt) {
    lines.push(`Raw Excerpt:\n${sanitizeClientDiagnosticText(diagnostics.rawExcerpt)}`)
  }
  return lines.join('\n')
}

export function deriveComposerProgressText(
  trace: AgentRunTrace | null | undefined,
  fallbackMessage: string,
  locale: string,
): string {
  const isEn = locale === 'en'
  if (!trace) {
    return fallbackMessage || (isEn ? 'Running Design Flow...' : '正在执行 Design Flow...')
  }
  const stageText = formatStageLabel(trace.stage, locale)
  const activeFiles = trace.progress?.activeFiles?.filter(Boolean) ?? []
  if (activeFiles.length > 0) {
    const latestFile = activeFiles[activeFiles.length - 1]
    return isEn ? `${stageText} · ${latestFile}` : `${stageText} · ${latestFile}`
  }
  const totalBytes = (trace.progress?.textBytes ?? 0) + (trace.progress?.toolBytes ?? 0)
  if (totalBytes > 0) {
    const kb = Math.max(0.1, Math.round((totalBytes / 1024) * 10) / 10)
    return isEn ? `${stageText} · ${kb} KB received` : `${stageText} · 已接收 ${kb} KB`
  }
  if (trace.thinkingBytes > 0) {
    const chars = trace.thinking.length || trace.thinkingBytes
    return isEn ? `${stageText} · Thinking (${chars} chars)` : `${stageText} · 思考中（${chars} 字）`
  }
  const runningStep = [...trace.steps].reverse().find((st) => st.status === 'running')
  if (runningStep) {
    return isEn ? (runningStep.titleEn ?? runningStep.title) : runningStep.title
  }
  return fallbackMessage || stageText
}

export function computeExpectedSkeletonCount(params: {
  isGenerating: boolean
  activeTargetMode: 'new' | 'iterate' | 'scoped' | null
  expectedVariantCount: number
  activeRunTrace: AgentRunTrace | null
  briefDraft: DesignBriefDraft | null
}): number {
  if (!params.isGenerating) return 0
  if (params.activeTargetMode === 'iterate' || params.activeTargetMode === 'scoped') return 0
  if (params.activeRunTrace?.stage === 'scoped_iteration') return 0
  const requested = params.activeRunTrace?.progress?.requestedCount
  if (typeof requested === 'number' && requested > 0) {
    return Math.min(3, Math.max(1, requested))
  }
  if (params.briefDraft && params.briefDraft.targetMode !== 'iterate') {
    return Math.min(3, Math.max(1, params.briefDraft.variantCount))
  }
  return Math.min(3, Math.max(1, params.expectedVariantCount || 1))
}

export function deriveRunPillSummary(params: {
  isGenerating: boolean
  activeRunTrace: AgentRunTrace | null
  liveStatusMessage: string
  liveStatusMessageEn: string
  messages: ChatFeedItem[]
  briefDraft: DesignBriefDraft | null
  pendingPermissions: PermissionPromptRequest[]
  locale: string
  nowMs: number
  lastCompletedAt: number | null
}): RunPillSummary | null {
  const isEn = params.locale === 'en'

  if (params.pendingPermissions.length > 0) {
    const first = params.pendingPermissions[0]
    return {
      tone: 'warn',
      kind: 'permission',
      label: isEn
        ? `L2 Approval Required (${params.pendingPermissions.length})`
        : `待审批 L2 权限 (${params.pendingPermissions.length})`,
      focusRunId: first.runId,
      focusTarget: 'permission',
    }
  }

  if (params.isGenerating) {
    const startedMs = params.activeRunTrace?.startedAt
      ? Date.parse(params.activeRunTrace.startedAt)
      : Number.NaN
    const elapsedLabel = Number.isFinite(startedMs)
      ? formatElapsedCompact(Math.max(0, params.nowMs - startedMs))
      : undefined
    const fallback = isEn
      ? params.liveStatusMessageEn || params.liveStatusMessage
      : params.liveStatusMessage || params.liveStatusMessageEn
    const stageLabel = params.activeRunTrace
      ? formatStageLabel(params.activeRunTrace.stage, params.locale)
      : fallback || (isEn ? 'Running' : '执行中')
    return {
      tone: 'running',
      kind: 'running',
      label: stageLabel,
      elapsedLabel,
      focusRunId: params.activeRunTrace?.runId,
      focusTarget: 'latest',
    }
  }

  if (params.briefDraft && !params.briefDraft.confirmed) {
    return {
      tone: 'warn',
      kind: 'brief',
      label: isEn ? 'Confirm Design Brief' : '待确认 Design Brief',
      focusTarget: 'brief',
    }
  }

  const latestStatusMsg = [...params.messages]
    .reverse()
    .find(
      (m) =>
        m.badge === 'ERROR' ||
        m.badge === 'WARN' ||
        m.badge === 'DONE' ||
        m.role === 'missing_key' ||
        Boolean(m.runTrace),
    )

  if (
    latestStatusMsg &&
    (latestStatusMsg.badge === 'ERROR' ||
      latestStatusMsg.role === 'missing_key' ||
      latestStatusMsg.runTrace?.status === 'error')
  ) {
    const code = latestStatusMsg.errorCode ?? latestStatusMsg.diagnostics?.errorCode
    return {
      tone: 'error',
      kind: 'error',
      label: isEn
        ? code
          ? `Failed · ${code}`
          : 'Generation Failed'
        : code
          ? `执行失败 · ${code}`
          : '执行失败 · 查看诊断',
      focusRunId: latestStatusMsg.runId,
      focusTarget: 'latest',
    }
  }

  if (
    latestStatusMsg &&
    (latestStatusMsg.badge === 'WARN' || latestStatusMsg.runTrace?.status === 'warn')
  ) {
    return {
      tone: 'warn',
      kind: 'warn',
      label: isEn ? 'Completed with Warnings' : '部分完成 · 查看说明',
      focusRunId: latestStatusMsg.runId,
      focusTarget: 'latest',
    }
  }

  if (params.lastCompletedAt && params.nowMs - params.lastCompletedAt <= COMPLETE_PILL_TTL_MS) {
    return {
      tone: 'done',
      kind: 'complete',
      label: isEn ? 'Generation Complete' : '生成已完成',
      focusRunId: latestStatusMsg?.runId,
      focusTarget: 'latest',
    }
  }

  return null
}
