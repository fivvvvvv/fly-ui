import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  AgentRunVisualAuditInputSchema,
  AgentRunVisualSelfHealInputSchema,
  CancelRunInputSchema,
  ConfirmBriefInputSchema,
  GetSessionInputSchema,
  ResolvePermissionInputSchema,
  RetryRunInputSchema,
  SendPromptInputSchema,
  StartBriefInputSchema,
} from '@shared/ipc/schemas'
import type { AgentStreamEvent } from '@shared/types/domain'
import { BuiltInAgentProvider } from '../agent/builtInAgentProvider'
import type { IAgentExecutionProvider } from '../agent/types'
import { ModelRouter } from '../model/modelRouter'
import { SandboxApprovalManager } from '../sandbox/sandboxApprovalManager'
import { sanitizeDiagnosticText } from '../utils/diagnosticSanitizer'
import { type AgentRunController, type ResolvedIpcDependencies, parseOrThrow } from './shared'

export function registerAgentHandlers(deps: ResolvedIpcDependencies): AgentRunController {
  const { ipcMain, workspaceStore, database, secretStore, previewServer } = deps
  const runProjectMap = new Map<string, string>()
  let currentActiveRunId: string | undefined

  const rawEmit = (ev: AgentStreamEvent) => deps.emitAgentEvent?.(ev)

  const emitWithSessionPersistence = (ev: AgentStreamEvent) => {
    const projectId = runProjectMap.get(ev.runId)
    if (projectId) {
      if (ev.type === 'failover') {
        workspaceStore.appendSessionMessage(projectId, {
          role: 'failover',
          text: ev.message,
          textEn: ev.messageEn,
          badge: 'FAILOVER',
          failover: ev.failover,
        })
      } else if (ev.type === 'permission_request' && ev.permissionRequest) {
        workspaceStore.appendSessionMessage(projectId, {
          role: 'permission',
          text: ev.message,
          textEn: ev.messageEn,
          badge: 'L2',
          permission: {
            requestId: ev.permissionRequest.requestId,
            operationKind: ev.permissionRequest.operationKind,
            target: ev.permissionRequest.target,
          },
        })
      }
    }

    if (
      ev.type === 'phase' ||
      ev.type === 'thinking_delta' ||
      ev.type === 'trace_update' ||
      ev.type === 'brief' ||
      ev.type === 'permission_request'
    ) {
      currentActiveRunId = ev.runId
    } else if (
      ev.type === 'complete' ||
      ev.type === 'error' ||
      ev.type === 'cancelled' ||
      ev.type === 'missing_key'
    ) {
      if (currentActiveRunId === ev.runId) {
        currentActiveRunId = undefined
      }
      runProjectMap.delete(ev.runId)
    }

    rawEmit(ev)
  }

  const approvalManager =
    deps.approvalManager ?? new SandboxApprovalManager({ emitEvent: emitWithSessionPersistence })
  if (deps.approvalManager) {
    approvalManager.setEmitter(emitWithSessionPersistence)
  }

  const modelRouter = new ModelRouter({
    database,
    secretStore,
    emitAgentEvent: emitWithSessionPersistence,
    activeRunIdProvider: () => currentActiveRunId,
  })

  const provider: IAgentExecutionProvider = new BuiltInAgentProvider({
    database,
    secretStore,
    workspaceStore,
    previewServer,
    modelRouter,
    approvalManager,
    userDataPath: deps.userDataPath,
    bundledSkillsDir: deps.bundledSkillsDir,
    env: deps.env,
    streamIdleTimeoutMs: deps.streamIdleTimeoutMs,
    streamTotalTimeoutMs: deps.streamTotalTimeoutMs,
    onRunProjectBound: (runId, projectId) => {
      runProjectMap.set(runId, projectId)
    },
    emitEvent: emitWithSessionPersistence,
  })

  const logIpcFailure = (channel: string, err: unknown) => {
    const safeMsg = sanitizeDiagnosticText(
      err instanceof Error ? err.message : String(err),
      undefined,
      300,
    )
    database.logAudit('ipc-agent', `${channel} failed: ${safeMsg}`)
  }

  ipcMain.handle(IPC_CHANNELS.AGENT_START_BRIEF, async (_e, raw) => {
    try {
      const input = parseOrThrow(StartBriefInputSchema, raw)
      return await provider.startBrief(input)
    } catch (err) {
      logIpcFailure(IPC_CHANNELS.AGENT_START_BRIEF, err)
      throw err
    }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, async (_e, raw) => {
    try {
      const input = parseOrThrow(ConfirmBriefInputSchema, raw)
      return await provider.confirmBrief(input)
    } catch (err) {
      logIpcFailure(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, err)
      throw err
    }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_SEND_PROMPT, async (_e, raw) => {
    try {
      const input = parseOrThrow(SendPromptInputSchema, raw)
      return await provider.sendPrompt(input)
    } catch (err) {
      logIpcFailure(IPC_CHANNELS.AGENT_SEND_PROMPT, err)
      throw err
    }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_RETRY_RUN, async (_e, raw) => {
    try {
      const input = parseOrThrow(RetryRunInputSchema, raw)
      return await provider.retryRun(input)
    } catch (err) {
      logIpcFailure(IPC_CHANNELS.AGENT_RETRY_RUN, err)
      throw err
    }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_CANCEL_RUN, (_e, raw) => {
    try {
      const input = parseOrThrow(CancelRunInputSchema, raw)
      return { cancelled: provider.cancelRun(input.runId) }
    } catch (err) {
      logIpcFailure(IPC_CHANNELS.AGENT_CANCEL_RUN, err)
      throw err
    }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, (_e, raw) => {
    const input = parseOrThrow(ResolvePermissionInputSchema, raw)
    const res = approvalManager.resolvePermission(input)
    const projectId = runProjectMap.get(input.runId)
    if (res.resolved && !projectId && currentActiveRunId === input.runId) {
      currentActiveRunId = undefined
    }
    if (res.resolved && projectId) {
      workspaceStore.updateSession(projectId, (current) => ({
        ...current,
        messages: current.messages.map((m) =>
          m.permission?.requestId === input.requestId
            ? { ...m, permission: { ...m.permission, decision: input.decision } }
            : m,
        ),
      }))
    }
    return res
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_GET_SESSION, (_e, raw) => {
    const input = parseOrThrow(GetSessionInputSchema, raw)
    return workspaceStore.getSession(input.projectId)
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT, async (_e, raw) => {
    try {
      const input = parseOrThrow(AgentRunVisualAuditInputSchema, raw)
      if (typeof provider.runVisualAudit === 'function') {
        return await provider.runVisualAudit(input)
      }
      const artboards = workspaceStore.listArtboards(input.projectId)
      if (!artboards.some((item) => item.artboard.id === input.artboardId)) {
        throw new Error(
          `${ERROR_CODES.NOT_FOUND}: Artboard ${input.artboardId} not found in project ${input.projectId}`,
        )
      }
      return {
        runId: `visual-audit-pending-${input.artboardId}`,
        code: ERROR_CODES.PHASE_NOT_IMPLEMENTED,
      }
    } catch (err) {
      logIpcFailure(IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT, err)
      throw err
    }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL, async (_e, raw) => {
    try {
      const input = parseOrThrow(AgentRunVisualSelfHealInputSchema, raw)
      if (typeof provider.runVisualSelfHeal === 'function') {
        return await provider.runVisualSelfHeal(input)
      }
      const artboards = workspaceStore.listArtboards(input.projectId)
      if (!artboards.some((item) => item.artboard.id === input.artboardId)) {
        throw new Error(
          `${ERROR_CODES.NOT_FOUND}: Artboard ${input.artboardId} not found in project ${input.projectId}`,
        )
      }
      return {
        runId: `visual-self-heal-pending-${input.artboardId}`,
        code: ERROR_CODES.PHASE_NOT_IMPLEMENTED,
      }
    } catch (err) {
      logIpcFailure(IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL, err)
      throw err
    }
  })

  return {
    provider,
    cancelRun: (runId) => provider.cancelRun(runId),
    resetRouteCooldown: (routeId) => modelRouter.resetCooldown(routeId),
    resetRouteCooldownBySecretRef: (secretRef) => modelRouter.resetCooldownBySecretRef(secretRef),
    approvalManager,
  }
}
