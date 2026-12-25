import { existsSync, readFileSync } from 'node:fs'
import { extname, join, posix } from 'node:path'
import { parse as parseBabel } from '@babel/parser'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { ArtifactEngineChoice, ArtifactTier, ProjectTokens } from '@shared/types/domain'
import { getAvailableLucideReactExports } from '../assets/lucideIconResolver'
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

function resolveTailwindSourcePath(relPath: string): string {
  const dir = posix.dirname(relPath.replace(/\\/g, '/'))
  if (!dir || dir === '.') return './'
  const toRoot = posix.relative(dir, '.')
  return toRoot ? `${toRoot.replace(/\/+$/, '')}/` : './'
}

function normalizeEntryCss(rawCss: string, tokens: ProjectTokens, relPath = 'src/index.css'): string {
  const expectedSource = resolveTailwindSourcePath(relPath)
  const expectedImport = `@import "tailwindcss" source("${expectedSource}");`
  const cssDir = posix.dirname(relPath.replace(/\\/g, '/'))

  let css = rawCss
  if (/@import\s+["']tailwindcss["']\s*;/i.test(css)) {
    css = css.replace(/@import\s+["']tailwindcss["']\s*;/gi, () => expectedImport)
  } else if (/@import\s+["']tailwindcss["']\s+source\(["']([^"']+)["']\)\s*;/i.test(css)) {
    css = css.replace(
      /@import\s+["']tailwindcss["']\s+source\(["']([^"']+)["']\)\s*;/gi,
      (fullMatch, rawSource: string) => {
        const resolved = posix.normalize(cssDir === '.' ? rawSource : posix.join(cssDir, rawSource))
        if (resolved === '..' || resolved.startsWith('../')) {
          return expectedImport
        }
        return fullMatch
      },
    )
  } else if (!css.includes('@import "tailwindcss"')) {
    css = `${expectedImport}\n\n${css}`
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
          ? normalizeEntryCss(content, tokens, rel)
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
      "import { Component, type ErrorInfo, type ReactNode, StrictMode } from 'react'\nimport { createRoot, type Root } from 'react-dom/client'\nimport App from './App'\nimport './index.css'\n\nclass AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {\n  state: { error: Error | null } = { error: null }\n  static getDerivedStateFromError(error: Error) { return { error } }\n  componentDidCatch(error: Error, info: ErrorInfo) {\n    window.dispatchEvent(new CustomEvent('app:render-error', { detail: { message: error.message || String(error), stack: error.stack, componentStack: info.componentStack ?? undefined } }))\n  }\n  render() {\n    if (this.state.error) return <div role=\"alert\" className=\"p-6 text-red-600\">{this.state.error.message}</div>\n    return this.props.children\n  }\n}\n\nconst container = document.getElementById('root') as (HTMLElement & { __appRoot?: Root }) | null\nif (container) {\n  const root = container.__appRoot ?? createRoot(container)\n  container.__appRoot = root\n  root.render(<StrictMode><AppErrorBoundary><App /></AppErrorBoundary></StrictMode>)\n}\n",
    )
    assembled['src/main.tsx'] = tplMain
  }

  const hasCssFile = Object.keys(assembled).some((p) => p.toLowerCase().endsWith('.css'))
  if (!hasCssFile || !assembled['src/index.css']) {
    const tplCss = readRuntimeTemplateFile(
      'src/index.css',
      '@import "tailwindcss" source("../");\n',
    )
    assembled['src/index.css'] = normalizeEntryCss(tplCss, tokens, 'src/index.css')
  }

  // Always enforce controlled standalone Vite + React 19 + Tailwind v4 + TypeScript scaffold files
  // so LLM output cannot tamper with executable build scripts/plugins or omit required config fields.
  delete assembled['vite.config.js']
  delete assembled['vite.config.mjs']
  assembled['package.json'] = readRuntimeTemplateFile(
    'package.json',
    '{"name":"fly-ui-artboard-runtime","private":true,"type":"module","scripts":{"dev":"vite","build":"vite build","preview":"vite preview","typecheck":"tsc --noEmit"}}\n',
  )
  assembled['vite.config.ts'] = readRuntimeTemplateFile(
    'vite.config.ts',
    "import tailwindcss from '@tailwindcss/vite'\nimport react from '@vitejs/plugin-react'\nimport { defineConfig } from 'vite'\n\nexport default defineConfig({\n  plugins: [react(), tailwindcss()],\n})\n",
  )
  assembled['tsconfig.json'] = readRuntimeTemplateFile(
    'tsconfig.json',
    '{"compilerOptions":{"target":"ES2022","lib":["ES2022","DOM","DOM.Iterable"],"module":"ESNext","moduleResolution":"bundler","jsx":"react-jsx","noEmit":true,"strict":true,"noUnusedLocals":false,"noUnusedParameters":false},"include":["src"]}\n',
  )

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

export function tryParseToolJson(val: unknown): unknown {
  if (typeof val !== 'string') return val
  const trimmed = val.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return val
  try {
    return JSON.parse(trimmed)
  } catch {
    return val
  }
}

export function extractRawFilesFromWriteToolArgs(
  args: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {}
  const collectFileMap = (raw: unknown): void => {
    const parsed = tryParseToolJson(raw)
    if (!parsed) return
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue
        const rec = item as { path?: string; relativePath?: string; content?: unknown }
        const p = (rec.path ?? rec.relativePath ?? '').trim()
        if (p && typeof rec.content === 'string') {
          out[p] = rec.content
        }
      }
      return
    }
    if (typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string') {
          out[k.trim()] = v
        }
      }
    }
  }

  const artboardsVal = tryParseToolJson(args.artboards)
  if (Array.isArray(artboardsVal) && artboardsVal.length > 0) {
    const first = artboardsVal[0] as { files?: unknown; html?: unknown }
    if (first?.files) collectFileMap(first.files)
    if (typeof first?.html === 'string' && !out['index.html']) {
      out['index.html'] = first.html
    }
  }
  if (args.files) collectFileMap(args.files)
  if (typeof args.html === 'string' && Object.keys(out).length === 0) {
    out['index.html'] = args.html
  }
  return out
}

export function parseWriteArtboardFilesToolArgs(
  args: Record<string, unknown>,
  tokens: ProjectTokens,
  options?: { requestedEngine?: ArtifactEngineChoice },
): StagedArtboardItem[] {
  const maybeArtboards = tryParseToolJson(args.artboards)
  if (Array.isArray(maybeArtboards) && maybeArtboards.length > 0) {
    return maybeArtboards.slice(0, 3).map((raw, idx) =>
      assembleArtboardItem(raw as RawArtboardInput, idx, tokens, options),
    )
  }

  const maybeFiles = tryParseToolJson(args.files)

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
    if (typeof args._raw === 'string' && args._raw.trim().length > 0) {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Tool call JSON arguments were truncated or malformed (${args._raw.length} chars). Call write_artboard_files with ONE complete, concise Artboard per call (sequentially until all requested Variants are staged) so the JSON payload never truncates.`,
      )
    }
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
  'package.json',
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'tsconfig.json',
  'index.html',
  'src/main.tsx',
  'src/main.jsx',
  'main.tsx',
  'main.jsx',
  'src/index.css',
  'index.css',
])

const APP_RUNTIME_CONFIG_PATHS = new Set([
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
])

const ALLOWED_APP_RUNTIME_PACKAGES = new Set([
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
  'lucide-react',
])

const APP_ENTRY_CANDIDATES = ['src/App.tsx', 'src/App.jsx', 'App.tsx', 'App.jsx']

function isAllowedRuntimeModule(specifier: string): boolean {
  if (specifier.startsWith('.')) return true
  if (ALLOWED_APP_RUNTIME_PACKAGES.has(specifier)) return true
  return false
}

function getParserPluginsForFile(relPath: string): Array<'jsx' | 'typescript'> {
  const ext = extname(relPath).toLowerCase()
  if (ext === '.tsx' || ext === '.jsx') return ['jsx', 'typescript']
  if (ext === '.ts' || ext === '.mts') return ['typescript']
  return []
}

function getExportedOrImportedName(
  node: { type: string; name?: string; value?: string },
): string | null {
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name
  if (node.type === 'StringLiteral' && typeof node.value === 'string') return node.value
  return null
}

function validateAppRuntimeCodeQuality(
  title: string,
  files: Record<string, string>,
  toolName = 'write_artboard_files',
): string | null {
  const codeEntries = Object.entries(files).filter(([rel]) => {
    const lower = rel.toLowerCase()
    if (APP_RUNTIME_CONFIG_PATHS.has(lower)) return false
    return /\.(?:tsx|jsx|ts|mts|js|mjs)$/i.test(lower)
  })

  // 1) Parse each file ONCE and cache its Babel AST (unified plugins per extension)
  const astCache = new Map<string, ReturnType<typeof parseBabel>>()
  for (const [relPath, source] of codeEntries) {
    try {
      const ast = parseBabel(source, {
        sourceType: 'module',
        plugins: getParserPluginsForFile(relPath),
        errorRecovery: false,
      })
      astCache.set(relPath, ast)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return `Artboard "${title}" has syntax error in "${relPath}": ${msg}. Fix the syntax error and retry ${toolName}.`
    }
  }

  // 2) Entry App file must have a default export so src/main.tsx renders cleanly
  const entryKey = APP_ENTRY_CANDIDATES.find((cand) => astCache.has(cand))
  if (entryKey) {
    const ast = astCache.get(entryKey)!
    const hasDefaultExport = ast.program.body.some((stmt) => {
      if (stmt.type === 'ExportDefaultDeclaration') return true
      if (stmt.type === 'ExportNamedDeclaration' && stmt.exportKind !== 'type') {
        return stmt.specifiers.some(
          (spec) =>
            spec.type === 'ExportSpecifier' &&
            spec.exportKind !== 'type' &&
            getExportedOrImportedName(
              spec.exported as { type: string; name?: string; value?: string },
            ) === 'default',
        )
      }
      return false
    })
    if (!hasDefaultExport) {
      return `Artboard "${title}" entry "${entryKey}" is missing a default export (e.g. \`export default function App() { ... }\`). Add a default export and retry ${toolName}.`
    }
  }

  // 3) Third-party dependency whitelist (including `import type` / `export type`)
  //    + 4) lucide-react runtime named export validation (imports and re-exports)
  const lucideExports = getAvailableLucideReactExports()
  const disallowedDeps = new Set<string>()
  const unknownLucideIcons = new Set<string>()

  for (const [relPath, ast] of astCache.entries()) {
    for (const stmt of ast.program.body) {
      if (stmt.type === 'ImportDeclaration') {
        const specVal = stmt.source.value
        if (!isAllowedRuntimeModule(specVal)) {
          disallowedDeps.add(`${specVal} (in ${relPath})`)
          continue
        }
        if (specVal === 'lucide-react' && stmt.importKind !== 'type' && lucideExports) {
          for (const spec of stmt.specifiers) {
            if (spec.type !== 'ImportSpecifier' || spec.importKind === 'type') continue
            const importedName = getExportedOrImportedName(
              spec.imported as { type: string; name?: string; value?: string },
            )
            if (importedName && !lucideExports.has(importedName)) {
              unknownLucideIcons.add(`${importedName} (in ${relPath})`)
            }
          }
        }
      } else if (
        (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportAllDeclaration') &&
        stmt.source
      ) {
        const specVal = stmt.source.value
        if (!isAllowedRuntimeModule(specVal)) {
          disallowedDeps.add(`${specVal} (in ${relPath})`)
          continue
        }
        if (
          stmt.type === 'ExportNamedDeclaration' &&
          specVal === 'lucide-react' &&
          stmt.exportKind !== 'type' &&
          lucideExports
        ) {
          for (const spec of stmt.specifiers) {
            if (spec.type !== 'ExportSpecifier' || spec.exportKind === 'type') continue
            const sourceExportName = getExportedOrImportedName(
              spec.local as { type: string; name?: string; value?: string },
            )
            if (sourceExportName && !lucideExports.has(sourceExportName)) {
              unknownLucideIcons.add(`${sourceExportName} (in ${relPath})`)
            }
          }
        }
      }
    }
  }

  if (disallowedDeps.size > 0) {
    return `Artboard "${title}" imports unsupported third-party package(s): ${[...disallowedDeps].slice(0, 6).join(', ')}. Only "react", "react-dom", and "lucide-react" are pre-installed; replace them with built-in React state, Tailwind CSS, or inline SVG.`
  }

  if (unknownLucideIcons.size > 0) {
    return `Artboard "${title}" imports unknown icon(s) from "lucide-react": ${[...unknownLucideIcons].slice(0, 8).join(', ')}. Replace them with real exported icon names from lucide-react.`
  }

  return null
}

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
 * Validate Artboard preflight quality before staging/persisting:
 * - `new` mode: rejects blank/placeholder stubs in both `app-runtime` and `static`
 * - `new` & `iterate` (`app-runtime`): checks missing relative imports, JS/TS/JSX/TSX syntax,
 *   entry `export default`, pre-installed package whitelist (including type imports/exports),
 *   and real `lucide-react` runtime exports (imports & re-exports).
 */
export function validateArtboardPreflight(
  item: StagedArtboardItem,
  targetMode: 'new' | 'iterate',
  options?: { toolName?: 'write_artboard_files' | 'patch_artboard_source' },
): string | null {
  const toolName = options?.toolName ?? 'write_artboard_files'
  if (item.artifactTier === 'app-runtime') {
    const files = item.files ?? {}
    if (targetMode === 'new') {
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
    }
    const missingImports = findMissingRelativeImports(files)
    if (missingImports.length > 0) {
      return `Artboard "${item.title}" imports missing local file(s): ${missingImports.slice(0, 6).join(', ')}. Include ALL imported component files in the same ${toolName} call (or inline them into src/App.tsx).`
    }
    const qualityIssue = validateAppRuntimeCodeQuality(item.title, files, toolName)
    if (qualityIssue) {
      return qualityIssue
    }
    return null
  }

  if (targetMode !== 'new') return null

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

/** @deprecated Use `validateArtboardPreflight` directly. */
export const detectStubArtboardIssue = validateArtboardPreflight
