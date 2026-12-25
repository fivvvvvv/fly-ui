import { randomUUID } from 'node:crypto'
import { ERROR_CODES, PROVIDER_PRESETS, type ModelRoleSlot } from '@shared/constants/workbench'
import type {
  AgentRunRetryPayload,
  AgentRunStage,
  AgentStreamEvent,
  DesignBriefDraft,
} from '@shared/types/domain'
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
  AgentScopedEditParams,
  AgentSendPromptParams,
  AgentStartBriefParams,
  IAgentExecutionProvider,
} from './types'

export interface BuiltInAgentProviderDeps {
  database: AppDatabase
  secretStore: SafeStorageSecretStore
  workspaceStore: ProjectWorkspaceStore
  previewServer: StaticPreviewServer
  modelRouter: ModelRouter
  approvalManager: SandboxApprovalManager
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
  private readonly runRetryPayloads = new Map<string, AgentRunRetryPayload>()
  private readonly orchestrator: DesignFlowOrchestrator

  constructor(private readonly deps: BuiltInAgentProviderDeps) {
    this.orchestrator = new DesignFlowOrchestrator({
      database: deps.database,
      workspaceStore: deps.workspaceStore,
      previewServer: deps.previewServer,
      modelRouter: deps.modelRouter,
      approvalManager: deps.approvalManager,
      userDataPath: deps.userDataPath,
      bundledSkillsDir: deps.bundledSkillsDir,
      env: deps.env,
      streamIdleTimeoutMs: deps.streamIdleTimeoutMs,
      streamTotalTimeoutMs: deps.streamTotalTimeoutMs,
      emitEvent: (ev) => this.emit(ev),
    })
  }

  private emit(event: AgentStreamEvent): void {
    this.deps.emitEvent?.(event)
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
    const ready = await this.ensureModelConfigured('architect', runId)
    if (!ready) {
      throw new Error(
        `${ERROR_CODES.MODEL_NOT_CONFIGURED}: No active Model Route configured or required API Key missing.`,
      )
    }

    const controller = new AbortController()
    this.activeControllers.set(runId, controller)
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
    }
  }

  private launchBackgroundRun(options: {
    runId: string
    projectId: string
    initialStage: AgentRunStage
    errorPrefixZh: string
    errorPrefixEn: string
    retryPayload: AgentRunRetryPayload
    task: (signal: AbortSignal, recorder: RunTraceRecorder) => Promise<void>
  }): AgentRunResult {
    const { runId, projectId, initialStage, errorPrefixZh, errorPrefixEn, retryPayload, task } = options
    const controller = new AbortController()
    this.activeControllers.set(runId, controller)
    this.runRetryPayloads.set(runId, retryPayload)
    if (this.runRetryPayloads.size > MAX_IN_MEMORY_RETRY_PAYLOADS) {
      const oldestKey = this.runRetryPayloads.keys().next().value
      if (oldestKey) this.runRetryPayloads.delete(oldestKey)
    }
    this.deps.onRunProjectBound?.(runId, projectId)
    const lightweightRetryPayload = stripHeavyAttachmentData(retryPayload)

    const recorder = new RunTraceRecorder({
      runId,
      stage: initialStage,
      emit: (ev) => this.emit(ev),
      retryPayload: lightweightRetryPayload,
    })

    void (async () => {
      try {
        await task(controller.signal, recorder)
      } catch (err) {
        if (controller.signal.aborted || (err instanceof ModelAdapterError && err.kind === 'aborted')) {
          return
        }
        const secrets = await this.collectKnownSecrets()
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
                retryPayload: lightweightRetryPayload,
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
      }
    })()

    return { runId }
  }

  async sendPrompt(params: AgentSendPromptParams): Promise<AgentRunResult> {
    if (params.resetCooldown) {
      this.deps.modelRouter.resetCooldown()
    }
    const runId = `run-${randomUUID().slice(0, 8)}`
    const ready = await this.ensureModelConfigured('architect', runId)
    if (!ready) {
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
            artifactEngine: params.artifactEngine ?? brief.artifactEngine,
            targetMode: params.targetMode,
            targetArtboardId: params.targetArtboardId,
            targetLoc: params.targetLoc,
            recorder,
            signal,
          })
        }
      },
    })
  }

  async confirmBrief(params: AgentConfirmBriefParams): Promise<AgentRunResult> {
    if (params.resetCooldown) {
      this.deps.modelRouter.resetCooldown()
    }
    const runId = `run-${randomUUID().slice(0, 8)}`
    const ready = await this.ensureModelConfigured('architect', runId)
    if (!ready) {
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
        await this.orchestrator.runStage2Generation({
          runId,
          projectId: params.projectId,
          accent: params.accent,
          direction: params.direction,
          variantCount: params.variantCount,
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
    const ready = await this.ensureModelConfigured('fast', runId)
    if (!ready) {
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

  cancelRun(runId: string): boolean {
    const cancelledPerms = this.deps.approvalManager.cancelRunPermissions(runId)
    const ctrl = this.activeControllers.get(runId)
    if (!ctrl && cancelledPerms === 0) return false
    if (ctrl) {
      ctrl.abort()
      this.activeControllers.delete(runId)
    }
    this.emit({
      runId,
      type: 'cancelled',
      message: '已取消本次运行',
      messageEn: 'Run cancelled by user',
    })
    return true
  }
}
