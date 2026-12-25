import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  CdpCapturePngInputSchema,
  CdpInspectComputedStylesInputSchema,
  CdpRunVisualAuditInputSchema,
} from '@shared/ipc/schemas'
import {
  parseOrThrow,
  type ResolvedIpcDependencies,
  syncPreviewForProject,
} from './shared'

export function registerCdpHandlers(deps: ResolvedIpcDependencies): void {
  const { ipcMain, workspaceStore, previewServer, cdpEngine } = deps

  const resolveArtboardForCdp = (projectId: string, artboardId: string) => {
    const project = workspaceStore.getProjectMeta(projectId)
    if (!project) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const items = workspaceStore.listArtboards(projectId)
    const found = items.find((item) => item.artboard.id === artboardId)
    if (!found) {
      throw new Error(
        `${ERROR_CODES.NOT_FOUND}: Artboard ${artboardId} not found in project ${projectId}`,
      )
    }
    if (previewServer.getRawHtml(projectId, artboardId) === null) {
      syncPreviewForProject(workspaceStore, previewServer, projectId)
    }
    return {
      previewPath: found.artboard.previewPath,
      artifactTier: found.artboard.artifactTier,
    }
  }

  ipcMain.handle(IPC_CHANNELS.CDP_CAPTURE_PNG, async (_e, raw) => {
    const input = parseOrThrow(CdpCapturePngInputSchema, raw)
    const target = resolveArtboardForCdp(input.projectId, input.artboardId)
    return await cdpEngine.capturePng({
      ...input,
      previewPath: target.previewPath,
      artifactTier: target.artifactTier,
    })
  })

  ipcMain.handle(IPC_CHANNELS.CDP_RUN_VISUAL_AUDIT, async (_e, raw) => {
    const input = parseOrThrow(CdpRunVisualAuditInputSchema, raw)
    const target = resolveArtboardForCdp(input.projectId, input.artboardId)
    const { audit } = await cdpEngine.runDeterministicAudit({
      ...input,
      previewPath: target.previewPath,
      artifactTier: target.artifactTier,
      captureScreenshot: false,
    })
    return audit
  })

  ipcMain.handle(IPC_CHANNELS.CDP_INSPECT_COMPUTED_STYLES, async (_e, raw) => {
    const input = parseOrThrow(CdpInspectComputedStylesInputSchema, raw)
    const target = resolveArtboardForCdp(input.projectId, input.artboardId)
    return await cdpEngine.inspectComputedStyles({
      ...input,
      previewPath: target.previewPath,
      artifactTier: target.artifactTier,
    })
  })

  ipcMain.handle(IPC_CHANNELS.CDP_GET_DIAGNOSTICS, () => {
    return cdpEngine.getDiagnosticsCounters()
  })
}
