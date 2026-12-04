import { join } from 'node:path'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  ImportLocalSkillInputSchema,
  InstallSkillInputSchema,
  PickSkillImportSourceInputSchema,
  SearchSkillHubInputSchema,
  SkillSlugInputSchema,
  SwitchSkillInputSchema,
} from '@shared/ipc/schemas'
import { importLocalSkill, uninstallSkill } from '../skill/skillArchive'
import { loadInstalledSkills, resolveBundledSkillsDir } from '../skill/skillLoader'
import { SkillRegistryClient } from '../skill/skillRegistry'
import { parseOrThrow, type ResolvedIpcDependencies } from './shared'

export function registerSkillHandlers(deps: ResolvedIpcDependencies): void {
  const { ipcMain, workspaceStore } = deps
  const userSkillsDir = join(deps.userDataPath, 'skills')
  const bundledSkillsDir = resolveBundledSkillsDir({
    bundledSkillsDir: deps.bundledSkillsDir,
    env: deps.env,
  })
  const registryClient = new SkillRegistryClient({
    userSkillsDir,
    bundledSkillsDir,
    env: deps.env,
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_LIST_INSTALLED, () => {
    return loadInstalledSkills({ bundledSkillsDir, userSkillsDir })
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, (_e, raw) => {
    const input = parseOrThrow(SwitchSkillInputSchema, raw)
    return workspaceStore.updateActiveSkill(input.projectId, input.skillSlug, input.inheritTokens)
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_SEARCH_HUB, async (_e, raw) => {
    const input = parseOrThrow(SearchSkillHubInputSchema, raw)
    return registryClient.searchHub(input)
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_INSTALL, async (_e, raw) => {
    const input = parseOrThrow(InstallSkillInputSchema, raw)
    return registryClient.installSkill(input)
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_IMPORT_LOCAL, (_e, raw) => {
    const input = parseOrThrow(ImportLocalSkillInputSchema, raw)
    return importLocalSkill({
      sourcePath: input.sourcePath,
      userSkillsDir,
      bundledSkillsDir,
    })
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_UPDATE, async (_e, raw) => {
    const input = parseOrThrow(SkillSlugInputSchema, raw)
    return registryClient.updateSkill(input)
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_UNINSTALL, (_e, raw) => {
    const input = parseOrThrow(SkillSlugInputSchema, raw)
    return uninstallSkill({
      slug: input.slug,
      userSkillsDir,
      bundledSkillsDir,
    })
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_PICK_IMPORT_SOURCE, async (_e, raw) => {
    const input = parseOrThrow(PickSkillImportSourceInputSchema, raw)
    if (!deps.pickSkillImportSource) {
      return { canceled: true, path: null }
    }
    return deps.pickSkillImportSource(input ?? undefined)
  })
}
