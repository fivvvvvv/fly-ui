export const APP_THEMES = ['obsidian', 'warm', 'crystal', 'alabaster'] as const
export type AppTheme = (typeof APP_THEMES)[number]

export const DEFAULT_ACCENT_COLOR = '#2563EB'

export interface AppThemeMeta {
  id: AppTheme
  isDark: boolean
  swatch: string
  sidebarBg: string
  symbolColor: string
  stageBg: string
  labelKey: 'theme_obsidian' | 'theme_warm' | 'theme_crystal' | 'theme_alabaster'
}

export const APP_THEME_METADATA: Record<AppTheme, AppThemeMeta> = {
  obsidian: {
    id: 'obsidian',
    isDark: true,
    swatch: '#0E0E11',
    sidebarBg: '#111216',
    symbolColor: '#F4F4F6',
    stageBg: '#070709',
    labelKey: 'theme_obsidian',
  },
  warm: {
    id: 'warm',
    isDark: true,
    swatch: '#1B1B19',
    sidebarBg: '#151412',
    symbolColor: '#F3F1EC',
    stageBg: '#0B0B0A',
    labelKey: 'theme_warm',
  },
  crystal: {
    id: 'crystal',
    isDark: false,
    swatch: '#E8EEF6',
    sidebarBg: '#EBF0F7',
    symbolColor: '#0F172A',
    stageBg: '#E4E8EE',
    labelKey: 'theme_crystal',
  },
  alabaster: {
    id: 'alabaster',
    isDark: false,
    swatch: '#EBE6DC',
    sidebarBg: '#EDE8DF',
    symbolColor: '#1C1917',
    stageBg: '#E6E2DA',
    labelKey: 'theme_alabaster',
  },
}

export const WORKBENCH_LAYOUTS = ['dock', 'split', 'focus'] as const
export type WorkbenchLayout = (typeof WORKBENCH_LAYOUTS)[number]

export const LOCALES = ['zh', 'en'] as const
export type AppLocale = (typeof LOCALES)[number]

export const VIEWPORT_PRESETS = ['desktop', 'tablet', 'mobile'] as const
export type ViewportPreset = (typeof VIEWPORT_PRESETS)[number]

export const CANVAS_MODES = ['design', 'interact'] as const
export type CanvasMode = (typeof CANVAS_MODES)[number]

export const COMPANION_SPECIES = ['swift', 'cat'] as const
export type CompanionSpecies = (typeof COMPANION_SPECIES)[number]

export const COMPANION_MOODS = ['idle', 'listening', 'working', 'happy', 'warn', 'error'] as const
export type CompanionMood = (typeof COMPANION_MOODS)[number]

export const MODEL_PROVIDERS = ['anthropic', 'gemini', 'openai', 'ollama'] as const
export type ModelProviderId = (typeof MODEL_PROVIDERS)[number]

export const MODEL_ROLE_SLOTS = ['architect', 'vision', 'fast'] as const
export type ModelRoleSlot = (typeof MODEL_ROLE_SLOTS)[number]

export interface ViewportSpec {
  id: ViewportPreset
  width: number
  height: number
  label: { zh: string; en: string }
}

/**
 * Canvas Stage 与离屏 CDP Engine 共用的统一标准逻辑视口（彻底消除预览与真实响应式断点的割裂）
 */
export const VIEWPORT_SPECS: Record<ViewportPreset, ViewportSpec> = {
  desktop: {
    id: 'desktop',
    width: 1280,
    height: 800,
    label: { zh: '桌面', en: 'Desktop' },
  },
  tablet: {
    id: 'tablet',
    width: 768,
    height: 1024,
    label: { zh: '平板', en: 'Tablet' },
  },
  mobile: {
    id: 'mobile',
    width: 390,
    height: 844,
    label: { zh: '手机', en: 'Mobile' },
  },
}

/**
 * 离屏 CDP Engine 标准逻辑渲染视口（与 Canvas Stage 的 VIEWPORT_SPECS 保持完全一致）
 */
export const CDP_VIEWPORT_SPECS: Record<ViewportPreset, ViewportSpec> = {
  desktop: {
    id: 'desktop',
    width: VIEWPORT_SPECS.desktop.width,
    height: VIEWPORT_SPECS.desktop.height,
    label: { zh: '桌面 (1280×800)', en: 'Desktop (1280×800)' },
  },
  tablet: {
    id: 'tablet',
    width: VIEWPORT_SPECS.tablet.width,
    height: VIEWPORT_SPECS.tablet.height,
    label: { zh: '平板 (768×1024)', en: 'Tablet (768×1024)' },
  },
  mobile: {
    id: 'mobile',
    width: VIEWPORT_SPECS.mobile.width,
    height: VIEWPORT_SPECS.mobile.height,
    label: { zh: '手机 (390×844)', en: 'Mobile (390×844)' },
  },
}

export const CDP_CAPTURE_MAX_HEIGHT = 12_000
export const CDP_AUDIT_MAX_HEIGHT = 4_000
export const CDP_AUDIT_DEFAULT_MAX_ROUNDS = 1
export const CDP_AUDIT_MAX_ROUNDS_LIMIT = 3

export interface ProviderPresetMeta {
  id: ModelProviderId
  name: string
  displayName: { zh: string; en: string }
  badge: { zh: string; en: string }
  recommended?: boolean
  desc: { zh: string; en: string }
  defaultBaseUrl: string
  defaultModel: string
  requiresKey: boolean
  placeholderKey: string
}

export const PROVIDER_PRESETS: ProviderPresetMeta[] = [
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    displayName: { zh: 'Anthropic Claude', en: 'Anthropic Claude' },
    badge: { zh: '推荐', en: 'Recommended' },
    recommended: true,
    desc: { zh: '审美与前端结构最稳', en: 'Top aesthetic & frontend structure' },
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    requiresKey: true,
    placeholderKey: 'sk-ant-api03-...',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    displayName: { zh: 'Google Gemini', en: 'Google Gemini' },
    badge: { zh: '多模态强', en: 'Multimodal' },
    desc: { zh: 'CDP 视觉自检性价比高', en: 'High value for CDP visual audit' },
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    requiresKey: true,
    placeholderKey: 'AIzaSy...',
  },
  {
    id: 'openai',
    name: 'OpenAI / Compatible',
    displayName: { zh: 'OpenAI / 兼容中转', en: 'OpenAI / Compatible' },
    badge: { zh: '兼容协议', en: 'Compatible' },
    desc: { zh: '支持自定义 Base URL', en: 'Supports custom Base URL' },
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    requiresKey: true,
    placeholderKey: 'sk-...',
  },
  {
    id: 'ollama',
    name: 'Local Ollama',
    displayName: { zh: '本地 Ollama', en: 'Local Ollama' },
    badge: { zh: '离线', en: 'Local' },
    desc: { zh: '纯本机推理零网络依赖', en: '100% local offline inference' },
    defaultBaseUrl: 'http://127.0.0.1:11434',
    defaultModel: 'qwen2.5-coder:14b',
    requiresKey: false,
    placeholderKey: 'local-no-key-required',
  },
]

export const ALLOWED_MODEL_URL_PROTOCOLS = new Set(['http:', 'https:'])

export function isHttpOrHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim())
    return ALLOWED_MODEL_URL_PROTOCOLS.has(parsed.protocol)
  } catch {
    return false
  }
}

export const ERROR_CODES = {
  INVALID_PAYLOAD: 'FLY_INVALID_PAYLOAD',
  ENCRYPTION_UNAVAILABLE: 'FLY_ENCRYPTION_UNAVAILABLE',
  SECRET_REQUIRED: 'FLY_SECRET_REQUIRED',
  MODEL_NOT_CONFIGURED: 'MODEL_NOT_CONFIGURED',
  MODEL_NO_ROUTES: 'MODEL_NO_ROUTES',
  MODEL_ALL_IN_COOLDOWN: 'MODEL_ALL_IN_COOLDOWN',
  MODEL_MISSING_SECRET: 'MODEL_MISSING_SECRET',
  MODEL_AUTH_ERROR: 'MODEL_AUTH_ERROR',
  MODEL_RATE_LIMITED: 'MODEL_RATE_LIMITED',
  MODEL_UPSTREAM_ERROR: 'MODEL_UPSTREAM_ERROR',
  MODEL_NETWORK_ERROR: 'MODEL_NETWORK_ERROR',
  STREAM_IDLE_TIMEOUT: 'STREAM_IDLE_TIMEOUT',
  STREAM_TOTAL_TIMEOUT: 'STREAM_TOTAL_TIMEOUT',
  STREAM_DROPPED: 'STREAM_DROPPED',
  CONTENT_FILTERED: 'CONTENT_FILTERED',
  EMPTY_RESPONSE: 'EMPTY_RESPONSE',
  TOOL_ARGS_TRUNCATED: 'TOOL_ARGS_TRUNCATED',
  TOOL_ARGS_INVALID: 'TOOL_ARGS_INVALID',
  INVALID_FORMAT: 'INVALID_FORMAT',
  NOT_FOUND: 'FLY_NOT_FOUND',
  PHASE_NOT_IMPLEMENTED: 'FLY_PHASE_NOT_IMPLEMENTED',
  PROTECTED_SKILL: 'FLY_PROTECTED_SKILL',
  SECURITY_VIOLATION: 'FLY_SECURITY_VIOLATION',
  INVALID_SKILL: 'FLY_INVALID_SKILL',
  REGISTRY_ERROR: 'FLY_REGISTRY_ERROR',
  CDP_UNAVAILABLE: 'CDP_UNAVAILABLE',
  CDP_NODE_NOT_FOUND: 'NODE_NOT_FOUND',
  CDP_ZERO_SIZE_NODE: 'ZERO_SIZE_NODE',
  CDP_NAVIGATION_BLOCKED: 'CDP_NAVIGATION_BLOCKED',
  CDP_TIMEOUT: 'CDP_TIMEOUT',
  CDP_CAPTURE_FAILED: 'CDP_CAPTURE_FAILED',
  RUN_IN_PROGRESS: 'RUN_IN_PROGRESS',
} as const

export const MAX_PERSISTED_THINKING_BYTES = 16 * 1024

export const BUNDLED_SKILL_SLUGS = ['superdesign', 'ui-ux-pro-max', 'frontend-design'] as const

export const SKILL_REGISTRY_DEFAULTS = {
  'skillhub.cn': 'https://api.skillhub.cn',
  clawhub: 'https://clawhub.ai',
  github: 'https://github.com',
} as const

export const SKILL_REGISTRIES = ['skillhub.cn', 'clawhub', 'github'] as const
export type SkillRegistryId = (typeof SKILL_REGISTRIES)[number]

export const DEFAULT_PROJECT_TOKENS = {
  schemaVersion: 1 as const,
  sourceSkillSlug: 'superdesign',
  accent: '#2563EB',
  radius: 10,
  fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
  paletteName: 'Cobalt Paper',
  colors: {
    accent: '#2563EB',
    background: '#FAF9F6',
    surface: '#FFFFFF',
    text: '#141413',
    muted: '#64748B',
    border: '#E2E8F0',
  },
  typography: {
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
    headingFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
    baseSizePx: 14,
    scaleRatio: 1.25,
  },
  spacing: {
    unitPx: 8,
    sectionPyPx: 48,
    cardPaddingPx: 20,
  },
  radiusTokens: {
    smPx: 6,
    mdPx: 10,
    lgPx: 16,
  },
  shadows: {
    card: '0 1px 3px rgba(15, 23, 42, 0.08)',
    elevated: '0 12px 32px -8px rgba(15, 23, 42, 0.16)',
  },
}
