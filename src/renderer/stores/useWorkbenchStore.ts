import { create } from 'zustand'
import type { CompanionMood, WorkbenchLayout } from '@shared/constants/workbench'

export type InspectorTab = 'style' | 'tokens' | 'code'
export type FlowAlertTone = 'none' | 'info' | 'warn' | 'error'
export type FlowFocusTarget = 'latest' | 'brief' | 'permission'

interface WorkbenchState {
  layout: WorkbenchLayout
  leftDrawerOpen: boolean
  splitLeftOpen: boolean
  rightInspectorOpen: boolean
  inspectorTab: InspectorTab
  splitLeftWidth: number
  expandedPrdOpen: boolean
  cmdkOpen: boolean
  newProjectModalOpen: boolean
  setupModalOpen: boolean
  skillModalOpen: boolean
  exportModalOpen: boolean
  opticalPopoverOpen: boolean
  onboardingBannerVisible: boolean
  toastMessage: string | null
  companionMood: CompanionMood
  companionBubble: string
  skipNextAutoFit: boolean
  flowScrollRequestSeq: number
  focusedRunId: string | null
  flowFocusTarget: FlowFocusTarget
  hasUnreadFlowAlert: boolean
  unreadAlertTone: FlowAlertTone

  setLayout: (layout: WorkbenchLayout, opts?: { skipAutoFit?: boolean }) => void
  consumeSkipNextAutoFit: () => boolean
  toggleLeftPanel: () => void
  setLeftDrawerOpen: (open: boolean) => void
  setSplitLeftOpen: (open: boolean) => void
  revealFlowPanel: (opts?: {
    focusRunId?: string | null
    focusTarget?: FlowFocusTarget
    alertTone?: FlowAlertTone
  }) => void
  markFlowAlert: (tone: FlowAlertTone) => void
  clearFlowAlert: () => void
  setRightInspectorOpen: (open: boolean) => void
  setInspectorTab: (tab: InspectorTab) => void
  setSplitLeftWidth: (width: number) => void
  setExpandedPrdOpen: (open: boolean) => void
  setCmdkOpen: (open: boolean) => void
  setNewProjectModalOpen: (open: boolean) => void
  setSetupModalOpen: (open: boolean) => void
  setSkillModalOpen: (open: boolean) => void
  setExportModalOpen: (open: boolean) => void
  setOpticalPopoverOpen: (open: boolean) => void
  dismissOnboardingBanner: () => void
  showToast: (msg: string) => void
  setCompanionMood: (mood: CompanionMood, bubble?: string, autoRevertMs?: number) => void
  clearEphemeralNotices: () => void
}

let toastTimer: ReturnType<typeof setTimeout> | null = null
let bubbleTimer: ReturnType<typeof setTimeout> | null = null

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  layout: 'dock',
  leftDrawerOpen: false,
  splitLeftOpen: true,
  rightInspectorOpen: false,
  inspectorTab: 'style',
  splitLeftWidth: 388,
  expandedPrdOpen: false,
  cmdkOpen: false,
  newProjectModalOpen: false,
  setupModalOpen: false,
  skillModalOpen: false,
  exportModalOpen: false,
  opticalPopoverOpen: false,
  onboardingBannerVisible: true,
  toastMessage: null,
  companionMood: 'idle',
  companionBubble: '',
  skipNextAutoFit: false,
  flowScrollRequestSeq: 0,
  focusedRunId: null,
  flowFocusTarget: 'latest',
  hasUnreadFlowAlert: false,
  unreadAlertTone: 'none',

  setLayout: (layout, opts) => {
    set({
      layout,
      leftDrawerOpen: layout === 'dock' ? false : get().leftDrawerOpen,
      splitLeftOpen: layout === 'split' ? true : get().splitLeftOpen,
      skipNextAutoFit: Boolean(opts?.skipAutoFit),
    })
    window.flyApi?.settings.setPreferences({ layout }).catch(() => {})
  },

  consumeSkipNextAutoFit: () => {
    const val = get().skipNextAutoFit
    if (val) set({ skipNextAutoFit: false })
    return val
  },

  toggleLeftPanel: () => {
    const { layout, leftDrawerOpen, splitLeftOpen } = get()
    if (layout === 'dock') {
      const next = !leftDrawerOpen
      set({
        leftDrawerOpen: next,
        ...(next ? { hasUnreadFlowAlert: false, unreadAlertTone: 'none' as const } : {}),
      })
    } else if (layout === 'split') {
      const next = !splitLeftOpen
      set({
        splitLeftOpen: next,
        ...(next ? { hasUnreadFlowAlert: false, unreadAlertTone: 'none' as const } : {}),
      })
    }
  },

  setLeftDrawerOpen: (open) =>
    set({
      leftDrawerOpen: open,
      ...(open ? { hasUnreadFlowAlert: false, unreadAlertTone: 'none' as const } : {}),
    }),

  setSplitLeftOpen: (open) =>
    set({
      splitLeftOpen: open,
      ...(open ? { hasUnreadFlowAlert: false, unreadAlertTone: 'none' as const } : {}),
    }),

  revealFlowPanel: (opts) =>
    set((s) => ({
      leftDrawerOpen: s.layout === 'dock' ? true : s.leftDrawerOpen,
      splitLeftOpen: s.layout === 'split' ? true : s.splitLeftOpen,
      flowScrollRequestSeq: s.flowScrollRequestSeq + 1,
      focusedRunId: opts?.focusRunId ?? null,
      flowFocusTarget: opts?.focusTarget ?? 'latest',
      hasUnreadFlowAlert: false,
      unreadAlertTone: 'none',
    })),

  markFlowAlert: (tone) =>
    set((s) => {
      const panelVisible =
        s.layout === 'focus' ||
        (s.layout === 'dock' && s.leftDrawerOpen) ||
        (s.layout === 'split' && s.splitLeftOpen)
      if (panelVisible || tone === 'none') return s
      return {
        hasUnreadFlowAlert: true,
        unreadAlertTone: tone,
      }
    }),

  clearFlowAlert: () => set({ hasUnreadFlowAlert: false, unreadAlertTone: 'none' }),

  setRightInspectorOpen: (open) => set({ rightInspectorOpen: open }),
  setInspectorTab: (tab) => set({ inspectorTab: tab }),

  setSplitLeftWidth: (width) => {
    const clamped = Math.min(560, Math.max(300, Math.round(width)))
    document.documentElement.style.setProperty('--split-left-w', `${clamped}px`)
    set({ splitLeftWidth: clamped })
  },

  setExpandedPrdOpen: (open) => set({ expandedPrdOpen: open }),
  setCmdkOpen: (open) => set({ cmdkOpen: open }),
  setNewProjectModalOpen: (open) => set({ newProjectModalOpen: open }),
  setSetupModalOpen: (open) => set({ setupModalOpen: open }),
  setSkillModalOpen: (open) => set({ skillModalOpen: open }),
  setExportModalOpen: (open) => set({ exportModalOpen: open }),
  setOpticalPopoverOpen: (open) => set({ opticalPopoverOpen: open }),
  dismissOnboardingBanner: () => set({ onboardingBannerVisible: false }),

  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer)
    set({ toastMessage: msg })
    toastTimer = setTimeout(() => {
      set({ toastMessage: null })
    }, 2400)
  },

  setCompanionMood: (mood, bubble = '', autoRevertMs = 0) => {
    if (bubbleTimer) clearTimeout(bubbleTimer)
    set({ companionMood: mood, companionBubble: bubble })
    if (autoRevertMs > 0) {
      bubbleTimer = setTimeout(() => {
        if (get().companionMood === mood) {
          set({ companionMood: 'idle', companionBubble: '' })
        }
      }, autoRevertMs)
    }
  },

  clearEphemeralNotices: () => {
    if (toastTimer) {
      clearTimeout(toastTimer)
      toastTimer = null
    }
    if (bubbleTimer) {
      clearTimeout(bubbleTimer)
      bubbleTimer = null
    }
    set({ toastMessage: null, companionBubble: '' })
  },
}))
