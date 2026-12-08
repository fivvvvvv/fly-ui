import { create } from 'zustand'
import { VIEWPORT_SPECS, type ViewportPreset } from '@shared/constants/workbench'
import type {
  Artboard,
  CanvasToolMode,
  MarqueeRegionSelection,
  SelectedElementInfo,
} from '@shared/types/domain'
import { postToAllArtboardIframes, postToArtboardIframe } from '../features/canvas/iframeRegistry'

export interface ElementPatchValues {
  text?: string
  color?: string
  backgroundColor?: string
  fontSize?: number
  borderRadius?: number
  padding?: number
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
  inlineAiOpen: boolean
  filmstripArtboardId: string | null
  spacePressed: boolean
  isPanning: boolean
  iframeLoadCounts: Record<string, number>

  setTransform: (zoom: number, panX: number, panY: number) => void
  fitStage: (viewportWidth: number, viewportHeight: number, artboards: Artboard[], bottomReserve: number) => void
  setViewportPreset: (preset: ViewportPreset) => void
  setCanvasToolMode: (toolMode: CanvasToolMode) => void
  toggleCanvasToolMode: () => void
  toggleInteractMode: (artboardId: string) => void
  exitInteractMode: () => void
  setSelectedElement: (el: SelectedElementInfo | null) => void
  setMarqueeSelection: (sel: MarqueeRegionSelection | null) => void
  updateSelectedElementComputed: (patch: Partial<SelectedElementInfo['computed']>) => void
  applyElementPatch: (params: {
    projectId: string
    artboardId: string
    loc: string
    patch: ElementPatchValues
  }) => Promise<void>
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
  inlineAiOpen: false,
  filmstripArtboardId: null,
  spacePressed: false,
  isPanning: false,
  iframeLoadCounts: {},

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

  applyElementPatch: async ({ projectId, artboardId, loc, patch }) => {
    postToArtboardIframe(artboardId, {
      type: 'FLY_PATCH_ELEMENT',
      loc,
      patch,
    })

    const cur = get().selectedElement
    if (cur && cur.artboardId === artboardId && cur.loc === loc) {
      get().updateSelectedElementComputed({
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.backgroundColor !== undefined ? { backgroundColor: patch.backgroundColor } : {}),
        ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
        ...(patch.borderRadius !== undefined ? { borderRadius: patch.borderRadius } : {}),
        ...(patch.padding !== undefined ? { paddingTop: patch.padding } : {}),
      })
    }

    await window.flyApi.canvas.patchElement({
      projectId,
      artboardId,
      loc,
      patch,
    })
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
