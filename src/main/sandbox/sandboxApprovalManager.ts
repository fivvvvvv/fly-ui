import type {
  AgentStreamEvent,
  PermissionDecision,
  PermissionPromptRequest,
} from '@shared/types/domain'

interface PendingApprovalEntry {
  request: PermissionPromptRequest
  resolve: (decision: PermissionDecision) => void
  cleanup: () => void
}

export interface SandboxApprovalManagerOptions {
  emitEvent?: (event: AgentStreamEvent) => void
}

/**
 * Coordinates suspended L2 Permission Prompt requests across SandboxExecutor
 * and main-process agent IPC handlers (`agent:resolvePermission` / `agent:cancelRun`).
 */
export class SandboxApprovalManager {
  private readonly pending = new Map<string, PendingApprovalEntry>()
  private readonly sessionAllowedKeys = new Set<string>()
  private emitEvent?: (event: AgentStreamEvent) => void

  constructor(options?: SandboxApprovalManagerOptions) {
    this.emitEvent = options?.emitEvent
  }

  setEmitter(emitEvent?: (event: AgentStreamEvent) => void): void {
    this.emitEvent = emitEvent
  }

  isSessionAllowed(sessionScopeKey: string): boolean {
    return this.sessionAllowedKeys.has(sessionScopeKey)
  }

  clearSessionAllowances(): void {
    this.sessionAllowedKeys.clear()
  }

  requestPermission(
    request: PermissionPromptRequest,
    signal?: AbortSignal,
  ): Promise<PermissionDecision> {
    if (this.sessionAllowedKeys.has(request.sessionScopeKey)) {
      return Promise.resolve('allow-session')
    }

    if (signal?.aborted) {
      return Promise.resolve('deny')
    }

    return new Promise<PermissionDecision>((resolve) => {
      let settled = false

      const finish = (decision: PermissionDecision) => {
        if (settled) return
        settled = true
        this.pending.delete(request.requestId)
        if (signal) {
          signal.removeEventListener('abort', onAbort)
        }
        resolve(decision)
      }

      const onAbort = () => {
        finish('deny')
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      this.pending.set(request.requestId, {
        request,
        resolve: finish,
        cleanup: () => {
          if (signal) {
            signal.removeEventListener('abort', onAbort)
          }
        },
      })

      this.emitEvent?.({
        runId: request.runId,
        type: 'permission_request',
        message: `需要 L2 安全审批：${request.reason}`,
        messageEn: `L2 permission approval required: ${request.reasonEn}`,
        permissionRequest: request,
      })
    })
  }

  resolvePermission(input: {
    runId: string
    requestId: string
    decision: PermissionDecision
  }): { resolved: boolean; decision: PermissionDecision } {
    const entry = this.pending.get(input.requestId)
    if (!entry || entry.request.runId !== input.runId) {
      return { resolved: false, decision: input.decision }
    }

    if (input.decision === 'allow-session') {
      this.sessionAllowedKeys.add(entry.request.sessionScopeKey)
    }

    entry.resolve(input.decision)
    return { resolved: true, decision: input.decision }
  }

  cancelRunPermissions(runId: string): number {
    let count = 0
    for (const entry of Array.from(this.pending.values())) {
      if (entry.request.runId === runId) {
        entry.resolve('deny')
        count += 1
      }
    }
    return count
  }

  emitCancelled(
    runId: string,
    message = '已取消权限审批',
    messageEn = 'Permission request cancelled',
  ): void {
    this.emitEvent?.({
      runId,
      type: 'cancelled',
      message,
      messageEn,
    })
  }

  getPendingCount(runId?: string): number {
    if (!runId) return this.pending.size
    let count = 0
    for (const entry of this.pending.values()) {
      if (entry.request.runId === runId) count += 1
    }
    return count
  }
}
