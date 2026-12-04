import { create } from 'zustand'
import type { AgentPhaseStep, AgentStreamEvent, DesignBriefDraft } from '@shared/types/domain'

export interface PromptAttachmentChip {
  id: string
  kind: 'prd' | 'file' | 'image'
  label: string
  content: string
}

export interface ChatFeedItem {
  id: string
  role: 'user' | 'phase'
  text: string
  i18nKey?: string
  steps?: AgentPhaseStep[]
  badge?: string
}

interface AgentState {
  draftText: string
  attachments: PromptAttachmentChip[]
  messages: ChatFeedItem[]
  briefDraft: DesignBriefDraft
  activeRunId: string | null
  isGenerating: boolean
  cdpCapsuleOpen: boolean
  securityCardVisible: boolean

  setDraftText: (text: string) => void
  addAttachment: (chip: Omit<PromptAttachmentChip, 'id'>) => void
  removeAttachment: (id: string) => void
  clearComposer: () => void
  setBriefDraft: (patch: Partial<DesignBriefDraft>) => void
  toggleCdpCapsule: () => void
  setSecurityCardVisible: (visible: boolean) => void
  sendPrompt: (projectId: string, prompt: string, cdpAudit: boolean) => Promise<string>
  confirmBrief: (projectId: string) => Promise<string>
  handleStreamEvent: (ev: AgentStreamEvent) => void
}

export const useAgentStore = create<AgentState>((set, get) => ({
  draftText: '',
  attachments: [],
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
  securityCardVisible: false,

  setDraftText: (draftText) => set({ draftText }),

  addAttachment: (chip) =>
    set((s) => ({
      attachments: [...s.attachments, { ...chip, id: `chip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` }],
    })),

  removeAttachment: (id) =>
    set((s) => ({
      attachments: s.attachments.filter((c) => c.id !== id),
    })),

  clearComposer: () => set({ draftText: '', attachments: [] }),

  setBriefDraft: (patch) =>
    set((s) => ({
      briefDraft: { ...s.briefDraft, ...patch },
    })),

  toggleCdpCapsule: () => set((s) => ({ cdpCapsuleOpen: !s.cdpCapsuleOpen })),
  setSecurityCardVisible: (securityCardVisible) => set({ securityCardVisible }),

  sendPrompt: async (projectId, prompt, cdpAudit) => {
    const attachments = get().attachments
    const trimmed = prompt.trim()
    const summary = trimmed || attachments.map((a) => a.label).join(' + ')
    if (!summary) return ''

    set((s) => ({
      messages: [
        ...s.messages,
        {
          id: `user-${Date.now()}`,
          role: 'user',
          text: summary.length > 180 ? `${summary.slice(0, 180)} ...` : summary,
        },
      ],
      draftText: '',
      attachments: [],
      isGenerating: true,
    }))

    const { runId } = await window.flyApi.agent.sendPrompt({
      projectId,
      prompt: summary,
      attachmentLabels: attachments.map((a) => a.label),
      cdpAudit,
    })
    set({ activeRunId: runId })
    return runId
  },

  confirmBrief: async (projectId) => {
    const b = get().briefDraft
    set({ isGenerating: true, briefDraft: { ...b, confirmed: true } })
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

  handleStreamEvent: (ev) => {
    if (ev.type === 'complete' || ev.type === 'cancelled' || ev.type === 'error') {
      set((s) => ({
        isGenerating: false,
        activeRunId: null,
        messages:
          ev.type === 'complete'
            ? [
                ...s.messages,
                {
                  id: `phase-${ev.runId}`,
                  role: 'phase',
                  text: ev.message,
                  steps: ev.steps,
                  badge: 'MOCK PASS',
                },
              ]
            : s.messages,
      }))
    }
  },
}))
