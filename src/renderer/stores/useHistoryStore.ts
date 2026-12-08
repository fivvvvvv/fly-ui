import { create } from 'zustand'
import type { ProjectTokens } from '@shared/types/domain'
import { type ElementPatchValues, useCanvasStore } from './useCanvasStore'
import { useProjectStore } from './useProjectStore'

export type { ElementPatchValues }

export type HistoryEntry =
  | {
      kind: 'element-patch'
      projectId: string
      artboardId: string
      loc: string
      before: ElementPatchValues
      after: ElementPatchValues
    }
  | {
      kind: 'tokens'
      projectId: string
      before: ProjectTokens
      after: ProjectTokens
    }
  | {
      kind: 'artboard-move'
      projectId: string
      artboardId: string
      before: { x: number; y: number }
      after: { x: number; y: number }
    }

interface HistoryState {
  past: HistoryEntry[]
  future: HistoryEntry[]
  push: (entry: HistoryEntry) => void
  undo: () => Promise<boolean>
  redo: () => Promise<boolean>
  clear: () => void
}

const MAX_HISTORY = 50
const TOKEN_COALESCE_WINDOW_MS = 500
let lastTokensPushAt = 0

async function applyEntry(entry: HistoryEntry, direction: 'undo' | 'redo'): Promise<void> {
  if (entry.kind === 'element-patch') {
    const patch = direction === 'undo' ? entry.before : entry.after
    await useCanvasStore.getState().applyElementPatch({
      projectId: entry.projectId,
      artboardId: entry.artboardId,
      loc: entry.loc,
      patch,
    })
  } else if (entry.kind === 'tokens') {
    const curProject = useProjectStore.getState().currentProject
    if (!curProject || curProject.id !== entry.projectId) return
    const tokens = direction === 'undo' ? entry.before : entry.after
    await useProjectStore.getState().applyTokensDirect(tokens)
  } else if (entry.kind === 'artboard-move') {
    const pos = direction === 'undo' ? entry.before : entry.after
    useProjectStore.getState().setArtboardLocalPosition(entry.artboardId, pos.x, pos.y)
    await useProjectStore.getState().commitArtboardPosition(entry.artboardId, pos.x, pos.y)
  }
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  past: [],
  future: [],

  push: (entry) =>
    set((s) => {
      const now = Date.now()
      if (entry.kind === 'tokens') {
        const prevTop = s.past[s.past.length - 1]
        if (
          prevTop?.kind === 'tokens' &&
          prevTop.projectId === entry.projectId &&
          now - lastTokensPushAt <= TOKEN_COALESCE_WINDOW_MS
        ) {
          lastTokensPushAt = now
          return {
            past: [
              ...s.past.slice(0, -1),
              {
                ...prevTop,
                after: entry.after,
              },
            ],
            future: [],
          }
        }
        lastTokensPushAt = now
      } else {
        lastTokensPushAt = 0
      }

      return {
        past: [...s.past.slice(-(MAX_HISTORY - 1)), entry],
        future: [],
      }
    }),

  undo: async () => {
    const { past, future } = get()
    if (past.length === 0) return false
    lastTokensPushAt = 0
    const entry = past[past.length - 1]
    set({ past: past.slice(0, -1), future: [entry, ...future] })
    await applyEntry(entry, 'undo')
    return true
  },

  redo: async () => {
    const { past, future } = get()
    if (future.length === 0) return false
    lastTokensPushAt = 0
    const entry = future[0]
    set({ past: [...past, entry], future: future.slice(1) })
    await applyEntry(entry, 'redo')
    return true
  },

  clear: () => {
    lastTokensPushAt = 0
    set({ past: [], future: [] })
  },
}))
