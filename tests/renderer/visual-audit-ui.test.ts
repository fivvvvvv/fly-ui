import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerArtboardIframe, setPreviewOrigin } from '@renderer/features/canvas/iframeRegistry'
import { useAgentStore } from '@renderer/stores/useAgentStore'
import { useCanvasStore } from '@renderer/stores/useCanvasStore'
import { useProjectStore } from '@renderer/stores/useProjectStore'
import { useSettingsStore } from '@renderer/stores/useSettingsStore'
import { useWorkbenchStore } from '@renderer/stores/useWorkbenchStore'
import {
  canRunManualVisualAudit,
  deriveRunPillSummary,
  summarizeVisualAuditsHeader,
} from '@renderer/utils/runObservability'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { AppPreferences, VisualAuditSummary } from '@shared/types/domain'

function makeAuditSummary(overrides: Partial<VisualAuditSummary> = {}): VisualAuditSummary {
  return {
    artboardId: 'ab-1',
    artboardTitle: '首页',
    artboardTitleEn: 'Landing',
    viewportPreset: 'desktop',
    passed: true,
    status: 'passed',
    mode: 'manual_audit',
    visionStatus: 'used',
    maxRounds: 1,
    roundsExecuted: 1,
    rolledBack: false,
    metrics: {
      runtimeErrors: 0,
      compileErrors: 0,
      consoleErrors: 0,
      brokenImages: 0,
      failedResources: 0,
      overflowIssues: 0,
      truncationIssues: 0,
      overlapIssues: 0,
      zeroSizeElements: 0,
      blankScreen: false,
      readyTimedOut: false,
      hardFaultCount: 0,
    },
    issues: [],
    rounds: [],
    summary: '未检出明显缺陷',
    summaryEn: 'No visual defects detected',
    auditedAt: '2026-12-25T08:10:00.000Z',
    ...overrides,
  }
}

function makePreferences(overrides: Partial<AppPreferences> = {}): AppPreferences {
  return {
    theme: 'obsidian',
    themeExplicit: false,
    locale: 'zh',
    layout: 'dock',
    splitLeftWidth: 388,
    companionVisible: true,
    companionSpecies: 'swift',
    cdpAuditEnabled: true,
    cdpAuditMaxRounds: 1,
    trustMode: false,
    fastSkip: false,
    ...overrides,
  }
}

describe('Phase 5A T3 (#29) — useSettingsStore Visual Audit Preferences', () => {
  const prevWindow = (globalThis as { window?: unknown }).window

  beforeEach(() => {
    useSettingsStore.setState({
      preferences: makePreferences(),
    })
  })

  afterEach(() => {
    ;(globalThis as unknown as { window?: unknown }).window = prevWindow
  })

  it('persists cdpAuditEnabled and cdpAuditMaxRounds (clamped 0..3) via settings.setPreferences', async () => {
    const setPreferencesMock = vi.fn(async (patch: Partial<AppPreferences>) =>
      makePreferences({ ...useSettingsStore.getState().preferences, ...patch }),
    )
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        settings: {
          setPreferences: setPreferencesMock,
        },
      },
    }

    await useSettingsStore.getState().setCdpAuditEnabled(false)
    expect(setPreferencesMock).toHaveBeenCalledWith({ cdpAuditEnabled: false })
    expect(useSettingsStore.getState().preferences.cdpAuditEnabled).toBe(false)

    await useSettingsStore.getState().setCdpAuditEnabled(true)
    expect(setPreferencesMock).toHaveBeenCalledWith({ cdpAuditEnabled: true })
    expect(useSettingsStore.getState().preferences.cdpAuditEnabled).toBe(true)

    await useSettingsStore.getState().setCdpAuditMaxRounds(3)
    expect(setPreferencesMock).toHaveBeenCalledWith({ cdpAuditMaxRounds: 3 })
    expect(useSettingsStore.getState().preferences.cdpAuditMaxRounds).toBe(3)

    await useSettingsStore.getState().setCdpAuditMaxRounds(9)
    expect(setPreferencesMock).toHaveBeenCalledWith({ cdpAuditMaxRounds: 3 })
    expect(useSettingsStore.getState().preferences.cdpAuditMaxRounds).toBe(3)

    await useSettingsStore.getState().setCdpAuditMaxRounds(-2)
    expect(setPreferencesMock).toHaveBeenCalledWith({ cdpAuditMaxRounds: 0 })
    expect(useSettingsStore.getState().preferences.cdpAuditMaxRounds).toBe(0)
  })

  it('rolls back optimistic preference update and rethrows when settings IPC fails', async () => {
    const setPreferencesMock = vi.fn(async () => {
      throw new Error('FLY_INVALID_PAYLOAD: persistence unavailable')
    })
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        settings: {
          setPreferences: setPreferencesMock,
        },
      },
    }

    await expect(useSettingsStore.getState().setCdpAuditMaxRounds(2)).rejects.toThrow(
      'persistence unavailable',
    )
    expect(useSettingsStore.getState().preferences.cdpAuditMaxRounds).toBe(1)

    await expect(useSettingsStore.getState().setCdpAuditEnabled(false)).rejects.toThrow(
      'persistence unavailable',
    )
    expect(useSettingsStore.getState().preferences.cdpAuditEnabled).toBe(true)
  })
})

describe('Phase 5A T3 (#29) — useAgentStore Manual Visual Audit, Self-Heal & Race Guards', () => {
  const prevWindow = (globalThis as { window?: unknown }).window

  beforeEach(() => {
    useWorkbenchStore.setState({
      layout: 'dock',
      leftDrawerOpen: false,
      splitLeftOpen: true,
      toastMessage: null,
      companionMood: 'idle',
      companionBubble: '',
      flowScrollRequestSeq: 0,
      focusedRunId: null,
      hasUnreadFlowAlert: false,
      unreadAlertTone: 'none',
    })
    useAgentStore.setState({
      draftText: '',
      attachments: [],
      editingAttachmentId: null,
      messages: [],
      briefDraft: null,
      fastSkip: false,
      targetMode: 'new',
      activeRunId: null,
      activeRunTrace: null,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      activeTargetMode: null,
      expectedVariantCount: 1,
      lastCompletedAt: null,
      retryingRunId: null,
      isGenerating: false,
      cdpCapsuleOpen: false,
      pendingPermissions: [],
      runtimeProgress: null,
    })
    useSettingsStore.setState({
      preferences: makePreferences(),
    })
  })

  afterEach(() => {
    useWorkbenchStore.getState().clearEphemeralNotices()
    ;(globalThis as unknown as { window?: unknown }).window = prevWindow
  })

  it('starts manual runVisualAudit, reveals flow panel, and merges streamed multi-Variant visualAudits into Run Trace', async () => {
    const runVisualAuditMock = vi.fn(async () => ({ runId: 'run-va-1' }))
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          runVisualAudit: runVisualAuditMock,
        },
      },
    }

    const res = await useAgentStore.getState().runVisualAudit('proj-va', 'ab-1', 'tablet')
    expect(runVisualAuditMock).toHaveBeenCalledWith({
      projectId: 'proj-va',
      artboardId: 'ab-1',
      viewportPreset: 'tablet',
    })
    expect(res.runId).toBe('run-va-1')
    expect(useAgentStore.getState().isGenerating).toBe(true)
    expect(useAgentStore.getState().activeTargetMode).toBe('audit')
    expect(useAgentStore.getState().activeRunTrace?.stage).toBe('visual_audit')
    expect(useWorkbenchStore.getState().leftDrawerOpen).toBe(true)
    expect(useWorkbenchStore.getState().focusedRunId).toBe('run-va-1')

    const audit1 = makeAuditSummary({ artboardId: 'ab-1', viewportPreset: 'tablet' })
    const audit2 = makeAuditSummary({
      artboardId: 'ab-2',
      viewportPreset: 'tablet',
      status: 'warn',
      passed: false,
      issues: [
        {
          id: 'i-overflow',
          category: 'horizontal_overflow',
          severity: 'high',
          source: 'deterministic',
          message: '横向溢出 24px',
          messageEn: 'Horizontal overflow by 24px',
          loc: 'src/App.tsx:20:4',
          fixed: false,
        },
      ],
    })

    useAgentStore.getState().handleStreamEvent({
      runId: 'run-va-1',
      type: 'trace_update',
      stage: 'visual_audit',
      message: '已完成第 1 张 Artboard 视觉自检',
      messageEn: 'Completed Visual Audit for first Artboard',
      visualAudit: audit1,
    })

    useAgentStore.getState().handleStreamEvent({
      runId: 'run-va-1',
      type: 'complete',
      stage: 'visual_audit',
      badge: 'WARN',
      message: '视觉自检完成：检出 1 项待处理问题',
      messageEn: 'Visual Audit complete: 1 open issue found',
      visualAudits: [audit1, audit2],
    })

    const traceMsg = useAgentStore.getState().messages.find((m) => m.runId === 'run-va-1')
    expect(traceMsg).toBeDefined()
    expect(traceMsg?.visualAudits).toHaveLength(2)
    expect(traceMsg?.runTrace?.visualAudits).toHaveLength(2)
    expect(traceMsg?.runTrace?.visualAudit?.artboardId).toBe('ab-2')
    expect(useAgentStore.getState().isGenerating).toBe(false)
    expect(useWorkbenchStore.getState().companionMood).toBe('warn')
  })

  it('starts runVisualSelfHeal with sourceRunId, handles rollback WARN summary, and guards fast-fail / project-switch races', async () => {
    let resolveFastFail!: (v: { runId: string }) => void
    let resolveStaleHeal!: (v: { runId: string }) => void
    const runVisualAuditMock = vi.fn(
      () =>
        new Promise<{ runId: string }>((resolve) => {
          resolveFastFail = resolve
        }),
    )
    const runVisualSelfHealMock = vi
      .fn()
      .mockImplementationOnce(async () => ({ runId: 'run-heal-1' }))
      .mockImplementationOnce(
        () =>
          new Promise<{ runId: string }>((resolve) => {
            resolveStaleHeal = resolve
          }),
      )
    const getSessionMock = vi.fn(async () => ({
      schemaVersion: 1 as const,
      projectId: 'proj-other',
      activeSkillSlug: 'superdesign',
      briefDraft: null,
      updatedAt: '2026-12-25T08:15:00.000Z',
      messages: [
        {
          id: 'trace-persisted-va',
          runId: 'run-persisted-va',
          role: 'phase' as const,
          text: '视觉自检完成',
          textEn: 'Visual Audit complete',
          badge: 'DONE',
          visualAudit: makeAuditSummary({ artboardId: 'ab-restored' }),
          visualAudits: [makeAuditSummary({ artboardId: 'ab-restored' })],
          createdAt: '2026-12-25T08:15:00.000Z',
        },
      ],
    }))

    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          runVisualAudit: runVisualAuditMock,
          runVisualSelfHeal: runVisualSelfHealMock,
          getSession: getSessionMock,
        },
      },
    }

    // 1) Fast-failure race before runVisualAudit IPC resolves
    const pendingAudit = useAgentStore.getState().runVisualAudit('proj-va', 'ab-1', 'desktop')
    useAgentStore.getState().handleStreamEvent({
      runId: 'run-va-fast-err',
      type: 'error',
      stage: 'visual_audit',
      errorCode: ERROR_CODES.CDP_UNAVAILABLE,
      message: 'CDP Engine 不可用',
      messageEn: 'CDP Engine unavailable',
    })
    resolveFastFail({ runId: 'run-va-fast-err' })
    await pendingAudit
    expect(useAgentStore.getState().isGenerating).toBe(false)
    expect(useAgentStore.getState().activeRunId).toBeNull()

    // 2) Normal runVisualSelfHeal with sourceRunId and rollback WARN completion
    const healRes = await useAgentStore
      .getState()
      .runVisualSelfHeal('proj-va', 'ab-1', 'run-va-1', 'desktop')
    expect(runVisualSelfHealMock).toHaveBeenCalledWith({
      projectId: 'proj-va',
      artboardId: 'ab-1',
      sourceRunId: 'run-va-1',
      viewportPreset: 'desktop',
    })
    expect(healRes.runId).toBe('run-heal-1')

    useAgentStore.getState().handleStreamEvent({
      runId: 'run-heal-1',
      type: 'complete',
      stage: 'visual_audit',
      badge: 'WARN',
      message: '自愈引入回归，已自动回滚至前置 Snapshot',
      messageEn: 'Self-heal caused regression; rolled back to pre-heal Snapshot',
      visualAudit: makeAuditSummary({
        artboardId: 'ab-1',
        mode: 'manual_self_heal',
        passed: false,
        status: 'warn',
        rolledBack: true,
        rollbackSnapshotId: 'snap-before-heal',
        rollbackReason: '硬故障数从 1 上升至 2',
        rollbackReasonEn: 'Hard fault count rose from 1 to 2',
      }),
    })
    const healMsg = useAgentStore.getState().messages.find((m) => m.runId === 'run-heal-1')
    expect(healMsg?.visualAudit?.rolledBack).toBe(true)
    expect(healMsg?.runTrace?.visualAudit?.rollbackSnapshotId).toBe('snap-before-heal')
    expect(useAgentStore.getState().isGenerating).toBe(false)

    // 3) Stale runVisualSelfHeal IPC resolved after switching project via loadSession
    const staleHeal = useAgentStore
      .getState()
      .runVisualSelfHeal('proj-va', 'ab-1', 'run-va-1', 'desktop')
    await useAgentStore.getState().loadSession('proj-other')
    resolveStaleHeal({ runId: 'run-heal-stale' })
    await staleHeal

    expect(useAgentStore.getState().isGenerating).toBe(false)
    expect(useAgentStore.getState().activeRunId).toBeNull()
    expect(useAgentStore.getState().messages.some((m) => m.runId === 'run-heal-stale')).toBe(false)
    const restored = useAgentStore.getState().messages.find((m) => m.runId === 'run-persisted-va')
    expect(restored?.visualAudit?.artboardId).toBe('ab-restored')
    expect(restored?.visualAudits).toHaveLength(1)
  })

  it('surfaces IPC error on runVisualAudit without swallowing it', async () => {
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          runVisualAudit: vi.fn(async () => {
            throw new Error('CDP_TIMEOUT: offscreen ready timed out')
          }),
        },
      },
    }

    const res = await useAgentStore.getState().runVisualAudit('proj-va', 'ab-1')
    expect(res.runId).toBe('')
    expect(useAgentStore.getState().isGenerating).toBe(false)
    const errMsg = useAgentStore.getState().messages.find((m) => m.badge === 'ERROR')
    expect(errMsg?.runTrace?.stage).toBe('visual_audit')
    expect(errMsg?.text).toContain('CDP_TIMEOUT')
    expect(useWorkbenchStore.getState().companionMood).toBe('error')
  })

  it('blocks concurrent audit invocation while isGenerating=true and handles MODEL_NOT_CONFIGURED on self-heal', async () => {
    const auditMock = vi.fn(async () => ({ runId: 'should-not-run' }))
    const healMock = vi.fn(async () => ({
      runId: 'run-missing-key',
      code: ERROR_CODES.MODEL_NOT_CONFIGURED,
    }))
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          runVisualAudit: auditMock,
          runVisualSelfHeal: healMock,
        },
      },
    }

    useAgentStore.setState({ isGenerating: true, activeRunId: 'run-busy' })
    const blocked = await useAgentStore.getState().runVisualAudit('proj-va', 'ab-1')
    expect(blocked.runId).toBe('')
    expect(auditMock).not.toHaveBeenCalled()

    useAgentStore.setState({ isGenerating: false, activeRunId: null })
    const missingRes = await useAgentStore.getState().runVisualSelfHeal('proj-va', 'ab-1')
    expect(missingRes.code).toBe(ERROR_CODES.MODEL_NOT_CONFIGURED)
    expect(useAgentStore.getState().isGenerating).toBe(false)
    expect(useWorkbenchStore.getState().companionMood).toBe('warn')
  })

  it('prevents rapid double-click on runVisualAudit during IPC roundtrip and ignores foreign RUN_IN_PROGRESS error events without clearing the real active run', async () => {
    let resolveFirstAudit!: (val: { runId: string; code?: string }) => void
    const runVisualAuditMock = vi.fn(
      () =>
        new Promise<{ runId: string; code?: string }>((resolve) => {
          resolveFirstAudit = resolve
        }),
    )
    const sendPromptMock = vi.fn(async () => ({
      runId: 'run-rejected-busy',
      code: ERROR_CODES.RUN_IN_PROGRESS,
    }))

    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          runVisualAudit: runVisualAuditMock,
          sendPrompt: sendPromptMock,
        },
      },
    }

    // 1) Rapid synchronous double-click before first IPC resolves -> only ONE IPC fires
    const firstClick = useAgentStore.getState().runVisualAudit('proj-va', 'ab-1', 'desktop')
    const secondClick = useAgentStore.getState().runVisualAudit('proj-va', 'ab-1', 'desktop')

    const secondRes = await secondClick
    expect(secondRes.runId).toBe('')
    expect(secondRes.code).toBe(ERROR_CODES.RUN_IN_PROGRESS)
    expect(runVisualAuditMock).toHaveBeenCalledTimes(1)

    resolveFirstAudit({ runId: 'run-real-va-1' })
    const firstRes = await firstClick
    expect(firstRes.runId).toBe('run-real-va-1')
    expect(useAgentStore.getState().isGenerating).toBe(true)
    expect(useAgentStore.getState().activeRunId).toBe('run-real-va-1')
    expect(useAgentStore.getState().activeRunTrace?.runId).toBe('run-real-va-1')

    // 2) Foreign RUN_IN_PROGRESS stream error event must NOT clear the active run or set companion error mood
    useWorkbenchStore.getState().setCompanionMood('working', '正在自检')
    useAgentStore.getState().handleStreamEvent({
      runId: 'run-foreign-busy',
      type: 'error',
      errorCode: ERROR_CODES.RUN_IN_PROGRESS,
      badge: 'BUSY',
      message: '当前项目已有正在执行的 Visual Audit 任务',
      messageEn: 'Project already has an active Visual Audit run',
    })

    expect(useAgentStore.getState().isGenerating).toBe(true)
    expect(useAgentStore.getState().activeRunId).toBe('run-real-va-1')
    expect(useAgentStore.getState().activeRunTrace?.runId).toBe('run-real-va-1')
    expect(useWorkbenchStore.getState().companionMood).toBe('working')
    expect(useWorkbenchStore.getState().toastMessage).toContain('Visual Audit')
    expect(
      useAgentStore.getState().messages.some((m) => m.runId === 'run-foreign-busy'),
    ).toBe(false)

    // 3) Backend RUN_IN_PROGRESS return from sendPrompt when store appears idle must NOT flip isGenerating=true
    useAgentStore.setState({ isGenerating: false, activeRunId: null, activeRunTrace: null })
    const busyPromptRunId = await useAgentStore
      .getState()
      .sendPrompt('proj-va', 'Blocked prompt', true)
    expect(busyPromptRunId).toBe('run-rejected-busy')
    expect(useAgentStore.getState().isGenerating).toBe(false)
    expect(useAgentStore.getState().activeRunId).toBeNull()
  })
})

describe('Phase 5A T3 (#29) — useCanvasStore Cross-Layout Artboard Element Focus', () => {
  const prevWindow = (globalThis as { window?: unknown }).window

  beforeEach(() => {
    useWorkbenchStore.setState({
      layout: 'focus',
      skipNextAutoFit: false,
    })
    useProjectStore.setState({
      activeArtboardId: 'ab-other',
    })
    useCanvasStore.setState({
      interactArtboardId: 'ab-1',
      canvasToolMode: 'marquee',
      pendingSelectLocs: {},
      focusArtboardRequest: null,
    })
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        settings: {
          setPreferences: vi.fn(async () => makePreferences({ layout: 'dock' })),
        },
      },
    }
  })

  afterEach(() => {
    registerArtboardIframe('ab-1', null)
    setPreviewOrigin('')
    ;(globalThis as unknown as { window?: unknown }).window = prevWindow
  })

  it('switches from Dialogue Focus to Canvas Dock without autoFit override, exits Interact Mode, and sends FLY_SELECT_LOC with exact previewOrigin', () => {
    const postMessageSpy = vi.fn()
    setPreviewOrigin('http://127.0.0.1:45555')
    registerArtboardIframe('ab-1', {
      contentWindow: { postMessage: postMessageSpy },
    } as unknown as HTMLIFrameElement)

    useCanvasStore.getState().focusArtboardElement('ab-1', 'src/App.tsx:18:6')

    expect(useWorkbenchStore.getState().layout).toBe('dock')
    expect(useWorkbenchStore.getState().skipNextAutoFit).toBe(true)
    expect(useProjectStore.getState().activeArtboardId).toBe('ab-1')
    expect(useCanvasStore.getState().interactArtboardId).toBeNull()
    expect(useCanvasStore.getState().canvasToolMode).toBe('select')
    expect(useCanvasStore.getState().focusArtboardRequest).toMatchObject({
      artboardId: 'ab-1',
      loc: 'src/App.tsx:18:6',
    })

    expect(postMessageSpy).toHaveBeenCalledWith(
      { type: 'FLY_SET_MODE', mode: 'design' },
      'http://127.0.0.1:45555',
    )
    expect(postMessageSpy).toHaveBeenCalledWith(
      { type: 'FLY_SELECT_LOC', loc: 'src/App.tsx:18:6' },
      'http://127.0.0.1:45555',
    )
  })

  it('preserves Studio Split layout and queues pendingSelectLocs when target iframe is not yet mounted', () => {
    useWorkbenchStore.setState({ layout: 'split', skipNextAutoFit: false })
    useCanvasStore.setState({ interactArtboardId: null, canvasToolMode: 'select' })

    useCanvasStore.getState().focusArtboardElement('ab-unmounted', 'src/Hero.tsx:9:3')

    expect(useWorkbenchStore.getState().layout).toBe('split')
    expect(useProjectStore.getState().activeArtboardId).toBe('ab-unmounted')
    expect(useCanvasStore.getState().pendingSelectLocs['ab-unmounted']).toBe('src/Hero.tsx:9:3')
    expect(useCanvasStore.getState().focusArtboardRequest?.artboardId).toBe('ab-unmounted')
  })
})

describe('Phase 5A T3 (#29) — Visual Audit UI Eligibility & Aggregate Header Summary', () => {
  it('enables manual Visual Audit button only for static and app-runtime Artboards (excluding source-tree and Mounted Repo baseline)', () => {
    expect(canRunManualVisualAudit({ id: 'ab-static', artifactTier: 'static' })).toBe(true)
    expect(canRunManualVisualAudit({ id: 'ab-default', artifactTier: undefined })).toBe(true)
    expect(canRunManualVisualAudit({ id: 'ab-react', artifactTier: 'app-runtime' })).toBe(true)
    expect(canRunManualVisualAudit({ id: 'ab-src', artifactTier: 'source-tree' })).toBe(false)
    expect(canRunManualVisualAudit({ id: 'repo-baseline', artifactTier: 'app-runtime' })).toBe(false)
    expect(canRunManualVisualAudit({ id: 'repo-baseline-proj-1', artifactTier: 'static' })).toBe(false)
    expect(
      canRunManualVisualAudit({
        id: 'ab-proxy',
        artifactTier: 'static',
        previewPath: '/repo-proxy/proj-1/',
      }),
    ).toBe(false)
    expect(
      canRunManualVisualAudit({
        id: 'ab-valid',
        artifactTier: 'app-runtime',
        previewPath: '/artboard/proj-1/ab-valid/',
      }),
    ).toBe(true)
  })

  it('aggregates overall status, rounds, fixed/unresolved issue counts, and default-expand signal across single and multi-Variant audits', () => {
    const passedAudit = makeAuditSummary({
      artboardId: 'ab-1',
      mode: 'auto',
      status: 'passed',
      passed: true,
      roundsExecuted: 1,
      maxRounds: 2,
      issues: [],
    })
    const autoClean = summarizeVisualAuditsHeader([passedAudit])
    expect(autoClean.overallStatus).toBe('passed')
    expect(autoClean.totalIssues).toBe(0)
    expect(autoClean.fixedIssues).toBe(0)
    expect(autoClean.unresolvedIssues).toBe(0)
    expect(autoClean.shouldDefaultExpand).toBe(false)

    const healedAudit = makeAuditSummary({
      artboardId: 'ab-2',
      mode: 'auto',
      status: 'healed',
      passed: true,
      roundsExecuted: 2,
      maxRounds: 2,
      issues: [
        {
          id: 'iss-fixed',
          category: 'broken_image',
          severity: 'high',
          source: 'deterministic',
          message: '图片裂图已修复',
          messageEn: 'Broken image fixed',
          fixed: true,
        },
      ],
    })
    const rollbackAudit = makeAuditSummary({
      artboardId: 'ab-3',
      mode: 'manual_self_heal',
      status: 'warn',
      passed: false,
      rolledBack: true,
      visionStatus: 'degraded_no_vision',
      roundsExecuted: 1,
      maxRounds: 2,
      issues: [
        {
          id: 'iss-open',
          category: 'overlap',
          severity: 'medium',
          source: 'deterministic',
          message: '按钮文字与角标重叠',
          messageEn: 'Button label overlaps badge',
          loc: 'src/App.tsx:33:8',
          fixed: false,
        },
      ],
    })

    const combined = summarizeVisualAuditsHeader([passedAudit, healedAudit, rollbackAudit])
    expect(combined.overallStatus).toBe('warn')
    expect(combined.roundsExecuted).toBe(4)
    expect(combined.maxRounds).toBe(6)
    expect(combined.totalIssues).toBe(2)
    expect(combined.fixedIssues).toBe(1)
    expect(combined.unresolvedIssues).toBe(1)
    expect(combined.hasRollback).toBe(true)
    expect(combined.hasDegradedVision).toBe(true)
    expect(combined.shouldDefaultExpand).toBe(true)
  })

  it('shows bilingual Visual Audit completion label in Run Pill within 12s TTL and clears to null when idle', () => {
    const completedAt = Date.parse('2026-12-25T08:20:00.000Z')
    const vaMsg = {
      id: 'trace-va-done',
      runId: 'run-va-done',
      role: 'phase' as const,
      text: '视觉自检通过',
      textEn: 'Visual Audit passed',
      badge: 'DONE',
      runTrace: {
        runId: 'run-va-done',
        status: 'complete' as const,
        stage: 'visual_audit' as const,
        thinking: '',
        thinkingBytes: 0,
        steps: [],
        startedAt: '2026-12-25T08:19:55.000Z',
        finishedAt: '2026-12-25T08:20:00.000Z',
        visualAudit: makeAuditSummary(),
      },
    }

    const zhDone = deriveRunPillSummary({
      isGenerating: false,
      activeRunTrace: null,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      messages: [vaMsg],
      briefDraft: null,
      pendingPermissions: [],
      locale: 'zh',
      nowMs: completedAt + 3000,
      lastCompletedAt: completedAt,
    })
    expect(zhDone?.tone).toBe('done')
    expect(zhDone?.label).toBe('视觉自检完成')

    const enDone = deriveRunPillSummary({
      isGenerating: false,
      activeRunTrace: null,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      messages: [vaMsg],
      briefDraft: null,
      pendingPermissions: [],
      locale: 'en',
      nowMs: completedAt + 3000,
      lastCompletedAt: completedAt,
    })
    expect(enDone?.label).toBe('Visual Audit Complete')

    const expired = deriveRunPillSummary({
      isGenerating: false,
      activeRunTrace: null,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      messages: [vaMsg],
      briefDraft: null,
      pendingPermissions: [],
      locale: 'en',
      nowMs: completedAt + 13_000,
      lastCompletedAt: completedAt,
    })
    expect(expired).toBeNull()
  })
})
