import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { DEFAULT_PROJECT_TOKENS, ERROR_CODES } from '@shared/constants/workbench'
import type {
  EnsureGitignoreResult,
  ProjectTokens,
  ProjectTokensPatch,
  RepoDevScriptCandidate,
  RepoFrameworkId,
  RepoInspectionResult,
  RepoPackageManager,
} from '@shared/types/domain'
import { mergeProjectTokens, normalizeCompleteHexColor } from '@shared/utils/workbenchMath'
import { writeFileAtomic } from '../storage/casSnapshotStore'
import { PROJ_CSS_VAR_KEYS } from '../utils/cssTokenStyles'
import { checkSymlinkConfinement } from '../utils/pathConfinement'

const MAX_READABLE_CONFIG_BYTES = 512 * 1024

const TAILWIND_CONFIG_CANDIDATES = [
  'tailwind.config.ts',
  'tailwind.config.js',
  'tailwind.config.mjs',
  'tailwind.config.cjs',
]

const CSS_CANDIDATES = [
  'src/index.css',
  'src/app/globals.css',
  'app/globals.css',
  'src/styles/globals.css',
  'src/styles/index.css',
  'src/App.css',
  'src/main.css',
  'src/style.css',
  'styles/globals.css',
  'styles/index.css',
  'app/app.css',
]

const SCRIPT_PRIORITY = ['dev', 'start', 'serve', 'preview', 'dev:client', 'web']

const FLY_UI_IGNORE_LINES = new Set(['.fly-ui', '.fly-ui/', '/.fly-ui', '/.fly-ui/'])

function validateRepoDir(rawRepoPath: string): string {
  const trimmed = rawRepoPath.trim()
  if (!trimmed || /^(?:builtin|fly-ui):\/\//i.test(trimmed)) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Invalid local repository path`)
  }
  const resolved = resolve(trimmed)
  if (!existsSync(resolved)) {
    throw new Error(`${ERROR_CODES.NOT_FOUND}: Repository directory does not exist: ${resolved}`)
  }
  const st = statSync(resolved)
  if (!st.isDirectory()) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Repository path is not a directory: ${resolved}`)
  }
  return resolved
}

function readSafeRepoFile(repoRoot: string, relPath: string): string | null {
  const full = join(repoRoot, relPath)
  const linkCheck = checkSymlinkConfinement(full, repoRoot)
  if (!linkCheck.exists) return null
  if (linkCheck.isSymlink && !linkCheck.safe) return null
  try {
    const st = statSync(linkCheck.realPath ?? full)
    if (!st.isFile() || st.size > MAX_READABLE_CONFIG_BYTES) return null
    return readFileSync(linkCheck.realPath ?? full, 'utf8')
  } catch {
    return null
  }
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[clampByte(r), clampByte(g), clampByte(b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`
}

function hslToHex(h: number, sPct: number, lPct: number): string {
  const hue = (((h % 360) + 360) % 360) / 360
  const s = Math.max(0, Math.min(1, sPct / 100))
  const l = Math.max(0, Math.min(1, lPct / 100))
  if (s === 0) {
    const v = l * 255
    return rgbToHex(v, v, v)
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return rgbToHex(
    hue2rgb(p, q, hue + 1 / 3) * 255,
    hue2rgb(p, q, hue) * 255,
    hue2rgb(p, q, hue - 1 / 3) * 255,
  )
}

function normalizeCssColorToHex(rawValue: string): string | null {
  const val = rawValue.trim()
  if (!val) return null

  const normalized6 = normalizeCompleteHexColor(val)
  if (normalized6) return normalized6

  const hex3 = /^#([0-9A-Fa-f]{3})$/.exec(val)
  if (hex3) {
    const [a, b, c] = hex3[1].split('')
    return `#${a}${a}${b}${b}${c}${c}`.toUpperCase()
  }

  const hex8 = /^#([0-9A-Fa-f]{6})[0-9A-Fa-f]{2}$/.exec(val)
  if (hex8) {
    return `#${hex8[1].toUpperCase()}`
  }

  const rgbMatch = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+[\d.]+%?)?\s*\)$/i.exec(
    val,
  )
  if (rgbMatch) {
    return rgbToHex(Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3]))
  }

  const hslMatch =
    /^hsla?\(\s*(-?[\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:[\s,/]+[\d.]+%?)?\s*\)$/i.exec(
      val,
    )
  if (hslMatch) {
    return hslToHex(Number(hslMatch[1]), Number(hslMatch[2]), Number(hslMatch[3]))
  }

  // Shadcn / Tailwind bare HSL triplet: "222.2 84% 4.9%"
  const bareHsl = /^(-?[\d.]+)\s+([\d.]+)%\s+([\d.]+)%(?:\s*\/\s*[\d.]+%?)?$/.exec(val)
  if (bareHsl) {
    return hslToHex(Number(bareHsl[1]), Number(bareHsl[2]), Number(bareHsl[3]))
  }

  return null
}

function parseRadiusPx(rawValue: string): number | null {
  const val = rawValue.trim().toLowerCase()
  const pxMatch = /^([\d.]+)\s*px$/.exec(val)
  if (pxMatch) {
    const px = Math.round(Number(pxMatch[1]))
    return Number.isFinite(px) ? Math.max(0, Math.min(32, px)) : null
  }
  const remMatch = /^([\d.]+)\s*rem$/.exec(val)
  if (remMatch) {
    const px = Math.round(Number(remMatch[1]) * 16)
    return Number.isFinite(px) ? Math.max(0, Math.min(32, px)) : null
  }
  return null
}

function detectPackageManager(
  repoRoot: string,
  pkgJson: Record<string, unknown> | null,
): RepoPackageManager {
  const pkgManagerField =
    typeof pkgJson?.packageManager === 'string' ? pkgJson.packageManager.trim().toLowerCase() : ''
  if (pkgManagerField.startsWith('pnpm@')) return 'pnpm'
  if (pkgManagerField.startsWith('yarn@')) return 'yarn'
  if (pkgManagerField.startsWith('bun@')) return 'bun'
  if (pkgManagerField.startsWith('npm@')) return 'npm'

  if (existsSync(join(repoRoot, 'pnpm-lock.yaml'))) return 'pnpm'
  if (existsSync(join(repoRoot, 'yarn.lock'))) return 'yarn'
  if (existsSync(join(repoRoot, 'bun.lockb')) || existsSync(join(repoRoot, 'bun.lock'))) {
    return 'bun'
  }
  return 'npm'
}

function detectFramework(
  repoRoot: string,
  pkgJson: Record<string, unknown> | null,
): RepoFrameworkId {
  const deps = {
    ...(typeof pkgJson?.dependencies === 'object' && pkgJson.dependencies !== null
      ? (pkgJson.dependencies as Record<string, unknown>)
      : {}),
    ...(typeof pkgJson?.devDependencies === 'object' && pkgJson.devDependencies !== null
      ? (pkgJson.devDependencies as Record<string, unknown>)
      : {}),
  }
  const has = (name: string) => Object.hasOwn(deps, name)

  if (has('next') || existsSync(join(repoRoot, 'next.config.js')) || existsSync(join(repoRoot, 'next.config.mjs')) || existsSync(join(repoRoot, 'next.config.ts'))) {
    return 'nextjs'
  }
  if (has('nuxt') || existsSync(join(repoRoot, 'nuxt.config.ts')) || existsSync(join(repoRoot, 'nuxt.config.js'))) {
    return 'nuxt'
  }
  if (has('@sveltejs/kit') || has('svelte')) {
    return 'svelte'
  }
  if (has('astro')) {
    return 'astro'
  }
  if (has('@angular/core')) {
    return 'angular'
  }
  if (has('vue')) {
    return 'vue'
  }
  if (has('vite') && has('react')) {
    return 'vite-react'
  }
  if (has('react')) {
    return 'react'
  }
  if (has('vite')) {
    return 'vite'
  }
  return 'unknown'
}

function extractCandidateScripts(
  pkgJson: Record<string, unknown> | null,
  pm: RepoPackageManager,
): { candidates: RepoDevScriptCandidate[]; recommended: string | null } {
  const scriptsRaw =
    typeof pkgJson?.scripts === 'object' && pkgJson.scripts !== null
      ? (pkgJson.scripts as Record<string, unknown>)
      : {}
  const entries = Object.entries(scriptsRaw).filter(
    (pair): pair is [string, string] => typeof pair[1] === 'string' && pair[1].trim().length > 0,
  )

  const seen = new Set<string>()
  const orderedNames: string[] = []
  for (const preferred of SCRIPT_PRIORITY) {
    if (entries.some(([name]) => name === preferred)) {
      seen.add(preferred)
      orderedNames.push(preferred)
    }
  }
  for (const [name] of entries) {
    if (seen.has(name)) continue
    if (/(?:^|:|-)(?:dev|serve|start)(?:$|:|-)/i.test(name)) {
      seen.add(name)
      orderedNames.push(name)
    }
  }

  const candidates: RepoDevScriptCandidate[] = orderedNames.map((name) => {
    const script = scriptsRaw[name] as string
    return {
      name,
      script,
      command: pm,
      args: ['run', name],
    }
  })

  return {
    candidates,
    recommended: candidates[0]?.name ?? null,
  }
}

function extractBalancedBlock(source: string, openBraceIdx: number): string {
  let depth = 0
  for (let i = openBraceIdx; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return source.slice(openBraceIdx + 1, i)
      }
    }
  }
  return ''
}

function extractTailwindTokens(
  content: string,
  patch: ProjectTokensPatch,
): boolean {
  let foundAny = false
  const colorsMatch = /\bcolors\s*:\s*\{/.exec(content)
  if (colorsMatch) {
    const openIdx = colorsMatch.index + colorsMatch[0].length - 1
    const block = extractBalancedBlock(content, openIdx)
    const propRegex = /['"]?([a-zA-Z0-9_-]+)['"]?\s*:\s*['"]([^'"]+)['"]/g
    let match = propRegex.exec(block)
    while (match !== null) {
      const key = match[1].toLowerCase()
      const hex = normalizeCssColorToHex(match[2])
      if (hex) {
        patch.colors = patch.colors ?? {}
        if (key === 'accent' || key === 'primary' || key === 'brand') {
          patch.accent = hex
          patch.colors.accent = hex
          foundAny = true
        } else if (key === 'background' || key === 'bg' || key === 'canvas') {
          patch.colors.background = hex
          foundAny = true
        } else if (key === 'surface' || key === 'card') {
          patch.colors.surface = hex
          foundAny = true
        } else if (key === 'foreground' || key === 'text') {
          patch.colors.text = hex
          foundAny = true
        } else if (key === 'muted') {
          patch.colors.muted = hex
          foundAny = true
        } else if (key === 'border') {
          patch.colors.border = hex
          foundAny = true
        }
      }
      match = propRegex.exec(block)
    }
  }

  const radiusMatch = /\bborderRadius\s*:\s*\{/.exec(content)
  if (radiusMatch) {
    const openIdx = radiusMatch.index + radiusMatch[0].length - 1
    const block = extractBalancedBlock(content, openIdx)
    const propRegex = /['"]?(DEFAULT|md|lg|sm)['"]?\s*:\s*['"]([^'"]+)['"]/g
    let match = propRegex.exec(block)
    while (match !== null) {
      const px = parseRadiusPx(match[2])
      if (px !== null) {
        const k = match[1]
        patch.radiusTokens = patch.radiusTokens ?? {}
        if (k === 'DEFAULT' || k === 'md') {
          patch.radius = px
          patch.radiusTokens.mdPx = px
          foundAny = true
        } else if (k === 'sm') {
          patch.radiusTokens.smPx = px
          foundAny = true
        } else if (k === 'lg') {
          patch.radiusTokens.lgPx = px
          foundAny = true
        }
      }
      match = propRegex.exec(block)
    }
  }

  const fontMatch = /\bfontFamily\s*:\s*\{/.exec(content)
  if (fontMatch) {
    const openIdx = fontMatch.index + fontMatch[0].length - 1
    const block = extractBalancedBlock(content, openIdx)
    const arrMatch = /\b(?:sans|display|heading)\s*:\s*\[([^\]]+)\]/.exec(block)
    if (arrMatch) {
      const fonts = arrMatch[1]
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
      if (fonts.length > 0) {
        const fontStr = fonts.map((f) => (f.includes(' ') ? `'${f}'` : f)).join(', ')
        patch.fontFamily = fontStr
        patch.typography = { ...(patch.typography ?? {}), fontFamily: fontStr }
        foundAny = true
      }
    }
  }

  return foundAny
}

function extractCssTokens(content: string, patch: ProjectTokensPatch): boolean {
  let foundAny = false
  const varRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g
  let match = varRegex.exec(content)
  while (match !== null) {
    const varName = match[1].toLowerCase()
    const rawVal = match[2].trim()

    if (
      varName === '--color-accent' ||
      varName === '--accent' ||
      varName === PROJ_CSS_VAR_KEYS.accent ||
      varName === '--color-primary' ||
      varName === '--primary' ||
      varName === '--color-brand' ||
      varName === '--brand' ||
      varName === '--brand-primary'
    ) {
      const hex = normalizeCssColorToHex(rawVal)
      if (hex) {
        patch.accent = hex
        patch.colors = { ...(patch.colors ?? {}), accent: hex }
        foundAny = true
      }
    } else if (
      varName === '--color-background' ||
      varName === '--background' ||
      varName === '--color-bg' ||
      varName === '--bg-canvas' ||
      varName === PROJ_CSS_VAR_KEYS.bg
    ) {
      const hex = normalizeCssColorToHex(rawVal)
      if (hex) {
        patch.colors = { ...(patch.colors ?? {}), background: hex }
        foundAny = true
      }
    } else if (
      varName === '--color-surface' ||
      varName === '--surface' ||
      varName === '--color-card' ||
      varName === '--card' ||
      varName === '--bg-surface' ||
      varName === PROJ_CSS_VAR_KEYS.surface
    ) {
      const hex = normalizeCssColorToHex(rawVal)
      if (hex) {
        patch.colors = { ...(patch.colors ?? {}), surface: hex }
        foundAny = true
      }
    } else if (
      varName === '--color-foreground' ||
      varName === '--foreground' ||
      varName === '--color-text' ||
      varName === '--text-primary' ||
      varName === PROJ_CSS_VAR_KEYS.text
    ) {
      const hex = normalizeCssColorToHex(rawVal)
      if (hex) {
        patch.colors = { ...(patch.colors ?? {}), text: hex }
        foundAny = true
      }
    } else if (
      varName === '--color-muted' ||
      varName === '--muted' ||
      varName === '--text-muted' ||
      varName === PROJ_CSS_VAR_KEYS.muted
    ) {
      const hex = normalizeCssColorToHex(rawVal)
      if (hex) {
        patch.colors = { ...(patch.colors ?? {}), muted: hex }
        foundAny = true
      }
    } else if (
      varName === '--color-border' ||
      varName === '--border' ||
      varName === '--border-subtle' ||
      varName === PROJ_CSS_VAR_KEYS.border
    ) {
      const hex = normalizeCssColorToHex(rawVal)
      if (hex) {
        patch.colors = { ...(patch.colors ?? {}), border: hex }
        foundAny = true
      }
    } else if (
      varName === '--radius' ||
      varName === '--radius-md' ||
      varName === PROJ_CSS_VAR_KEYS.radius ||
      varName === '--border-radius'
    ) {
      const px = parseRadiusPx(rawVal)
      if (px !== null) {
        patch.radius = px
        patch.radiusTokens = { ...(patch.radiusTokens ?? {}), mdPx: px }
        foundAny = true
      }
    } else if (
      varName === '--font-sans' ||
      varName === '--font-family' ||
      varName === PROJ_CSS_VAR_KEYS.font
    ) {
      const cleanFont = rawVal.replace(/\s+/g, ' ').slice(0, 200)
      if (cleanFont) {
        patch.fontFamily = cleanFont
        patch.typography = { ...(patch.typography ?? {}), fontFamily: cleanFont }
        foundAny = true
      }
    } else if (varName === '--font-display' || varName === '--font-heading') {
      const cleanFont = rawVal.replace(/\s+/g, ' ').slice(0, 200)
      if (cleanFont) {
        patch.typography = { ...(patch.typography ?? {}), headingFamily: cleanFont }
        foundAny = true
      }
    }

    match = varRegex.exec(content)
  }

  return foundAny
}

function hasFlyUiGitignoreRule(content: string): boolean {
  const lines = content.split(/\r?\n/)
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (FLY_UI_IGNORE_LINES.has(trimmed)) {
      return true
    }
  }
  return false
}

/**
 * Strictly read-only repository inspector:
 * Scans package.json, lockfiles, Tailwind config, global CSS custom properties,
 * and .gitignore without mutating any file on disk.
 */
export function inspectLocalRepo(rawRepoPath: string): RepoInspectionResult {
  const repoPath = validateRepoDir(rawRepoPath)

  let pkgJson: Record<string, unknown> | null = null
  const pkgRaw = readSafeRepoFile(repoPath, 'package.json')
  if (pkgRaw) {
    try {
      const parsed = JSON.parse(pkgRaw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        pkgJson = parsed as Record<string, unknown>
      }
    } catch {
      pkgJson = null
    }
  }

  const repoName =
    typeof pkgJson?.name === 'string' && pkgJson.name.trim().length > 0
      ? pkgJson.name.trim().slice(0, 120)
      : basename(repoPath) || 'Mounted Repo'

  const packageManager = detectPackageManager(repoPath, pkgJson)
  const framework = detectFramework(repoPath, pkgJson)
  const { candidates, recommended } = extractCandidateScripts(pkgJson, packageManager)

  const extractedTokens: ProjectTokensPatch = {}
  const tokenSources: string[] = []

  for (const rel of TAILWIND_CONFIG_CANDIDATES) {
    const content = readSafeRepoFile(repoPath, rel)
    if (content && extractTailwindTokens(content, extractedTokens)) {
      tokenSources.push(rel)
    }
  }

  for (const rel of CSS_CANDIDATES) {
    const content = readSafeRepoFile(repoPath, rel)
    if (content && extractCssTokens(content, extractedTokens)) {
      tokenSources.push(rel)
    }
  }

  if (tokenSources.length > 0 && !extractedTokens.paletteName) {
    extractedTokens.paletteName = repoName.slice(0, 80)
  }

  const previewTokens: ProjectTokens = mergeProjectTokens(
    DEFAULT_PROJECT_TOKENS,
    extractedTokens,
    'superdesign',
  )

  const gitignoreContent = readSafeRepoFile(repoPath, '.gitignore')
  const gitignoreExists = gitignoreContent !== null
  const hasFlyUiIgnore = gitignoreContent ? hasFlyUiGitignoreRule(gitignoreContent) : false

  return {
    repoPath,
    repoName,
    framework,
    packageManager,
    candidateScripts: candidates,
    recommendedScript: recommended,
    extractedTokens,
    previewTokens,
    tokenSources,
    gitignoreExists,
    hasFlyUiIgnore,
  }
}

/**
 * Idempotently appends `.fly-ui/` to `<repo>/.gitignore` without modifying
 * existing lines or line endings, and without duplicating an existing rule.
 */
export function ensureGitignoreHasFlyUi(rawRepoPath: string): EnsureGitignoreResult {
  const repoPath = validateRepoDir(rawRepoPath)
  const gitignorePath = join(repoPath, '.gitignore')
  const linkCheck = checkSymlinkConfinement(gitignorePath, repoPath)

  if (linkCheck.isSymlink && !linkCheck.safe) {
    throw new Error(
      `${ERROR_CODES.SECURITY_VIOLATION}: .gitignore symlink escapes repository boundary`,
    )
  }

  if (!linkCheck.exists) {
    writeFileAtomic(gitignorePath, '.fly-ui/\n')
    return {
      gitignorePath,
      updated: true,
      created: true,
      alreadyIgnored: false,
    }
  }

  const lst = lstatSync(gitignorePath)
  if (lst.isDirectory()) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: .gitignore is a directory`)
  }

  const existing = readFileSync(linkCheck.realPath ?? gitignorePath, 'utf8')
  if (hasFlyUiGitignoreRule(existing)) {
    return {
      gitignorePath,
      updated: false,
      created: false,
      alreadyIgnored: true,
    }
  }

  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  const needsLeadingNewline = existing.length > 0 && !existing.endsWith('\n') && !existing.endsWith('\r')
  const nextContent = `${existing}${needsLeadingNewline ? eol : ''}.fly-ui/${eol}`
  writeFileAtomic(gitignorePath, nextContent)

  return {
    gitignorePath,
    updated: true,
    created: false,
    alreadyIgnored: false,
  }
}
