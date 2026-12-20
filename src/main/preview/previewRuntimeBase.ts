import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

export interface PreviewRuntimeBasePaths {
  baseDir: string
  templateDir: string
  cacheDir: string
  nodeModulesDirs: string[]
}

export interface PreviewRuntimeReadiness {
  ready: boolean
  baseDir: string
  templateDir: string
  packages: Record<string, string>
  missing: string[]
}

export interface RuntimePackageAlias {
  find: RegExp
  replacement: string
}

const RUNTIME_PACKAGES = [
  'react',
  'react-dom',
  'lucide-react',
  'vite',
  '@vitejs/plugin-react',
  '@tailwindcss/vite',
  'tailwindcss',
] as const

export const PREVIEW_RUNTIME_TEMPLATE_FILES = [
  'package.json',
  'vite.config.ts',
  'tsconfig.json',
  'index.html',
  'src/main.tsx',
  'src/index.css',
  'src/App.tsx',
] as const

function getAnchorRequire(): NodeRequire {
  if (typeof __filename === 'string') {
    return createRequire(__filename)
  }
  return createRequire(import.meta.url)
}

function resolveResourcesRoot(): string {
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, 'preview-runtime') : '',
    resolve(process.cwd(), 'resources', 'preview-runtime'),
    resolve(__dirname, '../../resources/preview-runtime'),
    resolve(__dirname, '../../../resources/preview-runtime'),
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'template', 'index.html'))) {
      return candidate
    }
  }
  return candidates[1] ?? resolve(process.cwd(), 'resources', 'preview-runtime')
}

function findPackageRoot(
  pkgName: string,
  searchPaths: string[],
): { rootDir: string; version: string; entryPath: string } | null {
  const req = getAnchorRequire()
  let entryPath: string
  try {
    entryPath = req.resolve(pkgName, { paths: searchPaths })
  } catch {
    return null
  }

  let cursor = dirname(entryPath)
  while (cursor && cursor !== dirname(cursor)) {
    const pkgJsonPath = join(cursor, 'package.json')
    if (existsSync(pkgJsonPath)) {
      try {
        const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
          name?: string
          version?: string
        }
        if (parsed.name === pkgName) {
          return {
            rootDir: cursor,
            version: parsed.version ?? '0.0.0',
            entryPath,
          }
        }
      } catch {
        // continue walking up
      }
    }
    cursor = dirname(cursor)
  }
  return null
}

function collectNodeModulesRoots(paths: string[]): string[] {
  const roots = new Set<string>()
  for (const p of paths) {
    if (!p) continue
    let cursor = p
    while (cursor && cursor !== dirname(cursor)) {
      if (cursor.endsWith('node_modules')) {
        roots.add(cursor)
      }
      const nm = join(cursor, 'node_modules')
      if (existsSync(nm)) {
        roots.add(nm)
      }
      cursor = dirname(cursor)
    }
  }
  return [...roots]
}

export function resolvePreviewRuntimeBase(): PreviewRuntimeBasePaths {
  const baseDir = resolveResourcesRoot()
  const templateDir = join(baseDir, 'template')
  const cacheDir = join(baseDir, '.vite-cache')
  mkdirSync(cacheDir, { recursive: true })

  const searchPaths = [
    baseDir,
    process.cwd(),
    resolve(__dirname, '../..'),
    resolve(__dirname, '../../..'),
    process.resourcesPath ?? '',
  ].filter(Boolean)

  const pkgDirs: string[] = [baseDir]
  for (const pkg of RUNTIME_PACKAGES) {
    const resolved = findPackageRoot(pkg, searchPaths)
    if (resolved) {
      pkgDirs.push(resolved.rootDir)
    }
  }

  return {
    baseDir,
    templateDir,
    cacheDir,
    nodeModulesDirs: collectNodeModulesRoots([...searchPaths, ...pkgDirs]),
  }
}

export function resolveRuntimePackageAliases(): {
  aliases: RuntimePackageAlias[]
  allowDirs: string[]
  packages: Record<string, string>
} {
  const base = resolvePreviewRuntimeBase()
  const searchPaths = [base.baseDir, process.cwd(), ...base.nodeModulesDirs]
  const req = getAnchorRequire()

  const reactPkg = findPackageRoot('react', searchPaths)
  const reactDomPkg = findPackageRoot('react-dom', searchPaths)
  const lucidePkg = findPackageRoot('lucide-react', searchPaths)
  const tailwindPkg = findPackageRoot('tailwindcss', searchPaths)

  const aliases: RuntimePackageAlias[] = []
  const allowDirs = new Set<string>([base.baseDir, base.templateDir, ...base.nodeModulesDirs])
  const packages: Record<string, string> = {}

  if (reactPkg) {
    packages.react = reactPkg.version
    allowDirs.add(reactPkg.rootDir)
    const jsxRuntime = req.resolve('react/jsx-runtime', { paths: [reactPkg.rootDir, ...searchPaths] })
    const jsxDevRuntime = req.resolve('react/jsx-dev-runtime', {
      paths: [reactPkg.rootDir, ...searchPaths],
    })
    aliases.push(
      { find: /^react\/jsx-dev-runtime$/, replacement: jsxDevRuntime },
      { find: /^react\/jsx-runtime$/, replacement: jsxRuntime },
      { find: /^react$/, replacement: reactPkg.entryPath },
    )
  }

  if (reactDomPkg) {
    packages['react-dom'] = reactDomPkg.version
    allowDirs.add(reactDomPkg.rootDir)
    const clientEntry = req.resolve('react-dom/client', {
      paths: [reactDomPkg.rootDir, ...searchPaths],
    })
    aliases.push(
      { find: /^react-dom\/client$/, replacement: clientEntry },
      { find: /^react-dom$/, replacement: reactDomPkg.entryPath },
    )
  }

  if (lucidePkg) {
    packages['lucide-react'] = lucidePkg.version
    allowDirs.add(lucidePkg.rootDir)
    const esmEntry = join(lucidePkg.rootDir, 'dist', 'esm', 'lucide-react.mjs')
    const lucideEntry = existsSync(esmEntry) ? esmEntry : lucidePkg.entryPath
    aliases.push(
      { find: /^lucide-react$/, replacement: lucideEntry },
      { find: /^lucide-react\/(.*)$/, replacement: join(lucidePkg.rootDir, '$1') },
    )
  }

  if (tailwindPkg) {
    packages.tailwindcss = tailwindPkg.version
    allowDirs.add(tailwindPkg.rootDir)
    const twIndexCss = join(tailwindPkg.rootDir, 'index.css')
    if (existsSync(twIndexCss)) {
      aliases.push({ find: /^tailwindcss$/, replacement: twIndexCss })
    }
    aliases.push({ find: /^tailwindcss\/(.*)$/, replacement: join(tailwindPkg.rootDir, '$1') })
  }

  return {
    aliases,
    allowDirs: [...allowDirs],
    packages,
  }
}

export function verifyPreviewRuntimeReady(): PreviewRuntimeReadiness {
  const base = resolvePreviewRuntimeBase()
  const searchPaths = [base.baseDir, process.cwd(), ...base.nodeModulesDirs]
  const packages: Record<string, string> = {}
  const missing: string[] = []

  for (const rel of PREVIEW_RUNTIME_TEMPLATE_FILES) {
    if (!existsSync(join(base.templateDir, rel))) {
      missing.push(`template:${rel}`)
    }
  }

  for (const pkgName of RUNTIME_PACKAGES) {
    const resolved = findPackageRoot(pkgName, searchPaths)
    if (!resolved) {
      missing.push(pkgName)
    } else {
      packages[pkgName] = resolved.version
    }
  }

  return {
    ready: missing.length === 0,
    baseDir: base.baseDir,
    templateDir: base.templateDir,
    packages,
    missing,
  }
}
