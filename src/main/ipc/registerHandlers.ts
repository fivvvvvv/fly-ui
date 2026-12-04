import { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import { registerAgentHandlers } from './agentHandlers'
import { registerCanvasHandlers } from './canvasHandlers'
import { registerCdpHandlers } from './cdpHandlers'
import { registerExportHandlers } from './exportHandlers'
import { registerMcpHandlers } from './mcpHandlers'
import { registerProjectHandlers } from './projectHandlers'
import { registerSettingsHandlers } from './settingsHandlers'
import {
  type IpcRegistrar,
  type MainIpcDependencies,
  type ResolvedIpcDependencies,
  syncPreviewForProject,
} from './shared'
import { registerSkillHandlers } from './skillHandlers'

export type { IpcRegistrar, MainIpcDependencies, ResolvedIpcDependencies }

export function registerIpcHandlers(deps: MainIpcDependencies): void {
  const workspaceStore =
    deps.workspaceStore ??
    new ProjectWorkspaceStore({
      database: deps.database,
      userDataPath: deps.userDataPath,
      documentsPath: deps.documentsPath,
      env: deps.env,
    })

  workspaceStore.bootstrap()
  const recent = workspaceStore.listRecentProjects()
  if (recent[0]) {
    syncPreviewForProject(workspaceStore, deps.previewServer, recent[0].id)
  }

  const resolvedDeps: ResolvedIpcDependencies = {
    ...deps,
    workspaceStore,
  }

  registerProjectHandlers(resolvedDeps)
  registerSkillHandlers(resolvedDeps)
  const agentCtrl = registerAgentHandlers(resolvedDeps)
  registerCanvasHandlers(resolvedDeps, agentCtrl)
  registerCdpHandlers(resolvedDeps)
  registerMcpHandlers(resolvedDeps)
  registerExportHandlers(resolvedDeps)
  registerSettingsHandlers(resolvedDeps)
}
