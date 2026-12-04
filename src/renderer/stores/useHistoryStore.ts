import { create } from 'zustand'
import type { ProjectTokens } from '@shared/types/domain'
import { postToArtboardIframe } from '../features/canvas/iframeRegistry'
import { useCanvasStore } from './useCanvasStore'
import { useProjectStore } from './useProjectStore'

export interface ElementPatchValues {
  text?: string
  color?: string
  backgroundColor?: string
  fontSize?: number
  borderRadius?: number
  padding?: number
}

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

async function applyEntry(entry: HistoryEntry, direction: 'undo' | 'redo'): Promise<void> {
  if (entry.kind === 'element-patch') {
    const patch = direction === 'undo' ? entry.before : entry.after
    postToArtboardIframe(entry.artboardId, {
      type: 'FLY_PATCH_ELEMENT',
      loc: entry.loc,
      patch,
    })

    const canvas = useCanvasStore.getState()
    if (
      canvas.selectedElement &&
      canvas.selectedElement.artboardId === entry.artboardId &&
      canvas.selectedElement.loc === entry.loc
    ) {
      canvas.updateSelectedElementComputed({
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.backgroundColor !== undefined ? { backgroundColor: patch.backgroundColor } : {}),
        ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
        ...(patch.borderRadius !== undefined ? { borderRadius: patch.borderRadius } : {}),
        ...(patch.padding !== undefined ? { paddingTop: patch.padding } : {}),
      })
    }

    await window.flyApi.canvas.patchElement({
      projectId: entry.projectId,
      artboardId: entry.artboardId,
      loc: entry.loc,
      patch,
    })
  } else if (entry.kind === 'tokens') {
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
    set((s) => ({
      past: [...s.past.slice(-(MAX_HISTORY - 1)), entry],
      future: [],
    })),

  undo: async () => {
    const { past, future } = get()
    if (past.length === 0) return false
    const entry = past[past.length - 1]
    set({ past: past.slice(0, -1), future: [entry, ...future] })
    await applyEntry(entry, 'undo')
    return true
  },

  redo: async () => {
    const { past, future } = get()
    if (future.length === 0) return false
    const entry = future[0]
    set({ past: [...past, entry], future: future.slice(1) })
    await applyEntry(entry, 'redo')
    return true
  },

  clear: () => set({ past: [], future: [] }),
}))
