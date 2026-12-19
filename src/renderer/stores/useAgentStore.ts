import { create } from 'zustand'
import { ERROR_CODES } from '@shared/constants/workbench'
import type {
  AgentPhaseStep,
  AgentStreamEvent,
  AgentStreamFailoverMeta,
  DesignBriefDraft,
  PermissionDecision,
  PermissionOperationKind,
  PermissionPromptRequest,
  PromptAttachmentInput,
  PythonRuntimeProgress,
  RegionSelectionSummary,
} from '@shared/types/domain'
import {
  reduceSandboxStreamOverlay,
  removePendingPermissionById,
} from '@shared/utils/agentPermissions'
import i18n from '../i18n'
import { useProjectStore } from './useProjectStore'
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

interface AgentState {
  draftText: string
  attachments: PromptAttachmentChip[]
  editingAttachmentId: string | null
  messages: ChatFeedItem[]
  briefDraft: DesignBriefDraft | null
  fastSkip: boolean
  targetMode: 'new' | 'iterate'
  activeRunId: string | null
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
  setTargetMode: (mode: 'new' | 'iterate') => void
  toggleCdpCapsule: () => void
  loadSession: (projectId: string) => Promise<void>
  sendPrompt: (projectId: string, prompt: string, cdpAudit: boolean) => Promise<string>
  confirmBrief: (projectId: string) => Promise<string>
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

export const useAgentStore = create<AgentState>((set, get) => ({
  draftText: '',
  attachments: [],
  editingAttachmentId: null,
  messages: [],
  briefDraft: null,
  fastSkip: false,
  targetMode: 'new',
  activeRunId: null,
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

  setBriefDraft: (patch) =>
    set((s) => ({
      briefDraft: s.briefDraft ? { ...s.briefDraft, ...patch } : null,
      ...(typeof patch.fastSkip === 'boolean' ? { fastSkip: patch.fastSkip } : {}),
    })),

  setFastSkip: (fastSkip) =>
    set((s) => ({
      fastSkip,
      briefDraft: s.briefDraft ? { ...s.briefDraft, fastSkip } : null,
    })),

  setTargetMode: (targetMode) => set({ targetMode }),

  toggleCdpCapsule: () => set((s) => ({ cdpCapsuleOpen: !s.cdpCapsuleOpen })),

  loadSession: async (projectId) => {
    const seq = ++sessionLoadSeq
    const switchedProject = lastLoadedProjectId !== null && lastLoadedProjectId !== projectId
    lastLoadedProjectId = projectId
    // Synchronously clear previous project state so newly created or switched projects
    // never flash or retain stale messages, briefs, or iterate mode from another project.
    set({
      messages: [],
      briefDraft: null,
      fastSkip: false,
      targetMode: 'new',
      activeRunId: null,
      isGenerating: false,
      pendingPermissions: [],
      runtimeProgress: null,
      ...(switchedProject ? { draftText: '', attachments: [], editingAttachmentId: null } : {}),
    })
    const session = await window.flyApi.agent.getSession({ projectId })
    if (seq !== sessionLoadSeq) return
    set({
      messages: (session?.messages ?? []).map((m) => ({
        id: m.id,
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
      })),
      briefDraft: session?.briefDraft ?? null,
      fastSkip: session?.briefDraft?.fastSkip ?? false,
      targetMode: 'new',
      activeRunId: null,
      isGenerating: false,
      pendingPermissions: [],
      runtimeProgress: null,
    })
  },

  sendPrompt: async (projectId, prompt, cdpAudit) => {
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

    const res = await window.flyApi.agent.sendPrompt({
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

    if (res.code === ERROR_CODES.MODEL_NOT_CONFIGURED) {
      // Preserve draftText and attachment chips when no AI model/key is configured
      set({ isGenerating: false, activeRunId: null })
      useWorkbenchStore.getState().setCompanionMood('idle', '')
      return res.runId
    }

    const feedDisplay =
      trimmed ||
      attachments.map((a) => `${a.kind === 'image' ? '🖼' : '📄'} ${a.label}`).join(' · ')

    set((s) => ({
      messages: [
        ...s.messages,
        {
          id: `user-${Date.now()}`,
          role: 'user',
          text: feedDisplay.length > 180 ? `${feedDisplay.slice(0, 180)} ...` : feedDisplay,
          attachmentLabels: attachments.map((a) => a.label),
        },
      ],
      draftText: '',
      attachments: [],
      editingAttachmentId: null,
      isGenerating: true,
      activeRunId: res.runId,
    }))

    useWorkbenchStore
      .getState()
      .setCompanionMood('working', i18n.t('companion_working'))

    return res.runId
  },

  confirmBrief: async (projectId) => {
    const b = get().briefDraft
    if (!b) return ''
    const targetMode = b.targetMode ?? get().targetMode
    const activeArtboardId =
      b.targetArtboardId ?? useProjectStore.getState().activeArtboardId ?? undefined

    set({ isGenerating: true, briefDraft: { ...b, confirmed: true } })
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
      const msg = err instanceof Error ? err.message : String(err)
      set((s) => ({
        isGenerating: false,
        activeRunId: null,
        briefDraft: { ...b, confirmed: false },
        messages: [
          ...s.messages,
          {
            id: `err-confirm-${Date.now()}`,
            role: 'system',
            text: msg,
            textEn: msg,
            badge: 'ERROR',
          },
        ],
      }))
      useWorkbenchStore.getState().setCompanionMood('idle', '')
      useWorkbenchStore.getState().showToast(msg)
      return ''
    }

    if (res.code === ERROR_CODES.MODEL_NOT_CONFIGURED) {
      set({ isGenerating: false, activeRunId: null, briefDraft: { ...b, confirmed: false } })
      useWorkbenchStore.getState().setCompanionMood('idle', '')
      return res.runId
    }

    set({ activeRunId: res.runId })
    return res.runId
  },

  runScopedEdit: async (projectId, artboardId, loc, instruction, options) => {
    const locs = options?.locs && options.locs.length > 0 ? options.locs : undefined
    const regionSummary = options?.regionSummary
    const res = await window.flyApi.canvas.selectAreaForAI({
      projectId,
      artboardId,
      loc,
      ...(locs ? { locs } : {}),
      ...(regionSummary ? { regionSummary } : {}),
      instruction,
    })

    if (res.code === ERROR_CODES.MODEL_NOT_CONFIGURED) {
      set({ isGenerating: false, activeRunId: null })
      useWorkbenchStore.getState().setCompanionMood('idle', '')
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

    set((s) => ({
      isGenerating: true,
      activeRunId: res.runId,
      messages: [
        ...s.messages,
        {
          id: `user-${Date.now()}`,
          role: 'user',
          text: `局部 AI 迭代 (${summaryTagZh})：${instruction}`,
          textEn: `Scoped AI iteration (${summaryTagEn}): ${instruction}`,
        },
      ],
    }))
    useWorkbenchStore.getState().setCompanionMood(
      'working',
      i18n.t('companion_inline_ai', {
        loc: i18n.language === 'en' ? summaryTagEn : summaryTagZh,
      }),
    )
    return res
  },

  cancelRun: async () => {
    const runId = get().activeRunId
    if (!runId) return
    await window.flyApi.agent.cancelRun({ runId })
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

    if (ev.type === 'missing_key') {
      const cardId = `missing-key-${ev.runId}`
      set((s) => ({
        isGenerating: false,
        activeRunId: null,
        messages: s.messages.some((m) => m.id === cardId)
          ? s.messages
          : [
              ...s.messages,
              {
                id: cardId,
                role: 'missing_key',
                text: ev.message,
                textEn: ev.messageEn,
                errorCode: ev.errorCode ?? ERROR_CODES.MODEL_NOT_CONFIGURED,
                badge: 'SETUP',
              },
            ],
      }))
      if (wb.layout === 'dock') {
        wb.setLeftDrawerOpen(true)
      }
      wb.setCompanionMood('idle', '')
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
      if (wb.layout === 'dock') {
        wb.setLeftDrawerOpen(true)
      }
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

    if (ev.type === 'phase') {
      if (ev.notice && displayMsg) {
        wb.showToast(displayMsg)
      }
      wb.setCompanionMood('working', displayMsg)
      return
    }

    if (ev.type === 'brief' && ev.brief) {
      set((s) => ({
        isGenerating: false,
        activeRunId: null,
        briefDraft: ev.brief!,
        messages:
          ev.steps && ev.steps.length > 0
            ? [
                ...s.messages,
                {
                  id: `brief-phase-${ev.runId}`,
                  role: 'phase',
                  text: ev.message,
                  textEn: ev.messageEn,
                  steps: ev.steps,
                  badge: 'BRIEF',
                },
              ]
            : s.messages,
      }))
      if (wb.layout === 'dock') {
        wb.setLeftDrawerOpen(true)
      }
      wb.setCompanionMood('happy', displayMsg, 2200)
      return
    }

    if (ev.type === 'complete') {
      if (ev.artboards) {
        useProjectStore.getState().syncFromAgentResult({
          artboards: ev.artboards,
          activeArtboardId: ev.activeArtboardId,
          iteratedArtboardId: ev.iteratedArtboardId,
          tokens: ev.tokens,
          pendingTokenReset: ev.pendingTokenReset,
        })
      }

      set((s) => {
        const nextOverlay = reduceSandboxStreamOverlay(
          { pendingPermissions: s.pendingPermissions, runtimeProgress: s.runtimeProgress },
          ev,
        )
        return {
          isGenerating: false,
          activeRunId: null,
          briefDraft: ev.brief ?? (s.briefDraft ? { ...s.briefDraft, confirmed: true } : null),
          ...nextOverlay,
          messages: [
            ...s.messages,
            {
              id: `phase-${ev.runId}`,
              role: 'phase',
              text: ev.message,
              textEn: ev.messageEn,
              steps: ev.steps,
              badge: ev.badge ?? 'DONE',
            },
          ],
        }
      })
      wb.setCompanionMood('happy', displayMsg, 2600)
      return
    }

    if (ev.type === 'cancelled' || ev.type === 'error') {
      set((s) => ({
        ...(s.activeRunId === null || s.activeRunId === ev.runId
          ? { isGenerating: false, activeRunId: null }
          : {}),
        ...reduceSandboxStreamOverlay(
          { pendingPermissions: s.pendingPermissions, runtimeProgress: s.runtimeProgress },
          ev,
        ),
        ...(ev.type === 'error' && (ev.message || ev.messageEn)
          ? {
              messages: [
                ...s.messages,
                {
                  id: `err-${ev.runId}-${s.messages.length}`,
                  role: 'system' as const,
                  text: ev.message,
                  textEn: ev.messageEn,
                  badge: 'ERROR',
                },
              ],
            }
          : {}),
      }))
      if (ev.type === 'error' && wb.layout === 'dock') {
        wb.setLeftDrawerOpen(true)
      }
      // Never enter 'happy' completion state on cancel/error
      wb.setCompanionMood('idle', '')
      if (displayMsg) {
        wb.showToast(displayMsg)
      }
    }
  },
}))
