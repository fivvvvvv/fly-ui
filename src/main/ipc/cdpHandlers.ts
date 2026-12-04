import { IPC_CHANNELS } from '@shared/ipc/channels'
import { CdpArtboardInputSchema } from '@shared/ipc/schemas'
import { type MainIpcDependencies, makePhaseStub, parseOrThrow } from './shared'

export function registerCdpHandlers(deps: MainIpcDependencies): void {
  const { ipcMain } = deps

  ipcMain.handle(IPC_CHANNELS.CDP_CAPTURE_PNG, (_e, raw) => {
    const input = parseOrThrow(CdpArtboardInputSchema, raw)
    return makePhaseStub(
      5,
      `Phase 1 占位：Artboard ${input.artboardId} 离屏 CDP PNG 导出将在 Phase 5 启用。`,
      `Phase 1 stub: Offscreen CDP PNG capture for ${input.artboardId} arrives in Phase 5.`,
    )
  })

  ipcMain.handle(IPC_CHANNELS.CDP_RUN_VISUAL_AUDIT, (_e, raw) => {
    const input = parseOrThrow(CdpArtboardInputSchema, raw)
    return {
      artboardId: input.artboardId,
      passed: true,
      consoleErrors: 0,
      overflowIssues: 0,
      brokenImages: 0,
      summary: 'Phase 1 mock CDP visual audit passed (offscreen WebContentsView CDP arrives in Phase 5).',
    }
  })

  ipcMain.handle(IPC_CHANNELS.CDP_INSPECT_COMPUTED_STYLES, (_e, raw) => {
    parseOrThrow(CdpArtboardInputSchema, raw)
    return makePhaseStub(
      5,
      'Phase 1 占位：CDP 计算样式采集将在 Phase 5 启用。',
      'Phase 1 stub: CDP computed styles inspection arrives in Phase 5.',
    )
  })
}
