import { randomUUID } from 'node:crypto'
import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  CreateProjectInputSchema,
  MountRepoInputSchema,
  OpenProjectInputSchema,
  UpdateTokensInputSchema,
} from '@shared/ipc/schemas'
import { type MainIpcDependencies, parseOrThrow, seedProjectArtboards } from './shared'

export function registerProjectHandlers(deps: MainIpcDependencies): void {
  const { ipcMain, database, previewServer } = deps

  ipcMain.handle(IPC_CHANNELS.PROJECT_LIST_RECENT, () => {
    return database.listProjects()
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_GET_META, (_e, raw) => {
    const input = parseOrThrow(OpenProjectInputSchema, raw)
    const proj = database.getProject(input.projectId)
    if (!proj) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_OPEN, (_e, raw) => {
    const input = parseOrThrow(OpenProjectInputSchema, raw)
    const proj = database.getProject(input.projectId)
    if (!proj) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    for (const item of database.listArtboards(proj.id)) {
      previewServer.registerArtboard({
        projectId: proj.id,
        artboardId: item.artboard.id,
        html: item.html,
      })
    }
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_CREATE, (_e, raw) => {
    const input = parseOrThrow(CreateProjectInputSchema, raw)
    const id = `proj-${randomUUID().slice(0, 8)}`
    const proj = database.createProject({
      id,
      name: input.name,
      mode: input.mode,
      rootPath: input.rootPath ?? `fly-ui://projects/${id}`,
      activeSkillSlug: input.activeSkillSlug,
    })
    seedProjectArtboards(database, previewServer, id)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_MOUNT_REPO, (_e, raw) => {
    const input = parseOrThrow(MountRepoInputSchema, raw)
    const id = `repo-${randomUUID().slice(0, 8)}`
    const folderName =
      input.name ?? (input.repoPath.split('/').filter(Boolean).pop() || 'Mounted Repo')
    const proj = database.createProject({
      id,
      name: folderName,
      mode: 'repo',
      rootPath: input.repoPath,
      activeSkillSlug: 'superdesign',
    })
    seedProjectArtboards(database, previewServer, id)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, (_e, raw) => {
    const input = parseOrThrow(UpdateTokensInputSchema, raw)
    const updated = database.updateProjectTokens(input.projectId, input.tokens)
    if (!updated) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    return updated
  })
}
