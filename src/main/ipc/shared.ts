import type { IpcMainInvokeEvent } from 'electron'
import { ERROR_CODES, type AppTheme } from '@shared/constants/workbench'
import type { PhasePlaceholderResult } from '@shared/ipc/api'
import type { AgentStreamEvent } from '@shared/types/domain'
import type { IAgentExecutionProvider } from '../agent/types'
import type { StaticPreviewServer } from '../preview/staticPreviewServer'
import type { SandboxApprovalManager } from '../sandbox/sandboxApprovalManager'
import type { AppDatabase } from '../storage/database'
import type { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import type { SafeStorageSecretStore } from '../storage/secretStore'

export interface IpcRegistrar {
  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>,
  ): void
}

export interface AgentRunController {
  provider: IAgentExecutionProvider
  cancelRun(runId: string): boolean
  approvalManager: SandboxApprovalManager
}

export interface DirectoryPickerResult {
  canceled: boolean
  path: string | null
}

export interface MainIpcDependencies {
  ipcMain: IpcRegistrar
  database: AppDatabase
  secretStore: SafeStorageSecretStore
  previewServer: StaticPreviewServer
  workspaceStore?: ProjectWorkspaceStore
  platform: string
  userDataPath: string
  documentsPath?: string
  bundledSkillsDir?: string
  env?: NodeJS.ProcessEnv
  pickDirectory?: (opts?: { defaultPath?: string; title?: string }) => Promise<DirectoryPickerResult>
  pickImage?: (opts?: { defaultPath?: string; title?: string }) => Promise<DirectoryPickerResult>
  pickSkillImportSource?: (opts?: {
    mode?: 'auto' | 'file' | 'directory'
    title?: string
  }) => Promise<DirectoryPickerResult>
  encryptionAvailable: boolean
  systemDefaultTheme?: AppTheme
  approvalManager?: SandboxApprovalManager
  emitAgentEvent?: (event: AgentStreamEvent) => void
  onThemeUpdated?: (theme: AppTheme) => void
}

export interface ResolvedIpcDependencies extends MainIpcDependencies {
  workspaceStore: ProjectWorkspaceStore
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

export function syncPreviewForProject(
  workspaceStore: ProjectWorkspaceStore,
  previewServer: StaticPreviewServer,
  projectId: string,
): void {
  const meta = workspaceStore.getProjectMeta(projectId)
  const items = workspaceStore.listArtboards(projectId)
  previewServer.activateProject(
    projectId,
    items.map((item) => ({
      artboardId: item.artboard.id,
      html: item.html,
      artifactTier: item.artboard.artifactTier,
      artboardDir: item.artboardDir ?? workspaceStore.getArtboardDir(projectId, item.artboard.id),
      tokens: meta?.tokens,
    })),
    { assetsDir: workspaceStore.getProjectAssetsDir(projectId) },
  )
}
