import { describe, expect, it, vi } from 'vitest'
import { registerArtboardIframe, setPreviewOrigin } from '@renderer/features/canvas/iframeRegistry'
import { useAgentStore } from '@renderer/stores/useAgentStore'
import { useCanvasStore } from '@renderer/stores/useCanvasStore'

describe('Renderer Stores — Marquee Tool Mode & Scoped Region Edit (#18)', () => {
  it('broadcasts FLY_SET_TOOL_MODE, manages marqueeSelection, resets on interact, and forwards locs + regionSummary via useAgentStore.runScopedEdit', async () => {
    const iframePostMessage = vi.fn()
    const selectAreaSpy = vi.fn(async () => ({ runId: 'run-marquee-1' }))
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        canvas: { selectAreaForAI: selectAreaSpy },
      },
    }
    setPreviewOrigin('http://127.0.0.1:43210')
    registerArtboardIframe('ab-1', {
      contentWindow: { postMessage: iframePostMessage },
    } as unknown as HTMLIFrameElement)

    try {
      useCanvasStore.setState({
        canvasToolMode: 'select',
        marqueeSelection: null,
        interactArtboardId: null,
      })

      useCanvasStore.getState().setCanvasToolMode('marquee')
      expect(useCanvasStore.getState().canvasToolMode).toBe('marquee')
      expect(iframePostMessage).toHaveBeenCalledWith(
        { type: 'FLY_SET_TOOL_MODE', toolMode: 'marquee' },
        'http://127.0.0.1:43210',
      )

      useCanvasStore.getState().setMarqueeSelection({
        artboardId: 'ab-1',
        locs: ['src/App.tsx:42:5', 'src/App.tsx:60:5'],
        rect: { left: 10, top: 20, width: 200, height: 120 },
        regionSummary: { count: 2, relPath: 'src/App.tsx', startLine: 42, endLine: 65 },
      })
      expect(useCanvasStore.getState().marqueeSelection?.locs).toHaveLength(2)

      // Toggling interact mode clears marqueeSelection and resets canvasToolMode to select
      useCanvasStore.getState().toggleInteractMode('ab-1')
      expect(useCanvasStore.getState().canvasToolMode).toBe('select')
      expect(useCanvasStore.getState().marqueeSelection).toBeNull()

      // runScopedEdit forwards locs & regionSummary and keeps bilingual session messages clean
      useAgentStore.setState({ messages: [] })
      await useAgentStore.getState().runScopedEdit(
        'proj-1',
        'ab-1',
        'src/App.tsx:42:5',
        'Make cards compact',
        {
          locs: ['src/App.tsx:42:5', 'src/App.tsx:60:5'],
          regionSummary: { count: 2, relPath: 'src/App.tsx', startLine: 42, endLine: 65 },
        },
      )
      expect(selectAreaSpy).toHaveBeenCalledWith({
        projectId: 'proj-1',
        artboardId: 'ab-1',
        loc: 'src/App.tsx:42:5',
        locs: ['src/App.tsx:42:5', 'src/App.tsx:60:5'],
        regionSummary: { count: 2, relPath: 'src/App.tsx', startLine: 42, endLine: 65 },
        instruction: 'Make cards compact',
      })
      const userMsg = useAgentStore.getState().messages.at(-1)
      expect(userMsg?.text).toContain('2 个元素')
      expect(userMsg?.text).not.toContain('elements')
      expect(userMsg?.textEn).toContain('2 elements')
      expect(/[\u4e00-\u9fff]/.test(userMsg?.textEn ?? '')).toBe(false)
    } finally {
      registerArtboardIframe('ab-1', null)
      setPreviewOrigin('')
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })
})
