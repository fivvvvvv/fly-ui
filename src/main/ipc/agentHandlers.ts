import { randomUUID } from 'node:crypto'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  CancelRunInputSchema,
  ConfirmBriefInputSchema,
  ResolvePermissionInputSchema,
  SendPromptInputSchema,
  StartBriefInputSchema,
} from '@shared/ipc/schemas'
import type { AgentStreamEvent, DesignBriefDraft } from '@shared/types/domain'
import { SandboxApprovalManager } from '../sandbox/sandboxApprovalManager'
import { type AgentRunController, type ResolvedIpcDependencies, parseOrThrow } from './shared'

export function registerAgentHandlers(deps: ResolvedIpcDependencies): AgentRunController {
  const { ipcMain, workspaceStore } = deps
  const activeRuns = new Map<string, NodeJS.Timeout[]>()

  const emit = (ev: AgentStreamEvent) => deps.emitAgentEvent?.(ev)
  const approvalManager = deps.approvalManager ?? new SandboxApprovalManager({ emitEvent: emit })
  if (deps.emitAgentEvent) {
    approvalManager.setEmitter(emit)
  }

  const scheduleMockAgentRun = (runId: string, labelZh: string, labelEn?: string): void => {
    const timers: NodeJS.Timeout[] = []

    emit({
      runId,
      type: 'phase',
      message: labelZh,
      messageEn: labelEn ?? labelZh,
      steps: [
        {
          id: 'step-1',
          title: '读取 Project Tokens 与当前 Design Skill 约束 (Phase 1 Mock)',
          titleEn: 'Loaded Project Tokens & active Design Skill constraints (Phase 1 Mock)',
          durationLabel: '0.2s',
          status: 'done',
        },
        {
          id: 'step-2',
          title: '调度编排流程并更新预览状态...',
          titleEn: 'Running Design Brief orchestration & preview sync...',
          durationLabel: '...',
          status: 'running',
        },
      ],
    })

    const t = setTimeout(() => {
      activeRuns.delete(runId)
      emit({
        runId,
        type: 'complete',
        message: '已完成 Phase 1 交互链路演示（真实 Agent Runtime 将在 Phase 2 接入）',
        messageEn: 'Completed Phase 1 mock design flow (real Agent Runtime arrives in Phase 2)',
        steps: [
          {
            id: 'step-1',
            title: '读取 Project Tokens 与当前 Design Skill 约束',
            titleEn: 'Loaded Project Tokens & active Design Skill constraints',
            durationLabel: '0.2s',
            status: 'done',
          },
          {
            id: 'step-2',
            title: '更新结构化 Design Brief 与本地预览状态',
            titleEn: 'Updated Design Brief & local static preview state',
            durationLabel: '0.9s',
            status: 'done',
          },
          {
            id: 'step-3',
            title: 'CDP 视觉自检占位通道就绪（Phase 5 启用真实离屏观测）',
            titleEn: 'CDP visual audit channel ready (offscreen CDP arrives in Phase 5)',
            durationLabel: 'MOCK',
            status: 'done',
          },
        ],
      })
    }, 1100)

    timers.push(t)
    activeRuns.set(runId, timers)
  }

  const cancelRun = (runId: string): boolean => {
    const cancelledPermissions = approvalManager.cancelRunPermissions(runId)
    const timers = activeRuns.get(runId)
    if (!timers && cancelledPermissions === 0) return false
    if (timers) {
      for (const t of timers) clearTimeout(t)
      activeRuns.delete(runId)
    }
    emit({
      runId,
      type: 'cancelled',
      message: '已取消本次运行',
      messageEn: 'Run cancelled by user',
    })
    return true
  }

  ipcMain.handle(IPC_CHANNELS.AGENT_START_BRIEF, (_e, raw) => {
    const input = parseOrThrow(StartBriefInputSchema, raw)
    const draft: DesignBriefDraft = {
      id: `brief-${randomUUID().slice(0, 8)}`,
      skillSlug: input.skillSlug,
      prompt: input.prompt,
      accent: '#2563EB',
      direction: 'editorial',
      variantCount: 2,
      fastSkip: false,
      confirmed: false,
    }
    return draft
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, (_e, raw) => {
    const input = parseOrThrow(ConfirmBriefInputSchema, raw)
    workspaceStore.updateTokens(input.projectId, { accent: input.accent })
    workspaceStore.appendSessionMessage(input.projectId, {
      role: 'system',
      text: `已确认 Design Brief（${input.variantCount} 个 Variant）`,
      textEn: `Confirmed Design Brief (${input.variantCount} Variant(s))`,
    })
    const runId = `run-${randomUUID().slice(0, 8)}`
    scheduleMockAgentRun(
      runId,
      `已确认 Design Brief（${input.variantCount} 个 Variant）`,
      `Confirmed Design Brief (${input.variantCount} Variant(s))`,
    )
    return { runId }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_SEND_PROMPT, (_e, raw) => {
    const input = parseOrThrow(SendPromptInputSchema, raw)
    workspaceStore.appendSessionMessage(input.projectId, {
      role: 'user',
      text: input.prompt,
    })
    const runId = `run-${randomUUID().slice(0, 8)}`
    const snippet = input.prompt.slice(0, 72)
    scheduleMockAgentRun(runId, snippet, snippet)
    return { runId }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_CANCEL_RUN, (_e, raw) => {
    const input = parseOrThrow(CancelRunInputSchema, raw)
    return { cancelled: cancelRun(input.runId) }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, (_e, raw) => {
    const input = parseOrThrow(ResolvePermissionInputSchema, raw)
    return approvalManager.resolvePermission(input)
  })

  return { scheduleMockAgentRun, cancelRun, approvalManager }
}
