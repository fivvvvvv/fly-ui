import { create } from 'zustand'
import type { ElementPatchValues, ProjectTokens } from '@shared/types/domain'
import { postToArtboardIframe } from '../features/canvas/iframeRegistry'
import { useCanvasStore } from './useCanvasStore'
import { useProjectStore } from './useProjectStore'

export type { ElementPatchValues }

export interface ElementPatchHistoryEntry {
  kind: 'element-patch'
  projectId: string
  artboardId: string
  relPath: string
  beforeContent: string
  afterContent: string
  beforeLoc: string
  afterLoc: string
}

export type HistoryEntry =
  | ElementPatchHistoryEntry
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
const ELEMENT_PATCH_COALESCE_MS = 500
let lastTokensPushAt = 0
let lastElementPatchPushAt = 0

function canCoalesceElementPatch(
  prev: HistoryEntry | undefined,
  next: ElementPatchHistoryEntry,
  futureLen: number,
  now: number,
): prev is ElementPatchHistoryEntry {
  if (futureLen > 0 || !prev || prev.kind !== 'element-patch') return false
  if (lastElementPatchPushAt <= 0 || now - lastElementPatchPushAt > ELEMENT_PATCH_COALESCE_MS) {
    return false
  }
  return (
    prev.projectId === next.projectId &&
    prev.artboardId === next.artboardId &&
    prev.relPath === next.relPath &&
    (prev.afterLoc === next.beforeLoc || prev.beforeLoc === next.beforeLoc)
  )
}

async function applyEntry(entry: HistoryEntry, direction: 'undo' | 'redo'): Promise<void> {
  if (entry.kind === 'element-patch') {
    const content = direction === 'undo' ? entry.beforeContent : entry.afterContent
    const focusLoc = direction === 'undo' ? entry.beforeLoc : entry.afterLoc
    await window.flyApi.canvas.restoreSource({
      projectId: entry.projectId,
      artboardId: entry.artboardId,
      relPath: entry.relPath,
      content,
      focusLoc,
    })

    const canvasState = useCanvasStore.getState()
    canvasState.clearArtboardLocCache(entry.artboardId)
    canvasState.bumpSourceRevision(entry.artboardId)

    const currentSelected = canvasState.selectedElement
    const hasSelectedOnTarget = Boolean(
      currentSelected && currentSelected.artboardId === entry.artboardId,
    )
    const prevLoc = hasSelectedOnTarget ? currentSelected!.loc : focusLoc
    if (hasSelectedOnTarget && currentSelected) {
      useCanvasStore.setState({
        selectedElement: {
          ...currentSelected,
          loc: focusLoc,
        },
      })
    }

    const artboard = useProjectStore
      .getState()
      .artboards.find((a) => a.id === entry.artboardId)
    const artifactTier = artboard?.artifactTier ?? 'static'
    if (artifactTier === 'app-runtime') {
      if (hasSelectedOnTarget) {
        postToArtboardIframe(entry.artboardId, {
          type: 'FLY_PATCH_COMMITTED',
          prevLoc,
          nextLoc: focusLoc,
          artifactTier,
          hmrExpected: true,
        })
      }
    } else {
      if (hasSelectedOnTarget) {
        canvasState.setPendingSelectLoc(entry.artboardId, focusLoc)
      }
      useProjectStore.getState().reloadArtboardPreview(entry.artboardId)
    }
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

  push: (entry) => {
    const now = Date.now()
    set((s) => {
      const prev = s.past[s.past.length - 1]
      if (entry.kind === 'tokens') {
        lastElementPatchPushAt = 0
        if (
          s.future.length === 0 &&
          prev?.kind === 'tokens' &&
          prev.projectId === entry.projectId &&
          now - lastTokensPushAt <= TOKEN_COALESCE_WINDOW_MS
        ) {
          lastTokensPushAt = now
          return {
            past: [
              ...s.past.slice(0, -1),
              {
                ...prev,
                after: entry.after,
              },
            ],
            future: [],
          }
        }
        lastTokensPushAt = now
      } else if (entry.kind === 'element-patch') {
        lastTokensPushAt = 0
        if (canCoalesceElementPatch(prev, entry, s.future.length, now)) {
          lastElementPatchPushAt = now
          const coalesced: ElementPatchHistoryEntry = {
            ...prev,
            afterContent: entry.afterContent,
            afterLoc: entry.afterLoc,
          }
          return {
            past: [...s.past.slice(0, -1), coalesced],
            future: [],
          }
        }
        lastElementPatchPushAt = now
      } else {
        lastTokensPushAt = 0
        lastElementPatchPushAt = 0
      }

      return {
        past: [...s.past.slice(-(MAX_HISTORY - 1)), entry],
        future: [],
      }
    })
  },

  undo: async () => {
    const { past, future } = get()
    if (past.length === 0) return false
    lastTokensPushAt = 0
    lastElementPatchPushAt = 0
    const entry = past[past.length - 1]
    set({ past: past.slice(0, -1), future: [entry, ...future] })
    await applyEntry(entry, 'undo')
    return true
  },

  redo: async () => {
    const { past, future } = get()
    if (future.length === 0) return false
    lastTokensPushAt = 0
    lastElementPatchPushAt = 0
    const entry = future[0]
    set({ past: [...past, entry], future: future.slice(1) })
    await applyEntry(entry, 'redo')
    return true
  },

  clear: () => {
    lastTokensPushAt = 0
    lastElementPatchPushAt = 0
    set({ past: [], future: [] })
  },
}))
