import { create } from 'zustand'
import { ERROR_CODES, type ViewportPreset } from '@shared/constants/workbench'
import type {
  AgentPhaseStep,
  AgentRunDiagnostics,
  AgentRunStage,
  AgentRunTrace,
  AgentStreamEvent,
  AgentStreamFailoverMeta,
  DesignBriefDraft,
  PermissionDecision,
  PermissionOperationKind,
  PermissionPromptRequest,
  PromptAttachmentInput,
  PythonRuntimeProgress,
  RegionSelectionSummary,
  VisualAuditSummary,
} from '@shared/types/domain'
import {
  reduceSandboxStreamOverlay,
  removePendingPermissionById,
} from '@shared/utils/agentPermissions'
import i18n from '../i18n'
import { formatStageLabel, mergeVisualAuditLists } from '../utils/runObservability'
import { useProjectStore } from './useProjectStore'
import { useSettingsStore } from './useSettingsStore'
import { useWorkbenchStore } from './useWorkbenchStore'

export interface PromptAttachmentChip {
  id: string
  kind: 'prd' | 'file' | 'image'
  label: string
  content: string
  previewDataUrl?: string
}

export interface ChatFeedItem {
  id: string
  runId?: string
  role: 'user' | 'phase' | 'system' | 'failover' | 'permission' | 'missing_key'
  text: string
  textEn?: string
  i18nKey?: string
  steps?: AgentPhaseStep[]
  badge?: string
  attachmentLabels?: string[]
  failover?: AgentStreamFailoverMeta
  permission?: {
    requestId: string
    operationKind: PermissionOperationKind
    target: string
    decision?: PermissionDecision
  }
  errorCode?: string
  diagnostics?: AgentRunDiagnostics
  runTrace?: AgentRunTrace
  brief?: DesignBriefDraft
  visualAudit?: VisualAuditSummary
  visualAudits?: VisualAuditSummary[]
  isLiveTrace?: boolean
}

function toAttachmentInput(chip: PromptAttachmentChip): PromptAttachmentInput {
  let mimeType: string | undefined
  let dataBase64: string | undefined
  if (chip.kind === 'image' && chip.previewDataUrl) {
    const m = /^data:([^;]+);base64,(.+)$/.exec(chip.previewDataUrl)
    if (m) {
      mimeType = m[1]
      dataBase64 = m[2]
    }
  }
  return {
    id: chip.id,
    kind: chip.kind,
    label: chip.label,
    content: chip.content,
    ...(mimeType ? { mimeType } : {}),
    ...(dataBase64 ? { dataBase64 } : {}),
  }
}

const MAX_SETTLED_RUN_IDS = 120
const settledRunIds = new Set<string>()
const seenStreamRunIds = new Set<string>()

function markRunSettled(runId: string | undefined): void {
  if (!runId) return
  settledRunIds.add(runId)
  if (settledRunIds.size > MAX_SETTLED_RUN_IDS) {
    const oldest = settledRunIds.values().next().value
    if (oldest) settledRunIds.delete(oldest)
  }
}

function markRunStreamSeen(runId: string | undefined): void {
  if (!runId) return
  seenStreamRunIds.add(runId)
  if (seenStreamRunIds.size > MAX_SETTLED_RUN_IDS) {
    const oldest = seenStreamRunIds.values().next().value
    if (oldest) seenStreamRunIds.delete(oldest)
  }
}

function mergeRunTraceFromEvent(
  prev: AgentRunTrace | undefined,
  ev: AgentStreamEvent,
  nextStatus?: AgentRunTrace['status'],
): AgentRunTrace {
  const nowIso = new Date().toISOString()
  const base: AgentRunTrace = prev
    ? { ...prev }
    : {
        runId: ev.runId,
        status: nextStatus ?? 'running',
        stage: ev.stage ?? ev.trace?.stage ?? 'idle',
        thinking: '',
        thinkingBytes: 0,
        steps: [],
        startedAt: ev.trace?.startedAt ?? nowIso,
      }

  const incoming = ev.trace
  let thinking = base.thinking
  if (ev.type === 'thinking_delta' && ev.thinkingDelta) {
    thinking += ev.thinkingDelta
  } else if (incoming?.thinking && incoming.thinking.length >= thinking.length) {
    thinking = incoming.thinking
  }

  const thinkingBytes = Math.max(
    base.thinkingBytes,
    ev.thinkingBytes ?? 0,
    incoming?.thinkingBytes ?? 0,
    thinking.length,
  )

  const hasNativeThinking =
    Boolean(base.hasNativeThinking) ||
    Boolean(incoming?.hasNativeThinking) ||
    ev.type === 'thinking_delta' ||
    thinking.trim().length > 0

  const steps =
    incoming?.steps && incoming.steps.length > 0
      ? incoming.steps
      : ev.steps && ev.steps.length > 0
        ? ev.steps
        : base.steps

  const status = nextStatus ?? incoming?.status ?? base.status
  const finishedAt =
    incoming?.finishedAt ??
    (status !== 'running' && status !== 'awaiting_permission'
      ? (base.finishedAt ?? nowIso)
      : base.finishedAt)
  const durationMs =
    incoming?.durationMs ??
    (finishedAt
      ? Math.max(0, Date.parse(finishedAt) - Date.parse(incoming?.startedAt ?? base.startedAt))
      : undefined)

  const mergedVisualAudits = mergeVisualAuditLists(
    base.visualAudits,
    base.visualAudit,
    incoming?.visualAudits,
    incoming?.visualAudit,
    ev.visualAudits,
    ev.visualAudit,
  )
  const latestVisualAudit =
    ev.visualAudit ??
    incoming?.visualAudit ??
    (mergedVisualAudits.length > 0
      ? mergedVisualAudits[mergedVisualAudits.length - 1]
      : base.visualAudit)

  return {
    ...base,
    ...(incoming ?? {}),
    runId: ev.runId,
    status,
    stage: ev.stage ?? incoming?.stage ?? base.stage,
    routeMeta: ev.routeMeta ?? incoming?.routeMeta ?? base.routeMeta,
    thinking,
    thinkingTruncated: incoming?.thinkingTruncated ?? base.thinkingTruncated,
    thinkingBytes,
    hasNativeThinking,
    steps,
    progress: ev.progress ?? incoming?.progress ?? base.progress,
    diagnostics: ev.diagnostics ?? incoming?.diagnostics ?? base.diagnostics,
    brief: ev.brief ?? incoming?.brief ?? base.brief,
    ...(latestVisualAudit ? { visualAudit: latestVisualAudit } : {}),
    ...(mergedVisualAudits.length > 0 ? { visualAudits: mergedVisualAudits } : {}),
    startedAt: incoming?.startedAt ?? base.startedAt,
    ...(finishedAt ? { finishedAt } : {}),
    ...(typeof durationMs === 'number' && Number.isFinite(durationMs) ? { durationMs } : {}),
  }
}

function upsertRunTraceMessage(
  messages: ChatFeedItem[],
  runId: string,
  buildItem: (existing?: ChatFeedItem) => ChatFeedItem,
): ChatFeedItem[] {
  const idx = messages.findIndex(
    (m) =>
      m.role !== 'user' &&
      m.role !== 'failover' &&
      m.role !== 'permission' &&
      (m.runId === runId || m.id === `trace-${runId}` || m.id === `phase-${runId}`),
  )
  if (idx >= 0) {
    const next = [...messages]
    next[idx] = buildItem(messages[idx])
    return next
  }
  return [...messages, buildItem(undefined)]
}

function buildClientErrorMessage(params: {
  id: string
  runId?: string
  stage: AgentRunStage
  rawError: unknown
  summaryPrefixZh: string
  summaryPrefixEn: string
}): { item: ChatFeedItem; displayText: string } {
  const raw = params.rawError instanceof Error ? params.rawError.message : String(params.rawError)
  const codeMatch = /\b(FLY_[A-Z0-9_]+|MODEL_[A-Z0-9_]+|STREAM_[A-Z0-9_]+|CDP_[A-Z0-9_]+|RUN_IN_PROGRESS)\b/.exec(raw)
  const errorCode = codeMatch ? codeMatch[1] : undefined
  const nowIso = new Date().toISOString()
  const summaryZh = raw || params.summaryPrefixZh
  const summaryEn = raw || params.summaryPrefixEn
  const diagnostics: AgentRunDiagnostics = {
    stage: params.stage,
    ...(errorCode ? { errorCode } : {}),
    summary: summaryZh,
    summaryEn,
    rawExcerpt: raw.slice(0, 600),
    retryable: false,
    occurredAt: nowIso,
  }
  const runTrace: AgentRunTrace = {
    runId: params.runId ?? params.id,
    status: 'error',
    stage: params.stage,
    thinking: '',
    thinkingBytes: 0,
    hasNativeThinking: false,
    steps: [],
    startedAt: nowIso,
    finishedAt: nowIso,
    durationMs: 0,
    diagnostics,
  }
  return {
    item: {
      id: params.id,
      runId: runTrace.runId,
      role: 'system',
      text: summaryZh,
      textEn: summaryEn,
      badge: 'ERROR',
      errorCode,
      diagnostics,
      runTrace,
      isLiveTrace: false,
    },
    displayText: i18n.language === 'en' ? summaryEn : summaryZh,
  }
}

interface AgentState {
  draftText: string
  attachments: PromptAttachmentChip[]
  editingAttachmentId: string | null
  messages: ChatFeedItem[]
  briefDraft: DesignBriefDraft | null
  fastSkip: boolean
  targetMode: 'new' | 'iterate'
  activeRunId: string | null
  activeRunTrace: AgentRunTrace | null
  liveStatusMessage: string
  liveStatusMessageEn: string
  activeTargetMode: 'new' | 'iterate' | 'scoped' | 'audit' | null
  expectedVariantCount: number
  lastCompletedAt: number | null
  lastIteratedArtboardId: string | null
  lastIteratedSeq: number
  retryingRunId: string | null
  isGenerating: boolean
  cdpCapsuleOpen: boolean
  pendingPermissions: PermissionPromptRequest[]
  runtimeProgress: PythonRuntimeProgress | null

  setDraftText: (text: string) => void
  addAttachment: (chip: Omit<PromptAttachmentChip, 'id'>) => string
  updateAttachment: (id: string, patch: Partial<Omit<PromptAttachmentChip, 'id'>>) => void
  removeAttachment: (id: string) => void
  setEditingAttachmentId: (id: string | null) => void
  clearComposer: () => void
  setBriefDraft: (patch: Partial<DesignBriefDraft>) => void
  setFastSkip: (fastSkip: boolean) => void
  syncFastSkipPreference: (fastSkip: boolean) => void
  setTargetMode: (mode: 'new' | 'iterate') => void
  toggleCdpCapsule: () => void
  loadSession: (projectId: string) => Promise<void>
  sendPrompt: (projectId: string, prompt: string, cdpAudit: boolean) => Promise<string>
  confirmBrief: (projectId: string) => Promise<string>
  retryRun: (
    projectId: string,
    runId?: string,
    routeId?: string,
  ) => Promise<{ runId: string; code?: string; cooldownCleared?: boolean }>
  runScopedEdit: (
    projectId: string,
    artboardId: string,
    loc: string,
    instruction: string,
    options?: {
      locs?: string[]
      regionSummary?: RegionSelectionSummary
    },
  ) => Promise<{ runId: string; code?: string }>
  runVisualAudit: (
    projectId: string,
    artboardId: string,
    viewportPreset?: ViewportPreset,
  ) => Promise<{ runId: string; code?: string }>
  runVisualSelfHeal: (
    projectId: string,
    artboardId: string,
    sourceRunId?: string,
    viewportPreset?: ViewportPreset,
    maxRounds?: number,
  ) => Promise<{ runId: string; code?: string }>
  cancelRun: () => Promise<void>
  resolvePermission: (
    runId: string,
    requestId: string,
    decision: PermissionDecision,
  ) => Promise<void>
  handleStreamEvent: (ev: AgentStreamEvent) => void
}

let sessionLoadSeq = 0
let lastLoadedProjectId: string | null = null
let activeDispatchSeq: number | null = null

async function executeVisualAuditAction(
  set: (
    partial:
      | AgentState
      | Partial<AgentState>
      | ((state: AgentState) => AgentState | Partial<AgentState>),
  ) => void,
  get: () => AgentState,
  params: {
    mode: 'audit' | 'self_heal'
    invoke: () => Promise<{ runId: string; code?: string }>
  },
): Promise<{ runId: string; code?: string }> {
  const startSeq = sessionLoadSeq
  if (activeDispatchSeq === startSeq || get().isGenerating) {
    return { runId: '', code: ERROR_CODES.RUN_IN_PROGRESS }
  }
  activeDispatchSeq = startSeq
  const isHeal = params.mode === 'self_heal'

  try {
    let res: { runId: string; code?: string }
    try {
      res = await params.invoke()
    } catch (err) {
      if (startSeq !== sessionLoadSeq) return { runId: '' }
      const { item, displayText } = buildClientErrorMessage({
        id: `err-visual-${params.mode}-${Date.now()}`,
        stage: 'visual_audit',
        rawError: err,
        summaryPrefixZh: isHeal ? 'Visual Self-Heal 启动失败' : 'Visual Audit 启动失败',
        summaryPrefixEn: isHeal ? 'Failed to start Visual Self-Heal' : 'Failed to start Visual Audit',
      })
      set((s) => ({
        isGenerating: false,
        activeRunId: null,
        activeRunTrace: null,
        activeTargetMode: null,
        messages: [...s.messages, item],
      }))
      const wb = useWorkbenchStore.getState()
      wb.revealFlowPanel({ focusRunId: item.runId, focusTarget: 'latest' })
      wb.setCompanionMood('error', displayText)
      wb.showToast(displayText)
      return { runId: '', code: item.errorCode }
    }

    if (startSeq !== sessionLoadSeq) return res
    if (res.code === ERROR_CODES.RUN_IN_PROGRESS) {
      return res
    }
    if (res.code === ERROR_CODES.MODEL_NOT_CONFIGURED) {
      set({ isGenerating: false, activeRunId: null, activeRunTrace: null, activeTargetMode: null })
      useWorkbenchStore.getState().setCompanionMood('warn', i18n.t('missing_key_title'))
      return res
    }
    if (!res.runId) return res

    const alreadySettled = settledRunIds.has(res.runId)
    const alreadySeenStream = seenStreamRunIds.has(res.runId)
    const runningTextZh = isHeal
      ? '正在执行 Visual Self-Heal 自动修复...'
      : '正在执行 Visual Audit 视觉自检...'
    const runningTextEn = isHeal ? 'Running Visual Self-Heal...' : 'Running Visual Audit...'
    const initialTrace: AgentRunTrace = {
      runId: res.runId,
      status: 'running',
      stage: 'visual_audit',
      thinking: '',
      thinkingBytes: 0,
      hasNativeThinking: false,
      steps: [],
      startedAt: new Date().toISOString(),
    }

    set((s) => {
      if (alreadySettled) return s
      const nextTrace = s.activeRunTrace?.runId === res.runId ? s.activeRunTrace : initialTrace
      const nextMessages = upsertRunTraceMessage(s.messages, res.runId, (existing) => ({
        ...(existing ?? {
          id: `trace-${res.runId}`,
          runId: res.runId,
          role: 'phase' as const,
          text: runningTextZh,
          textEn: runningTextEn,
        }),
        id: existing?.id ?? `trace-${res.runId}`,
        runId: res.runId,
        role: 'phase',
        badge: existing?.badge ?? 'RUNNING',
        runTrace: existing?.runTrace ?? nextTrace,
        isLiveTrace: existing?.isLiveTrace ?? true,
      }))
      return {
        messages: nextMessages,
        isGenerating: true,
        activeRunId: res.runId,
        activeTargetMode: 'audit',
        expectedVariantCount: 0,
        activeRunTrace: nextTrace,
        liveStatusMessage: s.liveStatusMessage || runningTextZh,
        liveStatusMessageEn: s.liveStatusMessageEn || runningTextEn,
      }
    })

    const wb = useWorkbenchStore.getState()
    wb.revealFlowPanel({ focusRunId: res.runId, focusTarget: 'latest' })
    if (!alreadySettled && !alreadySeenStream) {
      wb.setCompanionMood(
        'working',
        i18n.t(isHeal ? 'companion_visual_self_heal' : 'companion_visual_audit'),
      )
    }
    return res
  } finally {
    if (activeDispatchSeq === startSeq) {
      activeDispatchSeq = null
    }
  }
}

export const useAgentStore = create<AgentState>((set, get) => ({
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
  lastIteratedArtboardId: null,
  lastIteratedSeq: 0,
  retryingRunId: null,
  isGenerating: false,
  cdpCapsuleOpen: false,
  pendingPermissions: [],
  runtimeProgress: null,

  setDraftText: (draftText) => set({ draftText }),

  addAttachment: (chip) => {
    const id = `chip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    set((s) => ({
      attachments: [...s.attachments, { ...chip, id }],
    }))
    return id
  },

  updateAttachment: (id, patch) =>
    set((s) => ({
      attachments: s.attachments.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    })),

  removeAttachment: (id) =>
    set((s) => ({
      attachments: s.attachments.filter((c) => c.id !== id),
      editingAttachmentId: s.editingAttachmentId === id ? null : s.editingAttachmentId,
    })),

  setEditingAttachmentId: (editingAttachmentId) => set({ editingAttachmentId }),

  clearComposer: () => set({ draftText: '', attachments: [], editingAttachmentId: null }),

  setBriefDraft: (patch) => {
    if (typeof patch.fastSkip === 'boolean') {
      void useSettingsStore.getState().setFastSkipPreference(patch.fastSkip).catch(() => {})
    }
    set((s) => ({
      briefDraft: s.briefDraft ? { ...s.briefDraft, ...patch } : null,
      ...(typeof patch.fastSkip === 'boolean' ? { fastSkip: patch.fastSkip } : {}),
    }))
  },

  setFastSkip: (fastSkip) => {
    set((s) => ({
      fastSkip,
      briefDraft: s.briefDraft ? { ...s.briefDraft, fastSkip } : null,
    }))
    void useSettingsStore.getState().setFastSkipPreference(fastSkip).catch(() => {})
  },

  syncFastSkipPreference: (fastSkip) =>
    set((s) => ({
      fastSkip,
      briefDraft: s.briefDraft && !s.briefDraft.confirmed ? { ...s.briefDraft, fastSkip } : s.briefDraft,
    })),

  setTargetMode: (targetMode) => set({ targetMode }),

  toggleCdpCapsule: () => set((s) => ({ cdpCapsuleOpen: !s.cdpCapsuleOpen })),

  loadSession: async (projectId) => {
    const seq = ++sessionLoadSeq
    const switchedProject = lastLoadedProjectId !== null && lastLoadedProjectId !== projectId
    lastLoadedProjectId = projectId
    const savedFastSkip = Boolean(useSettingsStore.getState().preferences.fastSkip)
    // Synchronously clear previous project state so newly created or switched projects
    // never flash or retain stale messages, briefs, or iterate mode from another project.
    set({
      messages: [],
      briefDraft: null,
      fastSkip: savedFastSkip,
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
      pendingPermissions: [],
      runtimeProgress: null,
      ...(switchedProject ? { draftText: '', attachments: [], editingAttachmentId: null } : {}),
    })
    const session = await window.flyApi.agent.getSession({ projectId })
    if (seq !== sessionLoadSeq) return
    const prefFastSkip = Boolean(useSettingsStore.getState().preferences.fastSkip)
    set({
      messages: (session?.messages ?? []).map((m) => ({
        id: m.id,
        runId: m.runId,
        role: m.role,
        text: m.text,
        textEn: m.textEn,
        i18nKey: m.i18nKey,
        steps: m.steps,
        badge: m.badge,
        attachmentLabels: m.attachmentLabels,
        failover: m.failover,
        permission: m.permission,
        errorCode: m.errorCode,
        diagnostics: m.diagnostics,
        runTrace: m.runTrace,
        brief: m.brief,
        visualAudit: m.visualAudit ?? m.runTrace?.visualAudit,
        visualAudits: m.visualAudits ?? m.runTrace?.visualAudits,
        isLiveTrace: false,
      })),
      briefDraft: session?.briefDraft ?? null,
      fastSkip:
        typeof session?.briefDraft?.fastSkip === 'boolean' && !session.briefDraft.confirmed
          ? session.briefDraft.fastSkip
          : prefFastSkip,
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
      pendingPermissions: [],
      runtimeProgress: null,
    })
  },

  sendPrompt: async (projectId, prompt, cdpAudit) => {
    const startSeq = sessionLoadSeq
    if (activeDispatchSeq === startSeq || get().isGenerating) return ''
    const { attachments, fastSkip, targetMode } = get()
    const activeArtboardId = useProjectStore.getState().activeArtboardId ?? undefined
    const effectiveTargetMode =
      targetMode === 'iterate' && activeArtboardId ? 'iterate' : 'new'
    const trimmed = prompt.trim()
    const attachmentTexts = attachments
      .filter((a) => a.kind !== 'image' && a.content)
      .map((a) => `[${a.label}]\n${a.content}`)
      .join('\n\n')
    const mergedFullPrompt = [trimmed, attachmentTexts].filter(Boolean).join('\n\n')
    const hasImages = attachments.some((a) => a.kind === 'image')
    if (!mergedFullPrompt && !hasImages) return ''

    const finalPrompt =
      mergedFullPrompt ||
      attachments.map((a) => `${a.kind === 'image' ? '🖼' : '📄'} ${a.label}`).join(' · ')

    activeDispatchSeq = startSeq
    try {
      let res: { runId: string; code?: string }
      try {
        res = await window.flyApi.agent.sendPrompt({
          projectId,
          prompt: finalPrompt,
          attachmentLabels: attachments.map((a) => a.label),
          attachments: attachments.map(toAttachmentInput),
          cdpAudit,
          fastSkip,
          targetMode: effectiveTargetMode,
          ...(effectiveTargetMode === 'iterate' && activeArtboardId
            ? { targetArtboardId: activeArtboardId }
            : {}),
        })
      } catch (err) {
        if (startSeq !== sessionLoadSeq) return ''
        const { item, displayText } = buildClientErrorMessage({
          id: `err-send-${Date.now()}`,
          stage: 'stage1_brief',
          rawError: err,
          summaryPrefixZh: '发送请求失败',
          summaryPrefixEn: 'Failed to send prompt',
        })
        set((s) => ({
          isGenerating: false,
          activeRunId: null,
          activeRunTrace: null,
          activeTargetMode: null,
          messages: [...s.messages, item],
        }))
        const wb = useWorkbenchStore.getState()
        wb.revealFlowPanel({ focusRunId: item.runId, focusTarget: 'latest' })
        wb.setCompanionMood('error', displayText)
        wb.showToast(displayText)
        return ''
      }

      if (startSeq !== sessionLoadSeq) return res.runId
      if (res.code === ERROR_CODES.RUN_IN_PROGRESS) {
        return res.runId
      }
      if (res.code === ERROR_CODES.MODEL_NOT_CONFIGURED) {
        // Preserve draftText and attachment chips when no AI model/key is configured
        set({ isGenerating: false, activeRunId: null, activeRunTrace: null, activeTargetMode: null })
        useWorkbenchStore.getState().setCompanionMood('warn', i18n.t('missing_key_title'))
        return res.runId
      }

      const feedDisplay =
        trimmed ||
        attachments.map((a) => `${a.kind === 'image' ? '🖼' : '📄'} ${a.label}`).join(' · ')
      const alreadySettled = settledRunIds.has(res.runId)
      const alreadySeenStream = seenStreamRunIds.has(res.runId)
      const userItem: ChatFeedItem = {
        id: `user-${Date.now()}`,
        role: 'user',
        text: feedDisplay.length > 180 ? `${feedDisplay.slice(0, 180)} ...` : feedDisplay,
        attachmentLabels: attachments.map((a) => a.label),
      }

      set((s) => {
        const traceIdx = s.messages.findIndex((m) => m.runId === res.runId)
        const nextMessages =
          traceIdx >= 0
            ? [...s.messages.slice(0, traceIdx), userItem, ...s.messages.slice(traceIdx)]
            : [...s.messages, userItem]
        return {
          messages: nextMessages,
          draftText: '',
          attachments: [],
          editingAttachmentId: null,
          ...(alreadySettled
            ? {}
            : {
                isGenerating: true,
                activeRunId: res.runId,
                activeTargetMode: effectiveTargetMode,
                expectedVariantCount: 1,
                activeRunTrace:
                  s.activeRunTrace?.runId === res.runId
                    ? s.activeRunTrace
                    : {
                        runId: res.runId,
                        status: 'running',
                        stage: 'stage1_brief',
                        thinking: '',
                        thinkingBytes: 0,
                        hasNativeThinking: false,
                        steps: [],
                        startedAt: new Date().toISOString(),
                      },
              }),
        }
      })

      if (!alreadySettled && !alreadySeenStream) {
        useWorkbenchStore
          .getState()
          .setCompanionMood('working', i18n.t('companion_working'))
      }

      return res.runId
    } finally {
      if (activeDispatchSeq === startSeq) {
        activeDispatchSeq = null
      }
    }
  },

  confirmBrief: async (projectId) => {
    const startSeq = sessionLoadSeq
    if (activeDispatchSeq === startSeq || get().isGenerating) return ''
    const b = get().briefDraft
    if (!b) return ''
    const targetMode = b.targetMode ?? get().targetMode
    const activeArtboardId =
      b.targetArtboardId ?? useProjectStore.getState().activeArtboardId ?? undefined

    activeDispatchSeq = startSeq
    try {
      set({
        isGenerating: true,
        briefDraft: { ...b, confirmed: true },
        activeTargetMode: targetMode,
        expectedVariantCount: b.variantCount,
      })
      useWorkbenchStore
        .getState()
        .setCompanionMood('working', i18n.t('companion_working'))

      let res: { runId: string; code?: string }
      try {
        res = await window.flyApi.agent.confirmBrief({
          briefId: b.id,
          projectId,
          accent: b.accent,
          direction: b.direction,
          variantCount: b.variantCount,
          fastSkip: b.fastSkip,
          ...(b.artifactEngine ? { artifactEngine: b.artifactEngine } : {}),
          controlValues: b.controlValues,
          targetMode,
          ...(targetMode === 'iterate' && activeArtboardId
            ? { targetArtboardId: activeArtboardId }
            : {}),
        })
      } catch (err) {
        if (startSeq !== sessionLoadSeq) return ''
        const { item, displayText } = buildClientErrorMessage({
          id: `err-confirm-${Date.now()}`,
          stage: 'stage2_generate',
          rawError: err,
          summaryPrefixZh: '确认 Design Brief 失败',
          summaryPrefixEn: 'Failed to confirm Design Brief',
        })
        set((s) => ({
          isGenerating: false,
          activeRunId: null,
          activeRunTrace: null,
          activeTargetMode: null,
          briefDraft: { ...b, confirmed: false },
          messages: [...s.messages, item],
        }))
        const wb = useWorkbenchStore.getState()
        wb.revealFlowPanel({ focusRunId: item.runId, focusTarget: 'latest' })
        wb.setCompanionMood('error', displayText)
        wb.showToast(displayText)
        return ''
      }

      if (startSeq !== sessionLoadSeq) return res.runId
      if (res.code === ERROR_CODES.RUN_IN_PROGRESS) {
        set((s) => ({
          briefDraft: s.briefDraft?.id === b.id ? { ...b, confirmed: false } : s.briefDraft,
          ...(s.activeRunId ? {} : { isGenerating: false, activeTargetMode: null }),
        }))
        return res.runId
      }
      if (res.code === ERROR_CODES.MODEL_NOT_CONFIGURED) {
        set({
          isGenerating: false,
          activeRunId: null,
          activeRunTrace: null,
          activeTargetMode: null,
          briefDraft: { ...b, confirmed: false },
        })
        useWorkbenchStore.getState().setCompanionMood('warn', i18n.t('missing_key_title'))
        return res.runId
      }

      if (!settledRunIds.has(res.runId)) {
        set((s) => ({
          activeRunId: res.runId,
          isGenerating: true,
          activeRunTrace:
            s.activeRunTrace?.runId === res.runId
              ? s.activeRunTrace
              : {
                  runId: res.runId,
                  status: 'running',
                  stage: 'stage2_generate',
                  thinking: '',
                  thinkingBytes: 0,
                  hasNativeThinking: false,
                  steps: [],
                  progress: {
                    textBytes: 0,
                    toolBytes: 0,
                    thinkingBytes: 0,
                    requestedCount: b.variantCount,
                  },
                  startedAt: new Date().toISOString(),
                },
        }))
      }
      return res.runId
    } finally {
      if (activeDispatchSeq === startSeq) {
        activeDispatchSeq = null
      }
    }
  },

  retryRun: async (projectId, runId, routeId) => {
    const startSeq = sessionLoadSeq
    if (activeDispatchSeq === startSeq || get().isGenerating) {
      return { runId: '', code: ERROR_CODES.RUN_IN_PROGRESS }
    }
    activeDispatchSeq = startSeq
    try {
      set({ retryingRunId: runId ?? 'latest' })
      let res: { runId: string; code?: string; cooldownCleared?: boolean }
      try {
        res = await window.flyApi.agent.retryRun({
          projectId,
          ...(runId ? { runId } : {}),
          ...(routeId ? { routeId } : {}),
        })
      } catch (err) {
        if (startSeq !== sessionLoadSeq) return { runId: '' }
        const { item, displayText } = buildClientErrorMessage({
          id: `err-retry-${Date.now()}`,
          stage: 'stage2_generate',
          rawError: err,
          summaryPrefixZh: '重试执行失败',
          summaryPrefixEn: 'Failed to retry run',
        })
        set((s) => ({
          retryingRunId: null,
          isGenerating: false,
          activeRunId: null,
          activeRunTrace: null,
          messages: [...s.messages, item],
        }))
        const wb = useWorkbenchStore.getState()
        wb.revealFlowPanel({ focusRunId: item.runId, focusTarget: 'latest' })
        wb.setCompanionMood('error', displayText)
        wb.showToast(displayText)
        return { runId: '' }
      }

      if (startSeq !== sessionLoadSeq) return res
      if (res.code === ERROR_CODES.RUN_IN_PROGRESS) {
        set({ retryingRunId: null })
        return res
      }
      if (res.code === ERROR_CODES.MODEL_NOT_CONFIGURED) {
        set({ retryingRunId: null, isGenerating: false, activeRunId: null, activeRunTrace: null })
        useWorkbenchStore.getState().setCompanionMood('warn', i18n.t('missing_key_title'))
        return res
      }

      const alreadySettled = settledRunIds.has(res.runId)
      const alreadySeenStream = seenStreamRunIds.has(res.runId)
      set((s) => ({
        retryingRunId: null,
        ...(alreadySettled
          ? {}
          : {
              isGenerating: true,
              activeRunId: res.runId,
              activeRunTrace:
                s.activeRunTrace?.runId === res.runId
                  ? s.activeRunTrace
                  : {
                      runId: res.runId,
                      status: 'running',
                      stage: 'stage2_generate',
                      thinking: '',
                      thinkingBytes: 0,
                      hasNativeThinking: false,
                      steps: [],
                      startedAt: new Date().toISOString(),
                    },
            }),
      }))

      if (!alreadySettled && !alreadySeenStream) {
        useWorkbenchStore
          .getState()
          .setCompanionMood('working', i18n.t('companion_working'))
      }
      return res
    } finally {
      if (activeDispatchSeq === startSeq) {
        activeDispatchSeq = null
      }
    }
  },

  runScopedEdit: async (projectId, artboardId, loc, instruction, options) => {
    const startSeq = sessionLoadSeq
    if (activeDispatchSeq === startSeq || get().isGenerating) {
      return { runId: '', code: ERROR_CODES.RUN_IN_PROGRESS }
    }
    const locs = options?.locs && options.locs.length > 0 ? options.locs : undefined
    const regionSummary = options?.regionSummary
    activeDispatchSeq = startSeq
    try {
      let res: { runId: string; code?: string }
      try {
        res = await window.flyApi.canvas.selectAreaForAI({
          projectId,
          artboardId,
          loc,
          ...(locs ? { locs } : {}),
          ...(regionSummary ? { regionSummary } : {}),
          instruction,
        })
      } catch (err) {
        if (startSeq !== sessionLoadSeq) return { runId: '' }
        const { item, displayText } = buildClientErrorMessage({
          id: `err-scoped-${Date.now()}`,
          stage: 'scoped_iteration',
          rawError: err,
          summaryPrefixZh: '局部 AI 迭代启动失败',
          summaryPrefixEn: 'Failed to start Scoped Iteration',
        })
        set((s) => ({
          isGenerating: false,
          activeRunId: null,
          activeRunTrace: null,
          activeTargetMode: null,
          messages: [...s.messages, item],
        }))
        const wb = useWorkbenchStore.getState()
        wb.revealFlowPanel({ focusRunId: item.runId, focusTarget: 'latest' })
        wb.setCompanionMood('error', displayText)
        wb.showToast(displayText)
        return { runId: '', code: item.errorCode }
      }

      if (startSeq !== sessionLoadSeq) return res
      if (res.code === ERROR_CODES.RUN_IN_PROGRESS) {
        return res
      }
      if (res.code === ERROR_CODES.MODEL_NOT_CONFIGURED) {
        set({ isGenerating: false, activeRunId: null, activeRunTrace: null, activeTargetMode: null })
        useWorkbenchStore.getState().setCompanionMood('warn', i18n.t('missing_key_title'))
        return res
      }

      const hasMultiSummary = Boolean(regionSummary && regionSummary.count > 1)
      const rangeSuffix =
        regionSummary?.relPath && regionSummary.startLine && regionSummary.endLine
          ? ` · ${regionSummary.relPath}:${regionSummary.startLine}-${regionSummary.endLine}`
          : ''
      const summaryTagZh = hasMultiSummary
        ? `${regionSummary!.count} 个元素${rangeSuffix}`
        : loc
      const summaryTagEn = hasMultiSummary
        ? `${regionSummary!.count} elements${rangeSuffix}`
        : loc

      const alreadySettled = settledRunIds.has(res.runId)
      const alreadySeenStream = seenStreamRunIds.has(res.runId)
      const userItem: ChatFeedItem = {
        id: `user-${Date.now()}`,
        role: 'user',
        text: `局部 AI 迭代 (${summaryTagZh})：${instruction}`,
        textEn: `Scoped AI iteration (${summaryTagEn}): ${instruction}`,
      }

      set((s) => {
        const traceIdx = s.messages.findIndex((m) => m.runId === res.runId)
        const nextMessages =
          traceIdx >= 0
            ? [...s.messages.slice(0, traceIdx), userItem, ...s.messages.slice(traceIdx)]
            : [...s.messages, userItem]
        return {
          messages: nextMessages,
          ...(alreadySettled
            ? {}
            : {
                isGenerating: true,
                activeRunId: res.runId,
                activeTargetMode: 'scoped',
                expectedVariantCount: 0,
                activeRunTrace:
                  s.activeRunTrace?.runId === res.runId
                    ? s.activeRunTrace
                    : {
                        runId: res.runId,
                        status: 'running',
                        stage: 'scoped_iteration',
                        thinking: '',
                        thinkingBytes: 0,
                        hasNativeThinking: false,
                        steps: [],
                        startedAt: new Date().toISOString(),
                      },
              }),
        }
      })
      if (!alreadySettled && !alreadySeenStream) {
        useWorkbenchStore.getState().setCompanionMood(
          'working',
          i18n.t('companion_inline_ai', {
            loc: i18n.language === 'en' ? summaryTagEn : summaryTagZh,
          }),
        )
      }
      return res
    } finally {
      if (activeDispatchSeq === startSeq) {
        activeDispatchSeq = null
      }
    }
  },

  runVisualAudit: async (projectId, artboardId, viewportPreset) => {
    return executeVisualAuditAction(set, get, {
      mode: 'audit',
      invoke: () =>
        window.flyApi.agent.runVisualAudit({
          projectId,
          artboardId,
          ...(viewportPreset ? { viewportPreset } : {}),
        }),
    })
  },

  runVisualSelfHeal: async (projectId, artboardId, sourceRunId, viewportPreset, maxRounds) => {
    return executeVisualAuditAction(set, get, {
      mode: 'self_heal',
      invoke: () =>
        window.flyApi.agent.runVisualSelfHeal({
          projectId,
          artboardId,
          ...(sourceRunId ? { sourceRunId } : {}),
          ...(viewportPreset ? { viewportPreset } : {}),
          ...(typeof maxRounds === 'number' ? { maxRounds } : {}),
        }),
    })
  },

  cancelRun: async () => {
    const runId = get().activeRunId
    if (!runId) {
      set({ isGenerating: false, activeRunTrace: null, activeTargetMode: null })
      useWorkbenchStore.getState().setCompanionMood('idle', '')
      return
    }
    let cancelled = false
    try {
      const res = await window.flyApi.agent.cancelRun({ runId })
      cancelled = Boolean(res?.cancelled)
    } catch {
      cancelled = false
    }
    if (!cancelled) {
      markRunSettled(runId)
      set((s) => ({
        isGenerating: false,
        activeRunId: null,
        activeRunTrace: null,
        activeTargetMode: null,
        messages: s.messages.map((m) =>
          m.runId === runId && m.isLiveTrace
            ? {
                ...m,
                badge: 'CANCELLED',
                isLiveTrace: false,
                runTrace: m.runTrace ? { ...m.runTrace, status: 'cancelled' } : m.runTrace,
              }
            : m,
        ),
      }))
      useWorkbenchStore.getState().setCompanionMood('idle', '')
    }
  },

  resolvePermission: async (runId, requestId, decision) => {
    await window.flyApi.agent.resolvePermission({ runId, requestId, decision })
    set((s) => ({
      pendingPermissions: removePendingPermissionById(s.pendingPermissions, requestId),
    }))
  },

  handleStreamEvent: (ev) => {
    const wb = useWorkbenchStore.getState()
    const isEn = i18n.language === 'en'
    const displayMsg = isEn ? (ev.messageEn ?? ev.message) : ev.message
    markRunStreamSeen(ev.runId)

    if (ev.type === 'missing_key') {
      markRunSettled(ev.runId)
      const cardId = `missing-key-${ev.runId}`
      set((s) => ({
        isGenerating: false,
        activeRunId: null,
        activeRunTrace: null,
        activeTargetMode: null,
        liveStatusMessage: '',
        liveStatusMessageEn: '',
        messages: s.messages.some((m) => m.id === cardId)
          ? s.messages
          : [
              ...s.messages,
              {
                id: cardId,
                runId: ev.runId,
                role: 'missing_key',
                text: ev.message,
                textEn: ev.messageEn,
                errorCode: ev.errorCode ?? ERROR_CODES.MODEL_NOT_CONFIGURED,
                badge: 'SETUP',
              },
            ],
      }))
      wb.revealFlowPanel({ focusRunId: ev.runId, focusTarget: 'latest' })
      wb.setCompanionMood('warn', displayMsg || i18n.t('missing_key_title'))
      if (displayMsg) {
        wb.showToast(displayMsg)
      }
      return
    }

    if (ev.type === 'permission_request' && ev.permissionRequest) {
      set((s) =>
        reduceSandboxStreamOverlay(
          { pendingPermissions: s.pendingPermissions, runtimeProgress: s.runtimeProgress },
          ev,
        ),
      )
      wb.revealFlowPanel({ focusRunId: ev.runId, focusTarget: 'permission' })
      wb.setCompanionMood('listening', displayMsg)
      return
    }

    if (ev.type === 'runtime_progress' && ev.runtimeProgress) {
      const prog = ev.runtimeProgress
      set((s) =>
        reduceSandboxStreamOverlay(
          { pendingPermissions: s.pendingPermissions, runtimeProgress: s.runtimeProgress },
          ev,
        ),
      )
      if (prog.stage === 'fallback' && displayMsg) {
        wb.showToast(displayMsg)
      }
      return
    }

    if (ev.type === 'failover') {
      set((s) => ({
        messages: [
          ...s.messages,
          {
            id: `failover-${ev.runId}-${s.messages.length}`,
            runId: ev.runId,
            role: 'failover',
            text: ev.message,
            textEn: ev.messageEn,
            badge: 'FAILOVER',
            failover: ev.failover,
          },
        ],
      }))
      if (displayMsg) {
        wb.showToast(displayMsg)
      }
      return
    }

    if (ev.type === 'phase' || ev.type === 'thinking_delta' || ev.type === 'trace_update') {
      set((s) => {
        const existingTrace =
          s.activeRunTrace?.runId === ev.runId
            ? s.activeRunTrace
            : s.messages.find((m) => m.runId === ev.runId)?.runTrace
        const nextTrace = mergeRunTraceFromEvent(existingTrace, ev, 'running')
        const nextMessages = upsertRunTraceMessage(s.messages, ev.runId, (existing) => ({
          ...(existing ?? {
            id: `trace-${ev.runId}`,
            runId: ev.runId,
            role: 'phase' as const,
            text: ev.message || i18n.t('companion_working'),
            textEn: ev.messageEn,
          }),
          id: existing?.id ?? `trace-${ev.runId}`,
          runId: ev.runId,
          role: 'phase',
          text: ev.type === 'thinking_delta' ? (existing?.text || ev.message) : (ev.message || existing?.text || ''),
          textEn:
            ev.type === 'thinking_delta'
              ? (existing?.textEn || ev.messageEn)
              : (ev.messageEn || existing?.textEn),
          steps: nextTrace.steps,
          badge: ev.badge ?? 'RUNNING',
          runTrace: nextTrace,
          ...(nextTrace.visualAudit ? { visualAudit: nextTrace.visualAudit } : {}),
          ...(nextTrace.visualAudits ? { visualAudits: nextTrace.visualAudits } : {}),
          isLiveTrace: true,
        }))
        return {
          messages: nextMessages,
          activeRunTrace: nextTrace,
          activeRunId: s.activeRunId ?? ev.runId,
          isGenerating: true,
          liveStatusMessage: ev.message || s.liveStatusMessage,
          liveStatusMessageEn: ev.messageEn || ev.message || s.liveStatusMessageEn,
        }
      })
      if (ev.notice && displayMsg) {
        wb.showToast(displayMsg)
      }
      if (ev.type !== 'thinking_delta') {
        const companionText =
          displayMsg ||
          (ev.stage === 'visual_audit' ? formatStageLabel('visual_audit', i18n.language) : '')
        if (companionText) {
          wb.setCompanionMood('working', companionText)
        }
      }
      return
    }

    if (ev.type === 'brief' && ev.brief) {
      markRunSettled(ev.runId)
      set((s) => {
        const existingTrace =
          s.activeRunTrace?.runId === ev.runId
            ? s.activeRunTrace
            : s.messages.find((m) => m.runId === ev.runId)?.runTrace
        const nextTrace = mergeRunTraceFromEvent(existingTrace, ev, 'awaiting_brief')
        const shouldRecord = Boolean(
          (nextTrace.steps && nextTrace.steps.length > 0) ||
            nextTrace.thinking.length > 0 ||
            s.messages.some((m) => m.runId === ev.runId),
        )
        const nextMessages = shouldRecord
          ? upsertRunTraceMessage(s.messages, ev.runId, (existing) => ({
              ...(existing ?? {
                id: `brief-phase-${ev.runId}`,
                runId: ev.runId,
                role: 'phase' as const,
                text: ev.message,
              }),
              id: existing?.id ?? `brief-phase-${ev.runId}`,
              runId: ev.runId,
              role: 'phase',
              text: ev.message || existing?.text || '',
              textEn: ev.messageEn || existing?.textEn,
              steps: nextTrace.steps,
              badge: 'BRIEF',
              brief: ev.brief,
              runTrace: nextTrace,
              isLiveTrace: false,
            }))
          : s.messages

        return {
          isGenerating: false,
          activeRunId: null,
          activeRunTrace: null,
          activeTargetMode: null,
          liveStatusMessage: '',
          liveStatusMessageEn: '',
          briefDraft: ev.brief!,
          messages: nextMessages,
        }
      })
      wb.revealFlowPanel({ focusRunId: ev.runId, focusTarget: 'brief' })
      wb.setCompanionMood('happy', displayMsg, 2200)
      return
    }

    if (ev.type === 'complete') {
      markRunSettled(ev.runId)
      if (ev.artboards) {
        useProjectStore.getState().syncFromAgentResult({
          artboards: ev.artboards,
          activeArtboardId: ev.activeArtboardId,
          iteratedArtboardId: ev.iteratedArtboardId,
          tokens: ev.tokens,
          pendingTokenReset: ev.pendingTokenReset,
        })
      }

      const incomingAudits = mergeVisualAuditLists(
        ev.trace?.visualAudits,
        ev.trace?.visualAudit,
        ev.visualAudits,
        ev.visualAudit,
      )
      const hasAuditWarn = incomingAudits.some(
        (a) => a.rolledBack || a.status === 'warn' || a.status === 'failed',
      )
      const isWarn = ev.badge === 'WARN' || ev.trace?.status === 'warn' || hasAuditWarn
      set((s) => {
        const nextOverlay = reduceSandboxStreamOverlay(
          { pendingPermissions: s.pendingPermissions, runtimeProgress: s.runtimeProgress },
          ev,
        )
        const existingTrace =
          s.activeRunTrace?.runId === ev.runId
            ? s.activeRunTrace
            : s.messages.find((m) => m.runId === ev.runId)?.runTrace
        const nextTrace = mergeRunTraceFromEvent(existingTrace, ev, isWarn ? 'warn' : 'complete')
        const nextMessages = upsertRunTraceMessage(s.messages, ev.runId, (existing) => ({
          ...(existing ?? {
            id: `phase-${ev.runId}`,
            runId: ev.runId,
            role: 'phase' as const,
            text: ev.message,
          }),
          id: existing?.id ?? `phase-${ev.runId}`,
          runId: ev.runId,
          role: 'phase',
          text: ev.message,
          textEn: ev.messageEn,
          steps: nextTrace.steps,
          badge: ev.badge ?? (isWarn ? 'WARN' : 'DONE'),
          diagnostics: ev.diagnostics ?? nextTrace.diagnostics,
          runTrace: nextTrace,
          ...(nextTrace.visualAudit ? { visualAudit: nextTrace.visualAudit } : {}),
          ...(nextTrace.visualAudits ? { visualAudits: nextTrace.visualAudits } : {}),
          isLiveTrace: false,
        }))
        return {
          isGenerating: false,
          activeRunId: null,
          activeRunTrace: null,
          activeTargetMode: null,
          liveStatusMessage: '',
          liveStatusMessageEn: '',
          lastCompletedAt: Date.now(),
          ...(ev.iteratedArtboardId
            ? {
                lastIteratedArtboardId: ev.iteratedArtboardId,
                lastIteratedSeq: s.lastIteratedSeq + 1,
              }
            : {}),
          briefDraft: ev.brief ?? (s.briefDraft ? { ...s.briefDraft, confirmed: true } : null),
          ...nextOverlay,
          messages: nextMessages,
        }
      })
      if (isWarn) {
        wb.revealFlowPanel({ focusRunId: ev.runId, focusTarget: 'latest' })
        wb.setCompanionMood('warn', displayMsg, 4000)
        if (displayMsg) wb.showToast(displayMsg)
      } else {
        wb.markFlowAlert('info')
        wb.setCompanionMood('happy', displayMsg, 2600)
      }
      return
    }

    if (ev.type === 'cancelled' || ev.type === 'error') {
      markRunSettled(ev.runId)
      const isErr = ev.type === 'error'
      if (isErr && ev.errorCode === ERROR_CODES.RUN_IN_PROGRESS) {
        const current = get()
        if (current.isGenerating && current.activeRunId && current.activeRunId !== ev.runId) {
          if (displayMsg) {
            wb.showToast(displayMsg)
          }
          return
        }
      }
      set((s) => {
        const shouldClearActive = s.activeRunId === null || s.activeRunId === ev.runId
        const existingTrace =
          s.activeRunTrace?.runId === ev.runId
            ? s.activeRunTrace
            : s.messages.find((m) => m.runId === ev.runId)?.runTrace
        const nextTrace = mergeRunTraceFromEvent(existingTrace, ev, isErr ? 'error' : 'cancelled')
        let nextMessages = s.messages
        if (isErr && (ev.message || ev.messageEn || ev.diagnostics)) {
          nextMessages = upsertRunTraceMessage(s.messages, ev.runId, (existing) => ({
            ...(existing ?? {
              id: `err-${ev.runId}`,
              runId: ev.runId,
              role: 'system' as const,
              text: ev.message,
            }),
            id: existing?.id ?? `err-${ev.runId}`,
            runId: ev.runId,
            role: 'system',
            text: ev.message || ev.diagnostics?.summary || existing?.text || '',
            textEn: ev.messageEn || ev.diagnostics?.summaryEn || existing?.textEn,
            badge: 'ERROR',
            errorCode: ev.errorCode ?? ev.diagnostics?.errorCode,
            steps: nextTrace.steps,
            diagnostics: ev.diagnostics ?? nextTrace.diagnostics,
            runTrace: nextTrace,
            ...(nextTrace.visualAudit ? { visualAudit: nextTrace.visualAudit } : {}),
            ...(nextTrace.visualAudits ? { visualAudits: nextTrace.visualAudits } : {}),
            isLiveTrace: false,
          }))
        } else if (!isErr && s.messages.some((m) => m.runId === ev.runId && m.isLiveTrace)) {
          nextMessages = upsertRunTraceMessage(s.messages, ev.runId, (existing) => ({
            ...(existing ?? {
              id: `trace-${ev.runId}`,
              runId: ev.runId,
              role: 'phase' as const,
              text: ev.message,
            }),
            badge: 'CANCELLED',
            text: ev.message || existing?.text || '',
            textEn: ev.messageEn || existing?.textEn,
            runTrace: nextTrace,
            isLiveTrace: false,
          }))
        }
        return {
          ...(shouldClearActive
            ? {
                isGenerating: false,
                activeRunId: null,
                activeRunTrace: null,
                activeTargetMode: null,
                liveStatusMessage: '',
                liveStatusMessageEn: '',
              }
            : {}),
          ...reduceSandboxStreamOverlay(
            { pendingPermissions: s.pendingPermissions, runtimeProgress: s.runtimeProgress },
            ev,
          ),
          messages: nextMessages,
        }
      })
      if (isErr) {
        wb.revealFlowPanel({ focusRunId: ev.runId, focusTarget: 'latest' })
        wb.setCompanionMood('error', displayMsg)
      } else {
        wb.setCompanionMood('idle', '')
      }
      if (displayMsg) {
        wb.showToast(displayMsg)
      }
    }
  },
}))
