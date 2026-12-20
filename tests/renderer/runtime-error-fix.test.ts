import { describe, expect, it, vi } from 'vitest'
import { SelectAreaForAiInputSchema } from '@shared/ipc/schemas'
import type { PreviewRuntimeErrorPayload } from '@shared/types/domain'
import {
  buildRuntimeErrorFixRequest,
  dispatchRuntimeErrorFix,
} from '@renderer/features/canvas/runtimeErrorFix'
import { useAgentStore } from '@renderer/stores/useAgentStore'

describe('Preview Runtime Error Fix Request & Scoped Iteration Bridge (#23)', () => {
  it('builds a valid SelectAreaForAiInputSchema request with source loc, error stack, and componentStack while bounding oversized stacks', () => {
    const reactErr: PreviewRuntimeErrorPayload = {
      artboardId: 'ab-react-1',
      kind: 'react',
      message: 'Cannot read properties of undefined (reading "map")',
      stack: `TypeError: Cannot read properties of undefined\n${'    at Panel (src/App.tsx:28:15)\n'.repeat(120)}`,
      componentStack: '\n    at MetricsGrid (src/App.tsx:28:15)\n    at App',
      sourceFile: 'src/App.tsx',
      line: 28,
      column: 15,
      timestamp: Date.now(),
    }

    const req = buildRuntimeErrorFixRequest(reactErr, 'app-runtime')
    expect(req.loc).toBe('src/App.tsx:28:15')
    expect(req.instruction).toContain('Cannot read properties of undefined')
    expect(req.instruction).toContain('MetricsGrid')
    expect(req.instruction.length).toBeLessThanOrEqual(2000)

    const parsed = SelectAreaForAiInputSchema.safeParse({
      projectId: 'proj-1',
      artboardId: reactErr.artboardId,
      loc: req.loc,
      instruction: req.instruction,
    })
    expect(parsed.success).toBe(true)

    // Unsafe or missing sourceFile falls back safely by artifactTier
    const cssErr: PreviewRuntimeErrorPayload = {
      artboardId: 'ab-react-1',
      kind: 'css',
      message: 'Unknown utility class',
      sourceFile: '../../etc/passwd',
      timestamp: Date.now(),
    }
    const cssReq = buildRuntimeErrorFixRequest(cssErr, 'app-runtime')
    expect(cssReq.loc).toBe('src/index.css:1:1')

    const staticErr: PreviewRuntimeErrorPayload = {
      artboardId: 'ab-static-1',
      kind: 'runtime',
      message: 'Unexpected token',
      timestamp: Date.now(),
    }
    expect(buildRuntimeErrorFixRequest(staticErr, 'static').loc).toBe('index.html:1:1')
  })

  it('dispatches FLY_FIX_RUNTIME_ERROR into useAgentStore.runScopedEdit with the captured error stack', async () => {
    const selectAreaSpy = vi.fn(
      async (_input: {
        projectId: string
        artboardId: string
        loc: string
        instruction: string
      }) => ({ runId: 'run-fix-1' }),
    )
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        canvas: { selectAreaForAI: selectAreaSpy },
      },
    }

    try {
      useAgentStore.setState({ messages: [], isGenerating: false, activeRunId: null })
      const res = await dispatchRuntimeErrorFix({
        projectId: 'proj-fix',
        artboardId: 'ab-fix',
        artifactTier: 'app-runtime',
        error: {
          artboardId: 'ab-fix',
          kind: 'unhandledrejection',
          message: 'Failed to parse chart series',
          stack: 'Error: Failed to parse chart series\n    at loadSeries (src/App.tsx:52:9)',
          sourceFile: 'src/App.tsx',
          line: 52,
          column: 9,
          timestamp: Date.now(),
        },
      })

      expect(res.runId).toBe('run-fix-1')
      expect(selectAreaSpy).toHaveBeenCalledTimes(1)
      const firstCall = selectAreaSpy.mock.calls[0]?.[0]
      expect(firstCall?.projectId).toBe('proj-fix')
      expect(firstCall?.artboardId).toBe('ab-fix')
      expect(firstCall?.loc).toBe('src/App.tsx:52:9')
      expect(firstCall?.instruction).toContain('Failed to parse chart series')
      expect(firstCall?.instruction).toContain('loadSeries')
    } finally {
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })
})
