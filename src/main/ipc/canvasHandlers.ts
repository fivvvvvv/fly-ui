import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  CreateSnapshotInputSchema,
  ForkVariantInputSchema,
  ListArtboardsInputSchema,
  PatchElementInputSchema,
  ReadSourceContextInputSchema,
  RestoreSourceInputSchema,
  RollbackSnapshotInputSchema,
  SelectAreaForAiInputSchema,
  UpdateArtboardPositionInputSchema,
} from '@shared/ipc/schemas'
import { applyDirectSourcePatch, verifySourceContentSyntax } from '../ast/directPatchEngine'
import {
  readArtboardSourceContext,
  resolveConfinedArtboardSourceFile,
} from '../ast/sourceContextReader'
import { writeFileAtomic } from '../storage/casSnapshotStore'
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
      if (item.artboard.artifactTier === 'app-runtime') {
        previewServer.invalidateArtboardFiles(input.projectId, item.artboard.id, undefined, {
          sendReload: false,
        })
      }
    }
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_CREATE_SNAPSHOT, (_e, raw) => {
    const input = parseOrThrow(CreateSnapshotInputSchema, raw)
    return workspaceStore.createSnapshot(input.projectId, input.artboardId, {
      label: input.label,
      labelEn: input.labelEn,
      reason: input.reason,
    })
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, async (_e, raw) => {
    const input = parseOrThrow(PatchElementInputSchema, raw)
    if (!previewServer.getRawHtml(input.projectId, input.artboardId)) {
      syncPreviewForProject(workspaceStore, previewServer, input.projectId)
    }
    const entry = workspaceStore
      .listArtboards(input.projectId)
      .find((item) => item.artboard.id === input.artboardId)
    if (!entry) {
      return {
        ok: false,
        blockedReason: 'Target artboard not found',
        code: 'NOT_FOUND',
      }
    }

    const tier = entry.artboard.artifactTier ?? 'static'
    const artboardDir =
      entry.artboardDir ?? workspaceStore.getArtboardDir(input.projectId, input.artboardId)

    const result = applyDirectSourcePatch({
      artboardDir,
      fallbackHtml: entry.html,
      artifactTier: tier,
      loc: input.loc,
      patch: input.patch,
    })

    if (result.ok) {
      if (tier === 'static' && result.relPath === 'index.html' && result.afterContent !== undefined) {
        previewServer.updateStaticArtboardHtml(input.projectId, input.artboardId, result.afterContent)
        workspaceStore.patchArtboardHtml(input.projectId, input.artboardId, result.afterContent)
      } else if (tier === 'app-runtime' && result.relPath) {
        workspaceStore.syncReferencedAssetsToArtboard(input.projectId, input.artboardId)
        await previewServer.notifyAppRuntimeFileUpdated(
          input.projectId,
          input.artboardId,
          result.relPath,
        )
      }
    }

    return result
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_RESTORE_SOURCE, async (_e, raw) => {
    const input = parseOrThrow(RestoreSourceInputSchema, raw)
    const entry = workspaceStore
      .listArtboards(input.projectId)
      .find((item) => item.artboard.id === input.artboardId)
    if (!entry) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${input.artboardId} not found`)
    }

    const tier = entry.artboard.artifactTier ?? 'static'
    if (tier === 'source-tree') {
      throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Read-only source-tree artboard cannot be restored`)
    }

    const artboardDir =
      entry.artboardDir ?? workspaceStore.getArtboardDir(input.projectId, input.artboardId)
    const { relPath, filePath } = resolveConfinedArtboardSourceFile(artboardDir, input.relPath)

    if (!verifySourceContentSyntax(relPath, input.content)) {
      throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Source content failed syntax verification`)
    }

    writeFileAtomic(filePath, input.content)

    if (!previewServer.getRawHtml(input.projectId, input.artboardId)) {
      syncPreviewForProject(workspaceStore, previewServer, input.projectId)
    }

    if (tier === 'static' && relPath === 'index.html') {
      previewServer.updateStaticArtboardHtml(input.projectId, input.artboardId, input.content)
      workspaceStore.patchArtboardHtml(input.projectId, input.artboardId, input.content)
    } else if (tier === 'app-runtime') {
      workspaceStore.syncReferencedAssetsToArtboard(input.projectId, input.artboardId)
      await previewServer.notifyAppRuntimeFileUpdated(input.projectId, input.artboardId, relPath)
    }

    return {
      ok: true,
      relPath,
      ...(input.focusLoc ? { focusLoc: input.focusLoc } : {}),
    }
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
