import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, posix } from 'node:path'
import type { ArtifactTier } from '@shared/types/domain'

const IGNORED_DIRS = new Set(['node_modules', '.git', '.fly-ui', '.vite', 'dist', 'out'])

const APP_RUNTIME_ENTRY_RE = /^(?:src\/)?(?:main|app|index)\.(?:tsx|jsx)$/i
const APP_RUNTIME_SCRIPT_EXTS = new Set(['.tsx', '.jsx'])
const APP_RUNTIME_PKG_DEPS = new Set(['react', 'react-dom', 'vite', 'vue', 'svelte', 'next'])
const STATIC_EXTS = new Set(['.html', '.htm', '.svg'])

/**
 * Recursively collect POSIX-normalized relative file paths inside an Artboard directory,
 * ignoring dependency and cache directories.
 */
export function collectArtboardRelativeFiles(artboardDir: string): string[] {
  if (!existsSync(artboardDir)) return []
  try {
    if (!statSync(artboardDir).isDirectory()) return []
  } catch {
    return []
  }

  const results: string[] = []
  const walk = (currentDir: string, relPrefix: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(currentDir).sort((a, b) => a.localeCompare(b))
    } catch {
      return
    }
    for (const name of entries) {
      if (IGNORED_DIRS.has(name)) continue
      const fullPath = join(currentDir, name)
      const relPath = relPrefix ? posix.join(relPrefix, name) : name
      try {
        const st = statSync(fullPath)
        if (st.isDirectory()) {
          walk(fullPath, relPath)
        } else if (st.isFile()) {
          results.push(relPath)
        }
      } catch {
        // skip unreadable entry
      }
    }
  }

  walk(artboardDir, '')
  return results
}

function hasFrontendPackageManifest(artboardDir: string): boolean {
  const pkgPath = join(artboardDir, 'package.json')
  if (!existsSync(pkgPath)) return false
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, unknown>
      devDependencies?: Record<string, unknown>
      scripts?: Record<string, unknown>
    }
    const allDepKeys = [
      ...Object.keys(parsed.dependencies ?? {}),
      ...Object.keys(parsed.devDependencies ?? {}),
    ]
    if (allDepKeys.some((dep) => APP_RUNTIME_PKG_DEPS.has(dep))) {
      return true
    }
    const scriptText = Object.values(parsed.scripts ?? {})
      .filter((v): v is string => typeof v === 'string')
      .join(' ')
    return /\b(vite|react-scripts|next)\b/i.test(scriptText)
  } catch {
    return false
  }
}

/**
 * Classify an Artboard's directory on disk into one of the three Artifact Tiers:
 * - `app-runtime`: React/Vite/JSX/TSX multi-file app or frontend package manifest
 * - `static`: Self-contained HTML/SVG files without an app-runtime entry
 * - `source-tree`: Non-web native code (.swift, .dart, .kt, etc.) or pure Markdown/spec trees
 */
export function detectArtifactTier(artboardDir: string): ArtifactTier {
  const files = collectArtboardRelativeFiles(artboardDir)
  if (files.length === 0) {
    return 'static'
  }

  const hasAppEntry = files.some((rel) => {
    if (APP_RUNTIME_ENTRY_RE.test(rel)) return true
    return APP_RUNTIME_SCRIPT_EXTS.has(extname(rel).toLowerCase())
  })
  if (hasAppEntry) {
    return 'app-runtime'
  }

  const hasHtmlIndex = files.some((rel) => rel.toLowerCase() === 'index.html')
  const hasSrcScript = files.some((rel) => /^src\/.*\.(?:ts|js|tsx|jsx|mts|mjs)$/i.test(rel))
  if ((hasHtmlIndex && hasSrcScript) || (files.includes('package.json') && hasFrontendPackageManifest(artboardDir))) {
    return 'app-runtime'
  }

  const hasStaticArtifact = files.some((rel) => STATIC_EXTS.has(extname(rel).toLowerCase()))
  if (hasStaticArtifact) {
    return 'static'
  }

  return 'source-tree'
}
