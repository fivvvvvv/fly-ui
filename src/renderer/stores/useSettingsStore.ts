import { create } from 'zustand'
import {
  type AppLocale,
  type AppTheme,
  CDP_AUDIT_DEFAULT_MAX_ROUNDS,
  CDP_AUDIT_MAX_ROUNDS_LIMIT,
  type CompanionSpecies,
  type ModelProviderId,
} from '@shared/constants/workbench'
import type {
  AppPreferences,
  AppSettingsSnapshot,
  DesignSkillSummary,
  McpServerSummary,
  ModelConnectionTestResult,
  ModelRouteConfig,
} from '@shared/types/domain'
import {
  buildModelRouteSavePayload,
  buildReorderedSlotPayloads,
  buildToggleRoutePayload,
  type SaveModelConnectionInput,
} from '@shared/utils/modelRoutes'
import { setPreviewOrigin } from '../features/canvas/iframeRegistry'
import i18n from '../i18n'
import { useWorkbenchStore } from './useWorkbenchStore'

interface SettingsState {
  preferences: AppPreferences
  modelRoutes: ModelRouteConfig[]
  mcpServers: McpServerSummary[]
  installedSkills: DesignSkillSummary[]
  runtime: AppSettingsSnapshot['runtime']
  hydrated: boolean
  hydrate: () => Promise<AppSettingsSnapshot>
  refreshInstalledSkills: () => Promise<DesignSkillSummary[]>
  applySyncedPreferences: (prefs: AppPreferences) => void
  setTheme: (theme: AppTheme) => Promise<void>
  setLocale: (locale: AppLocale) => Promise<void>
  toggleCompanionVisible: () => Promise<void>
  cycleCompanionSpecies: () => Promise<CompanionSpecies>
  setCompanionSpecies: (species: CompanionSpecies) => Promise<void>
  setCdpAuditEnabled: (enabled: boolean) => Promise<void>
  setCdpAuditMaxRounds: (rounds: number) => Promise<void>
  toggleCdpAudit: () => Promise<void>
  setTrustMode: (enabled: boolean) => Promise<void>
  setFastSkipPreference: (enabled: boolean) => Promise<void>
  setPythonMirrorUrl: (url: string) => Promise<void>
  saveModelConnection: (input: SaveModelConnectionInput) => Promise<ModelRouteConfig>
  toggleModelRouteEnabled: (routeId: string) => Promise<void>
  moveModelRoutePriority: (routeId: string, direction: 'up' | 'down') => Promise<void>
  deleteModelRoute: (routeId: string) => Promise<void>
  testModelConnection: (input: {
    provider: ModelProviderId
    baseUrl: string
    modelName: string
    secretRef?: string
    candidateApiKey?: string
  }) => Promise<ModelConnectionTestResult>
}

const DEFAULT_PREFERENCES: AppPreferences = {
  theme: 'obsidian',
  themeExplicit: false,
  locale: 'zh',
  layout: 'dock',
  splitLeftWidth: 388,
  companionVisible: true,
  companionSpecies: 'swift',
  cdpAuditEnabled: true,
  cdpAuditMaxRounds: CDP_AUDIT_DEFAULT_MAX_ROUNDS,
  trustMode: false,
  fastSkip: false,
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  preferences: DEFAULT_PREFERENCES,
  modelRoutes: [],
  mcpServers: [],
  installedSkills: [],
  runtime: {
    platform: 'darwin',
    encryptionAvailable: false,
    encryptionBackend: 'unavailable',
    previewBaseUrl: '',
    userDataPath: '',
    phase: 2,
  },
  hydrated: false,

  hydrate: async () => {
    const [config, skills] = await Promise.all([
      window.flyApi.settings.getConfig(),
      window.flyApi.skill.listInstalled(),
    ])
    document.documentElement.setAttribute('data-theme', config.preferences.theme)
    await i18n.changeLanguage(config.preferences.locale)
    setPreviewOrigin(config.runtime.previewBaseUrl)
    set({
      preferences: config.preferences,
      modelRoutes: config.modelRoutes,
      mcpServers: config.mcpServers,
      installedSkills: skills,
      runtime: config.runtime,
      hydrated: true,
    })
    return config
  },

  refreshInstalledSkills: async () => {
    const skills = await window.flyApi.skill.listInstalled()
    set({ installedSkills: skills })
    return skills
  },

  applySyncedPreferences: (prefs) => {
    document.documentElement.setAttribute('data-theme', prefs.theme)
    set({ preferences: prefs })
  },

  setTheme: async (theme) => {
    document.documentElement.setAttribute('data-theme', theme)
    set((s) => ({ preferences: { ...s.preferences, theme, themeExplicit: true } }))
    const updated = await window.flyApi.settings.setTheme({ theme })
    set({ preferences: updated })
  },

  setLocale: async (locale) => {
    await i18n.changeLanguage(locale)
    useWorkbenchStore.getState().clearEphemeralNotices()
    set((s) => ({ preferences: { ...s.preferences, locale } }))
    const updated = await window.flyApi.settings.setLocale({ locale })
    set({ preferences: updated })
  },

  toggleCompanionVisible: async () => {
    const next = !get().preferences.companionVisible
    set((s) => ({ preferences: { ...s.preferences, companionVisible: next } }))
    const updated = await window.flyApi.settings.setPreferences({ companionVisible: next })
    set({ preferences: updated })
  },

  cycleCompanionSpecies: async () => {
    const next: CompanionSpecies = get().preferences.companionSpecies === 'swift' ? 'cat' : 'swift'
    set((s) => ({ preferences: { ...s.preferences, companionSpecies: next } }))
    const updated = await window.flyApi.settings.setPreferences({ companionSpecies: next })
    set({ preferences: updated })
    return next
  },

  setCompanionSpecies: async (species) => {
    set((s) => ({ preferences: { ...s.preferences, companionSpecies: species } }))
    const updated = await window.flyApi.settings.setPreferences({ companionSpecies: species })
    set({ preferences: updated })
  },

  setCdpAuditEnabled: async (enabled) => {
    const prev = get().preferences.cdpAuditEnabled
    set((s) => ({ preferences: { ...s.preferences, cdpAuditEnabled: enabled } }))
    try {
      const updated = await window.flyApi.settings.setPreferences({ cdpAuditEnabled: enabled })
      set({ preferences: updated })
    } catch (err) {
      set((s) => ({ preferences: { ...s.preferences, cdpAuditEnabled: prev } }))
      throw err
    }
  },

  setCdpAuditMaxRounds: async (rounds) => {
    const prev = get().preferences.cdpAuditMaxRounds
    const clamped = Math.min(CDP_AUDIT_MAX_ROUNDS_LIMIT, Math.max(0, Math.round(rounds)))
    set((s) => ({ preferences: { ...s.preferences, cdpAuditMaxRounds: clamped } }))
    try {
      const updated = await window.flyApi.settings.setPreferences({ cdpAuditMaxRounds: clamped })
      set({ preferences: updated })
    } catch (err) {
      set((s) => ({ preferences: { ...s.preferences, cdpAuditMaxRounds: prev } }))
      throw err
    }
  },

  toggleCdpAudit: async () => {
    await get().setCdpAuditEnabled(!get().preferences.cdpAuditEnabled)
  },

  setTrustMode: async (enabled) => {
    set((s) => ({ preferences: { ...s.preferences, trustMode: enabled } }))
    const updated = await window.flyApi.settings.setPreferences({ trustMode: enabled })
    set({ preferences: updated })
  },

  setFastSkipPreference: async (enabled) => {
    set((s) => ({ preferences: { ...s.preferences, fastSkip: enabled } }))
    const updated = await window.flyApi?.settings?.setPreferences({ fastSkip: enabled })
    if (updated) {
      set({ preferences: updated })
    }
  },

  setPythonMirrorUrl: async (url) => {
    const trimmed = url.trim()
    const updated = await window.flyApi.settings.setPreferences({ pythonMirrorUrl: trimmed })
    set({ preferences: updated })
  },

  saveModelConnection: async (input) => {
    const { payload, secretPlaintext } = buildModelRouteSavePayload(get().modelRoutes, input)
    if (secretPlaintext) {
      await window.flyApi.settings.setSecret({
        keyId: payload.secretRef,
        plaintext: secretPlaintext,
      })
    }
    const route = await window.flyApi.settings.saveModelRoute(payload)
    const snapshot = await window.flyApi.settings.getConfig()
    set({ modelRoutes: snapshot.modelRoutes })
    return route
  },

  toggleModelRouteEnabled: async (routeId) => {
    const target = get().modelRoutes.find((r) => r.id === routeId)
    if (!target) return
    await window.flyApi.settings.saveModelRoute(buildToggleRoutePayload(target))
    const snapshot = await window.flyApi.settings.getConfig()
    set({ modelRoutes: snapshot.modelRoutes })
  },

  moveModelRoutePriority: async (routeId, direction) => {
    const updates = buildReorderedSlotPayloads(get().modelRoutes, routeId, direction)
    if (updates.length === 0) return
    await Promise.all(updates.map((payload) => window.flyApi.settings.saveModelRoute(payload)))
    const snapshot = await window.flyApi.settings.getConfig()
    set({ modelRoutes: snapshot.modelRoutes })
  },

  deleteModelRoute: async (routeId) => {
    await window.flyApi.settings.deleteModelRoute({ id: routeId })
    const snapshot = await window.flyApi.settings.getConfig()
    set({ modelRoutes: snapshot.modelRoutes })
  },

  testModelConnection: async (input) => {
    return window.flyApi.settings.testConnection(input)
  },
}))
