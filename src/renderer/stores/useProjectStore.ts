import { create } from 'zustand'
import type { Artboard, ProjectMeta, ProjectTokens } from '@shared/types/domain'
import { postToAllArtboardIframes } from '../features/canvas/iframeRegistry'

interface ProjectState {
  currentProject: ProjectMeta | null
  recentProjects: ProjectMeta[]
  artboards: Artboard[]
  activeArtboardId: string | null
  loading: boolean

  loadInitialProject: () => Promise<void>
  openProject: (projectId: string) => Promise<void>
  setActiveArtboardId: (artboardId: string) => void
  updateProjectTokens: (patch: Partial<ProjectTokens>) => Promise<void>
  forkVariant: (sourceArtboardId: string) => Promise<Artboard | null>
  rollbackSnapshot: (artboardId: string, snapshotId: string) => Promise<void>
  switchActiveSkill: (skillSlug: string, inheritTokens: boolean) => Promise<void>
  updateArtboardPosition: (artboardId: string, x: number, y: number) => void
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

  openProject: async (projectId) => {
    set({ loading: true })
    const [proj, artboards] = await Promise.all([
      window.flyApi.project.open({ projectId }),
      window.flyApi.canvas.listArtboards({ projectId }),
    ])
    applyProjectTokensCss(proj.tokens)
    set({
      currentProject: proj,
      artboards,
      activeArtboardId: artboards[0]?.id ?? null,
      loading: false,
    })
  },

  setActiveArtboardId: (artboardId) => set({ activeArtboardId: artboardId }),

  updateProjectTokens: async (patch) => {
    const cur = get().currentProject
    if (!cur) return
    const optimisticTokens: ProjectTokens = { ...cur.tokens, ...patch }
    applyProjectTokensCss(optimisticTokens)
    set({ currentProject: { ...cur, tokens: optimisticTokens } })
    const updated = await window.flyApi.project.updateTokens({
      projectId: cur.id,
      tokens: patch,
    })
    set({ currentProject: updated })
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
    set({ currentProject: updated })
  },

  updateArtboardPosition: (artboardId, x, y) => {
    const cur = get().currentProject
    set((s) => ({
      artboards: s.artboards.map((a) => (a.id === artboardId ? { ...a, x, y } : a)),
    }))
    if (cur) {
      window.flyApi.canvas.updatePosition({ projectId: cur.id, artboardId, x, y }).catch(() => {})
    }
  },
}))
