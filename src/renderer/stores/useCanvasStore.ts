import { create } from 'zustand'
import { VIEWPORT_SPECS, type ViewportPreset } from '@shared/constants/workbench'
import type {
  Artboard,
  CanvasToolMode,
  ElementPatchValues,
  MarqueeRegionSelection,
  PatchElementResult,
  SelectedElementInfo,
} from '@shared/types/domain'
import {
  getArtboardIframe,
  getPreviewOrigin,
  postToAllArtboardIframes,
  postToArtboardIframe,
} from '../features/canvas/iframeRegistry'
import { useHistoryStore } from './useHistoryStore'
import { useProjectStore } from './useProjectStore'
import { useWorkbenchStore } from './useWorkbenchStore'

export type { ElementPatchValues }

const patchQueueByArtboard = new Map<string, Promise<unknown>>()
const latestNextLocByTarget = new Map<string, string>()

function buildOptimisticComputedPatch(
  cur: SelectedElementInfo,
  patch: ElementPatchValues,
): Partial<SelectedElementInfo['computed']> {
  const next: Partial<SelectedElementInfo['computed']> = {}
  if (patch.text !== undefined) next.text = patch.text
  if (patch.color !== undefined) next.color = patch.color
  if (patch.backgroundColor !== undefined) next.backgroundColor = patch.backgroundColor
  if (patch.fontFamily !== undefined) next.fontFamily = patch.fontFamily
  if (patch.fontWeight !== undefined) next.fontWeight = String(patch.fontWeight)
  if (patch.fontSize !== undefined) next.fontSize = patch.fontSize
  if (patch.borderRadius !== undefined) next.borderRadius = patch.borderRadius
  if (patch.boxShadow !== undefined) next.boxShadow = patch.boxShadow
  if (patch.borderWidth !== undefined) next.borderWidth = patch.borderWidth
  if (patch.borderColor !== undefined) next.borderColor = patch.borderColor
  if (patch.imageSrc !== undefined) next.imageSrc = patch.imageSrc

  if (typeof patch.padding === 'number') {
    next.paddingTop = patch.padding
    next.paddingRight = patch.padding
    next.paddingBottom = patch.padding
    next.paddingLeft = patch.padding
  } else if (patch.padding && typeof patch.padding === 'object') {
    next.paddingTop = patch.padding.top ?? cur.computed.paddingTop
    next.paddingRight = patch.padding.right ?? cur.computed.paddingRight
    next.paddingBottom = patch.padding.bottom ?? cur.computed.paddingBottom
    next.paddingLeft = patch.padding.left ?? cur.computed.paddingLeft
  }

  if (typeof patch.margin === 'number') {
    next.marginTop = patch.margin
    next.marginRight = patch.margin
    next.marginBottom = patch.margin
    next.marginLeft = patch.margin
  } else if (patch.margin && typeof patch.margin === 'object') {
    next.marginTop = patch.margin.top ?? cur.computed.marginTop
    next.marginRight = patch.margin.right ?? cur.computed.marginRight
    next.marginBottom = patch.margin.bottom ?? cur.computed.marginBottom
    next.marginLeft = patch.margin.left ?? cur.computed.marginLeft
  }

  return next
}

function buildRollbackFromSnapshot(
  snapshot: SelectedElementInfo['computed'],
  patch: ElementPatchValues,
): {
  computedPatch: Partial<SelectedElementInfo['computed']>
  elementPatch: ElementPatchValues
} {
  const computedPatch: Partial<SelectedElementInfo['computed']> = {}
  const elementPatch: ElementPatchValues = {}

  if (patch.text !== undefined) {
    computedPatch.text = snapshot.text
    elementPatch.text = snapshot.text
  }
  if (patch.color !== undefined) {
    computedPatch.color = snapshot.color
    elementPatch.color = snapshot.color
  }
  if (patch.backgroundColor !== undefined) {
    computedPatch.backgroundColor = snapshot.backgroundColor
    elementPatch.backgroundColor = snapshot.backgroundColor
  }
  if (patch.fontFamily !== undefined && snapshot.fontFamily !== undefined) {
    computedPatch.fontFamily = snapshot.fontFamily
    elementPatch.fontFamily = snapshot.fontFamily
  }
  if (patch.fontWeight !== undefined && snapshot.fontWeight !== undefined) {
    computedPatch.fontWeight = snapshot.fontWeight
    elementPatch.fontWeight = snapshot.fontWeight
  }
  if (patch.fontSize !== undefined) {
    computedPatch.fontSize = snapshot.fontSize
    elementPatch.fontSize = snapshot.fontSize
  }
  if (patch.borderRadius !== undefined) {
    computedPatch.borderRadius = snapshot.borderRadius
    elementPatch.borderRadius = snapshot.borderRadius
  }
  if (patch.boxShadow !== undefined && snapshot.boxShadow !== undefined) {
    computedPatch.boxShadow = snapshot.boxShadow
    elementPatch.boxShadow = snapshot.boxShadow
  }
  if (patch.borderWidth !== undefined) {
    computedPatch.borderWidth = snapshot.borderWidth
    elementPatch.borderWidth = snapshot.borderWidth ?? 0
  }
  if (patch.borderColor !== undefined && snapshot.borderColor !== undefined) {
    computedPatch.borderColor = snapshot.borderColor
    elementPatch.borderColor = snapshot.borderColor
  }
  if (patch.imageSrc !== undefined && snapshot.imageSrc !== undefined) {
    computedPatch.imageSrc = snapshot.imageSrc
    elementPatch.imageSrc = snapshot.imageSrc
  }
  if (patch.padding !== undefined) {
    computedPatch.paddingTop = snapshot.paddingTop
    computedPatch.paddingRight = snapshot.paddingRight
    computedPatch.paddingBottom = snapshot.paddingBottom
    computedPatch.paddingLeft = snapshot.paddingLeft
    elementPatch.padding = {
      top: snapshot.paddingTop,
      right: snapshot.paddingRight ?? snapshot.paddingTop,
      bottom: snapshot.paddingBottom ?? snapshot.paddingTop,
      left: snapshot.paddingLeft ?? snapshot.paddingTop,
    }
  }
  if (patch.margin !== undefined) {
    computedPatch.marginTop = snapshot.marginTop
    computedPatch.marginRight = snapshot.marginRight
    computedPatch.marginBottom = snapshot.marginBottom
    computedPatch.marginLeft = snapshot.marginLeft
    elementPatch.margin = {
      top: snapshot.marginTop ?? 0,
      right: snapshot.marginRight ?? 0,
      bottom: snapshot.marginBottom ?? 0,
      left: snapshot.marginLeft ?? 0,
    }
  }

  return { computedPatch, elementPatch }
}

interface CanvasState {
  zoom: number
  panX: number
  panY: number
  viewportPreset: ViewportPreset
  canvasToolMode: CanvasToolMode
  interactArtboardId: string | null
  selectedElement: SelectedElementInfo | null
  marqueeSelection: MarqueeRegionSelection | null
  pendingSelectLocs: Record<string, string>
  focusArtboardRequest: { artboardId: string; loc?: string; seq: number } | null
  inlineAiOpen: boolean
  filmstripArtboardId: string | null
  spacePressed: boolean
  isPanning: boolean
  iframeLoadCounts: Record<string, number>
  sourceRevisions: Record<string, number>

  setTransform: (zoom: number, panX: number, panY: number) => void
  fitStage: (viewportWidth: number, viewportHeight: number, artboards: Artboard[], bottomReserve: number) => void
  setViewportPreset: (preset: ViewportPreset) => void
  setCanvasToolMode: (toolMode: CanvasToolMode) => void
  toggleCanvasToolMode: () => void
  toggleInteractMode: (artboardId: string) => void
  exitInteractMode: () => void
  setSelectedElement: (el: SelectedElementInfo | null) => void
  setMarqueeSelection: (sel: MarqueeRegionSelection | null) => void
  setPendingSelectLoc: (artboardId: string, loc: string | null) => void
  focusArtboardElement: (artboardId: string, loc?: string) => void
  bumpSourceRevision: (artboardId: string) => void
  clearArtboardLocCache: (artboardId?: string) => void
  clearArtboardTransientState: (artboardId: string) => void
  updateSelectedElementComputed: (patch: Partial<SelectedElementInfo['computed']>) => void
  applyElementPatch: (params: {
    projectId: string
    artboardId: string
    loc: string
    patch: ElementPatchValues
    recordHistory?: boolean
  }) => Promise<PatchElementResult>
  setInlineAiOpen: (open: boolean) => void
  toggleFilmstrip: (artboardId: string | null) => void
  setSpacePressed: (pressed: boolean) => void
  setIsPanning: (panning: boolean) => void
  recordIframeLoad: (artboardId: string) => void
}

export const useCanvasStore = create<CanvasState>((set, get) => ({
  zoom: 0.68,
  panX: 28,
  panY: 36,
  viewportPreset: 'desktop',
  canvasToolMode: 'select',
  interactArtboardId: null,
  selectedElement: null,
  marqueeSelection: null,
  pendingSelectLocs: {},
  focusArtboardRequest: null,
  inlineAiOpen: false,
  filmstripArtboardId: null,
  spacePressed: false,
  isPanning: false,
  iframeLoadCounts: {},
  sourceRevisions: {},

  setTransform: (zoom, panX, panY) => {
    const clampedZoom = Math.min(2.0, Math.max(0.35, Number(zoom.toFixed(3))))
    set({ zoom: clampedZoom, panX: Math.round(panX), panY: Math.round(panY) })
  },

  fitStage: (viewportWidth, viewportHeight, artboards, bottomReserve) => {
    if (viewportWidth < 120 || artboards.length === 0) return
    const { width: presetWidth, height: presetHeight } = VIEWPORT_SPECS[get().viewportPreset]

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (const ab of artboards) {
      minX = Math.min(minX, ab.x)
      minY = Math.min(minY, ab.y)
      maxX = Math.max(maxX, ab.x + presetWidth)
      maxY = Math.max(maxY, ab.y + presetHeight + 36)
    }

    const contentW = Math.max(320, maxX - minX)
    const contentH = Math.max(300, maxY - minY)
    const availH = Math.max(260, viewportHeight - bottomReserve)
    const scaleW = (viewportWidth - 64) / contentW
    const scaleH = (availH - 44) / contentH
    const scale = Math.min(0.92, Math.max(0.42, Math.min(scaleW, scaleH)))
    const zoom = Number(scale.toFixed(2))
    const panX = Math.round((viewportWidth - contentW * zoom) / 2 - minX * zoom)
    const panY = Math.max(24, Math.round((availH - contentH * zoom) / 2 - minY * zoom))
    set({ zoom, panX, panY })
  },

  setViewportPreset: (viewportPreset) => set({ viewportPreset }),

  setCanvasToolMode: (canvasToolMode) => {
    postToAllArtboardIframes({ type: 'FLY_SET_TOOL_MODE', toolMode: canvasToolMode })
    if (canvasToolMode === 'marquee') {
      postToAllArtboardIframes({ type: 'FLY_CLEAR_SELECTION' })
      set({ canvasToolMode, selectedElement: null, inlineAiOpen: false })
    } else {
      set({ canvasToolMode, marqueeSelection: null })
    }
  },

  toggleCanvasToolMode: () => {
    const next: CanvasToolMode = get().canvasToolMode === 'marquee' ? 'select' : 'marquee'
    get().setCanvasToolMode(next)
  },

  toggleInteractMode: (artboardId) => {
    const prev = get().interactArtboardId
    if (prev === artboardId) {
      postToArtboardIframe(artboardId, { type: 'FLY_SET_MODE', mode: 'design' })
      set({ interactArtboardId: null })
      return
    }
    if (prev) {
      postToArtboardIframe(prev, { type: 'FLY_SET_MODE', mode: 'design' })
    }
    postToAllArtboardIframes({ type: 'FLY_CLEAR_SELECTION' })
    postToAllArtboardIframes({ type: 'FLY_SET_TOOL_MODE', toolMode: 'select' })
    postToArtboardIframe(artboardId, { type: 'FLY_SET_MODE', mode: 'interact' })
    set({
      interactArtboardId: artboardId,
      canvasToolMode: 'select',
      selectedElement: null,
      marqueeSelection: null,
      inlineAiOpen: false,
    })
  },

  exitInteractMode: () => {
    const prev = get().interactArtboardId
    if (!prev) return
    postToArtboardIframe(prev, { type: 'FLY_SET_MODE', mode: 'design' })
    set({ interactArtboardId: null })
  },

  setSelectedElement: (selectedElement) =>
    set({
      selectedElement,
      inlineAiOpen: false,
      ...(selectedElement ? { marqueeSelection: null } : {}),
    }),

  setMarqueeSelection: (marqueeSelection) =>
    set({
      marqueeSelection,
      ...(marqueeSelection ? { selectedElement: null, inlineAiOpen: false } : {}),
    }),

  setPendingSelectLoc: (artboardId, loc) =>
    set((s) => {
      const next = { ...s.pendingSelectLocs }
      if (loc) next[artboardId] = loc
      else delete next[artboardId]
      return { pendingSelectLocs: next }
    }),

  focusArtboardElement: (artboardId, loc) => {
    const wb = useWorkbenchStore.getState()
    if (wb.layout === 'focus') {
      wb.setLayout('dock', { skipAutoFit: true })
    }
    useProjectStore.getState().setActiveArtboardId(artboardId)
    if (get().interactArtboardId) {
      get().exitInteractMode()
    }
    if (get().canvasToolMode === 'marquee') {
      get().setCanvasToolMode('select')
    }
    if (loc) {
      if (getArtboardIframe(artboardId) && getPreviewOrigin()) {
        get().setPendingSelectLoc(artboardId, null)
        postToArtboardIframe(artboardId, { type: 'FLY_SELECT_LOC', loc })
      } else {
        get().setPendingSelectLoc(artboardId, loc)
      }
    }
    set((s) => ({
      focusArtboardRequest: {
        artboardId,
        ...(loc ? { loc } : {}),
        seq: (s.focusArtboardRequest?.seq ?? 0) + 1,
      },
    }))
  },

  bumpSourceRevision: (artboardId) =>
    set((s) => ({
      sourceRevisions: {
        ...s.sourceRevisions,
        [artboardId]: (s.sourceRevisions[artboardId] ?? 0) + 1,
      },
    })),

  clearArtboardLocCache: (artboardId) => {
    if (!artboardId) {
      latestNextLocByTarget.clear()
      return
    }
    const prefix = `${artboardId}:`
    for (const key of [...latestNextLocByTarget.keys()]) {
      if (key.startsWith(prefix)) {
        latestNextLocByTarget.delete(key)
      }
    }
  },

  clearArtboardTransientState: (artboardId) => {
    get().clearArtboardLocCache(artboardId)
    set((s) => {
      const nextPending = { ...s.pendingSelectLocs }
      delete nextPending[artboardId]
      const clearSelected = s.selectedElement?.artboardId === artboardId
      const clearMarquee = s.marqueeSelection?.artboardId === artboardId
      return {
        pendingSelectLocs: nextPending,
        ...(clearSelected ? { selectedElement: null, inlineAiOpen: false } : {}),
        ...(clearMarquee ? { marqueeSelection: null } : {}),
      }
    })
  },

  updateSelectedElementComputed: (patch) => {
    const cur = get().selectedElement
    if (!cur) return
    set({
      selectedElement: {
        ...cur,
        computed: { ...cur.computed, ...patch },
      },
    })
  },

  applyElementPatch: ({ projectId, artboardId, loc, patch, recordHistory = true }) => {
    const resolvedLoc = latestNextLocByTarget.get(`${artboardId}:${loc}`) ?? loc
    const cur = get().selectedElement
    const matchedCur =
      cur && cur.artboardId === artboardId && (cur.loc === loc || cur.loc === resolvedLoc)
        ? cur
        : null
    const prePatchSnapshot = matchedCur ? { ...matchedCur.computed } : null

    postToArtboardIframe(artboardId, {
      type: 'FLY_PATCH_ELEMENT',
      loc: resolvedLoc,
      patch,
    })

    if (matchedCur) {
      get().updateSelectedElementComputed(buildOptimisticComputedPatch(matchedCur, patch))
    }

    const prevTask = patchQueueByArtboard.get(artboardId) ?? Promise.resolve()
    const nextTask = prevTask
      .catch(() => undefined)
      .then(async (): Promise<PatchElementResult> => {
        const effectiveLoc = latestNextLocByTarget.get(`${artboardId}:${loc}`) ?? loc
        const res = await window.flyApi.canvas.patchElement({
          projectId,
          artboardId,
          loc: effectiveLoc,
          patch,
        })
        const artboard = useProjectStore
          .getState()
          .artboards.find((a) => a.id === artboardId)
        const artifactTier = artboard?.artifactTier ?? 'static'

        if (!res.ok) {
          const rollback = prePatchSnapshot ? buildRollbackFromSnapshot(prePatchSnapshot, patch) : null
          const latestSelected = get().selectedElement
          if (
            rollback &&
            latestSelected &&
            latestSelected.artboardId === artboardId &&
            (latestSelected.loc === effectiveLoc || latestSelected.loc === loc)
          ) {
            get().updateSelectedElementComputed(rollback.computedPatch)
          }
          if (rollback && Object.keys(rollback.elementPatch).length > 0) {
            postToArtboardIframe(artboardId, {
              type: 'FLY_PATCH_ELEMENT',
              loc: effectiveLoc,
              patch: rollback.elementPatch,
            })
          }
          postToArtboardIframe(artboardId, {
            type: 'FLY_PATCH_COMMITTED',
            prevLoc: effectiveLoc,
            nextLoc: effectiveLoc,
            artifactTier,
            hmrExpected: false,
            reverted: true,
          })
          return res
        }

        const nextLoc = res.nextLoc ?? effectiveLoc
        if (nextLoc !== effectiveLoc) {
          latestNextLocByTarget.set(`${artboardId}:${loc}`, nextLoc)
        }

        const latestSelected = get().selectedElement
        if (
          latestSelected &&
          latestSelected.artboardId === artboardId &&
          (latestSelected.loc === effectiveLoc || latestSelected.loc === loc)
        ) {
          set({
            selectedElement: {
              ...latestSelected,
              loc: nextLoc,
            },
          })
        }

        postToArtboardIframe(artboardId, {
          type: 'FLY_PATCH_COMMITTED',
          prevLoc: effectiveLoc,
          nextLoc,
          artifactTier,
          hmrExpected: artifactTier === 'app-runtime',
        })
        get().bumpSourceRevision(artboardId)

        if (
          recordHistory &&
          res.relPath &&
          res.beforeContent !== undefined &&
          res.afterContent !== undefined &&
          res.beforeContent !== res.afterContent
        ) {
          useHistoryStore.getState().push({
            kind: 'element-patch',
            projectId,
            artboardId,
            relPath: res.relPath,
            beforeContent: res.beforeContent,
            afterContent: res.afterContent,
            beforeLoc: effectiveLoc,
            afterLoc: nextLoc,
          })
        }

        return res
      })

    patchQueueByArtboard.set(artboardId, nextTask)
    return nextTask
  },

  setInlineAiOpen: (inlineAiOpen) => set({ inlineAiOpen }),

  toggleFilmstrip: (artboardId) => {
    const cur = get().filmstripArtboardId
    set({ filmstripArtboardId: cur === artboardId ? null : artboardId })
  },

  setSpacePressed: (spacePressed) => set({ spacePressed }),
  setIsPanning: (isPanning) => set({ isPanning }),

  recordIframeLoad: (artboardId) => {
    set((s) => ({
      iframeLoadCounts: {
        ...s.iframeLoadCounts,
        [artboardId]: (s.iframeLoadCounts[artboardId] ?? 0) + 1,
      },
    }))
  },
}))
