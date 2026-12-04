import type {
  AgentStreamEvent,
  PermissionPromptRequest,
  PythonRuntimeProgress,
} from '../types/domain'

export interface AgentRuntimeOverlayState {
  pendingPermissions: PermissionPromptRequest[]
  runtimeProgress: PythonRuntimeProgress | null
}

/**
 * Pure state reducer for Permission Prompt queue & portable runtime progress events.
 */
export function reduceSandboxStreamOverlay(
  state: AgentRuntimeOverlayState,
  ev: AgentStreamEvent,
): AgentRuntimeOverlayState {
  if (ev.type === 'permission_request' && ev.permissionRequest) {
    const req = ev.permissionRequest
    if (state.pendingPermissions.some((p) => p.requestId === req.requestId)) {
      return state
    }
    return {
      ...state,
      pendingPermissions: [...state.pendingPermissions, req],
    }
  }

  if (ev.type === 'runtime_progress' && ev.runtimeProgress) {
    const prog = ev.runtimeProgress
    return {
      ...state,
      runtimeProgress: prog.stage === 'ready' || prog.stage === 'fallback' ? null : prog,
    }
  }

  if (ev.type === 'complete' || ev.type === 'cancelled' || ev.type === 'error') {
    return {
      pendingPermissions: state.pendingPermissions.filter((p) => p.runId !== ev.runId),
      runtimeProgress: null,
    }
  }

  return state
}

export function removePendingPermissionById(
  pendingPermissions: PermissionPromptRequest[],
  requestId: string,
): PermissionPromptRequest[] {
  return pendingPermissions.filter((p) => p.requestId !== requestId)
}
