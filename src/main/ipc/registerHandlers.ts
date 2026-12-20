import { RepoDevServerManager } from '../sandbox/repoDevServerManager'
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

export interface RegisteredIpcRuntime {
  repoDevManager: RepoDevServerManager
}

export function registerIpcHandlers(deps: MainIpcDependencies): RegisteredIpcRuntime {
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

  const agentCtrl = registerAgentHandlers(resolvedDeps)
  const repoDevManager = new RepoDevServerManager({
    workspaceStore,
    previewServer: deps.previewServer,
    approvalManager: agentCtrl.approvalManager,
    database: deps.database,
    userDataPath: deps.userDataPath,
    platform: deps.platform,
    systemDefaultTheme: deps.systemDefaultTheme,
    hostEnv: deps.env,
  })

  registerProjectHandlers(resolvedDeps, repoDevManager)
  registerSkillHandlers(resolvedDeps)
  registerCanvasHandlers(resolvedDeps, agentCtrl)
  registerCdpHandlers(resolvedDeps)
  registerMcpHandlers(resolvedDeps)
  registerExportHandlers(resolvedDeps)
  registerSettingsHandlers(resolvedDeps, agentCtrl)

  return { repoDevManager }
}
