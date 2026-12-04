import type { IpcMainInvokeEvent } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { ExportTargetInputSchema } from '@shared/ipc/schemas'
import { type MainIpcDependencies, makePhaseStub, parseOrThrow } from './shared'

export function registerExportHandlers(deps: MainIpcDependencies): void {
  const { ipcMain } = deps

  const makeExportStub =
    (labelZh: string, labelEn: string) => (_e: IpcMainInvokeEvent, raw: unknown) => {
      const input = parseOrThrow(ExportTargetInputSchema, raw)
      const scaleTag = input.scale ? ` (${input.scale}x)` : ''
      return makePhaseStub(
        5,
        `Phase 1 占位：Artboard ${input.artboardId} 的 ${labelZh}${scaleTag} 导出将在 Phase 5 交付。`,
        `Phase 1 stub: ${labelEn}${scaleTag} export for ${input.artboardId} arrives in Phase 5.`,
      )
    }

  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_PNG, makeExportStub('PNG 高清图', 'PNG'))
  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_SVG, makeExportStub('离线 SVG', 'SVG'))
  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_FIGMA_MCP, makeExportStub('Figma MCP 图层', 'Figma MCP'))
  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_PROJECT_ZIP, makeExportStub('独立源码工程', 'Project ZIP'))
  ipcMain.handle(
    IPC_CHANNELS.EXPORT_WRITE_BACK_TO_REPO,
    makeExportStub('挂载仓 Diff 回写', 'Repo Diff Writeback'),
  )
}
