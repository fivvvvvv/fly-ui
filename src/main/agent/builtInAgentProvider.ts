import { randomUUID } from 'node:crypto'
import {
  CDP_AUDIT_MAX_ROUNDS_LIMIT,
  ERROR_CODES,
  type ModelRoleSlot,
  PROVIDER_PRESETS,
} from '@shared/constants/workbench'
import type {
  AgentRunRetryPayload,
  AgentRunStage,
  AgentStreamEvent,
  DesignBriefDraft,
  VisualAuditSummary,
} from '@shared/types/domain'
import type { CdpEngine } from '../cdp/cdpEngine'
import { ModelAdapterError } from '../model/llmAdapter'
import type { ModelRouter } from '../model/modelRouter'
import type { StaticPreviewServer } from '../preview/staticPreviewServer'
import type { SandboxApprovalManager } from '../sandbox/sandboxApprovalManager'
import type { AppDatabase } from '../storage/database'
import type { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import type { SafeStorageSecretStore } from '../storage/secretStore'
import { DesignFlowOrchestrator } from './designFlowOrchestrator'
import {
  AgentStageError,
  buildStructuredDiagnostics,
  logSanitizedBoundaryError,
  sanitizeDiagnosticText,
} from './runDiagnostics'
import { RunTraceRecorder } from './runTraceRecorder'
import type {
  AgentConfirmBriefParams,
  AgentProviderCapabilities,
  AgentRetryRunParams,
  AgentRunResult,
  AgentRunVisualAuditParams,
  AgentRunVisualSelfHealParams,
  AgentScopedEditParams,
  AgentSendPromptParams,
  AgentStartBriefParams,
  IAgentExecutionProvider,
} from './types'
import { VisualAuditService } from './visualAuditService'

export const PROJECT_RUN_CONFLICT_CODE = ERROR_CODES.RUN_IN_PROGRESS

type ActiveRunKind =
  | 'brief'
  | 'design_flow'
  | 'scoped_iteration'
  | 'visual_audit'
  | 'visual_self_heal'

const ACTIVE_RUN_KIND_LABELS: Record<ActiveRunKind, { zh: string; en: string }> = {
  brief: { zh: 'Design Brief', en: 'Design Brief' },
  design_flow: { zh: 'Design Flow', en: 'Design Flow' },
  scoped_iteration: { zh: 'Scoped Iteration', en: 'Scoped Iteration' },
  visual_audit: { zh: 'Visual Audit', en: 'Visual Audit' },
  visual_self_heal: { zh: 'Visual Self-Heal', en: 'Visual Self-Heal' },
}

export interface BuiltInAgentProviderDeps {
  database: AppDatabase
  secretStore: SafeStorageSecretStore
  workspaceStore: ProjectWorkspaceStore
  previewServer: StaticPreviewServer
  modelRouter: ModelRouter
  approvalManager: SandboxApprovalManager
  cdpEngine?: CdpEngine
  userDataPath: string
  bundledSkillsDir?: string
  env?: NodeJS.ProcessEnv
  streamIdleTimeoutMs?: number
  streamTotalTimeoutMs?: number
  onRunProjectBound?: (runId: string, projectId: string) => void
  emitEvent?: (event: AgentStreamEvent) => void
}

function stripHeavyAttachmentData(payload: AgentRunRetryPayload): AgentRunRetryPayload {
  if (!payload.attachments || payload.attachments.length === 0) {
    return payload
  }
  return {
    ...payload,
    attachments: payload.attachments.map(({ dataBase64: _drop, ...rest }) => rest),
  }
}

const MAX_IN_MEMORY_RETRY_PAYLOADS = 30

export class BuiltInAgentProvider implements IAgentExecutionProvider {
  readonly capabilities: AgentProviderCapabilities = {
    id: 'builtin',
    name: 'Fly-UI Built-In Agent Runtime',
    supportsTwoStageBrief: true,
    supportsMultimodalVision: true,
    supportsToolLoop: true,
  }

  private readonly activeControllers = new Map<string, AbortController>()
  private readonly activeRunPromises = new Map<string, Promise<void>>()
  private readonly cancelledRunIds = new Set<string>()
  private readonly activeProjectRuns = new Map<string, { runId: string; kind: ActiveRunKind }>()
  private readonly runProjectIds = new Map<string, string>()
  private readonly runRetryPayloads = new Map<string, AgentRunRetryPayload>()
  private readonly briefCdpAuditOverrides = new Map<string, boolean>()
  private readonly orchestrator: DesignFlowOrchestrator
  private readonly visualAuditService: VisualAuditService | null

  constructor(private readonly deps: BuiltInAgentProviderDeps) {
    this.orchestrator = new DesignFlowOrchestrator({
      database: deps.database,
      workspaceStore: deps.workspaceStore,
      previewServer: deps.previewServer,
      modelRouter: deps.modelRouter,
      approvalManager: deps.approvalManager,
      cdpEngine: deps.cdpEngine,
      userDataPath: deps.userDataPath,
      bundledSkillsDir: deps.bundledSkillsDir,
      env: deps.env,
      streamIdleTimeoutMs: deps.streamIdleTimeoutMs,
      streamTotalTimeoutMs: deps.streamTotalTimeoutMs,
      emitEvent: (ev) => this.emit(ev),
    })
    this.visualAuditService = deps.cdpEngine
      ? new VisualAuditService({
          cdpEngine: deps.cdpEngine,
          modelRouter: deps.modelRouter,
          workspaceStore: deps.workspaceStore,
          previewServer: deps.previewServer,
          streamIdleTimeoutMs: deps.streamIdleTimeoutMs,
          streamTotalTimeoutMs: deps.streamTotalTimeoutMs,
        })
      : null
  }

  private emit(event: AgentStreamEvent): void {
    this.deps.emitEvent?.(event)
  }

  private tryAcquireProjectLock(
    projectId: string,
    runId: string,
    kind: ActiveRunKind,
  ): { ok: true } | { ok: false; activeRunId: string; activeKind: ActiveRunKind } {
    const existing = this.activeProjectRuns.get(projectId)
    if (existing) {
      return { ok: false, activeRunId: existing.runId, activeKind: existing.kind }
    }
    this.activeProjectRuns.set(projectId, { runId, kind })
    this.runProjectIds.set(runId, projectId)
    return { ok: true }
  }

  private releaseProjectLock(projectId: string, runId: string): void {
    const existing = this.activeProjectRuns.get(projectId)
    if (existing?.runId === runId) {
      this.activeProjectRuns.delete(projectId)
    }
    this.runProjectIds.delete(runId)
  }

  private rejectProjectBusy(
    runId: string,
    activeRunId: string,
    activeKind: ActiveRunKind,
  ): AgentRunResult {
    const kindLabel = ACTIVE_RUN_KIND_LABELS[activeKind]
    const message = `当前项目已有正在执行的 ${kindLabel.zh} 任务（${activeRunId}），请等待完成或先取消后再发起新操作。`
    const messageEn = `Project already has an active ${kindLabel.en} run (${activeRunId}); wait for completion or cancel it first.`
    this.emit({
      runId,
      type: 'error',
      errorCode: PROJECT_RUN_CONFLICT_CODE,
      badge: 'BUSY',
      message,
      messageEn,
    })
    return {
      runId,
      code: PROJECT_RUN_CONFLICT_CODE,
    }
  }

  private async collectKnownSecrets(): Promise<string[]> {
    const routes = this.deps.database.listModelRoutes()
    const seenRefs = new Set<string>()
    const secrets: string[] = []
    for (const route of routes) {
      if (!route.secretRef || seenRefs.has(route.secretRef)) continue
      seenRefs.add(route.secretRef)
      try {
        const val = await this.deps.secretStore.getSecretPlaintext(route.secretRef)
        if (val && val.trim().length >= 4) {
          secrets.push(val)
        }
      } catch {
        // ignore secret store read failures during diagnostics redaction
      }
    }
    return secrets
  }

  private async ensureModelConfigured(
    roleSlot: ModelRoleSlot,
    runId: string,
  ): Promise<boolean> {
    const { allEnabled } = this.deps.modelRouter.resolveSlotChain(roleSlot)
    for (const route of allEnabled) {
      const preset = PROVIDER_PRESETS.find((p) => p.id === route.provider)
      if (!preset?.requiresKey) {
        return true
      }
      const status = await this.deps.secretStore.hasSecret(route.secretRef)
      if (status.exists) {
        return true
      }
    }

    const message =
      '尚未配置可用 Model Route 或缺少必填 API Key，请先完成 2 步模型连接。'
    const messageEn =
      'No active Model Route configured or required API Key is missing. Please complete the 2-step AI model setup first.'

    this.emit({
      runId,
      type: 'missing_key',
      errorCode: ERROR_CODES.MODEL_NOT_CONFIGURED,
      message,
      messageEn,
    })

    return false
  }

  async startBrief(params: AgentStartBriefParams): Promise<DesignBriefDraft> {
    if (params.resetCooldown) {
      this.deps.modelRouter.resetCooldown()
    }
    const runId = `run-${randomUUID().slice(0, 8)}`
    const lock = this.tryAcquireProjectLock(params.projectId, runId, 'brief')
    if (!lock.ok) {
      throw new Error(
        `${PROJECT_RUN_CONFLICT_CODE}: Project ${params.projectId} already has an active run (${lock.activeRunId})`,
      )
    }

    const ready = await this.ensureModelConfigured('architect', runId)
    if (!ready) {
      this.releaseProjectLock(params.projectId, runId)
      throw new Error(
        `${ERROR_CODES.MODEL_NOT_CONFIGURED}: No active Model Route configured or required API Key missing.`,
      )
    }

    const controller = new AbortController()
    this.activeControllers.set(runId, controller)
    let resolveBriefSettled!: () => void
    const briefSettled = new Promise<void>((resolve) => {
      resolveBriefSettled = resolve
    })
    this.activeRunPromises.set(runId, briefSettled)
    this.deps.onRunProjectBound?.(runId, params.projectId)
    const recorder = new RunTraceRecorder({
      runId,
      stage: 'stage1_brief',
      emit: (ev) => this.emit(ev),
    })
    try {
      return await this.orchestrator.runStage1Brief({
        runId,
        projectId: params.projectId,
        skillSlug: params.skillSlug,
        prompt: params.prompt,
        attachments: params.attachments,
        artifactEngine: params.artifactEngine,
        targetMode: params.targetMode,
        targetArtboardId: params.targetArtboardId,
        targetLoc: params.targetLoc,
        recorder,
        signal: controller.signal,
      })
    } catch (err) {
      if (!controller.signal.aborted && !(err instanceof ModelAdapterError && err.kind === 'aborted')) {
        const secrets = await this.collectKnownSecrets()
        const diagnostics = buildStructuredDiagnostics({
          error: err,
          stage: 'stage1_brief',
          routeMeta: recorder.getRouteMeta(),
          secrets,
        })
        logSanitizedBoundaryError('agent-start-brief', diagnostics, this.deps.database)
      }
      throw err
    } finally {
      this.activeControllers.delete(runId)
      this.cancelledRunIds.delete(runId)
      this.releaseProjectLock(params.projectId, runId)
      this.activeRunPromises.delete(runId)
      resolveBriefSettled()
    }
  }

  private launchBackgroundRun(options: {
    runId: string
    projectId: string
    initialStage: AgentRunStage
    errorPrefixZh: string
    errorPrefixEn: string
    retryPayload?: AgentRunRetryPayload
    task: (signal: AbortSignal, recorder: RunTraceRecorder) => Promise<void>
  }): AgentRunResult {
    const { runId, projectId, initialStage, errorPrefixZh, errorPrefixEn, retryPayload, task } = options
    const controller = new AbortController()
    this.activeControllers.set(runId, controller)
    if (retryPayload) {
      this.runRetryPayloads.set(runId, retryPayload)
      if (this.runRetryPayloads.size > MAX_IN_MEMORY_RETRY_PAYLOADS) {
        const oldestKey = this.runRetryPayloads.keys().next().value
        if (oldestKey) this.runRetryPayloads.delete(oldestKey)
      }
    }
    this.deps.onRunProjectBound?.(runId, projectId)
    const lightweightRetryPayload = retryPayload ? stripHeavyAttachmentData(retryPayload) : undefined

    const recorder = new RunTraceRecorder({
      runId,
      stage: initialStage,
      emit: (ev) => this.emit(ev),
      retryPayload: lightweightRetryPayload,
    })

    const runPromise = (async () => {
      try {
        await task(controller.signal, recorder)
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof ModelAdapterError && err.kind === 'aborted') ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          return
        }
        let secrets: string[] = []
        try {
          secrets = await this.collectKnownSecrets()
        } catch {
          // ignore teardown errors reading secrets
        }
        const diagnostics = buildStructuredDiagnostics({
          error: err,
          stage: recorder.getStage(),
          routeMeta: recorder.getRouteMeta(),
          secrets,
        })
        const rawDetail = err instanceof Error ? err.message : String(err)
        const safeDetail = sanitizeDiagnosticText(rawDetail, secrets, 360)
        const msgZh = `${errorPrefixZh}：${diagnostics.summary || safeDetail}`
        const msgEn = `${errorPrefixEn}: ${diagnostics.summaryEn || safeDetail}`

        const baseTrace =
          err instanceof AgentStageError && err.trace
            ? {
                ...err.trace,
                status: 'error' as const,
                diagnostics,
                ...(lightweightRetryPayload ? { retryPayload: lightweightRetryPayload } : {}),
                thinking: sanitizeDiagnosticText(err.trace.thinking, secrets, 32_768),
              }
            : recorder.snapshot('error', { diagnostics, finished: true })

        baseTrace.steps = baseTrace.steps.map((st) => ({
          ...st,
          title: sanitizeDiagnosticText(st.title, secrets, 300),
          ...(st.titleEn ? { titleEn: sanitizeDiagnosticText(st.titleEn, secrets, 300) } : {}),
          ...(st.detail ? { detail: sanitizeDiagnosticText(st.detail, secrets, 300) } : {}),
          ...(st.detailEn ? { detailEn: sanitizeDiagnosticText(st.detailEn, secrets, 300) } : {}),
        }))

        if (!baseTrace.steps.some((st) => st.status === 'error')) {
          baseTrace.steps = [
            ...baseTrace.steps,
            {
              id: `err-step-${runId}`,
              title: diagnostics.summary || safeDetail,
              titleEn: diagnostics.summaryEn || safeDetail,
              durationLabel: 'ERR',
              status: 'error',
              kind: 'system',
            },
          ]
        }

        try {
          this.deps.workspaceStore.upsertRunTraceMessage(projectId, {
            id: `trace-${runId}`,
            runId,
            role: 'phase',
            text: msgZh,
            textEn: msgEn,
            steps: baseTrace.steps,
            badge: 'ERROR',
            errorCode: diagnostics.errorCode,
            diagnostics,
            runTrace: baseTrace,
          })
          logSanitizedBoundaryError('agent-runtime', diagnostics, this.deps.database)
        } catch {
          // ignore storage write errors if runtime is shutting down
        }

        this.emit({
          runId,
          type: 'error',
          stage: diagnostics.stage,
          routeMeta: baseTrace.routeMeta,
          errorCode: diagnostics.errorCode,
          badge: 'ERROR',
          steps: baseTrace.steps,
          progress: baseTrace.progress,
          diagnostics,
          trace: baseTrace,
          message: msgZh,
          messageEn: msgEn,
        })
      } finally {
        this.activeControllers.delete(runId)
        this.cancelledRunIds.delete(runId)
        this.releaseProjectLock(projectId, runId)
        this.activeRunPromises.delete(runId)
      }
    })()

    this.activeRunPromises.set(runId, runPromise)

    return { runId }
  }

  async sendPrompt(params: AgentSendPromptParams): Promise<AgentRunResult> {
    if (params.resetCooldown) {
      this.deps.modelRouter.resetCooldown()
    }
    const runId = `run-${randomUUID().slice(0, 8)}`
    const lock = this.tryAcquireProjectLock(params.projectId, runId, 'design_flow')
    if (!lock.ok) {
      return this.rejectProjectBusy(runId, lock.activeRunId, lock.activeKind)
    }
    const ready = await this.ensureModelConfigured('architect', runId)
    if (!ready) {
      this.releaseProjectLock(params.projectId, runId)
      return { runId, code: ERROR_CODES.MODEL_NOT_CONFIGURED }
    }

    if (!params.skipUserMessage) {
      this.deps.workspaceStore.appendSessionMessage(params.projectId, {
        role: 'user',
        text: params.prompt,
        attachmentLabels: params.attachmentLabels,
      })
    }

    const retryPayload: AgentRunRetryPayload = {
      kind: 'send_prompt',
      projectId: params.projectId,
      prompt: params.prompt,
      attachmentLabels: params.attachmentLabels,
      attachments: params.attachments,
      cdpAudit: params.cdpAudit,
      fastSkip: params.fastSkip,
      artifactEngine: params.artifactEngine,
      targetMode: params.targetMode,
      targetArtboardId: params.targetArtboardId,
      targetLoc: params.targetLoc,
    }

    return this.launchBackgroundRun({
      runId,
      projectId: params.projectId,
      initialStage: 'stage1_brief',
      errorPrefixZh: 'Design Flow 运行失败',
      errorPrefixEn: 'Design Flow failed',
      retryPayload,
      task: async (signal, recorder) => {
        const brief = await this.orchestrator.runStage1Brief({
          runId,
          projectId: params.projectId,
          prompt: params.prompt,
          attachmentLabels: params.attachmentLabels,
          attachments: params.attachments,
          cdpAudit: params.cdpAudit,
          fastSkip: params.fastSkip,
          artifactEngine: params.artifactEngine,
          emitBriefEvent: !params.fastSkip,
          targetMode: params.targetMode,
          targetArtboardId: params.targetArtboardId,
          targetLoc: params.targetLoc,
          recorder,
          signal,
        })

        if (params.fastSkip && !signal.aborted) {
          await this.orchestrator.runStage2Generation({
            runId,
            projectId: params.projectId,
            brief: { ...brief, confirmed: true, fastSkip: true },
            prompt: params.prompt,
            cdpAudit: params.cdpAudit,
            artifactEngine: params.artifactEngine ?? brief.artifactEngine,
            targetMode: params.targetMode,
            targetArtboardId: params.targetArtboardId,
            targetLoc: params.targetLoc,
            recorder,
            signal,
          })
        } else if (params.cdpAudit === false) {
          this.briefCdpAuditOverrides.set(brief.id, false)
        }
      },
    })
  }

  async confirmBrief(params: AgentConfirmBriefParams): Promise<AgentRunResult> {
    if (params.resetCooldown) {
      this.deps.modelRouter.resetCooldown()
    }
    const runId = `run-${randomUUID().slice(0, 8)}`
    const lock = this.tryAcquireProjectLock(params.projectId, runId, 'design_flow')
    if (!lock.ok) {
      return this.rejectProjectBusy(runId, lock.activeRunId, lock.activeKind)
    }
    const ready = await this.ensureModelConfigured('architect', runId)
    if (!ready) {
      this.releaseProjectLock(params.projectId, runId)
      return { runId, code: ERROR_CODES.MODEL_NOT_CONFIGURED }
    }

    if (!params.skipConfirmMessage) {
      this.deps.workspaceStore.appendSessionMessage(params.projectId, {
        role: 'system',
        text: `已确认 Design Brief（${params.variantCount} 个 Variant）`,
        textEn: `Confirmed Design Brief (${params.variantCount} Variant(s))`,
      })
    }

    const retryPayload: AgentRunRetryPayload = {
      kind: 'confirm_brief',
      projectId: params.projectId,
      briefId: params.briefId,
      accent: params.accent,
      direction: params.direction,
      variantCount: params.variantCount,
      fastSkip: params.fastSkip,
      artifactEngine: params.artifactEngine,
      controlValues: params.controlValues,
      targetMode: params.targetMode,
      targetArtboardId: params.targetArtboardId,
      targetLoc: params.targetLoc,
    }

    return this.launchBackgroundRun({
      runId,
      projectId: params.projectId,
      initialStage: 'stage2_generate',
      errorPrefixZh: 'Stage 2 生成失败',
      errorPrefixEn: 'Stage 2 generation failed',
      retryPayload,
      task: async (signal, recorder) => {
        const cdpAuditOverride = this.briefCdpAuditOverrides.get(params.briefId)
        this.briefCdpAuditOverrides.delete(params.briefId)
        await this.orchestrator.runStage2Generation({
          runId,
          projectId: params.projectId,
          accent: params.accent,
          direction: params.direction,
          variantCount: params.variantCount,
          cdpAudit: cdpAuditOverride,
          artifactEngine: params.artifactEngine,
          controlValues: params.controlValues,
          targetMode: params.targetMode,
          targetArtboardId: params.targetArtboardId,
          targetLoc: params.targetLoc,
          recorder,
          signal,
        })
      },
    })
  }

  async selectAreaForAI(params: AgentScopedEditParams): Promise<AgentRunResult> {
    if (params.resetCooldown) {
      this.deps.modelRouter.resetCooldown()
    }
    const runId = `run-${randomUUID().slice(0, 8)}`
    const lock = this.tryAcquireProjectLock(params.projectId, runId, 'scoped_iteration')
    if (!lock.ok) {
      return this.rejectProjectBusy(runId, lock.activeRunId, lock.activeKind)
    }
    const ready = await this.ensureModelConfigured('fast', runId)
    if (!ready) {
      this.releaseProjectLock(params.projectId, runId)
      return { runId, code: ERROR_CODES.MODEL_NOT_CONFIGURED }
    }

    const locs = params.locs && params.locs.length > 0 ? params.locs : [params.loc]
    const hasMultiSummary = Boolean(params.regionSummary && params.regionSummary.count > 1)
    const rangeDetail =
      params.regionSummary?.relPath && params.regionSummary.startLine && params.regionSummary.endLine
        ? `${params.regionSummary.relPath}:${params.regionSummary.startLine}-${params.regionSummary.endLine}`
        : locs.join(', ')
    const targetSummaryZh = hasMultiSummary
      ? `${params.regionSummary!.count} 个元素 (${rangeDetail})`
      : params.loc
    const targetSummaryEn = hasMultiSummary
      ? `${params.regionSummary!.count} elements (${rangeDetail})`
      : params.loc

    const promptText = `Scoped edit on ${params.artboardId} (${targetSummaryEn}): ${params.instruction}`
    if (!params.skipUserMessage) {
      this.deps.workspaceStore.appendSessionMessage(params.projectId, {
        role: 'user',
        text: `局部 AI 迭代 (${targetSummaryZh})：${params.instruction}`,
        textEn: `Scoped AI iteration (${targetSummaryEn}): ${params.instruction}`,
      })
    }

    const retryPayload: AgentRunRetryPayload = {
      kind: 'scoped_edit',
      projectId: params.projectId,
      artboardId: params.artboardId,
      loc: params.loc,
      locs,
      regionSummary: params.regionSummary,
      instruction: params.instruction,
    }

    return this.launchBackgroundRun({
      runId,
      projectId: params.projectId,
      initialStage: 'scoped_iteration',
      errorPrefixZh: '局部 AI 迭代失败',
      errorPrefixEn: 'Scoped AI iteration failed',
      retryPayload,
      task: async (signal, recorder) => {
        await this.orchestrator.runStage2Generation({
          runId,
          projectId: params.projectId,
          prompt: promptText,
          variantCount: 1,
          targetMode: 'iterate',
          targetArtboardId: params.artboardId,
          targetLoc: params.loc,
          targetLocs: locs,
          regionSummary: params.regionSummary,
          recorder,
          signal,
        })
      },
    })
  }

  async retryRun(params: AgentRetryRunParams): Promise<AgentRunResult> {
    this.deps.modelRouter.resetCooldown(params.routeId)

    let payload = params.runId ? this.runRetryPayloads.get(params.runId) : undefined
    if (!payload) {
      const session = this.deps.workspaceStore.getSession(params.projectId)
      const messages = session?.messages ?? []
      if (params.runId) {
        payload = messages.find((m) => m.runId === params.runId && m.runTrace?.retryPayload)?.runTrace
          ?.retryPayload
      } else {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i].runTrace?.retryPayload) {
            payload = messages[i].runTrace!.retryPayload
            break
          }
        }
      }
    }

    if (!payload) {
      throw new Error(
        `${ERROR_CODES.NOT_FOUND}: No retryable run context found for project ${params.projectId}`,
      )
    }

    let result: AgentRunResult
    if (payload.kind === 'send_prompt' && payload.prompt) {
      result = await this.sendPrompt({
        projectId: payload.projectId,
        prompt: payload.prompt,
        attachmentLabels: payload.attachmentLabels ?? [],
        attachments: payload.attachments,
        cdpAudit: payload.cdpAudit ?? true,
        fastSkip: payload.fastSkip,
        artifactEngine: payload.artifactEngine,
        targetMode: payload.targetMode,
        targetArtboardId: payload.targetArtboardId,
        targetLoc: payload.targetLoc,
        skipUserMessage: true,
      })
    } else if (payload.kind === 'confirm_brief' && payload.briefId) {
      result = await this.confirmBrief({
        briefId: payload.briefId,
        projectId: payload.projectId,
        accent: payload.accent ?? '#2563EB',
        direction: payload.direction ?? 'editorial',
        variantCount: payload.variantCount ?? 1,
        fastSkip: payload.fastSkip ?? false,
        artifactEngine: payload.artifactEngine,
        controlValues: payload.controlValues,
        targetMode: payload.targetMode,
        targetArtboardId: payload.targetArtboardId,
        targetLoc: payload.targetLoc,
        skipConfirmMessage: true,
      })
    } else if (payload.kind === 'scoped_edit' && payload.artboardId && payload.loc && payload.instruction) {
      result = await this.selectAreaForAI({
        projectId: payload.projectId,
        artboardId: payload.artboardId,
        loc: payload.loc,
        locs: payload.locs,
        regionSummary: payload.regionSummary,
        instruction: payload.instruction,
        skipUserMessage: true,
      })
    } else {
      throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Incomplete retry payload for run`)
    }

    return { ...result, cooldownCleared: true }
  }

  private assertProjectArtboardExists(projectId: string, artboardId: string) {
    const project = this.deps.workspaceStore.getProjectMeta(projectId)
    if (!project) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const entry = this.deps.workspaceStore
      .listArtboards(projectId)
      .find((item) => item.artboard.id === artboardId)
    if (!entry) {
      throw new Error(
        `${ERROR_CODES.NOT_FOUND}: Artboard ${artboardId} not found in project ${projectId}`,
      )
    }
    return entry
  }

  private findSourceVisualAuditSummary(
    projectId: string,
    sourceRunId: string | undefined,
    artboardId: string,
  ): VisualAuditSummary | undefined {
    if (!sourceRunId) return undefined
    const session = this.deps.workspaceStore.getSession(projectId)
    if (!session?.messages) return undefined
    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
      const msg = session.messages[i]
      if (msg.runId !== sourceRunId && msg.runTrace?.runId !== sourceRunId) continue
      const candidates: VisualAuditSummary[] = [
        ...(msg.visualAudits ?? []),
        ...(msg.visualAudit ? [msg.visualAudit] : []),
        ...(msg.runTrace?.visualAudits ?? []),
        ...(msg.runTrace?.visualAudit ? [msg.runTrace.visualAudit] : []),
      ]
      const matched = candidates.find((item) => item.artboardId === artboardId)
      if (matched) return matched
    }
    return undefined
  }

  private runManagedVisualTask(options: {
    projectId: string
    artboardId: string
    runIdPrefix: 'run-va' | 'run-vsh'
    lockKind: 'visual_audit' | 'visual_self_heal'
    mode: 'manual_audit' | 'manual_self_heal'
    maxRounds: number
    viewportPreset?: AgentRunVisualAuditParams['viewportPreset']
    verifyLatestFirst?: boolean
    sourceRunId?: string
    sourceAuditSummary?: VisualAuditSummary
    phaseMessageZh: (artboardTitle: string) => string
    phaseMessageEn: (artboardTitleEn: string) => string
    errorPrefixZh: string
    errorPrefixEn: string
  }): AgentRunResult {
    const entry = this.assertProjectArtboardExists(options.projectId, options.artboardId)
    if (!this.visualAuditService) {
      throw new Error(`${ERROR_CODES.CDP_UNAVAILABLE}: CDP Engine is not available`)
    }

    const runId = `${options.runIdPrefix}-${randomUUID().slice(0, 8)}`
    const lock = this.tryAcquireProjectLock(options.projectId, runId, options.lockKind)
    if (!lock.ok) {
      return this.rejectProjectBusy(runId, lock.activeRunId, lock.activeKind)
    }

    const service = this.visualAuditService
    return this.launchBackgroundRun({
      runId,
      projectId: options.projectId,
      initialStage: 'visual_audit',
      errorPrefixZh: options.errorPrefixZh,
      errorPrefixEn: options.errorPrefixEn,
      task: async (signal, recorder) => {
        recorder.emitPhase(
          options.phaseMessageZh(entry.artboard.title),
          options.phaseMessageEn(entry.artboard.titleEn),
        )

        const auditRes = await service.auditAndHealArtboard({
          runId,
          projectId: options.projectId,
          artboardId: options.artboardId,
          mode: options.mode,
          maxRounds: options.maxRounds,
          viewportPreset: options.viewportPreset ?? 'desktop',
          ...(options.verifyLatestFirst ? { verifyLatestFirst: true } : {}),
          ...(options.sourceRunId ? { sourceRunId: options.sourceRunId } : {}),
          ...(options.sourceAuditSummary ? { sourceAuditSummary: options.sourceAuditSummary } : {}),
          recorder,
          signal,
        })

        if (signal.aborted) {
          return
        }

        const isWarn =
          auditRes.summary.status === 'warn' ||
          auditRes.summary.status === 'failed' ||
          auditRes.summary.rolledBack
        const finalBadge = isWarn ? 'WARN' : 'DONE'
        const finalTrace = recorder.snapshot(isWarn ? 'warn' : 'complete', { finished: true })
        const latestArtboards = this.deps.workspaceStore
          .listArtboards(options.projectId)
          .map((item) => item.artboard)

        this.deps.workspaceStore.upsertRunTraceMessage(options.projectId, {
          id: `phase-${runId}`,
          runId,
          role: 'phase',
          text: auditRes.summary.summary,
          textEn: auditRes.summary.summaryEn,
          steps: finalTrace.steps,
          badge: finalBadge,
          runTrace: finalTrace,
          visualAudit: auditRes.summary,
          visualAudits: [auditRes.summary],
        })

        this.emit({
          runId,
          type: 'complete',
          stage: 'visual_audit',
          routeMeta: recorder.getRouteMeta(),
          message: auditRes.summary.summary,
          messageEn: auditRes.summary.summaryEn,
          badge: finalBadge,
          steps: finalTrace.steps,
          progress: recorder.getProgress(),
          trace: finalTrace,
          artboards: latestArtboards,
          activeArtboardId: options.artboardId,
          ...(options.mode === 'manual_self_heal' && auditRes.healed && !auditRes.rolledBack
            ? { iteratedArtboardId: options.artboardId }
            : {}),
          visualAudit: auditRes.summary,
          visualAudits: [auditRes.summary],
        })
      },
    })
  }

  async runVisualAudit(params: AgentRunVisualAuditParams): Promise<AgentRunResult> {
    return this.runManagedVisualTask({
      projectId: params.projectId,
      artboardId: params.artboardId,
      runIdPrefix: 'run-va',
      lockKind: 'visual_audit',
      mode: 'manual_audit',
      maxRounds: 0,
      viewportPreset: params.viewportPreset,
      phaseMessageZh: (title) => `正在对「${title}」执行手动只读 Visual Audit...`,
      phaseMessageEn: (titleEn) => `Running manual read-only Visual Audit on "${titleEn}"...`,
      errorPrefixZh: 'Visual Audit 执行失败',
      errorPrefixEn: 'Visual Audit failed',
    })
  }

  async runVisualSelfHeal(params: AgentRunVisualSelfHealParams): Promise<AgentRunResult> {
    const prefRounds = this.deps.database.getPreferences().cdpAuditMaxRounds
    const effectiveMaxRounds = Math.min(
      CDP_AUDIT_MAX_ROUNDS_LIMIT,
      Math.max(1, params.maxRounds ?? (prefRounds > 0 ? prefRounds : 1)),
    )
    const sourceAuditSummary = this.findSourceVisualAuditSummary(
      params.projectId,
      params.sourceRunId,
      params.artboardId,
    )

    return this.runManagedVisualTask({
      projectId: params.projectId,
      artboardId: params.artboardId,
      runIdPrefix: 'run-vsh',
      lockKind: 'visual_self_heal',
      mode: 'manual_self_heal',
      maxRounds: effectiveMaxRounds,
      viewportPreset: params.viewportPreset,
      verifyLatestFirst: true,
      sourceRunId: params.sourceRunId,
      sourceAuditSummary,
      phaseMessageZh: (title) => `正在复核「${title}」最新磁盘源码并准备 Visual Self-Heal...`,
      phaseMessageEn: (titleEn) =>
        `Verifying latest source on disk for "${titleEn}" before Visual Self-Heal...`,
      errorPrefixZh: 'Visual Self-Heal 执行失败',
      errorPrefixEn: 'Visual Self-Heal failed',
    })
  }

  cancelRun(runId: string): boolean {
    const cancelledPerms = this.deps.approvalManager.cancelRunPermissions(runId)
    const ctrl = this.activeControllers.get(runId)
    const boundProjectId = this.runProjectIds.get(runId)
    const hasActivePromise = this.activeRunPromises.has(runId)
    if (!ctrl && cancelledPerms === 0 && !boundProjectId && !hasActivePromise) return false
    const alreadyCancelled = this.cancelledRunIds.has(runId)
    if (hasActivePromise) {
      this.cancelledRunIds.add(runId)
    }
    if (ctrl) {
      ctrl.abort()
      this.activeControllers.delete(runId)
    }
    // Keep project lock held until the running task exits its finally block (after rollback & cleanup);
    // only release immediately if no tracked in-flight task owns teardown.
    if (boundProjectId && !hasActivePromise) {
      this.releaseProjectLock(boundProjectId, runId)
    }
    if (!alreadyCancelled) {
      this.emit({
        runId,
        type: 'cancelled',
        message: '已取消本次运行',
        messageEn: 'Run cancelled by user',
      })
    }
    return true
  }

  async waitForRunSettled(runId: string, timeoutMs = 1500): Promise<void> {
    const pending = this.activeRunPromises.get(runId)
    if (!pending) return
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        pending.catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, timeoutMs))
          if (typeof timer.unref === 'function') {
            timer.unref()
          }
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
