import { create } from 'zustand'
import type {
  Artboard,
  ProjectAssetItem,
  ProjectMeta,
  ProjectTokens,
  ProjectTokensPatch,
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
  loading: boolean

  loadInitialProject: () => Promise<void>
  createProject: (input: {
    name: string
    rootPath?: string
    activeSkillSlug?: string
  }) => Promise<ProjectMeta>
  openProject: (projectId: string) => Promise<void>
  setActiveArtboardId: (artboardId: string) => void
  updateProjectTokens: (patch: ProjectTokensPatch, recordHistory?: boolean) => Promise<void>
  applyTokensDirect: (tokens: ProjectTokens) => Promise<void>
  forkVariant: (sourceArtboardId: string, snapshotId?: string) => Promise<Artboard | null>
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

export const useProjectStore = create<ProjectState>((set, get) => ({
  currentProject: null,
  recentProjects: [],
  artboards: [],
  assets: [],
  activeArtboardId: null,
  artboardRevisions: {},
  loading: false,

  loadInitialProject: async () => {
    set({ loading: true })
    const recent = await window.flyApi.project.listRecent()
    const first = recent[0]
    if (!first) {
      set({ recentProjects: [], assets: [], loading: false })
      return
    }
    const [artboards, assets] = await Promise.all([
      window.flyApi.canvas.listArtboards({ projectId: first.id }),
      window.flyApi.project.listAssets({ projectId: first.id }).catch(() => []),
    ])
    applyProjectTokensCss(first.tokens)
    set({
      currentProject: first,
      recentProjects: recent,
      artboards,
      assets,
      activeArtboardId: artboards[0]?.id ?? null,
      loading: false,
    })
    await useAgentStore.getState().loadSession(first.id)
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
      const canvasState = useCanvasStore.getState()
      canvasState.exitInteractMode()
      canvasState.setSelectedElement(null)
      canvasState.toggleFilmstrip(null)
      applyProjectTokensCss(created.tokens)
      useHistoryStore.getState().clear()
      set({
        currentProject: created,
        recentProjects: recent,
        artboards,
        assets,
        activeArtboardId: artboards[0]?.id ?? null,
        loading: false,
      })
      await useAgentStore.getState().loadSession(created.id)
      return created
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
      const canvasState = useCanvasStore.getState()
      canvasState.exitInteractMode()
      canvasState.setSelectedElement(null)
      canvasState.toggleFilmstrip(null)
      applyProjectTokensCss(proj.tokens)
      useHistoryStore.getState().clear()
      set({
        currentProject: proj,
        recentProjects: recent,
        artboards,
        assets,
        activeArtboardId: artboards[0]?.id ?? null,
        loading: false,
      })
      await useAgentStore.getState().loadSession(proj.id)
    } catch (err) {
      set({ loading: false })
      throw err
    }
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

  rollbackSnapshot: async (artboardId, snapshotId) => {
    const cur = get().currentProject
    if (!cur) return
    const updatedAb = await window.flyApi.canvas.rollbackSnapshot({
      projectId: cur.id,
      artboardId,
      snapshotId,
    })
    const snap = updatedAb.snapshots.find((s) => s.id === snapshotId)
    set((s) => ({
      artboards: s.artboards.map((a) => (a.id === artboardId ? updatedAb : a)),
      artboardRevisions: {
        ...s.artboardRevisions,
        [artboardId]: (s.artboardRevisions[artboardId] ?? 0) + 1,
      },
    }))
    if (snap) {
      await get().updateProjectTokens({
        accent: snap.accentHex,
        radius: snap.radiusPx,
      })
    }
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
}))
