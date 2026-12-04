import type { IpcMainInvokeEvent } from 'electron'
import { ERROR_CODES, type AppTheme } from '@shared/constants/workbench'
import type { PhasePlaceholderResult } from '@shared/ipc/api'
import type { AgentStreamEvent } from '@shared/types/domain'
import { createDemoArtboards } from '../demo/demoProject'
import type { StaticPreviewServer } from '../preview/staticPreviewServer'
import type { AppDatabase } from '../storage/database'
import type { SafeStorageSecretStore } from '../storage/secretStore'

export interface IpcRegistrar {
  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>,
  ): void
}

export interface AgentRunController {
  scheduleMockAgentRun(runId: string, labelZh: string, labelEn?: string): void
  cancelRun(runId: string): boolean
}

export interface MainIpcDependencies {
  ipcMain: IpcRegistrar
  database: AppDatabase
  secretStore: SafeStorageSecretStore
  previewServer: StaticPreviewServer
  platform: string
  userDataPath: string
  encryptionAvailable: boolean
  systemDefaultTheme?: AppTheme
  emitAgentEvent?: (event: AgentStreamEvent) => void
  onThemeUpdated?: (theme: AppTheme) => void
}

export function parseOrThrow<T>(
  schema: {
    safeParse: (d: unknown) => { success: true; data: T } | { success: false; error: { message: string } }
  },
  raw: unknown,
): T {
  const result = schema.safeParse(raw)
  if (!result.success) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: ${result.error.message}`)
  }
  return result.data
}

export function makePhaseStub(
  phaseTarget: number,
  message: string,
  messageEn: string,
): PhasePlaceholderResult {
  return {
    ok: true,
    phaseTarget,
    implemented: false,
    message,
    messageEn,
  }
}

export function seedProjectArtboards(
  database: AppDatabase,
  previewServer: StaticPreviewServer,
  projectId: string,
): void {
  const existing = database.listArtboards(projectId)
  if (existing.length > 0) {
    for (const item of existing) {
      previewServer.registerArtboard({
        projectId,
        artboardId: item.artboard.id,
        html: item.html,
      })
    }
    return
  }

  const bundles = createDemoArtboards(projectId)
  bundles.forEach((b, idx) => {
    database.saveArtboard(b.artboard, b.html, idx)
    previewServer.registerArtboard({
      projectId,
      artboardId: b.artboard.id,
      html: b.html,
    })
  })
}
