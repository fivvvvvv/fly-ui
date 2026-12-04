import { randomUUID } from 'node:crypto'
import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  ForkVariantInputSchema,
  ListArtboardsInputSchema,
  PatchElementInputSchema,
  RollbackSnapshotInputSchema,
  SelectAreaForAiInputSchema,
  UpdateArtboardPositionInputSchema,
} from '@shared/ipc/schemas'
import type { Artboard } from '@shared/types/domain'
import { type AgentRunController, type MainIpcDependencies, parseOrThrow } from './shared'

export function registerCanvasHandlers(
  deps: MainIpcDependencies,
  agentCtrl: AgentRunController,
): void {
  const { ipcMain, database, previewServer } = deps

  ipcMain.handle(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, (_e, raw) => {
    const input = parseOrThrow(ListArtboardsInputSchema, raw)
    const items = database.listArtboards(input.projectId)
    for (const item of items) {
      previewServer.registerArtboard({
        projectId: input.projectId,
        artboardId: item.artboard.id,
        html: item.html,
      })
    }
    return items.map((i) => i.artboard)
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_FORK_VARIANT, (_e, raw) => {
    const input = parseOrThrow(ForkVariantInputSchema, raw)
    const list = database.listArtboards(input.projectId)
    const sourceEntry = list.find((a) => a.artboard.id === input.sourceArtboardId)
    if (!sourceEntry) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${input.sourceArtboardId} not found`)
    }
    const source = sourceEntry.artboard
    const forkIndex = list.filter((a) => a.artboard.parentId !== null).length
    const newId = `ab-fork-${forkIndex + 1}-${randomUUID().slice(0, 4)}`
    const forked: Artboard = {
      ...source,
      id: newId,
      parentId: source.id,
      variantLabel: 'Variant',
      originLabel: `↳ 来自 ${source.title.split(' ')[0]}`,
      originLabelEn: `↳ From ${source.titleEn.split(' ')[0]}`,
      title: input.label ?? `Fork Variant #${forkIndex + 1}`,
      titleEn: input.label ?? `Fork Variant #${forkIndex + 1}`,
      previewPath: `/artboard/${input.projectId}/${newId}/`,
      x: 64 + Math.max(0, forkIndex - 1) * 642,
      y: 624,
      snapshots: [
        {
          id: `snap-${randomUUID().slice(0, 6)}`,
          artboardId: newId,
          label: `#1 Fork 自 ${source.title}`,
          labelEn: `#1 Forked from ${source.titleEn}`,
          reason: 'Variant Fork',
          timestamp: new Date().toTimeString().slice(0, 5),
          accentHex: source.snapshots[0]?.accentHex ?? '#2563EB',
          radiusPx: source.snapshots[0]?.radiusPx ?? 10,
        },
      ],
    }
    forked.activeSnapshotId = forked.snapshots[0].id

    const sourceHtml = previewServer.getRawHtml(input.projectId, source.id) ?? sourceEntry.html
    database.saveArtboard(forked, sourceHtml)
    previewServer.registerArtboard({
      projectId: input.projectId,
      artboardId: newId,
      html: sourceHtml,
    })

    return forked
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, (_e, raw) => {
    const input = parseOrThrow(RollbackSnapshotInputSchema, raw)
    const entry = database.getArtboard(input.projectId, input.artboardId)
    if (!entry) throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${input.artboardId} not found`)
    const snap = entry.artboard.snapshots.find((s) => s.id === input.snapshotId)
    if (!snap) throw new Error(`${ERROR_CODES.NOT_FOUND}: Snapshot ${input.snapshotId} not found`)
    const updated = database.updateArtboardSnapshot(input.projectId, input.artboardId, snap.id)
    if (!updated) throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${input.artboardId} not found`)
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, (_e, raw) => {
    const input = parseOrThrow(PatchElementInputSchema, raw)
    const patched = previewServer.patchElementHtml(
      input.projectId,
      input.artboardId,
      input.loc,
      input.patch,
    )
    if (patched) {
      const updatedHtml = previewServer.getRawHtml(input.projectId, input.artboardId)
      if (updatedHtml) {
        database.updateArtboardHtml(input.projectId, input.artboardId, updatedHtml)
      }
    }
    return { ok: patched }
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, (_e, raw) => {
    const input = parseOrThrow(SelectAreaForAiInputSchema, raw)
    const runId = `run-${randomUUID().slice(0, 8)}`
    agentCtrl.scheduleMockAgentRun(
      runId,
      `局部 AI 指令 (${input.loc}): ${input.instruction}`,
      `Scoped AI instruction (${input.loc}): ${input.instruction}`,
    )
    return { runId }
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_UPDATE_POSITION, (_e, raw) => {
    const input = parseOrThrow(UpdateArtboardPositionInputSchema, raw)
    const ok = database.updateArtboardPosition(input.projectId, input.artboardId, input.x, input.y)
    return { ok }
  })
}
