import { existsSync, readFileSync } from 'node:fs'
import { extname, join, posix } from 'node:path'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { ArtifactEngineChoice, ArtifactTier, ProjectTokens } from '@shared/types/domain'
import { resolvePreviewRuntimeBase } from '../preview/previewRuntimeBase'
import { normalizeSafeRelativePath } from '../storage/casSnapshotStore'
import {
  buildProjectTokenRootCssBlock,
  replaceProjectTokenCssDeclarations,
} from '../utils/cssTokenStyles'
import {
  sanitizeAppRuntimeHtml,
  sanitizeSelfContainedHtml,
  sanitizeSourceAssetReferences,
} from './htmlSanitizer'

export interface StagedArtboardItem {
  title: string
  titleEn: string
  variantLabel?: string
  themeMode: 'light' | 'dark'
  artifactTier: ArtifactTier
  html: string
  files?: Record<string, string>
}

export interface RawArtboardInput {
  title?: string
  titleEn?: string
  variantLabel?: string
  themeMode?: 'light' | 'dark'
  artifactTier?: ArtifactTier
  html?: string
  files?: Record<string, string> | Array<{ path?: string; relativePath?: string; content: string }>
}

const APP_RUNTIME_EXTS = new Set(['.tsx', '.jsx'])
const SOURCE_TREE_ONLY_EXTS = new Set([
  '.swift',
  '.dart',
  '.kt',
  '.kts',
  '.java',
  '.py',
  '.rs',
  '.go',
  '.rb',
  '.md',
  '.mdx',
  '.txt',
  '.yaml',
  '.yml',
  '.toml',
])
const STATIC_HTML_EXTS = new Set(['.html', '.htm', '.svg'])

function toSafeFileMap(
  rawFiles:
    | Record<string, string>
    | Array<{ path?: string; relativePath?: string; content: string }>
    | undefined,
): Record<string, string> {
  const out: Record<string, string> = {}
  if (!rawFiles) return out

  if (Array.isArray(rawFiles)) {
    for (const entry of rawFiles) {
      const rawPath = (entry.path ?? entry.relativePath ?? '').trim()
      const safePath = normalizeSafeRelativePath(rawPath)
      out[safePath] = entry.content
    }
    return out
  }

  for (const [rawPath, content] of Object.entries(rawFiles)) {
    const safePath = normalizeSafeRelativePath(rawPath.trim())
    out[safePath] = content
  }
  return out
}

function readRuntimeTemplateFile(relPath: string, fallback: string): string {
  try {
    const { templateDir } = resolvePreviewRuntimeBase()
    const full = join(templateDir, relPath)
    if (existsSync(full)) {
      return readFileSync(full, 'utf8')
    }
  } catch {
    // fallback below
  }
  return fallback
}

function normalizeEntryCss(rawCss: string, tokens: ProjectTokens): string {
  let css = rawCss
  if (/@import\s+["']tailwindcss["']\s*;/i.test(css)) {
    css = css.replace(
      /@import\s+["']tailwindcss["']\s*;/gi,
      () => '@import "tailwindcss" source("../");',
    )
  } else if (!css.includes('@import "tailwindcss"')) {
    css = `@import "tailwindcss" source("../");\n\n${css}`
  }

  const tokenBlock = buildProjectTokenRootCssBlock(tokens)
  if (/--proj-accent\s*:/.test(css)) {
    css = replaceProjectTokenCssDeclarations(css, tokens)
  } else {
    css = `${css.trimEnd()}\n\n${tokenBlock}\n`
  }

  return sanitizeSourceAssetReferences(css, tokens)
}

function inferTierFromFiles(
  fileMap: Record<string, string>,
  hasHtmlString: boolean,
  explicitTier: ArtifactTier | undefined,
  requestedEngine: ArtifactEngineChoice | undefined,
): ArtifactTier {
  const paths = Object.keys(fileMap)
  const exts = paths.map((p) => extname(p).toLowerCase())

  const hasAppScript = exts.some((ext) => APP_RUNTIME_EXTS.has(ext))
  const hasSrcModule = paths.some((p) => /^src\/.*\.(?:ts|js|tsx|jsx|mts|mjs)$/i.test(p))
  const hasHtmlFile = hasHtmlString || exts.some((ext) => STATIC_HTML_EXTS.has(ext))
  const hasSourceTreeOnly =
    paths.length > 0 && !hasAppScript && !hasSrcModule && !hasHtmlFile && exts.some((e) => SOURCE_TREE_ONLY_EXTS.has(e))

  if (explicitTier === 'source-tree' && !hasAppScript && !hasHtmlFile) {
    return 'source-tree'
  }
  if (hasSourceTreeOnly) {
    return 'source-tree'
  }
  if (explicitTier === 'app-runtime' || hasAppScript || hasSrcModule) {
    return 'app-runtime'
  }
  if (requestedEngine === 'app-runtime' && paths.length > 0 && !hasSourceTreeOnly) {
    return 'app-runtime'
  }
  if (explicitTier === 'static' || hasHtmlFile) {
    return 'static'
  }
  return 'source-tree'
}

export function assembleArtboardItem(
  raw: RawArtboardInput,
  index: number,
  tokens: ProjectTokens,
  options?: { requestedEngine?: ArtifactEngineChoice },
): StagedArtboardItem {
  const fileMap = toSafeFileMap(raw.files)
  const rawHtml = typeof raw.html === 'string' && raw.html.trim().length > 0 ? raw.html : undefined
  const title = raw.title?.trim() || (index === 0 ? '主画框 v1' : `Variant v${index + 1}`)
  const titleEn =
    raw.titleEn?.trim() || (index === 0 ? 'Primary Artboard v1' : `Variant v${index + 1}`)
  const themeMode = raw.themeMode === 'dark' ? 'dark' : 'light'
  const variantLabel = raw.variantLabel?.trim() || (index > 0 ? 'Variant' : undefined)

  if (!rawHtml && Object.keys(fileMap).length === 0) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Artboard item has neither html nor files`)
  }

  const tier = inferTierFromFiles(
    fileMap,
    Boolean(rawHtml),
    raw.artifactTier,
    options?.requestedEngine,
  )

  if (tier === 'source-tree') {
    const outFiles: Record<string, string> = {}
    for (const [rel, content] of Object.entries(fileMap)) {
      outFiles[rel] = sanitizeSourceAssetReferences(content, tokens)
    }
    return {
      title,
      titleEn,
      variantLabel,
      themeMode,
      artifactTier: 'source-tree',
      html: '',
      files: outFiles,
    }
  }

  if (tier === 'static') {
    const sourceHtml =
      rawHtml ??
      fileMap['index.html'] ??
      Object.entries(fileMap).find(([p]) => STATIC_HTML_EXTS.has(extname(p).toLowerCase()))?.[1] ??
      ''
    const sanitizedHtml = sanitizeSelfContainedHtml(sourceHtml, tokens)
    const outFiles: Record<string, string> = {}
    for (const [rel, content] of Object.entries(fileMap)) {
      if (rel.toLowerCase() === 'index.html') continue
      outFiles[rel] = /\.(?:css|js|ts|svg)$/i.test(rel)
        ? sanitizeSourceAssetReferences(content, tokens)
        : content
    }
    outFiles['index.html'] = sanitizedHtml
    return {
      title,
      titleEn,
      variantLabel,
      themeMode,
      artifactTier: 'static',
      html: sanitizedHtml,
      files: Object.keys(outFiles).length > 1 ? outFiles : undefined,
    }
  }

  // `app-runtime`: Fill missing Vite React + Tailwind scaffold files from pre-warmed template,
  // enforce Tailwind source isolation + Project Tokens variables, and sanitize assets.
  const assembled: Record<string, string> = {}
  for (const [rel, content] of Object.entries(fileMap)) {
    const lower = rel.toLowerCase()
    if (lower === 'index.html') {
      assembled['index.html'] = sanitizeAppRuntimeHtml(content, tokens)
    } else if (lower.endsWith('.css')) {
      assembled[rel] =
        lower === 'src/index.css' || lower === 'index.css'
          ? normalizeEntryCss(content, tokens)
          : sanitizeSourceAssetReferences(content, tokens)
    } else if (/\.(?:tsx|ts|jsx|js|mts|mjs)$/i.test(lower)) {
      assembled[rel] = sanitizeSourceAssetReferences(content, tokens)
    } else {
      assembled[rel] = content
    }
  }

  if (!assembled['index.html']) {
    const tplHtml = rawHtml && rawHtml.includes('./src/main')
      ? rawHtml
      : readRuntimeTemplateFile(
          'index.html',
          '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Fly-UI Artboard Runtime</title></head><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
        )
    assembled['index.html'] = sanitizeAppRuntimeHtml(tplHtml, tokens)
  }

  const hasAppFile = Boolean(
    assembled['src/App.tsx'] || assembled['src/App.jsx'] || assembled['App.tsx'] || assembled['App.jsx'],
  )
  if (!hasAppFile) {
    const tplApp = readRuntimeTemplateFile(
      'src/App.tsx',
      'export default function App() { return <main className="p-6">Fly-UI Runtime</main> }',
    )
    assembled['src/App.tsx'] = sanitizeSourceAssetReferences(tplApp, tokens)
  }

  const hasMainEntry = Boolean(
    assembled['src/main.tsx'] ||
      assembled['src/main.jsx'] ||
      assembled['main.tsx'] ||
      assembled['main.jsx'],
  )
  if (!hasMainEntry) {
    const tplMain = readRuntimeTemplateFile(
      'src/main.tsx',
      "import { StrictMode } from 'react'\nimport { createRoot } from 'react-dom/client'\nimport App from './App'\nimport './index.css'\n\nconst container = document.getElementById('root')\nif (container) {\n  createRoot(container).render(<StrictMode><App /></StrictMode>)\n}\n",
    )
    assembled['src/main.tsx'] = tplMain
  }

  const hasCssFile = Object.keys(assembled).some((p) => p.toLowerCase().endsWith('.css'))
  if (!hasCssFile || !assembled['src/index.css']) {
    const tplCss = readRuntimeTemplateFile(
      'src/index.css',
      '@import "tailwindcss" source("../");\n',
    )
    assembled['src/index.css'] = normalizeEntryCss(tplCss, tokens)
  }

  return {
    title,
    titleEn,
    variantLabel,
    themeMode,
    artifactTier: 'app-runtime',
    html: assembled['index.html'],
    files: assembled,
  }
}

function isLegacyHtmlArtboardList(
  entries: Array<{
    relativePath?: string
    path?: string
    content?: string
    title?: string
    titleEn?: string
    variantLabel?: string
    themeMode?: string
  }>,
): boolean {
  if (entries.length === 0) return false
  return entries.every((entry) => {
    const p = (entry.relativePath ?? entry.path ?? '').trim().toLowerCase()
    if (!p) return true
    return p.endsWith('.html') || p.endsWith('.htm')
  })
}

function tryParseJsonString(val: unknown): unknown {
  if (typeof val !== 'string') return val
  const trimmed = val.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return val
  try {
    return JSON.parse(trimmed)
  } catch {
    return val
  }
}

export function parseWriteArtboardFilesToolArgs(
  args: Record<string, unknown>,
  tokens: ProjectTokens,
  options?: { requestedEngine?: ArtifactEngineChoice },
): StagedArtboardItem[] {
  const maybeArtboards = tryParseJsonString(args.artboards)
  if (Array.isArray(maybeArtboards) && maybeArtboards.length > 0) {
    return maybeArtboards.slice(0, 3).map((raw, idx) =>
      assembleArtboardItem(raw as RawArtboardInput, idx, tokens, options),
    )
  }

  const maybeFiles = tryParseJsonString(args.files)

  // Support plain object map { "src/App.tsx": "...", ... } for a single multi-file Artboard
  if (maybeFiles && typeof maybeFiles === 'object' && !Array.isArray(maybeFiles)) {
    const fileRecord: Record<string, string> = {}
    for (const [k, v] of Object.entries(maybeFiles as Record<string, unknown>)) {
      if (typeof v === 'string') {
        fileRecord[normalizeSafeRelativePath(k)] = v
      }
    }
    if (Object.keys(fileRecord).length > 0) {
      return [
        assembleArtboardItem(
          {
            title: typeof args.title === 'string' ? args.title : undefined,
            titleEn: typeof args.titleEn === 'string' ? args.titleEn : undefined,
            variantLabel: typeof args.variantLabel === 'string' ? args.variantLabel : undefined,
            themeMode: args.themeMode === 'dark' ? 'dark' : 'light',
            artifactTier:
              args.artifactTier === 'static' ||
              args.artifactTier === 'app-runtime' ||
              args.artifactTier === 'source-tree'
                ? args.artifactTier
                : undefined,
            files: fileRecord,
          },
          0,
          tokens,
          options,
        ),
      ]
    }
  }

  // Support top-level single Artboard { html: "...", title: "..." }
  if (typeof args.html === 'string' && args.html.trim().length >= 20) {
    return [
      assembleArtboardItem(
        {
          title: typeof args.title === 'string' ? args.title : undefined,
          titleEn: typeof args.titleEn === 'string' ? args.titleEn : undefined,
          variantLabel: typeof args.variantLabel === 'string' ? args.variantLabel : undefined,
          themeMode: args.themeMode === 'dark' ? 'dark' : 'light',
          artifactTier:
            args.artifactTier === 'static' ||
            args.artifactTier === 'app-runtime' ||
            args.artifactTier === 'source-tree'
              ? args.artifactTier
              : undefined,
          html: args.html,
        },
        0,
        tokens,
        options,
      ),
    ]
  }

  const rawFiles = Array.isArray(maybeFiles) ? maybeFiles : []
  if (rawFiles.length === 0) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: write_artboard_files requires non-empty artboards or files`)
  }

  const typedEntries = rawFiles as Array<{
    relativePath?: string
    path?: string
    content?: string
    title?: string
    titleEn?: string
    variantLabel?: string
    themeMode?: 'light' | 'dark'
    artifactTier?: ArtifactTier
  }>

  // Validate every relative path up front so traversal/absolute paths are rejected immediately
  for (const entry of typedEntries) {
    const p = (entry.path ?? entry.relativePath ?? '').trim()
    if (p) {
      normalizeSafeRelativePath(p)
    }
  }

  // Legacy Phase 2 compatibility: array of self-contained HTML artboards (1..3 items)
  if (isLegacyHtmlArtboardList(typedEntries) && options?.requestedEngine !== 'app-runtime') {
    return typedEntries
      .slice(0, 3)
      .filter((e) => typeof e.content === 'string' && e.content.trim().length > 0)
      .map((entry, idx) =>
        assembleArtboardItem(
          {
            title: entry.title,
            titleEn: entry.titleEn,
            variantLabel: entry.variantLabel,
            themeMode: entry.themeMode,
            artifactTier: entry.artifactTier,
            html: entry.content,
          },
          idx,
          tokens,
          options,
        ),
      )
  }

  // Multi-file single artboard passed as flat `files` array
  const flatMap: Record<string, string> = {}
  const first = typedEntries[0]
  for (const entry of typedEntries) {
    const rawRel = (entry.path ?? entry.relativePath ?? '').trim()
    if (!rawRel || typeof entry.content !== 'string') continue
    flatMap[normalizeSafeRelativePath(rawRel)] = entry.content
  }
  return [
    assembleArtboardItem(
      {
        title: first?.title,
        titleEn: first?.titleEn,
        variantLabel: first?.variantLabel,
        themeMode: first?.themeMode,
        artifactTier: first?.artifactTier,
        files: flatMap,
      },
      0,
      tokens,
      options,
    ),
  ]
}

const APP_RUNTIME_SCAFFOLD_PATHS = new Set([
  'index.html',
  'src/main.tsx',
  'src/main.jsx',
  'main.tsx',
  'main.jsx',
  'src/index.css',
  'index.css',
])

const TRIVIAL_SINGLE_ELEMENT_JSX_RE =
  /return\s*\(?\s*<(div|main|section|header|h1|h2|p|span)\b[^>]*>[^<>]{0,80}<\/\1>\s*;?\s*\)?/i

const RELATIVE_IMPORT_RE =
  /(?:^|[\r\n;])\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g

const RESOLVABLE_MODULE_EXTS = ['', '.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs', '.json', '.css']

function findMissingRelativeImports(files: Record<string, string>): string[] {
  const normalizedKeys = new Set(Object.keys(files).map((k) => k.replace(/\\/g, '/')))
  const missing: string[] = []

  for (const [relPath, source] of Object.entries(files)) {
    if (!/\.(?:tsx|ts|jsx|js|mts|mjs)$/i.test(relPath)) continue
    const cleanRel = relPath.replace(/\\/g, '/')
    const dir = posix.dirname(cleanRel)
    RELATIVE_IMPORT_RE.lastIndex = 0
    for (let m = RELATIVE_IMPORT_RE.exec(source); m !== null; m = RELATIVE_IMPORT_RE.exec(source)) {
      const rawSpec = m[1].split('?')[0]?.split('#')[0] ?? ''
      if (!rawSpec.startsWith('.')) continue
      const resolvedBase = posix.normalize(dir === '.' ? rawSpec : posix.join(dir, rawSpec))
      if (resolvedBase.startsWith('..')) continue
      const candidates = [
        ...RESOLVABLE_MODULE_EXTS.map((ext) => `${resolvedBase}${ext}`),
        `${resolvedBase}/index.tsx`,
        `${resolvedBase}/index.ts`,
        `${resolvedBase}/index.jsx`,
        `${resolvedBase}/index.js`,
      ]
      if (!candidates.some((cand) => normalizedKeys.has(cand))) {
        if (!missing.includes(resolvedBase)) {
          missing.push(resolvedBase)
        }
      }
    }
  }
  return missing
}

/**
 * Detect blank/placeholder stub Artboards or broken relative imports generated in `new` mode
 * so Stage 2 rejects incomplete builds instead of persisting white-screen Artboards as DONE.
 */
export function detectStubArtboardIssue(
  item: StagedArtboardItem,
  targetMode: 'new' | 'iterate',
): string | null {
  if (targetMode !== 'new') return null

  if (item.artifactTier === 'app-runtime') {
    const files = item.files ?? {}
    const userEntries = Object.entries(files).filter(
      ([rel]) => !APP_RUNTIME_SCAFFOLD_PATHS.has(rel.toLowerCase()),
    )
    if (userEntries.length === 0) {
      return `Artboard "${item.title}" has no user source files (only scaffold files)`
    }
    if (userEntries.length === 1) {
      const source = userEntries[0][1].trim()
      const hasImport = /\bimport\b/.test(source)
      const tagMatches = source.match(/<[a-zA-Z][a-zA-Z0-9.]*\b/g) ?? []
      if (
        source.length < 150 &&
        !hasImport &&
        (tagMatches.length <= 2 || TRIVIAL_SINGLE_ELEMENT_JSX_RE.test(source))
      ) {
        return `Artboard "${item.title}" contains only a minimal placeholder/stub (${source.length} chars). Write a complete, interactive multi-section React + Tailwind UI implementing the Design Brief.`
      }
    }
    const missingImports = findMissingRelativeImports(files)
    if (missingImports.length > 0) {
      return `Artboard "${item.title}" imports missing local file(s): ${missingImports.slice(0, 6).join(', ')}. Include ALL imported component files in the same write_artboard_files call (or inline them into src/App.tsx).`
    }
    return null
  }

  if (item.artifactTier === 'static') {
    const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(item.html)
    const bodyContent = (bodyMatch ? bodyMatch[1] : item.html)
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .trim()
    const tagMatches = bodyContent.match(/<[a-zA-Z][a-zA-Z0-9-]*\b/g) ?? []
    if (bodyContent.length < 80 && tagMatches.length <= 2) {
      return `Artboard "${item.title}" static HTML body is empty or a trivial placeholder (${bodyContent.length} chars). Write a complete, self-contained HTML UI implementing the Design Brief.`
    }
  }

  return null
}
