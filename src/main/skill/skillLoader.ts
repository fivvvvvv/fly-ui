import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { BUNDLED_SKILL_SLUGS, ERROR_CODES } from '@shared/constants/workbench'
import type {
  DesignSkillSummary,
  ParsedSkillDocument,
  SkillFrontmatter,
  SkillPresetManifest,
  SkillSource,
} from '@shared/types/domain'

const LocalizedTextSchema = z.object({
  zh: z.string().min(1),
  en: z.string().min(1),
})

export const SkillPresetManifestSchema = z.object({
  id: z.string().min(1),
  skillSlug: z.string().min(1),
  displayName: LocalizedTextSchema,
  summary: LocalizedTextSchema,
  quickControls: z
    .array(
      z.object({
        key: z.string().min(1),
        label: LocalizedTextSchema,
        type: z.enum(['select', 'chips', 'color-palette', 'variant-count']),
        options: z
          .array(
            z.object({
              value: z.string().min(1),
              label: LocalizedTextSchema,
            }),
          )
          .optional(),
        defaultValue: z.unknown(),
      }),
    )
    .optional(),
  designSystemBridge: z
    .object({
      sourceFileGlob: z.string().min(1),
      parser: z.enum(['markdown-tokens', 'css-vars', 'json']),
    })
    .optional(),
  fallbackCapabilities: z.array(z.literal('ts-bm25-csv-search')).optional(),
  attribution: z.object({
    upstreamRepo: z.string().min(1),
    license: z.string().min(1),
    bundledVersion: z.string().min(1),
  }),
})

export interface InstalledSkillMetaFile {
  source?: SkillSource
  version?: string
  summaryZh?: string
  summaryEn?: string
  registryBaseUrl?: string
  downloadUrl?: string
  installedAt?: string
}

export interface LoadedSkillPackage {
  summary: DesignSkillSummary
  document: ParsedSkillDocument
  preset: SkillPresetManifest | null
  skillDir: string
  meta: InstalledSkillMetaFile | null
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseYamlInlineArray(raw: string): string[] {
  const inner = raw.slice(1, -1).trim()
  if (!inner) return []
  return inner
    .split(',')
    .map((item) => unquoteYamlScalar(item))
    .filter(Boolean)
}

function parseYamlFrontmatterBlock(yamlText: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const lines = yamlText.split(/\r?\n/)
  let activeKey: string | null = null
  let activeMode: 'list' | 'map' | null = null

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const isIndented = /^\s+/.test(rawLine)
    if (isIndented && activeKey) {
      if (trimmed.startsWith('- ')) {
        const current = Array.isArray(result[activeKey]) ? (result[activeKey] as string[]) : []
        current.push(unquoteYamlScalar(trimmed.slice(2)))
        result[activeKey] = current
        activeMode = 'list'
        continue
      }
      const nestedColon = trimmed.indexOf(':')
      if (nestedColon > 0 && activeMode !== 'list') {
        const nestedKey = trimmed.slice(0, nestedColon).trim()
        const nestedVal = unquoteYamlScalar(trimmed.slice(nestedColon + 1))
        const mapObj =
          result[activeKey] && typeof result[activeKey] === 'object' && !Array.isArray(result[activeKey])
            ? (result[activeKey] as Record<string, unknown>)
            : {}
        mapObj[nestedKey] = nestedVal
        result[activeKey] = mapObj
        activeMode = 'map'
        continue
      }
    }

    activeKey = null
    activeMode = null
    const colonIdx = rawLine.indexOf(':')
    if (colonIdx <= 0) continue
    const key = rawLine.slice(0, colonIdx).trim()
    const rest = rawLine.slice(colonIdx + 1).trim()

    if (!rest) {
      activeKey = key
      result[key] = {}
    } else if (rest.startsWith('[') && rest.endsWith(']')) {
      result[key] = parseYamlInlineArray(rest)
    } else {
      result[key] = unquoteYamlScalar(rest)
    }
  }

  return result
}

export function parseSkillMarkdown(raw: string): ParsedSkillDocument {
  const normalized = raw.replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(normalized.trimStart())
  if (!match) {
    throw new Error(`${ERROR_CODES.INVALID_SKILL}: SKILL.md must start with YAML frontmatter (---)`)
  }

  const rawFrontmatter = parseYamlFrontmatterBlock(match[1])
  const name = typeof rawFrontmatter.name === 'string' ? rawFrontmatter.name.trim() : ''
  const description =
    typeof rawFrontmatter.description === 'string' ? rawFrontmatter.description.trim() : ''

  if (!name || !description) {
    throw new Error(
      `${ERROR_CODES.INVALID_SKILL}: SKILL.md frontmatter requires non-empty "name" and "description"`,
    )
  }

  let triggers: string[] = []
  if (Array.isArray(rawFrontmatter.triggers)) {
    triggers = rawFrontmatter.triggers.map((t) => String(t).trim()).filter(Boolean)
  } else if (typeof rawFrontmatter.triggers === 'string') {
    triggers = rawFrontmatter.triggers
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
  }

  const metadata =
    rawFrontmatter.metadata &&
    typeof rawFrontmatter.metadata === 'object' &&
    !Array.isArray(rawFrontmatter.metadata)
      ? (rawFrontmatter.metadata as Record<string, unknown>)
      : undefined

  const frontmatter: SkillFrontmatter = {
    name,
    description,
    triggers,
    ...(typeof rawFrontmatter.version === 'string' && rawFrontmatter.version
      ? { version: rawFrontmatter.version }
      : {}),
    ...(typeof rawFrontmatter.license === 'string' && rawFrontmatter.license
      ? { license: rawFrontmatter.license }
      : {}),
    ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
  }

  return {
    frontmatter,
    body: match[2].trim(),
  }
}

export function parsePresetManifest(raw: string): SkillPresetManifest {
  const parsedJson = JSON.parse(raw) as unknown
  const result = SkillPresetManifestSchema.safeParse(parsedJson)
  if (!result.success) {
    throw new Error(
      `${ERROR_CODES.INVALID_SKILL}: Invalid preset.flyui.json: ${result.error.message}`,
    )
  }
  return result.data
}

export function resolveBundledSkillsDir(options?: {
  bundledSkillsDir?: string
  env?: NodeJS.ProcessEnv
  resourcesPath?: string
}): string {
  const env = options?.env ?? process.env
  const candidates = [
    options?.bundledSkillsDir,
    env.FLY_UI_BUNDLED_SKILLS_DIR,
    options?.resourcesPath ? join(options.resourcesPath, 'skills') : undefined,
    typeof process.resourcesPath === 'string' ? join(process.resourcesPath, 'skills') : undefined,
    resolve(import.meta.dirname, '../../resources/skills'),
    resolve(import.meta.dirname, '../../../resources/skills'),
    resolve(process.cwd(), 'resources/skills'),
  ].filter((c): c is string => Boolean(c && c.trim().length > 0))

  for (const candidate of candidates) {
    const resolved = resolve(candidate)
    if (existsSync(resolved)) {
      return resolved
    }
  }

  return resolve(candidates[candidates.length - 1] ?? join(process.cwd(), 'resources/skills'))
}

export function isBundledProtectedSlug(slug: string, bundledSkillsDir?: string): boolean {
  if ((BUNDLED_SKILL_SLUGS as readonly string[]).includes(slug)) {
    return true
  }
  if (bundledSkillsDir && existsSync(join(bundledSkillsDir, slug, 'SKILL.md'))) {
    return true
  }
  return false
}

function readMetaFile(skillDir: string): InstalledSkillMetaFile | null {
  const metaPath = join(skillDir, '.flyui-skill-meta.json')
  if (!existsSync(metaPath)) return null
  try {
    return JSON.parse(readFileSync(metaPath, 'utf8')) as InstalledSkillMetaFile
  } catch {
    return null
  }
}

function detectLicenseFromDisk(skillDir: string, fallback?: string): string | undefined {
  if (fallback) return fallback
  const licensePath = join(skillDir, 'LICENSE')
  if (!existsSync(licensePath)) return undefined
  const text = readFileSync(licensePath, 'utf8')
  if (text.includes('Apache License') && text.includes('2.0')) return 'Apache-2.0'
  if (text.includes('MIT License')) return 'MIT'
  return undefined
}

function loadSkillFromDirectory(
  skillDir: string,
  slug: string,
  options: { isBundledSource: boolean; isAlsoBundled: boolean },
): LoadedSkillPackage | null {
  const skillMdPath = join(skillDir, 'SKILL.md')
  if (!existsSync(skillMdPath)) return null

  const document = parseSkillMarkdown(readFileSync(skillMdPath, 'utf8'))
  const presetPath = join(skillDir, 'preset.flyui.json')
  let preset: SkillPresetManifest | null = null
  if (existsSync(presetPath)) {
    preset = parsePresetManifest(readFileSync(presetPath, 'utf8'))
  }

  const meta = options.isBundledSource ? null : readMetaFile(skillDir)
  const source: SkillSource = options.isBundledSource
    ? 'bundled'
    : (meta?.source ?? 'local')

  const license = detectLicenseFromDisk(
    skillDir,
    document.frontmatter.license ?? preset?.attribution.license,
  )
  const version =
    meta?.version ?? document.frontmatter.version ?? preset?.attribution.bundledVersion

  const summaryZh =
    preset?.summary.zh ?? meta?.summaryZh ?? document.frontmatter.description
  const summaryEn =
    preset?.summary.en ?? meta?.summaryEn ?? document.frontmatter.description

  const tags: string[] = []
  if (preset) tags.push('Skill Preset')
  if (preset?.fallbackCapabilities?.includes('ts-bm25-csv-search')) tags.push('BM25')
  if (license) tags.push(license)
  if (!options.isBundledSource) {
    tags.push(source === 'local' ? 'Local' : source)
  }

  const summary: DesignSkillSummary = {
    slug,
    name: preset?.displayName.en ?? document.frontmatter.name,
    summary: { zh: summaryZh, en: summaryEn },
    bundled: options.isBundledSource || options.isAlsoBundled,
    installed: true,
    hasPreset: Boolean(preset),
    tags: Array.from(new Set(tags)),
    source,
    ...(version ? { version } : {}),
    ...(license ? { license } : {}),
    ...(meta?.downloadUrl ? { downloadUrl: meta.downloadUrl } : {}),
    ...(preset ? { preset } : {}),
  }

  return {
    summary,
    document,
    preset,
    skillDir,
    meta,
  }
}

function scanSkillsDir(dirPath: string): string[] {
  if (!existsSync(dirPath)) return []
  return readdirSync(dirPath).filter((name) => {
    if (name.startsWith('.')) return false
    const full = join(dirPath, name)
    try {
      return statSync(full).isDirectory() && existsSync(join(full, 'SKILL.md'))
    } catch {
      return false
    }
  })
}

export function loadInstalledSkillPackages(options: {
  bundledSkillsDir?: string
  userSkillsDir: string
}): LoadedSkillPackage[] {
  const bundledDir = resolveBundledSkillsDir({ bundledSkillsDir: options.bundledSkillsDir })
  const bundledSlugs = new Set(scanSkillsDir(bundledDir))
  const userSlugs = new Set(scanSkillsDir(options.userSkillsDir))

  const merged = new Map<string, LoadedSkillPackage>()

  for (const slug of bundledSlugs) {
    try {
      const pkg = loadSkillFromDirectory(join(bundledDir, slug), slug, {
        isBundledSource: true,
        isAlsoBundled: true,
      })
      if (pkg) merged.set(slug, pkg)
    } catch {
      // skip invalid skill directories gracefully
    }
  }

  // User skill directory overrides bundled skills with the same slug
  for (const slug of userSlugs) {
    try {
      const pkg = loadSkillFromDirectory(join(options.userSkillsDir, slug), slug, {
        isBundledSource: false,
        isAlsoBundled: bundledSlugs.has(slug),
      })
      if (pkg) merged.set(slug, pkg)
    } catch {
      // skip invalid user skill directories gracefully
    }
  }

  return Array.from(merged.values()).sort((a, b) => {
    if (a.summary.bundled !== b.summary.bundled) return a.summary.bundled ? -1 : 1
    const order = BUNDLED_SKILL_SLUGS as readonly string[]
    const idxA = order.indexOf(a.summary.slug)
    const idxB = order.indexOf(b.summary.slug)
    if (idxA !== -1 && idxB !== -1) return idxA - idxB
    return a.summary.slug.localeCompare(b.summary.slug)
  })
}

export function loadInstalledSkills(options: {
  bundledSkillsDir?: string
  userSkillsDir: string
}): DesignSkillSummary[] {
  return loadInstalledSkillPackages(options).map((p) => p.summary)
}
