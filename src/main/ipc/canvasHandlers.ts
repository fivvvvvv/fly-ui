import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  ForkVariantInputSchema,
  ListArtboardsInputSchema,
  PatchElementInputSchema,
  ReadSourceContextInputSchema,
  RollbackSnapshotInputSchema,
  SelectAreaForAiInputSchema,
  UpdateArtboardPositionInputSchema,
} from '@shared/ipc/schemas'
import { readArtboardSourceContext } from '../ast/sourceContextReader'
import {
  type AgentRunController,
  type ResolvedIpcDependencies,
  parseOrThrow,
  syncPreviewForProject,
} from './shared'

export function registerCanvasHandlers(
  deps: ResolvedIpcDependencies,
  agentCtrl: AgentRunController,
): void {
  const { ipcMain, workspaceStore, previewServer } = deps

  ipcMain.handle(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, (_e, raw) => {
    const input = parseOrThrow(ListArtboardsInputSchema, raw)
    syncPreviewForProject(workspaceStore, previewServer, input.projectId)
    const items = workspaceStore.listArtboards(input.projectId)
    return items.map((i) => i.artboard)
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_FORK_VARIANT, (_e, raw) => {
    const input = parseOrThrow(ForkVariantInputSchema, raw)
    const { artboard, html } = workspaceStore.forkVariant(
      input.projectId,
      input.sourceArtboardId,
      input.label,
      input.snapshotId,
    )
    const meta = workspaceStore.getProjectMeta(input.projectId)
    previewServer.registerArtboard({
      projectId: input.projectId,
      artboardId: artboard.id,
      html,
      artifactTier: artboard.artifactTier,
      artboardDir: workspaceStore.getArtboardDir(input.projectId, artboard.id),
      tokens: meta?.tokens,
    })
    return artboard
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, (_e, raw) => {
    const input = parseOrThrow(RollbackSnapshotInputSchema, raw)
    const updated = workspaceStore.rollbackSnapshot(
      input.projectId,
      input.artboardId,
      input.snapshotId,
    )
    const meta = workspaceStore.getProjectMeta(input.projectId)
    const item = workspaceStore
      .listArtboards(input.projectId)
      .find((entry) => entry.artboard.id === input.artboardId)
    if (item) {
      previewServer.registerArtboard({
        projectId: input.projectId,
        artboardId: item.artboard.id,
        html: item.html,
        artifactTier: item.artboard.artifactTier,
        artboardDir: item.artboardDir ?? workspaceStore.getArtboardDir(input.projectId, item.artboard.id),
        tokens: meta?.tokens,
      })
    }
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, (_e, raw) => {
    const input = parseOrThrow(PatchElementInputSchema, raw)
    if (!previewServer.getRawHtml(input.projectId, input.artboardId)) {
      syncPreviewForProject(workspaceStore, previewServer, input.projectId)
    }
    const patched = previewServer.patchElementHtml(
      input.projectId,
      input.artboardId,
      input.loc,
      input.patch,
    )
    if (patched) {
      const updatedHtml = previewServer.getRawHtml(input.projectId, input.artboardId)
      if (updatedHtml) {
        workspaceStore.patchArtboardHtml(input.projectId, input.artboardId, updatedHtml)
      }
    }
    return { ok: patched }
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_READ_SOURCE_CONTEXT, (_e, raw) => {
    const input = parseOrThrow(ReadSourceContextInputSchema, raw)
    const artboardDir = workspaceStore.getArtboardDir(input.projectId, input.artboardId)
    const entry = workspaceStore
      .listArtboards(input.projectId)
      .find((item) => item.artboard.id === input.artboardId)
    return readArtboardSourceContext({
      artboardDir,
      fallbackHtml: entry?.html,
      loc: input.loc,
      contextLines: input.contextLines,
    })
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, (_e, raw) => {
    const input = parseOrThrow(SelectAreaForAiInputSchema, raw)
    return agentCtrl.provider.selectAreaForAI(input)
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_UPDATE_POSITION, (_e, raw) => {
    const input = parseOrThrow(UpdateArtboardPositionInputSchema, raw)
    const ok = workspaceStore.updateArtboardPosition(
      input.projectId,
      input.artboardId,
      input.x,
      input.y,
    )
    return { ok }
  })
}
