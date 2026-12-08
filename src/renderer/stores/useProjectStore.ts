import { create } from 'zustand'
import type {
  Artboard,
  ProjectAssetItem,
  ProjectMeta,
  ProjectTokens,
  ProjectTokensPatch,
  RepoDevServerStatus,
  Snapshot,
} from '@shared/types/domain'
import { mergeProjectTokens } from '@shared/utils/workbenchMath'
import { postToAllArtboardIframes } from '../features/canvas/iframeRegistry'
import { useAgentStore } from './useAgentStore'
import { useCanvasStore } from './useCanvasStore'
import { useHistoryStore } from './useHistoryStore'

interface ProjectState {
  currentProject: ProjectMeta | null
  recentProjects: ProjectMeta[]
  artboards: Artboard[]
  assets: ProjectAssetItem[]
  activeArtboardId: string | null
  artboardRevisions: Record<string, number>
  repoDevStatus: RepoDevServerStatus | null
  repoDevRevision: number
  loading: boolean

  loadInitialProject: () => Promise<void>
  createProject: (input: {
    name: string
    rootPath?: string
    activeSkillSlug?: string
  }) => Promise<ProjectMeta>
  mountRepo: (input: {
    repoPath: string
    name?: string
    activeSkillSlug?: string
    addToGitignore?: boolean
  }) => Promise<ProjectMeta>
  openProject: (projectId: string) => Promise<void>
  startRepoDev: (scriptName?: string) => Promise<RepoDevServerStatus | null>
  stopRepoDev: () => Promise<RepoDevServerStatus | null>
  refreshRepoDevStatus: (projectId?: string) => Promise<void>
  reloadRepoDevPreview: () => void
  setActiveArtboardId: (artboardId: string) => void
  updateProjectTokens: (patch: ProjectTokensPatch, recordHistory?: boolean) => Promise<void>
  applyTokensDirect: (tokens: ProjectTokens) => Promise<void>
  forkVariant: (sourceArtboardId: string, snapshotId?: string) => Promise<Artboard | null>
  createArtboardSnapshot: (
    artboardId: string,
    options?: { label?: string; labelEn?: string; reason?: string },
  ) => Promise<Snapshot | null>
  rollbackSnapshot: (artboardId: string, snapshotId: string) => Promise<void>
  switchActiveSkill: (skillSlug: string, inheritTokens: boolean) => Promise<void>
  syncFromAgentResult: (result: {
    artboards: Artboard[]
    activeArtboardId?: string
    iteratedArtboardId?: string
    tokens?: ProjectTokens
    pendingTokenReset?: boolean
  }) => void
  setArtboardLocalPosition: (artboardId: string, x: number, y: number) => void
  commitArtboardPosition: (artboardId: string, x: number, y: number) => Promise<void>
  reloadArtboardPreview: (artboardId: string) => void
  refreshProjectAssets: () => Promise<void>
  importProjectAsset: (sourcePath: string) => Promise<ProjectAssetItem | null>
}

function applyProjectTokensCss(tokens: ProjectTokens): void {
  const root = document.documentElement
  root.style.setProperty('--proj-accent', tokens.accent)
  root.style.setProperty('--proj-radius', `${tokens.radius}px`)
  root.style.setProperty('--proj-font', tokens.fontFamily)
  postToAllArtboardIframes({
    type: 'FLY_APPLY_TOKENS',
    tokens: {
      accent: tokens.accent,
      radius: tokens.radius,
      fontFamily: tokens.fontFamily,
    },
  })
}

export const useProjectStore = create<ProjectState>((set, get) => {
  const activateLoadedWorkspace = async (params: {
    project: ProjectMeta
    recentProjects: ProjectMeta[]
    artboards: Artboard[]
    assets: ProjectAssetItem[]
    repoDevStatus: RepoDevServerStatus | null
    resetCanvasAndHistory?: boolean
  }) => {
    if (params.resetCanvasAndHistory !== false) {
      const canvasState = useCanvasStore.getState()
      canvasState.exitInteractMode()
      canvasState.setSelectedElement(null)
      canvasState.toggleFilmstrip(null)
      useHistoryStore.getState().clear()
    }
    applyProjectTokensCss(params.project.tokens)
    set({
      currentProject: params.project,
      recentProjects: params.recentProjects,
      artboards: params.artboards,
      assets: params.assets,
      activeArtboardId: params.artboards[0]?.id ?? null,
      repoDevStatus: params.repoDevStatus,
      loading: false,
    })
    await useAgentStore.getState().loadSession(params.project.id)
  }

  return {
    currentProject: null,
    recentProjects: [],
    artboards: [],
    assets: [],
    activeArtboardId: null,
    artboardRevisions: {},
    repoDevStatus: null,
    repoDevRevision: 0,
    loading: false,

    loadInitialProject: async () => {
      set({ loading: true })
      const recent = await window.flyApi.project.listRecent()
      const first = recent[0]
      if (!first) {
        set({ recentProjects: [], assets: [], repoDevStatus: null, loading: false })
        return
      }
      const [artboards, assets, repoDevStatus] = await Promise.all([
        window.flyApi.canvas.listArtboards({ projectId: first.id }),
        window.flyApi.project.listAssets({ projectId: first.id }).catch(() => []),
        first.mode === 'repo'
          ? window.flyApi.project.getRepoDevStatus({ projectId: first.id }).catch(() => null)
          : Promise.resolve(null),
      ])
      await activateLoadedWorkspace({
        project: first,
        recentProjects: recent,
        artboards,
        assets,
        repoDevStatus,
        resetCanvasAndHistory: false,
      })
    },

    createProject: async (input) => {
      set({ loading: true })
      try {
        const created = await window.flyApi.project.create({
          name: input.name,
          mode: 'standalone',
          rootPath: input.rootPath,
          activeSkillSlug: input.activeSkillSlug ?? 'superdesign',
        })
        const [recent, artboards, assets] = await Promise.all([
          window.flyApi.project.listRecent(),
          window.flyApi.canvas.listArtboards({ projectId: created.id }),
          window.flyApi.project.listAssets({ projectId: created.id }).catch(() => []),
        ])
        await activateLoadedWorkspace({
          project: created,
          recentProjects: recent,
          artboards,
          assets,
          repoDevStatus: null,
        })
        return created
      } catch (err) {
        set({ loading: false })
        throw err
      }
    },

    mountRepo: async (input) => {
      set({ loading: true })
      try {
        const mounted = await window.flyApi.project.mountRepo({
          repoPath: input.repoPath,
          name: input.name,
          activeSkillSlug: input.activeSkillSlug ?? 'superdesign',
          addToGitignore: Boolean(input.addToGitignore),
        })
        const [recent, artboards, assets, repoDevStatus] = await Promise.all([
          window.flyApi.project.listRecent(),
          window.flyApi.canvas.listArtboards({ projectId: mounted.id }),
          window.flyApi.project.listAssets({ projectId: mounted.id }).catch(() => []),
          window.flyApi.project.getRepoDevStatus({ projectId: mounted.id }).catch(() => null),
        ])
        await activateLoadedWorkspace({
          project: mounted,
          recentProjects: recent,
          artboards,
          assets,
          repoDevStatus,
        })
        return mounted
      } catch (err) {
        set({ loading: false })
        throw err
      }
    },

    openProject: async (projectId) => {
      set({ loading: true })
      try {
        const [proj, artboards, recent, assets] = await Promise.all([
          window.flyApi.project.open({ projectId }),
          window.flyApi.canvas.listArtboards({ projectId }),
          window.flyApi.project.listRecent(),
          window.flyApi.project.listAssets({ projectId }).catch(() => []),
        ])
        const repoDevStatus =
          proj.mode === 'repo'
            ? await window.flyApi.project.getRepoDevStatus({ projectId }).catch(() => null)
            : null
        await activateLoadedWorkspace({
          project: proj,
          recentProjects: recent,
          artboards,
          assets,
          repoDevStatus,
        })
      } catch (err) {
        set({ loading: false })
        throw err
      }
    },

  startRepoDev: async (scriptName) => {
    const cur = get().currentProject
    if (!cur || cur.mode !== 'repo') return null
    set({
      repoDevStatus: {
        projectId: cur.id,
        status: 'awaiting-approval',
        scriptName,
      },
    })
    try {
      const status = await window.flyApi.project.startRepoDev({
        projectId: cur.id,
        ...(scriptName ? { scriptName } : {}),
      })
      if (get().currentProject?.id === cur.id) {
        set({ repoDevStatus: status })
      }
      return status
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const errStatus: RepoDevServerStatus = {
        projectId: cur.id,
        status: 'error',
        error: message,
      }
      if (get().currentProject?.id === cur.id) {
        set({ repoDevStatus: errStatus })
      }
      return errStatus
    }
  },

  stopRepoDev: async () => {
    const cur = get().currentProject
    if (!cur || cur.mode !== 'repo') return null
    const status = await window.flyApi.project.stopRepoDev({ projectId: cur.id })
    if (get().currentProject?.id === cur.id) {
      set({ repoDevStatus: status })
    }
    return status
  },

  refreshRepoDevStatus: async (projectId) => {
    const targetId = projectId ?? get().currentProject?.id
    if (!targetId) return
    const status = await window.flyApi.project.getRepoDevStatus({ projectId: targetId })
    if (get().currentProject?.id === targetId) {
      set({ repoDevStatus: status })
    }
  },

  reloadRepoDevPreview: () => {
    set((s) => ({ repoDevRevision: s.repoDevRevision + 1 }))
  },

  setActiveArtboardId: (artboardId) => set({ activeArtboardId: artboardId }),

  updateProjectTokens: async (patch, recordHistory = true) => {
    const cur = get().currentProject
    if (!cur) return
    const prevTokens: ProjectTokens = { ...cur.tokens }
    const optimisticTokens: ProjectTokens = mergeProjectTokens(
      cur.tokens,
      patch,
      cur.activeSkillSlug,
    )
    if (recordHistory) {
      useHistoryStore.getState().push({
        kind: 'tokens',
        projectId: cur.id,
        before: prevTokens,
        after: optimisticTokens,
      })
    }
    applyProjectTokensCss(optimisticTokens)
    set({ currentProject: { ...cur, tokens: optimisticTokens } })
    const updated = await window.flyApi.project.updateTokens({
      projectId: cur.id,
      tokens: patch,
    })
    set((s) => ({
      currentProject: updated,
      recentProjects: s.recentProjects.map((p) => (p.id === updated.id ? updated : p)),
    }))
  },

  applyTokensDirect: async (tokens) => {
    const cur = get().currentProject
    if (!cur) return
    applyProjectTokensCss(tokens)
    set({ currentProject: { ...cur, tokens } })
    const updated = await window.flyApi.project.updateTokens({
      projectId: cur.id,
      tokens,
    })
    set((s) => ({
      currentProject: updated,
      recentProjects: s.recentProjects.map((p) => (p.id === updated.id ? updated : p)),
    }))
  },

  forkVariant: async (sourceArtboardId, snapshotId) => {
    const cur = get().currentProject
    if (!cur) return null
    const forked = await window.flyApi.canvas.forkVariant({
      projectId: cur.id,
      sourceArtboardId,
      ...(snapshotId ? { snapshotId } : {}),
    })
    set((s) => ({
      artboards: [...s.artboards, forked],
      activeArtboardId: forked.id,
    }))
    return forked
  },

  createArtboardSnapshot: async (artboardId, options) => {
    const cur = get().currentProject
    if (!cur) return null
    const snap = await window.flyApi.canvas.createSnapshot({
      projectId: cur.id,
      artboardId,
      ...(options?.label ? { label: options.label } : {}),
      ...(options?.labelEn ? { labelEn: options.labelEn } : {}),
      ...(options?.reason ? { reason: options.reason } : {}),
    })
    set((s) => ({
      artboards: s.artboards.map((a) =>
        a.id === artboardId
          ? {
              ...a,
              snapshots: [...a.snapshots, snap],
              activeSnapshotId: snap.id,
            }
          : a,
      ),
    }))
    return snap
  },

  rollbackSnapshot: async (artboardId, snapshotId) => {
    const cur = get().currentProject
    if (!cur) return
    const updatedAb = await window.flyApi.canvas.rollbackSnapshot({
      projectId: cur.id,
      artboardId,
      snapshotId,
    })
    set((s) => ({
      artboards: s.artboards.map((a) => (a.id === artboardId ? updatedAb : a)),
      artboardRevisions: {
        ...s.artboardRevisions,
        [artboardId]: (s.artboardRevisions[artboardId] ?? 0) + 1,
      },
    }))
  },

  switchActiveSkill: async (skillSlug, inheritTokens) => {
    const cur = get().currentProject
    if (!cur) return
    const updated = await window.flyApi.skill.switchActive({
      projectId: cur.id,
      skillSlug,
      inheritTokens,
    })
    set((s) => ({
      currentProject: updated,
      recentProjects: s.recentProjects.map((p) => (p.id === updated.id ? updated : p)),
    }))
  },

  syncFromAgentResult: (result) => {
    set((s) => {
      const updatedProj = s.currentProject
        ? {
            ...s.currentProject,
            tokens: result.tokens ?? s.currentProject.tokens,
            pendingTokenReset:
              typeof result.pendingTokenReset === 'boolean'
                ? result.pendingTokenReset
                : s.currentProject.pendingTokenReset,
          }
        : null
      return {
        artboards: result.artboards,
        activeArtboardId: result.activeArtboardId ?? s.activeArtboardId,
        ...(result.iteratedArtboardId
          ? {
              artboardRevisions: {
                ...s.artboardRevisions,
                [result.iteratedArtboardId]:
                  (s.artboardRevisions[result.iteratedArtboardId] ?? 0) + 1,
              },
            }
          : {}),
        currentProject: updatedProj,
        recentProjects: updatedProj
          ? s.recentProjects.map((p) => (p.id === updatedProj.id ? updatedProj : p))
          : s.recentProjects,
      }
    })
    if (result.tokens) {
      applyProjectTokensCss(result.tokens)
    }
  },

  setArtboardLocalPosition: (artboardId, x, y) => {
    set((s) => ({
      artboards: s.artboards.map((a) => (a.id === artboardId ? { ...a, x, y } : a)),
    }))
  },

  commitArtboardPosition: async (artboardId, x, y) => {
    const cur = get().currentProject
    if (!cur) return
    await window.flyApi.canvas.updatePosition({ projectId: cur.id, artboardId, x, y })
  },

  reloadArtboardPreview: (artboardId) => {
    set((s) => ({
      artboardRevisions: {
        ...s.artboardRevisions,
        [artboardId]: (s.artboardRevisions[artboardId] ?? 0) + 1,
      },
    }))
  },

  refreshProjectAssets: async () => {
    const cur = get().currentProject
    if (!cur) return
    const assets = await window.flyApi.project.listAssets({ projectId: cur.id })
    set({ assets })
  },

  importProjectAsset: async (sourcePath) => {
    const cur = get().currentProject
    if (!cur) return null
    const imported = await window.flyApi.project.importAsset({
      projectId: cur.id,
      sourcePath,
    })
    const assets = await window.flyApi.project.listAssets({ projectId: cur.id })
    set({ assets })
    return imported
  },
  }
})
