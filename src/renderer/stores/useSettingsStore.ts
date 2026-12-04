import { create } from 'zustand'
import type {
  AppLocale,
  AppTheme,
  CompanionSpecies,
  ModelProviderId,
  ModelRoleSlot,
} from '@shared/constants/workbench'
import type {
  AppPreferences,
  AppSettingsSnapshot,
  DesignSkillSummary,
  McpServerSummary,
  ModelConnectionTestResult,
  ModelRouteConfig,
} from '@shared/types/domain'
import { setPreviewOrigin } from '../features/canvas/iframeRegistry'
import i18n from '../i18n'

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
  toggleCdpAudit: () => Promise<void>
  saveModelConnection: (input: {
    provider: ModelProviderId
    roleSlot: ModelRoleSlot
    label: string
    baseUrl: string
    modelName: string
    apiKey?: string
  }) => Promise<ModelRouteConfig>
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
  trustMode: false,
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
    phase: 1,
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

  toggleCdpAudit: async () => {
    const next = !get().preferences.cdpAuditEnabled
    set((s) => ({ preferences: { ...s.preferences, cdpAuditEnabled: next } }))
    const updated = await window.flyApi.settings.setPreferences({ cdpAuditEnabled: next })
    set({ preferences: updated })
  },

  saveModelConnection: async (input) => {
    const secretRef = `provider:${input.provider}:${input.roleSlot}`
    if (input.apiKey && input.apiKey.trim().length > 0) {
      await window.flyApi.settings.setSecret({
        keyId: secretRef,
        plaintext: input.apiKey.trim(),
      })
    }
    const route = await window.flyApi.settings.saveModelRoute({
      id: `route-${input.roleSlot}-${input.provider}`,
      roleSlot: input.roleSlot,
      provider: input.provider,
      label: input.label,
      baseUrl: input.baseUrl,
      modelName: input.modelName,
      priority: 1,
      enabled: true,
      secretRef,
    })
    const snapshot = await window.flyApi.settings.getConfig()
    set({ modelRoutes: snapshot.modelRoutes })
    return route
  },

  testModelConnection: async (input) => {
    return window.flyApi.settings.testConnection(input)
  },
}))
