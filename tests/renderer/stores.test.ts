import { describe, expect, it, vi } from 'vitest'
import { registerArtboardIframe, setPreviewOrigin } from '@renderer/features/canvas/iframeRegistry'
import { useAgentStore } from '@renderer/stores/useAgentStore'
import { useProjectStore } from '@renderer/stores/useProjectStore'
import { DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import type { Artboard, ProjectMeta } from '@shared/types/domain'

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
