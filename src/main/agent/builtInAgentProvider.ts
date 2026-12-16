import { randomUUID } from 'node:crypto'
import { ERROR_CODES, PROVIDER_PRESETS, type ModelRoleSlot } from '@shared/constants/workbench'
import type { AgentStreamEvent, DesignBriefDraft } from '@shared/types/domain'
import { ModelAdapterError } from '../model/llmAdapter'
import type { ModelRouter } from '../model/modelRouter'
import type { StaticPreviewServer } from '../preview/staticPreviewServer'
import type { SandboxApprovalManager } from '../sandbox/sandboxApprovalManager'
import type { AppDatabase } from '../storage/database'
import type { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import type { SafeStorageSecretStore } from '../storage/secretStore'
import { DesignFlowOrchestrator } from './designFlowOrchestrator'
import type {
  AgentConfirmBriefParams,
  AgentProviderCapabilities,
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
  onRunProjectBound?: (runId: string, projectId: string) => void
  emitEvent?: (event: AgentStreamEvent) => void
}

export class BuiltInAgentProvider implements IAgentExecutionProvider {
  readonly capabilities: AgentProviderCapabilities = {
    id: 'builtin',
    name: 'Fly-UI Built-In Agent Runtime',
    supportsTwoStageBrief: true,
    supportsMultimodalVision: true,
    supportsToolLoop: true,
  }

  private readonly activeControllers = new Map<string, AbortController>()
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
      emitEvent: (ev) => this.emit(ev),
    })
  }

  private emit(event: AgentStreamEvent): void {
    this.deps.emitEvent?.(event)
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
        signal: controller.signal,
      })
    } finally {
      this.activeControllers.delete(runId)
    }
  }

  private launchBackgroundRun(options: {
    runId: string
    projectId: string
    errorPrefixZh: string
    errorPrefixEn: string
    task: (signal: AbortSignal) => Promise<void>
  }): AgentRunResult {
    const { runId, projectId, errorPrefixZh, errorPrefixEn, task } = options
    const controller = new AbortController()
    this.activeControllers.set(runId, controller)
    this.deps.onRunProjectBound?.(runId, projectId)

    void (async () => {
      try {
        await task(controller.signal)
      } catch (err) {
        if (controller.signal.aborted || (err instanceof ModelAdapterError && err.kind === 'aborted')) {
          return
        }
        const detail = err instanceof Error ? err.message : String(err)
        this.emit({
          runId,
          type: 'error',
          message: `${errorPrefixZh}：${detail}`,
          messageEn: `${errorPrefixEn}: ${detail}`,
        })
      } finally {
        this.activeControllers.delete(runId)
      }
    })()

    return { runId }
  }

  async sendPrompt(params: AgentSendPromptParams): Promise<AgentRunResult> {
    const runId = `run-${randomUUID().slice(0, 8)}`
    const ready = await this.ensureModelConfigured('architect', runId)
    if (!ready) {
      return { runId, code: ERROR_CODES.MODEL_NOT_CONFIGURED }
    }

    this.deps.workspaceStore.appendSessionMessage(params.projectId, {
      role: 'user',
      text: params.prompt,
      attachmentLabels: params.attachmentLabels,
    })

    return this.launchBackgroundRun({
      runId,
      projectId: params.projectId,
      errorPrefixZh: 'Design Flow 运行失败',
      errorPrefixEn: 'Design Flow failed',
      task: async (signal) => {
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
            signal,
          })
        }
      },
    })
  }

  async confirmBrief(params: AgentConfirmBriefParams): Promise<AgentRunResult> {
    const runId = `run-${randomUUID().slice(0, 8)}`
    const ready = await this.ensureModelConfigured('architect', runId)
    if (!ready) {
      return { runId, code: ERROR_CODES.MODEL_NOT_CONFIGURED }
    }

    this.deps.workspaceStore.appendSessionMessage(params.projectId, {
      role: 'system',
      text: `已确认 Design Brief（${params.variantCount} 个 Variant）`,
      textEn: `Confirmed Design Brief (${params.variantCount} Variant(s))`,
    })

    return this.launchBackgroundRun({
      runId,
      projectId: params.projectId,
      errorPrefixZh: 'Stage 2 生成失败',
      errorPrefixEn: 'Stage 2 generation failed',
      task: async (signal) => {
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
          signal,
        })
      },
    })
  }

  async selectAreaForAI(params: AgentScopedEditParams): Promise<AgentRunResult> {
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
    this.deps.workspaceStore.appendSessionMessage(params.projectId, {
      role: 'user',
      text: `局部 AI 迭代 (${targetSummaryZh})：${params.instruction}`,
      textEn: `Scoped AI iteration (${targetSummaryEn}): ${params.instruction}`,
    })

    return this.launchBackgroundRun({
      runId,
      projectId: params.projectId,
      errorPrefixZh: '局部 AI 迭代失败',
      errorPrefixEn: 'Scoped AI iteration failed',
      task: async (signal) => {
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
          signal,
        })
      },
    })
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
