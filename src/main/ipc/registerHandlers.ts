import { registerAgentHandlers } from './agentHandlers'
import { registerCanvasHandlers } from './canvasHandlers'
import { registerCdpHandlers } from './cdpHandlers'
import { registerExportHandlers } from './exportHandlers'
import { registerMcpHandlers } from './mcpHandlers'
import { registerProjectHandlers } from './projectHandlers'
import { registerSettingsHandlers } from './settingsHandlers'
import { type IpcRegistrar, type MainIpcDependencies } from './shared'
import { registerSkillHandlers } from './skillHandlers'

export type { IpcRegistrar, MainIpcDependencies }

export function registerIpcHandlers(deps: MainIpcDependencies): void {
  // Ensure every persisted project Artboard is registered on the local preview server
  for (const entry of deps.database.listAllArtboardsForPreview()) {
    deps.previewServer.registerArtboard(entry)
  }

  registerProjectHandlers(deps)
  registerSkillHandlers(deps)
  const agentCtrl = registerAgentHandlers(deps)
  registerCanvasHandlers(deps, agentCtrl)
  registerCdpHandlers(deps)
  registerMcpHandlers(deps)
  registerExportHandlers(deps)
  registerSettingsHandlers(deps)
}
