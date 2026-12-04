import { create } from 'zustand'
import type {
  AgentPhaseStep,
  AgentStreamEvent,
  DesignBriefDraft,
  PermissionDecision,
  PermissionPromptRequest,
  PythonRuntimeProgress,
} from '@shared/types/domain'
import {
  reduceSandboxStreamOverlay,
  removePendingPermissionById,
} from '@shared/utils/agentPermissions'
import i18n from '../i18n'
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
  role: 'user' | 'phase'
  text: string
  textEn?: string
  i18nKey?: string
  steps?: AgentPhaseStep[]
  badge?: string
}

interface AgentState {
  draftText: string
  attachments: PromptAttachmentChip[]
  editingAttachmentId: string | null
  messages: ChatFeedItem[]
  briefDraft: DesignBriefDraft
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
  toggleCdpCapsule: () => void
  sendPrompt: (projectId: string, prompt: string, cdpAudit: boolean) => Promise<string>
  confirmBrief: (projectId: string) => Promise<string>
  cancelRun: () => Promise<void>
  resolvePermission: (
    runId: string,
    requestId: string,
    decision: PermissionDecision,
  ) => Promise<void>
  handleStreamEvent: (ev: AgentStreamEvent) => void
}

export const useAgentStore = create<AgentState>((set, get) => ({
  draftText: '',
  attachments: [],
  editingAttachmentId: null,
  messages: [
    {
      id: 'init-user-1',
      role: 'user',
      i18nKey: 'chat_user_1',
      text: '帮我设计一款面向播客创作者的音频工作站首页，要克制高级、避免廉价渐变，同时给一个深色 Variant 对比。',
    },
  ],
  briefDraft: {
    id: 'brief-demo',
    skillSlug: 'superdesign',
    prompt: 'Kino Audio Studio',
    accent: '#2563EB',
    direction: 'editorial',
    variantCount: 2,
    fastSkip: false,
    confirmed: false,
  },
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
      briefDraft: { ...s.briefDraft, ...patch },
    })),

  toggleCdpCapsule: () => set((s) => ({ cdpCapsuleOpen: !s.cdpCapsuleOpen })),

  sendPrompt: async (projectId, prompt, cdpAudit) => {
    const attachments = get().attachments
    const trimmed = prompt.trim()
    const attachmentTexts = attachments
      .map((a) => `[${a.label}]\n${a.content}`)
      .join('\n\n')
    const mergedFullPrompt = [trimmed, attachmentTexts].filter(Boolean).join('\n\n')
    if (!mergedFullPrompt) return ''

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
        },
      ],
      draftText: '',
      attachments: [],
      editingAttachmentId: null,
      isGenerating: true,
    }))

    useWorkbenchStore
      .getState()
      .setCompanionMood('working', i18n.t('companion_working'))

    const { runId } = await window.flyApi.agent.sendPrompt({
      projectId,
      prompt: mergedFullPrompt,
      attachmentLabels: attachments.map((a) => a.label),
      cdpAudit,
    })
    set({ activeRunId: runId })
    return runId
  },

  confirmBrief: async (projectId) => {
    const b = get().briefDraft
    set({ isGenerating: true, briefDraft: { ...b, confirmed: true } })
    useWorkbenchStore
      .getState()
      .setCompanionMood('working', i18n.t('companion_working'))

    const { runId } = await window.flyApi.agent.confirmBrief({
      briefId: b.id,
      projectId,
      accent: b.accent,
      direction: b.direction,
      variantCount: b.variantCount,
      fastSkip: b.fastSkip,
    })
    set({ activeRunId: runId })
    return runId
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
      if (displayMsg) {
        wb.showToast(displayMsg)
      }
      return
    }

    if (ev.type === 'phase') {
      wb.setCompanionMood('working', displayMsg)
      return
    }

    if (ev.type === 'complete') {
      set((s) => {
        const nextOverlay = reduceSandboxStreamOverlay(
          { pendingPermissions: s.pendingPermissions, runtimeProgress: s.runtimeProgress },
          ev,
        )
        return {
          isGenerating: false,
          activeRunId: null,
          ...nextOverlay,
          messages: [
            ...s.messages,
            {
              id: `phase-${ev.runId}`,
              role: 'phase',
              text: ev.message,
              textEn: ev.messageEn,
              steps: ev.steps,
              badge: 'MOCK PASS',
            },
          ],
        }
      })
      wb.setCompanionMood('happy', displayMsg, 2600)
      return
    }

    if (ev.type === 'cancelled' || ev.type === 'error') {
      set((s) => ({
        isGenerating: false,
        activeRunId: null,
        ...reduceSandboxStreamOverlay(
          { pendingPermissions: s.pendingPermissions, runtimeProgress: s.runtimeProgress },
          ev,
        ),
      }))
      // Never enter 'happy' completion state on cancel/error
      wb.setCompanionMood('idle', '')
      if (displayMsg) {
        wb.showToast(displayMsg)
      }
    }
  },
}))
