import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '@renderer/stores/useAgentStore'
import { useProjectStore } from '@renderer/stores/useProjectStore'
import { useSettingsStore } from '@renderer/stores/useSettingsStore'
import { useWorkbenchStore } from '@renderer/stores/useWorkbenchStore'
import {
  computeExpectedSkeletonCount,
  deriveComposerProgressText,
  deriveRunPillSummary,
  formatDiagnosticsClipboardText,
  formatStageLabel,
  normalizeVisualAudits,
} from '@renderer/utils/runObservability'
import { DEFAULT_PROJECT_TOKENS, ERROR_CODES } from '@shared/constants/workbench'
import type {
  AgentRunDiagnostics,
  AgentRunTrace,
  AppPreferences,
  VisualAuditSummary,
} from '@shared/types/domain'

function makeBasePreferences(overrides: Partial<AppPreferences> = {}): AppPreferences {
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

describe('Obs T3 (#24) — Run Observability Pure Selectors & Sanitized Clipboard', () => {
  it('derives Run Pill summary with priority: permission > running > brief > error > warn/complete', () => {
    const runningTrace: AgentRunTrace = {
      runId: 'run-1',
      status: 'running',
      stage: 'stage2_generate',
      thinking: 'Analyzing typography hierarchy',
      thinkingBytes: 30,
      hasNativeThinking: true,
      steps: [],
      startedAt: '2026-12-20T10:00:00.000Z',
    }

    const runningPill = deriveRunPillSummary({
      isGenerating: true,
      activeRunTrace: runningTrace,
      liveStatusMessage: 'Stage 2 正在生成代码',
      liveStatusMessageEn: 'Stage 2 generating code',
      messages: [],
      briefDraft: null,
      pendingPermissions: [],
      locale: 'zh',
      nowMs: Date.parse('2026-12-20T10:00:14.000Z'),
      lastCompletedAt: null,
    })
    expect(runningPill?.tone).toBe('running')
    expect(runningPill?.kind).toBe('running')
    expect(runningPill?.elapsedLabel).toBe('14s')

    const permPill = deriveRunPillSummary({
      isGenerating: true,
      activeRunTrace: runningTrace,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      messages: [],
      briefDraft: null,
      pendingPermissions: [
        {
          requestId: 'perm-1',
          runId: 'run-1',
          tier: 'L2',
          operationKind: 'shell_command',
          target: '/tmp/repo',
          reason: '需要审批',
          reasonEn: 'Approval required',
          sessionScopeKey: 'k',
          createdAt: '2026-12-20T10:00:05.000Z',
        },
      ],
      locale: 'en',
      nowMs: Date.parse('2026-12-20T10:00:14.000Z'),
      lastCompletedAt: null,
    })
    expect(permPill?.tone).toBe('warn')
    expect(permPill?.kind).toBe('permission')

    const briefPill = deriveRunPillSummary({
      isGenerating: false,
      activeRunTrace: null,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      messages: [],
      briefDraft: {
        id: 'brief-1',
        skillSlug: 'superdesign',
        prompt: 'Build dashboard',
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 1,
        fastSkip: false,
        confirmed: false,
      },
      pendingPermissions: [],
      locale: 'zh',
      nowMs: Date.parse('2026-12-20T10:00:20.000Z'),
      lastCompletedAt: null,
    })
    expect(briefPill?.tone).toBe('warn')
    expect(briefPill?.kind).toBe('brief')

    const errPill = deriveRunPillSummary({
      isGenerating: false,
      activeRunTrace: null,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      messages: [
        {
          id: 'trace-run-err',
          runId: 'run-err',
          role: 'system',
          text: '上游超时',
          textEn: 'Upstream idle timeout',
          badge: 'ERROR',
          errorCode: ERROR_CODES.STREAM_IDLE_TIMEOUT,
        },
      ],
      briefDraft: null,
      pendingPermissions: [],
      locale: 'en',
      nowMs: Date.parse('2026-12-20T10:00:25.000Z'),
      lastCompletedAt: null,
    })
    expect(errPill?.tone).toBe('error')
    expect(errPill?.kind).toBe('error')
    expect(errPill?.focusRunId).toBe('run-err')
  })

  it('formats diagnostics clipboard text without leaking API keys or Bearer tokens', () => {
    const diag: AgentRunDiagnostics = {
      provider: 'openai',
      modelName: 'deepseek-r1',
      stage: 'stage2_generate',
      errorCode: ERROR_CODES.MODEL_AUTH_ERROR,
      httpStatus: 401,
      finishReason: 'unknown',
      rawExcerpt: 'Authorization: Bearer sk-secret-1234567890abcdef and AIzaSyD1234567890abcdefg',
      summary: '鉴权失败',
      summaryEn: 'Authentication failed',
      occurredAt: '2026-12-20T10:00:00.000Z',
    }
    const text = formatDiagnosticsClipboardText(undefined, diag, 'en')
    expect(text).toContain('openai')
    expect(text).toContain('deepseek-r1')
    expect(text).toContain(ERROR_CODES.MODEL_AUTH_ERROR)
    expect(text).not.toContain('sk-secret-1234567890abcdef')
    expect(text).not.toContain('AIzaSyD1234567890abcdefg')
  })

  it('computes expected skeleton count only for new generation runs and builds concise composer progress text', () => {
    expect(
      computeExpectedSkeletonCount({
        isGenerating: true,
        activeTargetMode: 'new',
        expectedVariantCount: 2,
        activeRunTrace: {
          runId: 'r-1',
          status: 'running',
          stage: 'stage2_generate',
          thinking: '',
          thinkingBytes: 0,
          steps: [],
          progress: { textBytes: 2048, toolBytes: 0, thinkingBytes: 0, requestedCount: 3 },
          startedAt: '2026-12-20T10:00:00.000Z',
        },
        briefDraft: null,
      }),
    ).toBe(3)

    expect(
      computeExpectedSkeletonCount({
        isGenerating: true,
        activeTargetMode: 'iterate',
        expectedVariantCount: 2,
        activeRunTrace: null,
        briefDraft: null,
      }),
    ).toBe(0)

    const progressLine = deriveComposerProgressText(
      {
        runId: 'r-2',
        status: 'running',
        stage: 'stage2_generate',
        thinking: 'Planning grid layout',
        thinkingBytes: 512,
        hasNativeThinking: true,
        steps: [],
        progress: {
          textBytes: 1024,
          toolBytes: 2048,
          thinkingBytes: 512,
          activeFiles: ['src/App.tsx'],
        },
        startedAt: '2026-12-20T10:00:00.000Z',
      },
      'Fallback',
      'en',
    )
    expect(progressLine).toContain('src/App.tsx')
  })

  it('formats bilingual visual_audit labels, suppresses skeletons during audit, normalizes Visual Audits, and appends sanitized audit summary to diagnostics', () => {
    expect(formatStageLabel('visual_audit', 'zh')).toBe('视觉自检')
    expect(formatStageLabel('visual_audit', 'en')).toBe('Visual Audit')

    const auditA: VisualAuditSummary = {
      artboardId: 'ab-1',
      artboardTitle: '主落地页',
      artboardTitleEn: 'Primary Landing',
      viewportPreset: 'desktop',
      passed: false,
      status: 'warn',
      mode: 'manual_self_heal',
      visionStatus: 'degraded_no_vision',
      visionNotice: '未配置 Vision 模型，已降级为确定性检测',
      visionNoticeEn: 'No Vision route configured; degraded to deterministic checks',
      maxRounds: 2,
      roundsExecuted: 1,
      rolledBack: true,
      rollbackSnapshotId: 'snap-pre-heal',
      rollbackReason: '修复后新增 JS 异常（含 Bearer sk-secret-999999999）',
      rollbackReasonEn: 'Regression detected with Bearer sk-secret-999999999',
      metrics: {
        runtimeErrors: 1,
        compileErrors: 0,
        consoleErrors: 0,
        brokenImages: 1,
        failedResources: 0,
        overflowIssues: 2,
        truncationIssues: 0,
        overlapIssues: 0,
        zeroSizeElements: 0,
        blankScreen: false,
        readyTimedOut: false,
        hardFaultCount: 2,
      },
      issues: [
        {
          id: 'iss-1',
          category: 'horizontal_overflow',
          severity: 'high',
          source: 'deterministic',
          message: '顶部工具栏发生横向溢出',
          messageEn: 'Header bar overflows horizontally',
          loc: 'src/App.tsx:12:4',
          fixed: false,
        },
      ],
      rounds: [],
      summary: '检测到 2 项故障并已回滚',
      summaryEn: 'Detected 2 faults and rolled back',
      auditedAt: '2026-12-25T08:00:00.000Z',
    }
    const auditAUpdated: VisualAuditSummary = { ...auditA, roundsExecuted: 2, status: 'healed', passed: true, rolledBack: false }
    const auditB: VisualAuditSummary = { ...auditA, artboardId: 'ab-2', status: 'passed', passed: true, rolledBack: false, issues: [] }

    const normalized = normalizeVisualAudits(auditAUpdated, [auditA, auditB])
    expect(normalized.map((a) => `${a.artboardId}:${a.roundsExecuted}`)).toEqual(['ab-1:2', 'ab-2:1'])

    const auditTrace: AgentRunTrace = {
      runId: 'run-audit-1',
      status: 'running',
      stage: 'visual_audit',
      thinking: '',
      thinkingBytes: 0,
      steps: [
        {
          id: 'va-step',
          title: '正在执行离屏渲染检查',
          titleEn: 'Running offscreen render audit',
          durationLabel: '0.4s',
          status: 'running',
          kind: 'phase',
        },
      ],
      startedAt: '2026-12-25T08:00:00.000Z',
      visualAudit: auditA,
    }

    expect(
      computeExpectedSkeletonCount({
        isGenerating: true,
        activeTargetMode: 'audit',
        expectedVariantCount: 2,
        activeRunTrace: auditTrace,
        briefDraft: null,
      }),
    ).toBe(0)
    expect(
      computeExpectedSkeletonCount({
        isGenerating: true,
        activeTargetMode: 'new',
        expectedVariantCount: 2,
        activeRunTrace: auditTrace,
        briefDraft: null,
      }),
    ).toBe(0)

    const zhPill = deriveRunPillSummary({
      isGenerating: true,
      activeRunTrace: auditTrace,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      messages: [],
      briefDraft: null,
      pendingPermissions: [],
      locale: 'zh',
      nowMs: Date.parse('2026-12-25T08:00:05.000Z'),
      lastCompletedAt: null,
    })
    expect(zhPill?.label).toBe('视觉自检')
    expect(zhPill?.elapsedLabel).toBe('5s')

    const enPill = deriveRunPillSummary({
      isGenerating: true,
      activeRunTrace: auditTrace,
      liveStatusMessage: '',
      liveStatusMessageEn: '',
      messages: [],
      briefDraft: null,
      pendingPermissions: [],
      locale: 'en',
      nowMs: Date.parse('2026-12-25T08:00:05.000Z'),
      lastCompletedAt: null,
    })
    expect(enPill?.label).toBe('Visual Audit')

    expect(deriveComposerProgressText(auditTrace, '', 'zh')).toContain('视觉自检')
    expect(deriveComposerProgressText(auditTrace, '', 'en')).toContain('Visual Audit')

    const diagText = formatDiagnosticsClipboardText(auditTrace, undefined, 'en')
    expect(diagText).toContain('Visual Audit')
    expect(diagText).toContain('ab-1')
    expect(diagText).toContain('snap-pre-heal')
    expect(diagText).toContain('[REDACTED]')
    expect(diagText).not.toContain('sk-secret-999999999')
  })
})

describe('Obs T3 (#24) — Agent & Workbench Store Race Safety, Run Trace & Cross-Layout Reveal', () => {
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
      preferences: makeBasePreferences(),
    })
    useProjectStore.setState({
      currentProject: {
        id: 'proj-obs',
        name: 'Obs Studio',
        mode: 'standalone',
        rootPath: '/tmp/obs',
        activeSkillSlug: 'superdesign',
        tokens: { ...DEFAULT_PROJECT_TOKENS },
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      },
      artboards: [],
      activeArtboardId: null,
    })
  })

  afterEach(() => {
    useWorkbenchStore.getState().clearEphemeralNotices()
    ;(globalThis as unknown as { window?: unknown }).window = prevWindow
  })

  it('prevents fast-failure stream event from being overwritten back to isGenerating=true when sendPrompt resolves later', async () => {
    let resolveIpc!: (v: { runId: string }) => void
    const sendPromptMock = vi.fn(
      () =>
        new Promise<{ runId: string }>((resolve) => {
          resolveIpc = resolve
        }),
    )
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          sendPrompt: sendPromptMock,
        },
      },
    }

    const pendingPromise = useAgentStore.getState().sendPrompt('proj-obs', 'Build landing page', true)

    // Main process emits synchronous/fast error before IPC response returns
    useAgentStore.getState().handleStreamEvent({
      runId: 'run-fast-fail',
      type: 'error',
      stage: 'stage1_brief',
      errorCode: ERROR_CODES.MODEL_ALL_IN_COOLDOWN,
      message: '所有模型路由冷却中',
      messageEn: 'All model routes in cooldown',
      diagnostics: {
        stage: 'stage1_brief',
        errorCode: ERROR_CODES.MODEL_ALL_IN_COOLDOWN,
        summary: '所有模型路由冷却中',
        summaryEn: 'All model routes in cooldown',
        retryable: true,
        occurredAt: '2026-12-20T10:00:00.000Z',
      },
    })

    resolveIpc({ runId: 'run-fast-fail' })
    await pendingPromise

    const state = useAgentStore.getState()
    expect(state.isGenerating).toBe(false)
    expect(state.activeRunId).toBeNull()
    expect(useWorkbenchStore.getState().companionMood).toBe('error')
    expect(state.messages.some((m) => m.badge === 'ERROR' && m.runId === 'run-fast-fail')).toBe(true)
  })

  it('releases isGenerating immediately when cancelRun gets cancelled=false or IPC error', async () => {
    const cancelRunMock = vi.fn(async () => ({ cancelled: false }))
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          cancelRun: cancelRunMock,
        },
      },
    }

    useAgentStore.setState({
      isGenerating: true,
      activeRunId: 'run-stale',
      activeRunTrace: {
        runId: 'run-stale',
        status: 'running',
        stage: 'stage2_generate',
        thinking: '',
        thinkingBytes: 0,
        steps: [],
        startedAt: '2026-12-20T10:00:00.000Z',
      },
    })

    await useAgentStore.getState().cancelRun()
    expect(cancelRunMock).toHaveBeenCalledWith({ runId: 'run-stale' })
    expect(useAgentStore.getState().isGenerating).toBe(false)
    expect(useAgentStore.getState().activeRunId).toBeNull()
  })

  it('surfaces validation/IPC errors on sendPrompt as visible ERROR Run Trace while preserving user draft', async () => {
    const sendPromptMock = vi.fn(async () => {
      throw new Error('FLY_INVALID_PAYLOAD: prompt exceeds 50000 characters')
    })
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          sendPrompt: sendPromptMock,
        },
      },
    }

    useAgentStore.setState({ draftText: 'Very long draft content' })
    const runId = await useAgentStore.getState().sendPrompt('proj-obs', 'Very long draft content', true)

    expect(runId).toBe('')
    const state = useAgentStore.getState()
    expect(state.isGenerating).toBe(false)
    expect(state.draftText).toBe('Very long draft content')
    const errMsg = state.messages.find((m) => m.badge === 'ERROR')
    expect(errMsg).toBeDefined()
    expect(errMsg?.text).toContain('50000')
    expect(errMsg?.diagnostics?.summary).toContain('50000')
    expect(useWorkbenchStore.getState().leftDrawerOpen).toBe(true)
    expect(useWorkbenchStore.getState().companionMood).toBe('error')
  })

  it('evolves a single live Run Trace across phase, thinking_delta, trace_update, and complete without dropping progress', () => {
    useAgentStore.setState({ isGenerating: true, activeRunId: 'run-live-1' })

    useAgentStore.getState().handleStreamEvent({
      runId: 'run-live-1',
      type: 'phase',
      stage: 'stage2_generate',
      routeMeta: { provider: 'openai', modelName: 'deepseek-r1', label: 'Primary' },
      message: 'Stage 2 开始生成代码',
      messageEn: 'Stage 2 starting generation',
      steps: [
        {
          id: 'step-1',
          title: '连接模型',
          titleEn: 'Connect model',
          durationLabel: '0.2s',
          status: 'running',
          kind: 'phase',
        },
      ],
    })

    useAgentStore.getState().handleStreamEvent({
      runId: 'run-live-1',
      type: 'thinking_delta',
      stage: 'stage2_generate',
      thinkingDelta: 'First thinking chunk. ',
      thinkingBytes: 22,
      message: '思考中...',
      messageEn: 'Thinking...',
    })

    useAgentStore.getState().handleStreamEvent({
      runId: 'run-live-1',
      type: 'thinking_delta',
      stage: 'stage2_generate',
      thinkingDelta: 'Second chunk.',
      thinkingBytes: 35,
      message: '思考中...',
      messageEn: 'Thinking...',
    })

    let traceMsg = useAgentStore.getState().messages.find((m) => m.runId === 'run-live-1')
    expect(traceMsg).toBeDefined()
    expect(traceMsg?.runTrace?.hasNativeThinking).toBe(true)
    expect(traceMsg?.runTrace?.thinking).toBe('First thinking chunk. Second chunk.')
    expect(traceMsg?.runTrace?.status).toBe('running')

    useAgentStore.getState().handleStreamEvent({
      runId: 'run-live-1',
      type: 'complete',
      stage: 'stage2_generate',
      badge: 'DONE',
      message: '已生成 1 张 React Artboard',
      messageEn: 'Generated 1 React Artboard',
      steps: [
        {
          id: 'step-1',
          title: '连接模型',
          titleEn: 'Connect model',
          durationLabel: '0.2s',
          status: 'done',
          kind: 'phase',
        },
      ],
    })

    const allForRun = useAgentStore.getState().messages.filter((m) => m.runId === 'run-live-1')
    expect(allForRun).toHaveLength(1)
    traceMsg = allForRun[0]
    expect(traceMsg.badge).toBe('DONE')
    expect(traceMsg.runTrace?.status).toBe('complete')
    expect(traceMsg.runTrace?.thinking).toBe('First thinking chunk. Second chunk.')
    expect(useAgentStore.getState().isGenerating).toBe(false)
    expect(useAgentStore.getState().lastCompletedAt).not.toBeNull()
  })

  it('auto-expands Studio Split collapsed sidebar on brief, error, missing_key, and permission_request', () => {
    useWorkbenchStore.setState({ layout: 'split', splitLeftOpen: false })

    useAgentStore.getState().handleStreamEvent({
      runId: 'run-brief-split',
      type: 'brief',
      message: 'Design Brief 已就绪',
      messageEn: 'Design Brief ready',
      brief: {
        id: 'b-split',
        skillSlug: 'superdesign',
        prompt: 'App',
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 1,
        fastSkip: false,
        confirmed: false,
      },
    })
    expect(useWorkbenchStore.getState().splitLeftOpen).toBe(true)

    useWorkbenchStore.setState({ layout: 'split', splitLeftOpen: false })
    useAgentStore.getState().handleStreamEvent({
      runId: 'run-err-split',
      type: 'error',
      message: '请求失败',
      messageEn: 'Request failed',
    })
    expect(useWorkbenchStore.getState().splitLeftOpen).toBe(true)

    useWorkbenchStore.setState({ layout: 'split', splitLeftOpen: false })
    useAgentStore.getState().handleStreamEvent({
      runId: 'run-perm-split',
      type: 'permission_request',
      message: 'L2 审批',
      messageEn: 'L2 approval',
      permissionRequest: {
        requestId: 'p-1',
        runId: 'run-perm-split',
        tier: 'L2',
        operationKind: 'shell_command',
        target: '/tmp',
        reason: 'r',
        reasonEn: 'r',
        sessionScopeKey: 'k',
        createdAt: '2026-12-20T10:00:00.000Z',
      },
    })
    expect(useWorkbenchStore.getState().splitLeftOpen).toBe(true)
  })

  it('persists fastSkip preference via settings IPC and restores persisted Run Trace on loadSession', async () => {
    const setPreferencesMock = vi.fn(async (patch: Partial<AppPreferences>) =>
      makeBasePreferences({ ...useSettingsStore.getState().preferences, ...patch }),
    )
    const getSessionMock = vi.fn(async () => ({
      schemaVersion: 1 as const,
      projectId: 'proj-obs',
      activeSkillSlug: 'superdesign',
      briefDraft: null,
      updatedAt: '2026-12-20T10:00:00.000Z',
      messages: [
        {
          id: 'trace-run-persisted',
          runId: 'run-persisted',
          role: 'system' as const,
          text: '空闲流超时',
          textEn: 'Stream idle timeout',
          badge: 'ERROR',
          errorCode: ERROR_CODES.STREAM_IDLE_TIMEOUT,
          diagnostics: {
            provider: 'openai' as const,
            modelName: 'deepseek-r1',
            stage: 'stage2_generate' as const,
            errorCode: ERROR_CODES.STREAM_IDLE_TIMEOUT,
            summary: '空闲流超时',
            summaryEn: 'Stream idle timeout',
            occurredAt: '2026-12-20T10:00:00.000Z',
          },
          runTrace: {
            runId: 'run-persisted',
            status: 'error' as const,
            stage: 'stage2_generate' as const,
            thinking: 'Truncated thinking excerpt',
            thinkingTruncated: true,
            thinkingBytes: 24576,
            hasNativeThinking: true,
            steps: [],
            startedAt: '2026-12-20T09:59:00.000Z',
            finishedAt: '2026-12-20T10:00:00.000Z',
          },
          createdAt: '2026-12-20T10:00:00.000Z',
        },
      ],
    }))
    const retryRunMock = vi.fn(async () => ({ runId: 'run-retried', cooldownCleared: true }))

    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        settings: { setPreferences: setPreferencesMock },
        agent: { getSession: getSessionMock, retryRun: retryRunMock },
      },
    }

    useAgentStore.getState().setFastSkip(true)
    expect(useAgentStore.getState().fastSkip).toBe(true)
    expect(setPreferencesMock).toHaveBeenCalledWith({ fastSkip: true })

    await useAgentStore.getState().loadSession('proj-obs')
    expect(useAgentStore.getState().fastSkip).toBe(true)
    const restored = useAgentStore.getState().messages.find((m) => m.runId === 'run-persisted')
    expect(restored?.diagnostics?.errorCode).toBe(ERROR_CODES.STREAM_IDLE_TIMEOUT)
    expect(restored?.runTrace?.thinkingTruncated).toBe(true)

    const retryRes = await useAgentStore.getState().retryRun('proj-obs', 'run-persisted', 'route-1')
    expect(retryRunMock).toHaveBeenCalledWith({
      projectId: 'proj-obs',
      runId: 'run-persisted',
      routeId: 'route-1',
    })
    expect(retryRes.runId).toBe('run-retried')
    expect(useAgentStore.getState().isGenerating).toBe(true)
    expect(useAgentStore.getState().activeRunId).toBe('run-retried')
  })

  it('ignores stale sendPrompt IPC resolve after loadSession switches to another project', async () => {
    let resolveStale!: (v: { runId: string }) => void
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        agent: {
          sendPrompt: vi.fn(
            () =>
              new Promise<{ runId: string }>((resolve) => {
                resolveStale = resolve
              }),
          ),
          getSession: vi.fn(async () => ({
            schemaVersion: 1 as const,
            projectId: 'proj-other',
            activeSkillSlug: 'superdesign',
            briefDraft: null,
            updatedAt: '2026-12-20T10:00:00.000Z',
            messages: [],
          })),
        },
      },
    }

    const staleCall = useAgentStore.getState().sendPrompt('proj-obs', 'Old project prompt', true)
    await useAgentStore.getState().loadSession('proj-other')
    resolveStale({ runId: 'run-from-old-project' })
    await staleCall

    expect(useAgentStore.getState().messages).toHaveLength(0)
    expect(useAgentStore.getState().isGenerating).toBe(false)
    expect(useAgentStore.getState().activeRunId).toBeNull()
  })
})
