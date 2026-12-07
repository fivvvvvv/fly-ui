import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  CreateProjectInputSchema,
  ImportProjectAssetInputSchema,
  ListProjectAssetsInputSchema,
  MountRepoInputSchema,
  OpenProjectInputSchema,
  PickDirectoryInputSchema,
  PickImageInputSchema,
  UpdateTokensInputSchema,
} from '@shared/ipc/schemas'
import {
  type ResolvedIpcDependencies,
  parseOrThrow,
  syncPreviewForProject,
} from './shared'

export function registerProjectHandlers(deps: ResolvedIpcDependencies): void {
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
    syncPreviewForProject(workspaceStore, previewServer, proj.id)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_MOUNT_REPO, (_e, raw) => {
    const input = parseOrThrow(MountRepoInputSchema, raw)
    const folderName =
      input.name ?? (input.repoPath.split(/[\\/]/).filter(Boolean).pop() || 'Mounted Repo')
    const proj = workspaceStore.createProject({
      name: folderName,
      mode: 'repo',
      rootPath: input.repoPath,
      activeSkillSlug: 'superdesign',
    })
    syncPreviewForProject(workspaceStore, previewServer, proj.id)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, (_e, raw) => {
    const input = parseOrThrow(UpdateTokensInputSchema, raw)
    return workspaceStore.updateTokens(input.projectId, input.tokens)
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
