import { z } from 'zod'
import type {
  DesignBriefDraft,
  ProjectTokensPatch,
  SkillPresetQuickControl,
} from '@shared/types/domain'
import type { LoadedSkillPackage } from '../skill/skillLoader'

const HexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/)

export const Stage1BriefPayloadSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  titleEn: z.string().trim().min(1).max(120).optional(),
  summary: z.string().trim().min(1).max(1200).optional(),
  summaryEn: z.string().trim().min(1).max(1200).optional(),
  accent: HexColorSchema.optional(),
  paletteName: z.string().trim().min(1).max(80).optional(),
  fontFamily: z.string().trim().min(1).max(200).optional(),
  radius: z.number().min(0).max(32).optional(),
  direction: z.string().trim().min(1).max(80).optional(),
  variantCount: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  artifactEngine: z.enum(['auto', 'static', 'app-runtime']).optional(),
  controlValues: z.record(z.string(), z.unknown()).optional(),
  knowledgeNotes: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
})

export const DesignBriefDraftSchema: z.ZodType<DesignBriefDraft> = z.object({
  id: z.string().min(1),
  skillSlug: z.string().min(1),
  prompt: z.string().min(1),
  title: z.string().optional(),
  titleEn: z.string().optional(),
  summary: z.string().optional(),
  summaryEn: z.string().optional(),
  accent: HexColorSchema,
  direction: z.string().min(1),
  variantCount: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  fastSkip: z.boolean(),
  confirmed: z.boolean(),
  artifactEngine: z.enum(['auto', 'static', 'app-runtime']).optional(),
  quickControls: z
    .array(
      z.object({
        key: z.string().min(1),
        label: z.object({ zh: z.string().min(1), en: z.string().min(1) }),
        type: z.enum(['select', 'chips', 'color-palette', 'variant-count']),
        options: z
          .array(
            z.object({
              value: z.string().min(1),
              label: z.object({ zh: z.string().min(1), en: z.string().min(1) }),
            }),
          )
          .optional(),
        defaultValue: z.unknown(),
      }),
    )
    .optional(),
  controlValues: z.record(z.string(), z.unknown()).optional(),
  tokenPlan: z
    .object({
      mode: z.enum(['inherit', 'reset']),
      sourceSkillSlug: z.string().min(1),
      accent: HexColorSchema,
      paletteName: z.string().min(1),
      fontFamily: z.string().optional(),
      radius: z.number().optional(),
    })
    .optional(),
  visionSummary: z.string().optional(),
  knowledgeNotes: z.array(z.string()).optional(),
  targetMode: z.enum(['new', 'iterate']).optional(),
  targetArtboardId: z.string().nullable().optional(),
  targetLoc: z.string().nullable().optional(),
})

export const ArtifactFileInputSchema = z.object({
  path: z.string().trim().min(1).optional(),
  relativePath: z.string().trim().min(1).optional(),
  content: z.string(),
})

export const GeneratedArtboardItemSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    titleEn: z.string().trim().min(1).max(120).optional(),
    variantLabel: z.string().trim().max(40).optional(),
    themeMode: z.enum(['light', 'dark']).default('light'),
    artifactTier: z.enum(['static', 'app-runtime', 'source-tree']).optional(),
    html: z.string().min(20).optional(),
    files: z.union([z.record(z.string(), z.string()), z.array(ArtifactFileInputSchema)]).optional(),
  })
  .refine(
    (item) => {
      const hasHtml = typeof item.html === 'string' && item.html.trim().length >= 20
      const hasFiles = Array.isArray(item.files)
        ? item.files.length > 0
        : item.files !== undefined && Object.keys(item.files).length > 0
      return hasHtml || hasFiles
    },
    { message: 'Artboard item must include either html or non-empty files' },
  )

export const Stage2OutputSchema = z.object({
  summary: z.string().optional(),
  summaryEn: z.string().optional(),
  artboards: z.array(GeneratedArtboardItemSchema).min(1).max(3),
})

export const GENERIC_FALLBACK_QUICK_CONTROLS: SkillPresetQuickControl[] = [
  {
    key: 'palette',
    label: { zh: '主色板基调', en: 'Color Palette' },
    type: 'color-palette',
    options: [
      { value: '#2563EB', label: { zh: '钴蓝纸感', en: 'Cobalt Paper' } },
      { value: '#0D9488', label: { zh: '松石冷灰', en: 'Mineral Teal' } },
      { value: '#EA580C', label: { zh: '工业信号橙', en: 'Signal Orange' } },
      { value: '#18181B', label: { zh: '极致黑白', en: 'Pure Mono' } },
    ],
    defaultValue: '#2563EB',
  },
  {
    key: 'aestheticDirection',
    label: { zh: '美学方向', en: 'Aesthetic Direction' },
    type: 'chips',
    options: [
      { value: 'editorial', label: { zh: '瑞士编辑排版', en: 'Swiss Editorial' } },
      { value: 'hardware', label: { zh: '精密音频硬件', en: 'Precision Hardware' } },
      { value: 'minimal', label: { zh: '极简高对比', en: 'High-Contrast Minimal' } },
    ],
    defaultValue: 'editorial',
  },
  {
    key: 'variantCount',
    label: { zh: '并行 Variant 数', en: 'Parallel Variants' },
    type: 'variant-count',
    options: [
      { value: '1', label: { zh: '1 个', en: '1 Variant' } },
      { value: '2', label: { zh: '2 个', en: '2 Variants' } },
      { value: '3', label: { zh: '3 个', en: '3 Variants' } },
    ],
    defaultValue: 2,
  },
]

const SKILL_DEFAULT_TOKENS: Record<string, ProjectTokensPatch> = {
  superdesign: {
    sourceSkillSlug: 'superdesign',
    accent: '#2563EB',
    paletteName: 'Cobalt Paper',
    radius: 10,
    colors: {
      accent: '#2563EB',
      background: '#FAF9F6',
      surface: '#FFFFFF',
      text: '#141413',
      muted: '#64748B',
      border: '#E2E8F0',
    },
  },
  'ui-ux-pro-max': {
    sourceSkillSlug: 'ui-ux-pro-max',
    accent: '#0D9488',
    paletteName: 'Paper & Ink',
    radius: 8,
    colors: {
      accent: '#0D9488',
      background: '#F8FAF9',
      surface: '#FFFFFF',
      text: '#134E4A',
      muted: '#5F716F',
      border: '#D5E1DF',
    },
  },
  'frontend-design': {
    sourceSkillSlug: 'frontend-design',
    accent: '#EA580C',
    paletteName: 'Editorial Signal',
    radius: 6,
    colors: {
      accent: '#EA580C',
      background: '#FBF9F5',
      surface: '#FFFFFF',
      text: '#1C1917',
      muted: '#78716C',
      border: '#E7E5E4',
    },
  },
}

export function getSkillDefaultTokensPatch(skillPkg: LoadedSkillPackage | null, slug: string): ProjectTokensPatch {
  const presetMatch = SKILL_DEFAULT_TOKENS[slug]
  if (presetMatch) return presetMatch
  return {
    sourceSkillSlug: skillPkg?.summary.slug ?? slug,
    accent: '#18181B',
    paletteName: 'Studio Mono',
    radius: 10,
    colors: {
      accent: '#18181B',
      background: '#FFFFFF',
      surface: '#FAFAFA',
      text: '#18181B',
      muted: '#71717A',
      border: '#E4E4E7',
    },
  }
}

export function extractJsonFromLlmText(rawText: string): unknown {
  const trimmed = rawText.trim()
  if (!trimmed) {
    throw new Error('Empty LLM response')
  }

  try {
    return JSON.parse(trimmed)
  } catch {
    // try fenced block or first balanced JSON object
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fenceMatch) {
    return JSON.parse(fenceMatch[1].trim())
  }

  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1))
  }

  throw new Error('Unable to parse JSON payload from LLM response')
}
