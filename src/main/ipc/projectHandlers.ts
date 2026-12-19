import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  CreateProjectInputSchema,
  EnsureGitignoreInputSchema,
  GetRepoDevStatusInputSchema,
  ImportProjectAssetInputSchema,
  InspectRepoInputSchema,
  ListProjectAssetsInputSchema,
  MountRepoInputSchema,
  OpenProjectInputSchema,
  PickDirectoryInputSchema,
  PickImageInputSchema,
  StartRepoDevInputSchema,
  StopRepoDevInputSchema,
  UpdateTokensInputSchema,
} from '@shared/ipc/schemas'
import { ensureGitignoreHasFlyUi, inspectLocalRepo } from '../project/repoInspector'
import type { RepoDevServerManager } from '../sandbox/repoDevServerManager'
import {
  type ResolvedIpcDependencies,
  parseOrThrow,
  syncPreviewForProject,
} from './shared'

export function registerProjectHandlers(
  deps: ResolvedIpcDependencies,
  repoDevManager?: RepoDevServerManager,
): void {
  const { ipcMain, workspaceStore, previewServer } = deps

  ipcMain.handle(IPC_CHANNELS.PROJECT_LIST_RECENT, () => {
    return workspaceStore.listRecentProjects()
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_GET_META, (_e, raw) => {
    const input = parseOrThrow(OpenProjectInputSchema, raw)
    const proj = workspaceStore.getProjectMeta(input.projectId)
    if (!proj) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_OPEN, (_e, raw) => {
    const input = parseOrThrow(OpenProjectInputSchema, raw)
    const proj = workspaceStore.openProject(input.projectId)
    repoDevManager?.stopAllExcept(proj.id)
    syncPreviewForProject(workspaceStore, previewServer, proj.id)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_CREATE, (_e, raw) => {
    const input = parseOrThrow(CreateProjectInputSchema, raw)
    const proj = workspaceStore.createProject({
      name: input.name,
      mode: input.mode,
      rootPath: input.rootPath,
      activeSkillSlug: input.activeSkillSlug,
    })
    repoDevManager?.stopAllExcept(proj.id)
    syncPreviewForProject(workspaceStore, previewServer, proj.id)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_MOUNT_REPO, (_e, raw) => {
    const input = parseOrThrow(MountRepoInputSchema, raw)
    const inspection = inspectLocalRepo(input.repoPath)
    if (input.addToGitignore) {
      ensureGitignoreHasFlyUi(inspection.repoPath)
    }
    const folderName = input.name ?? (inspection.repoName || 'Mounted Repo')
    const proj = workspaceStore.createProject({
      name: folderName,
      mode: 'repo',
      rootPath: inspection.repoPath,
      activeSkillSlug: input.activeSkillSlug,
      tokens: inspection.extractedTokens,
    })
    repoDevManager?.stopAllExcept(proj.id)
    syncPreviewForProject(workspaceStore, previewServer, proj.id)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_INSPECT_REPO, (_e, raw) => {
    const input = parseOrThrow(InspectRepoInputSchema, raw)
    return inspectLocalRepo(input.repoPath)
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_ENSURE_GITIGNORE, (_e, raw) => {
    const input = parseOrThrow(EnsureGitignoreInputSchema, raw)
    return ensureGitignoreHasFlyUi(input.repoPath)
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_START_REPO_DEV, async (_e, raw) => {
    const input = parseOrThrow(StartRepoDevInputSchema, raw)
    if (!repoDevManager) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: RepoDevServerManager unavailable`)
    }
    return repoDevManager.startDevServer(input)
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_STOP_REPO_DEV, async (_e, raw) => {
    const input = parseOrThrow(StopRepoDevInputSchema, raw)
    if (!repoDevManager) {
      return { projectId: input.projectId, status: 'stopped' }
    }
    return repoDevManager.stopDevServer(input.projectId)
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_GET_REPO_DEV_STATUS, (_e, raw) => {
    const input = parseOrThrow(GetRepoDevStatusInputSchema, raw)
    if (!repoDevManager) {
      return { projectId: input.projectId, status: 'idle' }
    }
    return repoDevManager.getStatus(input.projectId)
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, (_e, raw) => {
    const input = parseOrThrow(UpdateTokensInputSchema, raw)
    const updated = workspaceStore.updateTokens(input.projectId, input.tokens)
    previewServer.updateProjectTokens(input.projectId, updated.tokens)
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_PICK_DIRECTORY, async (_e, raw) => {
    const input = parseOrThrow(PickDirectoryInputSchema, raw)
    if (!deps.pickDirectory) {
      return { canceled: true, path: null }
    }
    return deps.pickDirectory(input ?? undefined)
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_PICK_IMAGE, async (_e, raw) => {
    const input = parseOrThrow(PickImageInputSchema, raw)
    if (!deps.pickImage) {
      return { canceled: true, path: null }
    }
    return deps.pickImage(input ?? undefined)
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_IMPORT_ASSET, (_e, raw) => {
    const input = parseOrThrow(ImportProjectAssetInputSchema, raw)
    const imported = workspaceStore.importProjectAsset(input)
    previewServer.setProjectAssetsDir(
      input.projectId,
      workspaceStore.getProjectAssetsDir(input.projectId),
    )
    return imported
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_LIST_ASSETS, (_e, raw) => {
    const input = parseOrThrow(ListProjectAssetsInputSchema, raw)
    return workspaceStore.listProjectAssets(input.projectId)
  })
}
