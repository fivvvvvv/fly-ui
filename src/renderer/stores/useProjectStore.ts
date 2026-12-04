import { create } from 'zustand'
import type { Artboard, ProjectMeta, ProjectTokens, ProjectTokensPatch } from '@shared/types/domain'
import { mergeProjectTokens } from '@shared/utils/workbenchMath'
import { postToAllArtboardIframes } from '../features/canvas/iframeRegistry'
import { useCanvasStore } from './useCanvasStore'
import { useHistoryStore } from './useHistoryStore'

interface ProjectState {
  currentProject: ProjectMeta | null
  recentProjects: ProjectMeta[]
  artboards: Artboard[]
  activeArtboardId: string | null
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
  forkVariant: (sourceArtboardId: string) => Promise<Artboard | null>
  rollbackSnapshot: (artboardId: string, snapshotId: string) => Promise<void>
  switchActiveSkill: (skillSlug: string, inheritTokens: boolean) => Promise<void>
  setArtboardLocalPosition: (artboardId: string, x: number, y: number) => void
  commitArtboardPosition: (artboardId: string, x: number, y: number) => Promise<void>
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
  activeArtboardId: null,
  loading: false,

  loadInitialProject: async () => {
    set({ loading: true })
    const recent = await window.flyApi.project.listRecent()
    const first = recent[0]
    if (!first) {
      set({ recentProjects: [], loading: false })
      return
    }
    const artboards = await window.flyApi.canvas.listArtboards({ projectId: first.id })
    applyProjectTokensCss(first.tokens)
    set({
      currentProject: first,
      recentProjects: recent,
      artboards,
      activeArtboardId: artboards[0]?.id ?? null,
      loading: false,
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
      const [recent, artboards] = await Promise.all([
        window.flyApi.project.listRecent(),
        window.flyApi.canvas.listArtboards({ projectId: created.id }),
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
        activeArtboardId: artboards[0]?.id ?? null,
        loading: false,
      })
      return created
    } catch (err) {
      set({ loading: false })
      throw err
    }
  },

  openProject: async (projectId) => {
    set({ loading: true })
    try {
      const [proj, artboards, recent] = await Promise.all([
        window.flyApi.project.open({ projectId }),
        window.flyApi.canvas.listArtboards({ projectId }),
        window.flyApi.project.listRecent(),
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
        activeArtboardId: artboards[0]?.id ?? null,
        loading: false,
      })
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

  forkVariant: async (sourceArtboardId) => {
    const cur = get().currentProject
    if (!cur) return null
    const forked = await window.flyApi.canvas.forkVariant({
      projectId: cur.id,
      sourceArtboardId,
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
}))
