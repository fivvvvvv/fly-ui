import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const RUNTIME_DIR = join(REPO_ROOT, 'resources', 'preview-runtime')
const TEMPLATE_DIR = join(RUNTIME_DIR, 'template')
const MANIFEST_PATH = join(RUNTIME_DIR, 'runtime-manifest.json')
const CACHE_DIR = join(RUNTIME_DIR, '.vite-cache')

const REQUIRED_PACKAGES = [
  'react',
  'react-dom',
  'lucide-react',
  'vite',
  '@vitejs/plugin-react',
  '@tailwindcss/vite',
  'tailwindcss',
]

const REQUIRED_TEMPLATE_FILES = [
  'package.json',
  'vite.config.ts',
  'tsconfig.json',
  'index.html',
  'src/main.tsx',
  'src/index.css',
  'src/App.tsx',
]

const require = createRequire(import.meta.url)

function findPackageRoot(pkgName) {
  let entryPath
  try {
    entryPath = require.resolve(pkgName, { paths: [REPO_ROOT, RUNTIME_DIR] })
  } catch {
    return null
  }
  let dir = dirname(entryPath)
  while (dir && dir !== dirname(dir)) {
    const pkgJsonPath = join(dir, 'package.json')
    if (existsSync(pkgJsonPath)) {
      try {
        const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
        if (parsed.name === pkgName) {
          return { dir, version: String(parsed.version ?? '0.0.0') }
        }
      } catch {
        // continue walking up
      }
    }
    dir = dirname(dir)
  }
  return null
}

function main() {
  mkdirSync(RUNTIME_DIR, { recursive: true })
  mkdirSync(CACHE_DIR, { recursive: true })

  const missingTemplate = REQUIRED_TEMPLATE_FILES.filter(
    (rel) => !existsSync(join(TEMPLATE_DIR, rel)),
  )
  if (missingTemplate.length > 0) {
    console.error(`[prepare-preview-runtime] Missing template files: ${missingTemplate.join(', ')}`)
    process.exit(1)
  }

  const packages = {}
  const missingPackages = []
  for (const pkgName of REQUIRED_PACKAGES) {
    const resolved = findPackageRoot(pkgName)
    if (!resolved) {
      missingPackages.push(pkgName)
    } else {
      packages[pkgName] = resolved.version
    }
  }

  if (missingPackages.length > 0) {
    console.error(
      `[prepare-preview-runtime] Missing offline runtime packages in node_modules: ${missingPackages.join(', ')}`,
    )
    process.exit(1)
  }

  const manifest = {
    schemaVersion: 1,
    templateDir: 'template',
    cacheDir: '.vite-cache',
    packages,
  }
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  console.log(
    `[prepare-preview-runtime] Offline React 19 + Tailwind v4 + Lucide runtime verified (${Object.keys(packages).length} packages).`,
  )
}

main()
