import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerArtboardIframe, setPreviewOrigin } from '@renderer/features/canvas/iframeRegistry'
import { useAgentStore } from '@renderer/stores/useAgentStore'
import { useCanvasStore } from '@renderer/stores/useCanvasStore'
import { useHistoryStore } from '@renderer/stores/useHistoryStore'
import { useProjectStore } from '@renderer/stores/useProjectStore'
import { DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import type { Artboard, PatchElementResult, ProjectMeta, RestoreSourceResult } from '@shared/types/domain'

describe('Renderer Zustand Stores — Variant Isolation & L2 Approval Cancellation', () => {
  it('isolates Snapshot rollback to target Artboard without mutating global tokens.json or broadcasting FLY_APPLY_TOKENS to sibling Variants', async () => {
    const updateTokensSpy = vi.fn(async () => ({}) as ProjectMeta)
    const siblingPostMessage = vi.fn()

    const ab1: Artboard = {
      id: 'ab-primary',
      projectId: 'proj-iso',
      title: 'Primary',
      titleEn: 'Primary',
      parentId: null,
      artifactTier: 'static',
      sourceFile: 'artboards/ab-primary/index.html',
      previewPath: '/artboard/proj-iso/ab-primary/',
      x: 64,
      y: 40,
      width: 560,
      height: 520,
      activeSnapshotId: 'snap-1',
      themeMode: 'light',
      snapshots: [
        {
          id: 'snap-1',
          artboardId: 'ab-primary',
          label: '#1 初始',
          labelEn: '#1 Initial',
          reason: 'Initial',
          timestamp: '10:00',
          accentHex: '#0D9488',
          radiusPx: 16,
        },
      ],
    }
    const ab2: Artboard = {
      ...ab1,
      id: 'ab-sibling',
      title: 'Sibling Variant',
      titleEn: 'Sibling Variant',
      parentId: 'ab-primary',
      x: 700,
    }
    const rollbackSpy = vi.fn(async () => ab1)

    const prevWindow = (globalThis as { window?: unknown }).window
    const prevDocument = (globalThis as { document?: unknown }).document
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        canvas: { rollbackSnapshot: rollbackSpy },
        project: { updateTokens: updateTokensSpy },
      },
    }
    ;(globalThis as unknown as { document: unknown }).document = {
      documentElement: {
        style: { setProperty: vi.fn() },
      },
    }
    setPreviewOrigin('http://127.0.0.1:43210')
    registerArtboardIframe('ab-sibling', {
      contentWindow: { postMessage: siblingPostMessage },
    } as unknown as HTMLIFrameElement)

    try {
      useProjectStore.setState({
        currentProject: {
          id: 'proj-iso',
          name: 'Iso Studio',
          mode: 'standalone',
          rootPath: '/tmp/iso',
          activeSkillSlug: 'superdesign',
          tokens: { ...DEFAULT_PROJECT_TOKENS, accent: '#2563EB', radius: 10 },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        artboards: [ab1, ab2],
        artboardRevisions: {},
      })

      await useProjectStore.getState().rollbackSnapshot('ab-primary', 'snap-1')

      expect(rollbackSpy).toHaveBeenCalledWith({
        projectId: 'proj-iso',
        artboardId: 'ab-primary',
        snapshotId: 'snap-1',
      })
      expect(updateTokensSpy).not.toHaveBeenCalled()
      expect(siblingPostMessage).not.toHaveBeenCalled()
      expect(useProjectStore.getState().currentProject?.tokens.accent).toBe('#2563EB')
      expect(useProjectStore.getState().artboardRevisions['ab-primary']).toBe(1)
      expect(useProjectStore.getState().artboardRevisions['ab-sibling']).toBeUndefined()
    } finally {
      registerArtboardIframe('ab-sibling', null)
      setPreviewOrigin('')
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
      ;(globalThis as unknown as { document?: unknown }).document = prevDocument
    }
  })

  it('clears pendingPermissions and activeRunId when Repo Dev L2 permission stream receives cancelled', () => {
    useAgentStore.setState({
      pendingPermissions: [],
      activeRunId: null,
      isGenerating: false,
      messages: [],
    })

    useAgentStore.getState().handleStreamEvent({
      runId: 'repo-dev-1234',
      type: 'permission_request',
      message: '需要 L2 审批',
      messageEn: 'L2 approval required',
      permissionRequest: {
        requestId: 'perm-1234',
        runId: 'repo-dev-1234',
        tier: 'L2',
        operationKind: 'shell_command',
        target: '/tmp/repo',
        command: 'npm run dev',
        reason: '启动服务',
        reasonEn: 'Start dev server',
        sessionScopeKey: 'repo-dev:/tmp/repo:npm run dev',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    })

    expect(useAgentStore.getState().pendingPermissions).toHaveLength(1)

    useAgentStore.getState().handleStreamEvent({
      runId: 'repo-dev-1234',
      type: 'cancelled',
      message: '已取消仓库开发服务 L2 审批',
      messageEn: 'Cancelled repository dev server L2 approval',
    })

    expect(useAgentStore.getState().pendingPermissions).toHaveLength(0)
    expect(useAgentStore.getState().activeRunId).toBeNull()
  })
})

describe('Phase 4 Byte-Level Debounced History Store & Canvas Patch (#16)', () => {
  afterEach(() => {
    vi.useRealTimers()
    useHistoryStore.getState().clear()
  })

  it('coalesces rapid element patches within 500ms into a single undo entry and restores exact beforeContent via canvas:restoreSource on Undo/Redo', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T10:00:00.000Z'))

    const prevWindow = (globalThis as { window?: unknown }).window
    const iframePostMessage = vi.fn()
    const restoreSourceSpy = vi.fn(
      async (): Promise<RestoreSourceResult> => ({
        ok: true,
        relPath: 'src/App.tsx',
        focusLoc: 'src/App.tsx:4:5',
      }),
    )

    let patchCallCount = 0
    const patchPayloads = [
      {
        before: '<div className="bg-blue-500 p-4">',
        after: '<div className="bg-blue-500 p-[12px]">',
      },
      {
        before: '<div className="bg-blue-500 p-[12px]">',
        after: '<div className="bg-blue-500 p-[16px]">',
      },
      {
        before: '<div className="bg-blue-500 p-[16px]">',
        after: '<div className="bg-blue-500 p-[20px]">',
      },
    ]

    const patchElementSpy = vi.fn(async (): Promise<PatchElementResult> => {
      const p = patchPayloads[patchCallCount++] ?? patchPayloads[2]
      return {
        ok: true,
        relPath: 'src/App.tsx',
        nextLoc: 'src/App.tsx:4:5',
        beforeContent: p.before,
        afterContent: p.after,
      }
    })

    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        canvas: {
          patchElement: patchElementSpy,
          restoreSource: restoreSourceSpy,
        },
      },
    }
    setPreviewOrigin('http://127.0.0.1:43210')
    registerArtboardIframe('ab-app', {
      contentWindow: { postMessage: iframePostMessage },
    } as unknown as HTMLIFrameElement)

    try {
      useProjectStore.setState({
        currentProject: {
          id: 'proj-hist',
          name: 'History Test',
          mode: 'standalone',
          rootPath: '/tmp/hist',
          activeSkillSlug: 'superdesign',
          tokens: { ...DEFAULT_PROJECT_TOKENS },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        artboards: [
          {
            id: 'ab-app',
            projectId: 'proj-hist',
            title: 'App',
            titleEn: 'App',
            parentId: null,
            artifactTier: 'app-runtime',
            sourceFile: 'artboards/ab-app/index.html',
            previewPath: '/artboard/proj-hist/ab-app/',
            x: 0,
            y: 0,
            width: 560,
            height: 520,
            snapshots: [],
            activeSnapshotId: 'snap-1',
            themeMode: 'light',
          },
        ],
      })
      useCanvasStore.setState({
        selectedElement: {
          artboardId: 'ab-app',
          loc: 'src/App.tsx:4:5',
          kind: 'container',
          computed: {
            text: '',
            color: '#000000',
            backgroundColor: '#3B82F6',
            fontSize: 14,
            borderRadius: 0,
            paddingTop: 16,
            tagName: 'div',
          },
          rect: { left: 0, top: 0, width: 100, height: 40 },
        },
      })

      // Simulate 3 rapid slider changes within 200ms (all < 500ms coalesce window)
      await useCanvasStore.getState().applyElementPatch({
        projectId: 'proj-hist',
        artboardId: 'ab-app',
        loc: 'src/App.tsx:4:5',
        patch: { padding: 12 },
      })
      vi.advanceTimersByTime(100)
      await useCanvasStore.getState().applyElementPatch({
        projectId: 'proj-hist',
        artboardId: 'ab-app',
        loc: 'src/App.tsx:4:5',
        patch: { padding: 16 },
      })
      vi.advanceTimersByTime(100)
      await useCanvasStore.getState().applyElementPatch({
        projectId: 'proj-hist',
        artboardId: 'ab-app',
        loc: 'src/App.tsx:4:5',
        patch: { padding: 20 },
      })

      // Must have coalesced into 1 single Undo step with earliest beforeContent and latest afterContent
      const pastAfterBurst = useHistoryStore.getState().past
      expect(pastAfterBurst).toHaveLength(1)
      expect(pastAfterBurst[0]).toMatchObject({
        kind: 'element-patch',
        relPath: 'src/App.tsx',
        beforeContent: '<div className="bg-blue-500 p-4">',
        afterContent: '<div className="bg-blue-500 p-[20px]">',
        beforeLoc: 'src/App.tsx:4:5',
        afterLoc: 'src/App.tsx:4:5',
      })
      expect(iframePostMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'FLY_PATCH_COMMITTED',
          prevLoc: 'src/App.tsx:4:5',
          nextLoc: 'src/App.tsx:4:5',
          artifactTier: 'app-runtime',
        }),
        'http://127.0.0.1:43210',
      )

      // Advance > 600ms -> new edit creates a 2nd independent Undo step
      vi.advanceTimersByTime(650)
      await useCanvasStore.getState().applyElementPatch({
        projectId: 'proj-hist',
        artboardId: 'ab-app',
        loc: 'src/App.tsx:4:5',
        patch: { backgroundColor: '#1E293B' },
      })
      expect(useHistoryStore.getState().past).toHaveLength(2)

      // Undo step 2, then Undo step 1 -> restores exact original `<div className="bg-blue-500 p-4">`
      await useHistoryStore.getState().undo()
      await useHistoryStore.getState().undo()
      expect(restoreSourceSpy).toHaveBeenLastCalledWith({
        projectId: 'proj-hist',
        artboardId: 'ab-app',
        relPath: 'src/App.tsx',
        content: '<div className="bg-blue-500 p-4">',
        focusLoc: 'src/App.tsx:4:5',
      })

      // Redo step 1 -> restores `p-[20px]`
      await useHistoryStore.getState().redo()
      expect(restoreSourceSpy).toHaveBeenLastCalledWith({
        projectId: 'proj-hist',
        artboardId: 'ab-app',
        relPath: 'src/App.tsx',
        content: '<div className="bg-blue-500 p-[20px]">',
        focusLoc: 'src/App.tsx:4:5',
      })
    } finally {
      registerArtboardIframe('ab-app', null)
      setPreviewOrigin('')
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })
})

describe('Phase 4 Cross-Module State Synchronization (#19)', () => {
  afterEach(() => {
    useHistoryStore.getState().clear()
    useCanvasStore.setState({
      selectedElement: null,
      marqueeSelection: null,
      inlineAiOpen: false,
      sourceRevisions: {},
    })
  })

  it('bumps sourceRevisions after patchElement & restoreSource, clears stale nextLoc cache, and skips phantom rebind when deselected', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window
    const iframePostMessage = vi.fn()
    const restoreSourceSpy = vi.fn(
      async (): Promise<RestoreSourceResult> => ({
        ok: true,
        relPath: 'src/App.tsx',
        focusLoc: 'src/App.tsx:4:5',
      }),
    )
    const patchElementSpy = vi.fn(
      async (input: { loc: string }): Promise<PatchElementResult> => ({
        ok: true,
        relPath: 'src/App.tsx',
        nextLoc: input.loc === 'src/App.tsx:4:5' ? 'src/App.tsx:5:5' : input.loc,
        beforeContent: '<div>Before</div>',
        afterContent: '<div>After</div>',
      }),
    )

    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        canvas: {
          patchElement: patchElementSpy,
          restoreSource: restoreSourceSpy,
        },
      },
    }
    setPreviewOrigin('http://127.0.0.1:43210')
    registerArtboardIframe('ab-sync', {
      contentWindow: { postMessage: iframePostMessage },
    } as unknown as HTMLIFrameElement)

    try {
      useProjectStore.setState({
        currentProject: {
          id: 'proj-sync',
          name: 'Sync Test',
          mode: 'standalone',
          rootPath: '/tmp/sync',
          activeSkillSlug: 'superdesign',
          tokens: { ...DEFAULT_PROJECT_TOKENS },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        artboards: [
          {
            id: 'ab-sync',
            projectId: 'proj-sync',
            title: 'Sync',
            titleEn: 'Sync',
            parentId: null,
            artifactTier: 'app-runtime',
            sourceFile: 'artboards/ab-sync/index.html',
            previewPath: '/artboard/proj-sync/ab-sync/',
            x: 0,
            y: 0,
            width: 560,
            height: 520,
            snapshots: [],
            activeSnapshotId: 'snap-1',
            themeMode: 'light',
          },
        ],
      })
      useCanvasStore.setState({
        sourceRevisions: {},
        selectedElement: {
          artboardId: 'ab-sync',
          loc: 'src/App.tsx:4:5',
          kind: 'text',
          computed: {
            text: 'Before',
            color: '#000000',
            backgroundColor: 'transparent',
            fontSize: 16,
            borderRadius: 0,
            paddingTop: 0,
            tagName: 'div',
          },
          rect: { left: 0, top: 0, width: 100, height: 24 },
        },
      })

      await useCanvasStore.getState().applyElementPatch({
        projectId: 'proj-sync',
        artboardId: 'ab-sync',
        loc: 'src/App.tsx:4:5',
        patch: { text: 'After' },
      })

      // 1) sourceRevisions bumped after disk patch completes (so Code tab refreshes even if nextLoc === loc)
      expect(useCanvasStore.getState().sourceRevisions['ab-sync']).toBe(1)

      // 2) Deselect, then Undo -> restores disk, bumps sourceRevisions, clears nextLoc cache, and does NOT force-reselect
      useCanvasStore.getState().setSelectedElement(null)
      iframePostMessage.mockClear()

      await useHistoryStore.getState().undo()
      expect(useCanvasStore.getState().sourceRevisions['ab-sync']).toBe(2)
      expect(useCanvasStore.getState().selectedElement).toBeNull()
      expect(
        iframePostMessage.mock.calls.some(
          (call) => (call[0] as { type?: string }).type === 'FLY_PATCH_COMMITTED',
        ),
      ).toBe(false)

      // 3) Next patch at original loc uses 'src/App.tsx:4:5' rather than stale cached 'src/App.tsx:5:5'
      await useCanvasStore.getState().applyElementPatch({
        projectId: 'proj-sync',
        artboardId: 'ab-sync',
        loc: 'src/App.tsx:4:5',
        patch: { text: 'Fresh' },
        recordHistory: false,
      })
      expect(patchElementSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ loc: 'src/App.tsx:4:5' }),
      )
    } finally {
      registerArtboardIframe('ab-sync', null)
      setPreviewOrigin('')
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })

  it('clears stale selectedElement, marqueeSelection, and inlineAiOpen only for target Artboard on rollbackSnapshot and Scoped Iteration sync', async () => {
    const abPrimary: Artboard = {
      id: 'ab-1',
      projectId: 'proj-ghost',
      title: 'One',
      titleEn: 'One',
      parentId: null,
      artifactTier: 'app-runtime',
      sourceFile: 'artboards/ab-1/index.html',
      previewPath: '/artboard/proj-ghost/ab-1/',
      x: 0,
      y: 0,
      width: 560,
      height: 520,
      snapshots: [],
      activeSnapshotId: 'snap-1',
      themeMode: 'light',
    }
    const abOther: Artboard = { ...abPrimary, id: 'ab-2', x: 640 }
    const rollbackSpy = vi.fn(async () => abPrimary)

    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        canvas: { rollbackSnapshot: rollbackSpy },
      },
    }

    try {
      useProjectStore.setState({
        currentProject: {
          id: 'proj-ghost',
          name: 'Ghost Check',
          mode: 'standalone',
          rootPath: '/tmp/ghost',
          activeSkillSlug: 'superdesign',
          tokens: { ...DEFAULT_PROJECT_TOKENS },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        artboards: [abPrimary, abOther],
        artboardRevisions: {},
      })

      // Target Artboard selected + inline AI open -> rollbackSnapshot clears it
      useCanvasStore.setState({
        selectedElement: {
          artboardId: 'ab-1',
          loc: 'src/App.tsx:4:5',
          kind: 'dynamic',
          computed: {
            text: '{title}',
            color: '#000000',
            backgroundColor: 'transparent',
            fontSize: 16,
            borderRadius: 0,
            paddingTop: 0,
            tagName: 'h1',
          },
          rect: { left: 0, top: 0, width: 100, height: 30 },
        },
        inlineAiOpen: true,
        sourceRevisions: {},
      })

      await useProjectStore.getState().rollbackSnapshot('ab-1', 'snap-1')
      expect(useCanvasStore.getState().selectedElement).toBeNull()
      expect(useCanvasStore.getState().inlineAiOpen).toBe(false)
      expect(useCanvasStore.getState().sourceRevisions['ab-1']).toBe(1)

      // Scoped Iteration sync on ab-1 clears ab-1 marqueeSelection but preserves sibling ab-2 selection
      useCanvasStore.setState({
        selectedElement: {
          artboardId: 'ab-2',
          loc: 'src/App.tsx:8:5',
          kind: 'text',
          computed: {
            text: 'Sibling',
            color: '#000000',
            backgroundColor: 'transparent',
            fontSize: 16,
            borderRadius: 0,
            paddingTop: 0,
            tagName: 'p',
          },
          rect: { left: 0, top: 0, width: 100, height: 24 },
        },
      })
      useProjectStore.getState().syncFromAgentResult({
        artboards: [abPrimary, abOther],
        iteratedArtboardId: 'ab-1',
      })
      expect(useCanvasStore.getState().selectedElement?.artboardId).toBe('ab-2')
      expect(useCanvasStore.getState().sourceRevisions['ab-1']).toBe(2)

      // Scoped Iteration sync on ab-2 clears ab-2 selection
      useProjectStore.getState().syncFromAgentResult({
        artboards: [abPrimary, abOther],
        iteratedArtboardId: 'ab-2',
      })
      expect(useCanvasStore.getState().selectedElement).toBeNull()
      expect(useCanvasStore.getState().sourceRevisions['ab-2']).toBe(1)
    } finally {
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })

  it('rolls back optimistic selectedElement.computed and notifies iframe when applyElementPatch is blocked (NON_TEXT_CONTAINER / DYNAMIC_GUARD)', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window
    const iframePostMessage = vi.fn()
    const patchElementSpy = vi.fn(
      async (): Promise<PatchElementResult> => ({
        ok: false,
        relPath: 'src/App.tsx',
        beforeContent: '<div><span>A</span><span>B</span></div>',
        afterContent: '<div><span>A</span><span>B</span></div>',
        blockedReason: 'Container element has nested JSX child elements',
        code: 'NON_TEXT_CONTAINER',
      }),
    )

    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        canvas: {
          patchElement: patchElementSpy,
        },
      },
    }
    setPreviewOrigin('http://127.0.0.1:43210')
    registerArtboardIframe('ab-blocked', {
      contentWindow: { postMessage: iframePostMessage },
    } as unknown as HTMLIFrameElement)

    try {
      useProjectStore.setState({
        artboards: [
          {
            id: 'ab-blocked',
            projectId: 'proj-blocked',
            title: 'Blocked',
            titleEn: 'Blocked',
            parentId: null,
            artifactTier: 'app-runtime',
            sourceFile: 'artboards/ab-blocked/index.html',
            previewPath: '/artboard/proj-blocked/ab-blocked/',
            x: 0,
            y: 0,
            width: 560,
            height: 520,
            snapshots: [],
            activeSnapshotId: 'snap-1',
            themeMode: 'light',
          },
        ],
      })
      useCanvasStore.setState({
        sourceRevisions: {},
        selectedElement: {
          artboardId: 'ab-blocked',
          loc: 'src/App.tsx:10:5',
          kind: 'container',
          computed: {
            text: 'AB',
            color: '#111827',
            backgroundColor: '#FFFFFF',
            fontSize: 16,
            borderRadius: 8,
            paddingTop: 12,
            paddingRight: 12,
            paddingBottom: 12,
            paddingLeft: 12,
            tagName: 'div',
          },
          rect: { left: 0, top: 0, width: 200, height: 80 },
        },
      })

      const res = await useCanvasStore.getState().applyElementPatch({
        projectId: 'proj-blocked',
        artboardId: 'ab-blocked',
        loc: 'src/App.tsx:10:5',
        patch: { text: 'Stale Optimistic', color: '#DC2626' },
      })

      expect(res.ok).toBe(false)
      expect(res.code).toBe('NON_TEXT_CONTAINER')

      // Store computed values must be rolled back to pre-patch snapshot
      const selectedAfter = useCanvasStore.getState().selectedElement
      expect(selectedAfter?.computed.text).toBe('AB')
      expect(selectedAfter?.computed.color).toBe('#111827')

      // No history entry or sourceRevision bump on blocked patch
      expect(useHistoryStore.getState().past).toHaveLength(0)
      expect(useCanvasStore.getState().sourceRevisions['ab-blocked']).toBeUndefined()

      // Corrective FLY_PATCH_ELEMENT + FLY_PATCH_COMMITTED(reverted: true) posted to iframe
      expect(iframePostMessage).toHaveBeenNthCalledWith(
        1,
        {
          type: 'FLY_PATCH_ELEMENT',
          loc: 'src/App.tsx:10:5',
          patch: { text: 'Stale Optimistic', color: '#DC2626' },
        },
        'http://127.0.0.1:43210',
      )
      expect(iframePostMessage).toHaveBeenNthCalledWith(
        2,
        {
          type: 'FLY_PATCH_ELEMENT',
          loc: 'src/App.tsx:10:5',
          patch: { text: 'AB', color: '#111827' },
        },
        'http://127.0.0.1:43210',
      )
      expect(iframePostMessage).toHaveBeenNthCalledWith(
        3,
        {
          type: 'FLY_PATCH_COMMITTED',
          prevLoc: 'src/App.tsx:10:5',
          nextLoc: 'src/App.tsx:10:5',
          artifactTier: 'app-runtime',
          hmrExpected: false,
          reverted: true,
        },
        'http://127.0.0.1:43210',
      )
    } finally {
      registerArtboardIframe('ab-blocked', null)
      setPreviewOrigin('')
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })
})
