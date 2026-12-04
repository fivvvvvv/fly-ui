export const APP_THEMES = ['obsidian', 'warm', 'crystal', 'alabaster'] as const
export type AppTheme = (typeof APP_THEMES)[number]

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

export const COMPANION_MOODS = ['idle', 'listening', 'working', 'happy'] as const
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

export const VIEWPORT_SPECS: Record<ViewportPreset, ViewportSpec> = {
  desktop: {
    id: 'desktop',
    width: 560,
    height: 520,
    label: { zh: '桌面', en: 'Desktop' },
  },
  tablet: {
    id: 'tablet',
    width: 440,
    height: 540,
    label: { zh: '平板', en: 'Tablet' },
  },
  mobile: {
    id: 'mobile',
    width: 340,
    height: 580,
    label: { zh: '手机', en: 'Mobile' },
  },
}

export interface ProviderPresetMeta {
  id: ModelProviderId
  name: string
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
    badge: { zh: '多模态强', en: 'Multimodal' },
    desc: { zh: 'CDP 视觉自检性价比高', en: 'High value for CDP visual audit' },
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    requiresKey: true,
    placeholderKey: 'AIzaSy...',
  },
  {
    id: 'openai',
    name: 'OpenAI / 兼容中转',
    badge: { zh: '兼容协议', en: 'Compatible' },
    desc: { zh: '支持自定义 Base URL', en: 'Supports custom Base URL' },
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    requiresKey: true,
    placeholderKey: 'sk-...',
  },
  {
    id: 'ollama',
    name: '本地 Ollama',
    badge: { zh: '离线', en: 'Local' },
    desc: { zh: '纯本机推理零网络依赖', en: '100% local offline inference' },
    defaultBaseUrl: 'http://127.0.0.1:11434',
    defaultModel: 'qwen2.5-coder:14b',
    requiresKey: false,
    placeholderKey: 'local-no-key-required',
  },
]

export const ERROR_CODES = {
  INVALID_PAYLOAD: 'FLY_INVALID_PAYLOAD',
  ENCRYPTION_UNAVAILABLE: 'FLY_ENCRYPTION_UNAVAILABLE',
  NOT_FOUND: 'FLY_NOT_FOUND',
  PHASE_NOT_IMPLEMENTED: 'FLY_PHASE_NOT_IMPLEMENTED',
} as const

export const DEFAULT_PROJECT_TOKENS = {
  accent: '#2563EB',
  radius: 10,
  fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
  paletteName: 'Cobalt Paper',
} as const
