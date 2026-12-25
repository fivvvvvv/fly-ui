import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { detectArtifactTier } from '@main/preview/artifactDetector'
import { buildPreviewBridgeScript } from '@main/preview/flyPreviewBridge'
import { PreviewEngine } from '@main/preview/previewEngine'
import { AppDatabase } from '@main/storage/database'
import { ProjectWorkspaceStore } from '@main/storage/projectWorkspaceStore'

const createdTempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdTempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (createdTempDirs.length > 0) {
    const dir = createdTempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('ArtifactDetector & ProjectWorkspaceStore tier synchronization', () => {
  it('classifies app-runtime, static, and source-tree directories accurately', () => {
    const root = makeTempDir('fly-ui-detector-')

    // 1. app-runtime with index.html + src/App.tsx (must NOT fall back to static)
    const appDir = join(root, 'artboard-app')
    mkdirSync(join(appDir, 'src'), { recursive: true })
    writeFileSync(join(appDir, 'index.html'), '<html><body><div id="root"></div></body></html>')
    writeFileSync(join(appDir, 'src/main.tsx'), 'export const x = 1')
    writeFileSync(join(appDir, 'src/App.tsx'), 'export function App() { return null }')
    expect(detectArtifactTier(appDir)).toBe('app-runtime')

    // 2. app-runtime via frontend package.json without src/main.tsx
    const pkgAppDir = join(root, 'artboard-pkg-app')
    mkdirSync(pkgAppDir, { recursive: true })
    writeFileSync(
      join(pkgAppDir, 'package.json'),
      JSON.stringify({ dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' } }),
    )
    expect(detectArtifactTier(pkgAppDir)).toBe('app-runtime')

    // 3. static via index.html or svg
    const staticHtmlDir = join(root, 'artboard-static-html')
    mkdirSync(staticHtmlDir, { recursive: true })
    writeFileSync(join(staticHtmlDir, 'index.html'), '<html><body><h1>Static</h1></body></html>')
    expect(detectArtifactTier(staticHtmlDir)).toBe('static')

    const staticSvgDir = join(root, 'artboard-static-svg')
    mkdirSync(staticSvgDir, { recursive: true })
    writeFileSync(join(staticSvgDir, 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    expect(detectArtifactTier(staticSvgDir)).toBe('static')

    // 4. source-tree via non-web native source / markdown docs
    const swiftDir = join(root, 'artboard-swift')
    mkdirSync(join(swiftDir, 'Views'), { recursive: true })
    writeFileSync(join(swiftDir, 'Views/ContentView.swift'), 'import SwiftUI\nstruct ContentView: View {}')
    writeFileSync(join(swiftDir, 'README.md'), '# SwiftUI Screen Spec\n')
    expect(detectArtifactTier(swiftDir)).toBe('source-tree')

    const dartDir = join(root, 'artboard-dart')
    mkdirSync(join(dartDir, 'lib'), { recursive: true })
    writeFileSync(join(dartDir, 'lib/main.dart'), 'void main() {}')
    expect(detectArtifactTier(dartDir)).toBe('source-tree')
  })

  it('synchronizes Artboard.artifactTier from disk directory in ProjectWorkspaceStore.listArtboards', () => {
    const root = makeTempDir('fly-ui-store-tier-')
    const userDataPath = join(root, 'user-data')
    const documentsPath = join(root, 'docs')
    mkdirSync(userDataPath, { recursive: true })
    mkdirSync(documentsPath, { recursive: true })

    const db = new AppDatabase({ dbPath: join(userDataPath, 'app.db'), defaultTheme: 'obsidian' })
    const store = new ProjectWorkspaceStore({
      database: db,
      userDataPath,
      documentsPath,
    })
    store.bootstrap()

    const project = store.createProject({
      name: 'Tier Sync Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    expect(store.listArtboards(project.id)).toEqual([])
    const seeded = store.commitGeneratedArtboards({
      projectId: project.id,
      targetMode: 'new',
      items: [
        {
          title: '静态 1',
          titleEn: 'Static 1',
          themeMode: 'light',
          artifactTier: 'static',
          html: '<html><body>Static 1</body></html>',
        },
        {
          title: '静态 2',
          titleEn: 'Static 2',
          themeMode: 'dark',
          artifactTier: 'static',
          html: '<html><body>Static 2</body></html>',
        },
      ],
    })
    const ab1Id = seeded.artboards[0].id
    const ab2Id = seeded.artboards[1].id
    const initial = store.listArtboards(project.id)
    expect(initial[0]?.artboard.artifactTier).toBe('static')

    // Materialize a React app-runtime directory on disk for ab1Id while disk artboards.json omits/lags artifactTier
    const ab1Dir = store.getArtboardDir(project.id, ab1Id)
    mkdirSync(join(ab1Dir, 'src'), { recursive: true })
    writeFileSync(join(ab1Dir, 'src/main.tsx'), 'import "./index.css";')
    writeFileSync(join(ab1Dir, 'src/App.tsx'), 'export function App() { return <div>App</div> }')

    // Also add a source-tree directory on disk for ab2Id (after removing its index.html)
    const ab2Dir = store.getArtboardDir(project.id, ab2Id)
    rmSync(join(ab2Dir, 'index.html'), { force: true })
    writeFileSync(join(ab2Dir, 'Screen.swift'), 'struct Screen {}')

    const synced = store.listArtboards(project.id)
    const ab1 = synced.find((item) => item.artboard.id === ab1Id)
    const ab2 = synced.find((item) => item.artboard.id === ab2Id)
    expect(ab1?.artboard.artifactTier).toBe('app-runtime')
    expect(ab2?.artboard.artifactTier).toBe('source-tree')

    // Verify artboards.json on disk is also synchronized
    const diskJson = JSON.parse(
      readFileSync(join(project.rootPath, '.fly-ui', 'artboards.json'), 'utf8'),
    ) as { artboards: Array<{ id: string; artifactTier?: string }> }
    expect(diskJson.artboards.find((a) => a.id === ab1Id)?.artifactTier).toBe('app-runtime')
    expect(diskJson.artboards.find((a) => a.id === ab2Id)?.artifactTier).toBe('source-tree')

    db.close()
  })
})

describe('Pre-warmed React 19 + Tailwind v4 + Lucide Preview Runtime Base', () => {
  it('provides offline preview-runtime template, preparation script, and externalized runtime dependencies', async () => {
    const repoRoot = join(import.meta.dirname, '..')
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      scripts?: Record<string, string>
    }

    expect(pkg.dependencies?.vite).toBeTruthy()
    expect(pkg.dependencies?.['@vitejs/plugin-react']).toBeTruthy()
    expect(pkg.dependencies?.['@tailwindcss/vite']).toBeTruthy()
    expect(pkg.dependencies?.tailwindcss).toBeTruthy()
    expect(pkg.dependencies?.react).toBeTruthy()
    expect(pkg.dependencies?.['react-dom']).toBeTruthy()
    expect(pkg.dependencies?.['lucide-react']).toBeTruthy()
    expect(pkg.scripts?.['prepare:preview-runtime']).toBeTruthy()

    const { resolvePreviewRuntimeBase, verifyPreviewRuntimeReady } = await import(
      '@main/preview/previewRuntimeBase'
    )
    const runtimeBase = resolvePreviewRuntimeBase()
    expect(readFileSync(join(runtimeBase.templateDir, 'index.html'), 'utf8')).toContain('src/main.tsx')
    const indexCss = readFileSync(join(runtimeBase.templateDir, 'src/index.css'), 'utf8')
    expect(indexCss).toContain('@import "tailwindcss" source("../");')
    expect(indexCss).toContain('--proj-accent')
    const tplPkg = JSON.parse(readFileSync(join(runtimeBase.templateDir, 'package.json'), 'utf8'))
    expect(tplPkg.scripts?.dev).toBe('vite')
    expect(tplPkg.scripts?.build).toBe('vite build')
    expect(tplPkg.scripts?.preview).toBe('vite preview')
    expect(tplPkg.scripts?.typecheck).toBe('tsc --noEmit')
    expect(readFileSync(join(runtimeBase.templateDir, 'vite.config.ts'), 'utf8')).toContain(
      '@tailwindcss/vite',
    )
    const tplTsconfig = JSON.parse(readFileSync(join(runtimeBase.templateDir, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: Record<string, unknown>
    }
    expect(tplTsconfig.compilerOptions?.jsx).toBe('react-jsx')
    expect(tplTsconfig.compilerOptions?.strict).toBe(true)
    expect(tplTsconfig.compilerOptions?.noUnusedLocals).toBe(false)
    expect(tplTsconfig.compilerOptions?.noUnusedParameters).toBe(false)

    const status = verifyPreviewRuntimeReady()
    expect(status.ready).toBe(true)
    expect(status.packages.vite).toBeTruthy()
    expect(status.packages.react).toBeTruthy()
    expect(status.packages['react-dom']).toBeTruthy()
    expect(status.packages['lucide-react']).toBeTruthy()
    expect(status.packages.tailwindcss).toBeTruthy()
  })
})

function probeWebSocketUpgrade(
  baseUrl: string,
  path: string,
  protocol: string,
): Promise<{ statusCode: number; acceptHeader: string | undefined; wsKey: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(baseUrl)
    const wsKey = Buffer.from('fly-ui-hmr-probe').toString('base64')
    const req = http.request({
      host: url.hostname,
      port: Number(url.port),
      path,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': wsKey,
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Protocol': protocol,
      },
    })
    req.on('upgrade', (res, socket) => {
      const acceptHeader = res.headers['sec-websocket-accept']
      const statusCode = res.statusCode ?? 0
      socket.destroy()
      resolve({ statusCode, acceptHeader, wsKey })
    })
    req.on('response', (res) => {
      const statusCode = res.statusCode ?? 0
      res.resume()
      resolve({ statusCode, acceptHeader: undefined, wsKey })
    })
    req.on('error', reject)
    req.end()
  })
}

function writeExternalReactArtboard(
  dir: string,
  opts: { title: string; twClass: string; externalImgUrl?: string },
): void {
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(
    join(dir, 'index.html'),
    `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>${opts.title}</title></head>
  <body>
    <div id="root"></div>
    <script type="module" src="./src/main.tsx"></script>
  </body>
</html>
`,
  )
  writeFileSync(
    join(dir, 'src/index.css'),
    `@import "tailwindcss" source("../");
:root { --proj-accent: #2563eb; --proj-radius: 10px; --proj-font: sans-serif; }
`,
  )
  writeFileSync(
    join(dir, 'src/main.tsx'),
    `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
`,
  )
  const imgSnippet = opts.externalImgUrl
    ? `<img src="${opts.externalImgUrl}" width={320} height={180} alt="Hero Banner" />`
    : ''
  writeFileSync(
    join(dir, 'src/App.tsx'),
    `import { Sparkles } from 'lucide-react'
export default function App() {
  return (
    <main className="p-6 ${opts.twClass}">
      <Sparkles className="w-4 h-4" />
      <h1 data-fly-loc="App.tsx:6:6" data-el-kind="text"><span className="editable-text">${opts.title}</span></h1>
      ${imgSnippet}
    </main>
  )
}
`,
  )
}

describe('PreviewEngine Unified Single-Origin Loopback Gateway', () => {
  it('serves static-only projects in <50ms without ever loading or initializing Vite', async () => {
    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-static', [
        {
          artboardId: 'ab-static',
          artifactTier: 'static',
          html: '<!DOCTYPE html><html><body><i data-lucide="sparkles"></i><h1>Fast Static</h1></body></html>',
        },
      ])

      // Warm up undici fetch & static pipeline once so shared CI runner jitter does not skew steady-state <50ms check
      const warmRes = await fetch(`${baseUrl}/artboard/proj-static/ab-static/`)
      expect(warmRes.status).toBe(200)
      await warmRes.text()

      const t0 = performance.now()
      const res = await fetch(`${baseUrl}/artboard/proj-static/ab-static/`)
      const elapsedMs = performance.now() - t0
      expect(res.status).toBe(200)
      expect(elapsedMs).toBeLessThan(50)
      expect(res.headers.get('content-security-policy')).toContain("img-src 'self' data: blob:")

      const html = await res.text()
      expect(html).toContain('data-fly-bridge="true"')
      expect(html).toContain('Fast Static')
      expect(html).toContain('<svg')

      const viteStatus = engine.getViteRuntimeStatus()
      expect(viteStatus.loaded).toBe(false)
      expect(viteStatus.instanceCount).toBe(0)
    } finally {
      await engine.stop()
    }
  })

  it('compiles external-dir React 19 + Tailwind v4 + Lucide app-runtime in <3s, isolates Tailwind scanning, shares 1 Vite MPA + HMR WS, and cleans up on project switch', async () => {
    const externalRoot = makeTempDir('fly-ui-external-app-')
    const ab1Dir = join(externalRoot, 'ab-1')
    const ab2Dir = join(externalRoot, 'ab-2')
    writeExternalReactArtboard(ab1Dir, {
      title: 'Variant Alpha',
      twClass: 'bg-emerald-500',
      externalImgUrl: 'https://cdn.example.com/untrusted-hero.jpg',
    })
    writeExternalReactArtboard(ab2Dir, {
      title: 'Variant Beta',
      twClass: 'bg-fuchsia-700',
    })

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-app', [
        {
          artboardId: 'ab-1',
          artifactTier: 'app-runtime',
          artboardDir: ab1Dir,
          html: readFileSync(join(ab1Dir, 'index.html'), 'utf8'),
        },
        {
          artboardId: 'ab-2',
          artifactTier: 'app-runtime',
          artboardDir: ab2Dir,
          html: readFileSync(join(ab2Dir, 'index.html'), 'utf8'),
        },
      ])

      const t0 = performance.now()
      const [htmlRes1, htmlRes2] = await Promise.all([
        fetch(`${baseUrl}/artboard/proj-app/ab-1/`),
        fetch(`${baseUrl}/artboard/proj-app/ab-2/`),
      ])
      expect(htmlRes1.status).toBe(200)
      expect(htmlRes2.status).toBe(200)
      expect(htmlRes1.headers.get('content-security-policy')).toContain("img-src 'self' data: blob:")

      const [html1, html2] = await Promise.all([htmlRes1.text(), htmlRes2.text()])
      expect(html1).toContain('data-fly-bridge="true"')
      expect(html1).toContain('/@vite/client')
      expect(html2).toContain('data-fly-bridge="true"')

      // Disk source must remain 100% free of fly-preview-bridge
      expect(readFileSync(join(ab1Dir, 'index.html'), 'utf8')).not.toContain('data-fly-bridge')

      // Compile JSX/TSX modules + CSS in parallel on the single shared Vite MPA server
      const [mainJsRes1, appJsRes1, cssRes1, cssRes2] = await Promise.all([
        fetch(`${baseUrl}/artboard/proj-app/ab-1/src/main.tsx`),
        fetch(`${baseUrl}/artboard/proj-app/ab-1/src/App.tsx`),
        fetch(`${baseUrl}/artboard/proj-app/ab-1/src/index.css`),
        fetch(`${baseUrl}/artboard/proj-app/ab-2/src/index.css`),
      ])
      const compileMs = performance.now() - t0
      expect(compileMs).toBeLessThan(3000)

      expect(mainJsRes1.status).toBe(200)
      const mainJs1 = await mainJsRes1.text()
      const importMatches = [...mainJs1.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1])
      expect(importMatches.length).toBeGreaterThan(0)
      for (const depSpec of importMatches) {
        if (depSpec.startsWith('/')) {
          const depRes = await fetch(`${baseUrl}${depSpec}`)
          expect(depRes.status).toBe(200)
        }
      }

      expect(appJsRes1.status).toBe(200)
      expect(appJsRes1.headers.get('content-type')).toContain('javascript')
      const appJs1 = await appJsRes1.text()
      expect(appJs1).toContain('Variant Alpha')
      // External http image URL sanitized to offline SVG placeholder
      expect(appJs1).not.toContain('https://cdn.example.com/untrusted-hero.jpg')
      expect(appJs1).toContain('data:image/svg+xml')

      // Tailwind v4 source("../") isolation: ab-1 CSS contains emerald-500, NOT fuchsia-700
      expect(cssRes1.status).toBe(200)
      const css1 = await cssRes1.text()
      expect(css1).toContain('bg-emerald-500')
      expect(css1).not.toContain('bg-fuchsia-700')

      expect(cssRes2.status).toBe(200)
      const css2 = await cssRes2.text()
      expect(css2).toContain('bg-fuchsia-700')
      expect(css2).not.toContain('bg-emerald-500')

      // Only 1 Vite instance active and HMR WebSocket upgrades cleanly on the same loopback port
      const viteStatus = engine.getViteRuntimeStatus()
      expect(viteStatus.loaded).toBe(true)
      expect(viteStatus.instanceCount).toBe(1)
      expect(viteStatus.activeProjectId).toBe('proj-app')

      const viteClientRes = await fetch(`${baseUrl}/@vite/client`)
      const viteClientText = await viteClientRes.text()
      const tokenMatch = /wsToken\s*=\s*["']([^"']+)["']/.exec(viteClientText)
      const wsPath = tokenMatch ? `/?token=${encodeURIComponent(tokenMatch[1])}` : '/'
      const wsProbe = await probeWebSocketUpgrade(baseUrl, wsPath, 'vite-hmr')
      expect(wsProbe.statusCode).toBe(101)
      const expectedAccept = createHash('sha1')
        .update(`${wsProbe.wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      expect(wsProbe.acceptHeader).toBe(expectedAccept)

      // Switching to a static project closes the previous Vite instance cleanly
      engine.activateProject('proj-static-2', [
        {
          artboardId: 'ab-s',
          artifactTier: 'static',
          html: '<html><body><h1>Switched</h1></body></html>',
        },
      ])
      // Allow async close microtask/promise to settle
      await new Promise((r) => setTimeout(r, 80))
      expect(engine.getViteRuntimeStatus().instanceCount).toBe(0)
    } finally {
      await engine.stop()
      expect(engine.getViteRuntimeStatus().instanceCount).toBe(0)
    }
  }, 15000)

  it('returns recoverable error overlay when an app-runtime module has a syntax/compile error without breaking sibling artboards', async () => {
    const externalRoot = makeTempDir('fly-ui-compile-err-')
    const brokenDir = join(externalRoot, 'ab-broken')
    const healthyDir = join(externalRoot, 'ab-healthy')
    writeExternalReactArtboard(brokenDir, { title: 'Broken', twClass: 'bg-slate-900' })
    writeExternalReactArtboard(healthyDir, { title: 'Healthy', twClass: 'bg-blue-600' })
    // Introduce syntax error in broken App.tsx
    writeFileSync(join(brokenDir, 'src/App.tsx'), 'export default function App() { return (<div ;;; }')

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-err', [
        {
          artboardId: 'ab-broken',
          artifactTier: 'app-runtime',
          artboardDir: brokenDir,
          html: readFileSync(join(brokenDir, 'index.html'), 'utf8'),
        },
        {
          artboardId: 'ab-healthy',
          artifactTier: 'app-runtime',
          artboardDir: healthyDir,
          html: readFileSync(join(healthyDir, 'index.html'), 'utf8'),
        },
      ])

      const brokenModuleRes = await fetch(`${baseUrl}/artboard/proj-err/ab-broken/src/App.tsx`)
      expect(brokenModuleRes.status).toBe(200)
      const brokenJs = await brokenModuleRes.text()
      // Serves recoverable browser error overlay script instead of crashing the preview server
      expect(brokenJs).toContain('fly-runtime-compile-error')

      const healthyRes = await fetch(`${baseUrl}/artboard/proj-err/ab-healthy/src/App.tsx`)
      expect(healthyRes.status).toBe(200)
      expect(await healthyRes.text()).toContain('Healthy')
    } finally {
      await engine.stop()
    }
  }, 15000)

  it('renders source-tree artboards (.swift / .dart / .md) on same-origin gateway with file tree, highlighted preview, stage navigation bridge, and zero Vite loading', async () => {
    const sourceRoot = makeTempDir('fly-ui-source-tree-')
    mkdirSync(join(sourceRoot, 'Views'), { recursive: true })
    writeFileSync(
      join(sourceRoot, 'Views/DashboardView.swift'),
      `import SwiftUI\n\nstruct DashboardView: View {\n  var body: some View {\n    Text("Hello SwiftUI <Safe>")\n  }\n}\n`,
    )
    writeFileSync(
      join(sourceRoot, 'SPEC.md'),
      `# Design Spec\n\n- Token accent: \`#2563EB\`\n\n\`\`\`dart\nvoid main() => runApp(App());\n\`\`\`\n`,
    )

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-source-tree', [
        {
          artboardId: 'ab-swift',
          artifactTier: 'source-tree',
          artboardDir: sourceRoot,
          html: '',
        },
      ])

      const res = await fetch(`${baseUrl}/artboard/proj-source-tree/ab-swift/`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-security-policy')).toContain("img-src 'self' data: blob:")

      const html = await res.text()
      expect(html).toContain('data-fly-source-tree="true"')
      expect(html).toContain('Views/DashboardView.swift')
      expect(html).toContain('SPEC.md')
      // XSS-escaped source preview + syntax tokens
      expect(html).toContain('&lt;Safe&gt;')
      expect(html).not.toContain('Hello SwiftUI <Safe>')
      expect(html).toContain('tok-keyword')
      // Stage navigation forwarding bridge (wheel, space pan, shortcuts, exact origin)
      expect(html).toContain('data-fly-bridge="true"')
      expect(html).toContain('FLY_WHEEL')
      expect(html).toContain('FLY_SPACE_KEY')
      expect(html).toContain('FLY_SHORTCUT')
      expect(html).toContain('e.source !== window.parent')

      // Must NOT initialize Vite for source-tree projects
      expect(engine.getViteRuntimeStatus().loaded).toBe(false)
      expect(engine.getViteRuntimeStatus().instanceCount).toBe(0)
    } finally {
      await engine.stop()
    }
  })

  it('blocks symlink escapes in app-runtime artboard subpaths from reaching /@fs', async () => {
    const root = makeTempDir('fly-ui-symlink-subpath-')
    const abDir = join(root, 'ab-app')
    const outsideSecret = join(root, 'host-secret.tsx')
    writeExternalReactArtboard(abDir, { title: 'Safe', twClass: 'bg-blue-500' })
    writeFileSync(outsideSecret, 'export const SECRET = "LEAKED_SECRET";', 'utf8')
    symlinkSync(outsideSecret, join(abDir, 'src', 'Leak.tsx'))

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-sym', [
        {
          artboardId: 'ab-app',
          artifactTier: 'app-runtime',
          artboardDir: abDir,
          html: readFileSync(join(abDir, 'index.html'), 'utf8'),
        },
      ])

      const leakRes = await fetch(`${baseUrl}/artboard/proj-sym/ab-app/src/Leak.tsx`)
      expect(leakRes.status).toBe(404)
      expect(await leakRes.text()).not.toContain('LEAKED_SECRET')
    } finally {
      await engine.stop()
    }
  })

  it('normalizes symlinked artboardDir (e.g. macOS /var -> /private/var) so flyMpaPlugin.transform always sanitizes external assets', async () => {
    const root = makeTempDir('fly-ui-symdir-')
    const realParent = join(root, 'real-parent')
    const symParent = join(root, 'sym-parent')
    const realAbDir = join(realParent, 'ab-1')
    mkdirSync(realParent, { recursive: true })
    symlinkSync(realParent, symParent)

    writeExternalReactArtboard(realAbDir, {
      title: 'Symlink Dir App',
      twClass: 'bg-indigo-600',
      externalImgUrl: 'https://cdn.example.com/symlink-leak.png',
    })

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      const symAbDir = join(symParent, 'ab-1')
      engine.activateProject('proj-symdir', [
        {
          artboardId: 'ab-1',
          artifactTier: 'app-runtime',
          artboardDir: symAbDir,
          html: readFileSync(join(symAbDir, 'index.html'), 'utf8'),
        },
      ])

      const res = await fetch(`${baseUrl}/artboard/proj-symdir/ab-1/src/App.tsx`)
      expect(res.status).toBe(200)
      const js = await res.text()
      expect(js).not.toContain('https://cdn.example.com/symlink-leak.png')
      expect(js).toContain('data:image/svg+xml')
    } finally {
      await engine.stop()
    }
  }, 15000)

  it('serializes closeViteServer and ensureViteServer across rapid project switches without racing or leaking Vite instances', async () => {
    const root = makeTempDir('fly-ui-vite-race-')
    const dirA = join(root, 'proj-a')
    const dirB = join(root, 'proj-b')
    writeExternalReactArtboard(dirA, { title: 'Project A', twClass: 'bg-amber-500' })
    writeExternalReactArtboard(dirB, { title: 'Project B', twClass: 'bg-cyan-500' })

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()

      // 1) Warm up Project A Vite instance
      engine.activateProject('proj-a', [
        {
          artboardId: 'ab-a',
          artifactTier: 'app-runtime',
          artboardDir: dirA,
          html: readFileSync(join(dirA, 'index.html'), 'utf8'),
        },
      ])
      const resA = await fetch(`${baseUrl}/artboard/proj-a/ab-a/src/App.tsx`)
      expect(resA.status).toBe(200)
      expect(await resA.text()).toContain('Project A')

      // 2) Immediately switch to Project B and fire concurrent requests before close settles
      engine.activateProject('proj-b', [
        {
          artboardId: 'ab-b',
          artifactTier: 'app-runtime',
          artboardDir: dirB,
          html: readFileSync(join(dirB, 'index.html'), 'utf8'),
        },
      ])
      const [resB1, resB2] = await Promise.all([
        fetch(`${baseUrl}/artboard/proj-b/ab-b/src/App.tsx`),
        fetch(`${baseUrl}/artboard/proj-b/ab-b/src/App.tsx`),
      ])
      expect(resB1.status).toBe(200)
      expect(resB2.status).toBe(200)
      expect(await resB1.text()).toContain('Project B')
      expect(await resB2.text()).toContain('Project B')

      const status = engine.getViteRuntimeStatus()
      expect(status.instanceCount).toBe(1)
      expect(status.activeProjectId).toBe('proj-b')
    } finally {
      await engine.stop()
      expect(engine.getViteRuntimeStatus().instanceCount).toBe(0)
    }
  }, 15000)

  it('normalizes root-absolute /src/main.tsx entry paths in app-runtime index.html to relative ./src/main.tsx', async () => {
    const abDir = makeTempDir('fly-ui-root-abs-')
    writeExternalReactArtboard(abDir, { title: 'Root Abs Entry', twClass: 'bg-blue-500' })
    const rootAbsHtml = `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /></head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>`
    writeFileSync(join(abDir, 'index.html'), rootAbsHtml, 'utf8')

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-abs', [
        {
          artboardId: 'ab-abs',
          artifactTier: 'app-runtime',
          artboardDir: abDir,
          html: rootAbsHtml,
        },
      ])

      const htmlRes = await fetch(`${baseUrl}/artboard/proj-abs/ab-abs/`)
      expect(htmlRes.status).toBe(200)
      const servedHtml = await htmlRes.text()
      expect(servedHtml).toContain('src="./src/main.tsx"')
      expect(servedHtml).not.toContain('src="/src/main.tsx"')
    } finally {
      await engine.stop()
    }
  }, 15000)

  it('reports CSS compilation errors as executable error overlay module (and CSS error var for direct link requests) instead of silent comments', async () => {
    const abDir = makeTempDir('fly-ui-css-err-')
    writeExternalReactArtboard(abDir, { title: 'CSS Error App', twClass: 'bg-blue-500' })
    writeFileSync(
      join(abDir, 'src/index.css'),
      '@import "tailwindcss" source("../");\n@import "./missing-broken-stylesheet.css";\n',
      'utf8',
    )

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-css-err', [
        {
          artboardId: 'ab-css-err',
          artifactTier: 'app-runtime',
          artboardDir: abDir,
          html: readFileSync(join(abDir, 'index.html'), 'utf8'),
        },
      ])

      // 1) Module import path (`import './index.css'` from src/main.tsx)
      const modRes = await fetch(`${baseUrl}/artboard/proj-css-err/ab-css-err/src/index.css`)
      expect(modRes.status).toBe(200)
      expect(modRes.headers.get('x-fly-compile-error')).toBe('1')
      expect(modRes.headers.get('content-type')).toContain('javascript')
      const modBody = await modRes.text()
      expect(modBody).toContain('fly-runtime-compile-error')
      expect(modBody).toContain('__FLY_REPORT_PREVIEW_ERROR__')
      expect(modBody).toContain('"kind":"css"')

      // 2) Direct stylesheet link request (`Accept: text/css`)
      const directRes = await fetch(
        `${baseUrl}/artboard/proj-css-err/ab-css-err/src/index.css?direct`,
        { headers: { Accept: 'text/css,*/*;q=0.1' } },
      )
      expect(directRes.status).toBe(200)
      expect(directRes.headers.get('x-fly-compile-error')).toBe('1')
      expect(directRes.headers.get('content-type')).toContain('text/css')
      const directBody = await directRes.text()
      expect(directBody).toContain('--fly-css-compile-error:')
    } finally {
      await engine.stop()
    }
  }, 15000)

  it('includes a clean zero-pollution ErrorBoundary in template src/main.tsx and injects an in-memory ErrorBoundary for custom main.tsx entries', async () => {
    const { resolvePreviewRuntimeBase } = await import('@main/preview/previewRuntimeBase')
    const runtimeBase = resolvePreviewRuntimeBase()
    const tplMain = readFileSync(join(runtimeBase.templateDir, 'src/main.tsx'), 'utf8')
    expect(tplMain).toContain('componentDidCatch')
    expect(tplMain).toContain('app:render-error')
    expect(tplMain).not.toContain('data-fly-loc')
    expect(tplMain).not.toContain('data-fly-bridge')
    expect(tplMain).not.toContain('postMessage')

    const abDir = makeTempDir('fly-ui-entry-eb-')
    writeExternalReactArtboard(abDir, { title: 'Custom Main Entry', twClass: 'bg-emerald-500' })
    const diskMainBefore = readFileSync(join(abDir, 'src/main.tsx'), 'utf8')
    expect(diskMainBefore).not.toContain('componentDidCatch')

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-eb', [
        {
          artboardId: 'ab-eb',
          artifactTier: 'app-runtime',
          artboardDir: abDir,
          html: readFileSync(join(abDir, 'index.html'), 'utf8'),
        },
      ])

      const mainRes = await fetch(`${baseUrl}/artboard/proj-eb/ab-eb/src/main.tsx`)
      expect(mainRes.status).toBe(200)
      const compiledMain = await mainRes.text()
      expect(compiledMain).toContain('__FlyPreviewErrorBoundary')
      expect(compiledMain).toContain('app:render-error')
      // Disk source remains untouched & zero-pollution
      expect(readFileSync(join(abDir, 'src/main.tsx'), 'utf8')).toBe(diskMainBefore)
    } finally {
      await engine.stop()
    }
  }, 15000)

  it('captures React render crashes, window.onerror, unhandledrejection, and CSS compile errors in flyPreviewBridge, renders unified overlay, and posts FLY_RUNTIME_ERROR / FLY_FIX_RUNTIME_ERROR / FLY_RETRY_PREVIEW to exact parent origin', () => {
    const scriptHtml = buildPreviewBridgeScript('ab-err-bridge')
    const match = /<script data-fly-bridge="true">([\s\S]*)<\/script>/.exec(scriptHtml)
    expect(match).not.toBeNull()
    const scriptBody = match![1]

    interface MockNode {
      id: string
      tagName: string
      type: string
      disabled: boolean
      attrs: Record<string, string>
      style: {
        cssText?: string
        setProperty?: (k: string, v: string) => void
        [key: string]: unknown
      }
      className: string
      textContent: string
      children: MockNode[]
      parent: MockNode | null
      listeners: Map<string, Array<(ev: unknown) => void>>
      setAttribute: (k: string, v: string) => void
      getAttribute: (k: string) => string | null
      hasAttribute: (k: string) => boolean
      removeAttribute: (k: string) => void
      appendChild: (c: MockNode) => MockNode
      remove: () => void
      addEventListener: (ev: string, fn: (e: unknown) => void) => void
      click: () => void
      querySelector: (sel: string) => MockNode | null
      closest: (sel: string) => MockNode | null
      contains: (other: unknown) => boolean
      classList: { add: () => void; remove: () => void }
    }

    const allNodes: MockNode[] = []
    const makeNode = (tagName: string): MockNode => {
      const node: MockNode = {
        id: '',
        tagName: tagName.toUpperCase(),
        type: '',
        disabled: false,
        attrs: {},
        style: { setProperty: () => {} },
        className: '',
        textContent: '',
        children: [],
        parent: null,
        listeners: new Map(),
        setAttribute(k, v) {
          this.attrs[k] = v
          if (k === 'id') this.id = v
        },
        getAttribute(k) {
          if (k === 'id') return this.id || null
          return this.attrs[k] ?? null
        },
        hasAttribute(k) {
          return k in this.attrs
        },
        removeAttribute(k) {
          delete this.attrs[k]
        },
        appendChild(c) {
          c.parent = this
          this.children.push(c)
          return c
        },
        remove() {
          if (this.parent) {
            this.parent.children = this.parent.children.filter((x) => x !== this)
            this.parent = null
          }
          const idx = allNodes.indexOf(this)
          if (idx >= 0) allNodes.splice(idx, 1)
        },
        addEventListener(ev, fn) {
          const list = this.listeners.get(ev) ?? []
          list.push(fn)
          this.listeners.set(ev, list)
        },
        click() {
          for (const fn of this.listeners.get('click') ?? []) {
            fn({ target: this, preventDefault: () => {}, stopPropagation: () => {} })
          }
        },
        querySelector(sel) {
          const attrMatch = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel)
          const walk = (n: MockNode): MockNode | null => {
            for (const c of n.children) {
              if (attrMatch && c.getAttribute(attrMatch[1]) === attrMatch[2]) return c
              const found = walk(c)
              if (found) return found
            }
            return null
          }
          return walk(this)
        },
        closest(sel) {
          let cur: MockNode | null = this
          while (cur) {
            if (sel === '[data-fly-interactive="true"]' && cur.getAttribute('data-fly-interactive') === 'true') {
              return cur
            }
            cur = cur.parent
          }
          return null
        },
        contains(other) {
          if (other === this) return true
          return this.children.some((c) => c.contains(other))
        },
        classList: { add: () => {}, remove: () => {} },
      }
      allNodes.push(node)
      return node
    }

    const head = makeNode('head')
    const body = makeNode('body')
    const docEl = makeNode('html')
    docEl.appendChild(head)
    docEl.appendChild(body)

    const winListeners = new Map<string, Array<(ev: unknown) => void>>()
    const posted: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = []
    let reloadCount = 0

    const mockWindow: Record<string, unknown> = {
      parent: {
        postMessage(payload: Record<string, unknown>, targetOrigin: string) {
          posted.push({ payload, targetOrigin })
        },
      },
      location: {
        origin: 'http://127.0.0.1:41234',
        href: 'http://127.0.0.1:41234/artboard/proj-1/ab-err-bridge/',
        ancestorOrigins: ['http://localhost:5173'],
        reload() {
          reloadCount += 1
        },
      },
      navigator: { language: 'zh-CN' },
      addEventListener(ev: string, fn: (e: unknown) => void) {
        const list = winListeners.get(ev) ?? []
        list.push(fn)
        winListeners.set(ev, list)
      },
      getComputedStyle() {
        return {
          getPropertyValue: (prop: string) =>
            prop === '--fly-css-compile-error' ? '' : '',
        }
      },
    }

    const mockDocument = {
      head,
      body,
      documentElement: docEl,
      referrer: 'http://localhost:5173/',
      activeElement: null,
      createElement: (tag: string) => makeNode(tag),
      getElementById: (id: string) => allNodes.find((n) => n.id === id) ?? null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    }

    const runner = new Function('window', 'document', 'CSS', 'MutationObserver', scriptBody)
    runner(mockWindow, mockDocument, { escape: (s: string) => s }, undefined)

    const dispatchWin = (type: string, ev: unknown) => {
      for (const fn of winListeners.get(type) ?? []) {
        fn(ev)
      }
    }

    // 1) React ErrorBoundary render crash
    dispatchWin('app:render-error', {
      detail: {
        message: 'Cannot read properties of undefined (reading "map")',
        stack: 'TypeError: Cannot read...\n    at Dashboard (http://127.0.0.1:41234/artboard/proj-1/ab-err-bridge/src/App.tsx:24:11)',
        componentStack: '\n    at Dashboard (src/App.tsx:10:1)\n    at App',
      },
    })

    const overlayAfterReact = mockDocument.getElementById('fly-runtime-compile-error')
    expect(overlayAfterReact).not.toBeNull()
    expect(overlayAfterReact?.getAttribute('data-fly-runtime-error')).toBe('true')
    expect(overlayAfterReact?.getAttribute('data-fly-interactive')).toBe('true')
    expect(overlayAfterReact?.getAttribute('data-fly-error-kind')).toBe('react')

    const reactErrMsg = posted.find(
      (m) => m.payload.type === 'FLY_RUNTIME_ERROR' && (m.payload.error as { kind?: string })?.kind === 'react',
    )
    const reactErr = reactErrMsg?.payload.error as
      | { componentStack?: string; sourceFile?: string }
      | undefined
    expect(reactErrMsg).toBeDefined()
    expect(reactErrMsg?.targetOrigin).toBe('http://localhost:5173')
    expect(reactErr?.componentStack).toContain('Dashboard')
    expect(reactErr?.sourceFile).toBe('src/App.tsx')

    // Click "Fix with AI" button in overlay
    const fixBtn = overlayAfterReact?.querySelector('[data-fly-action="fix-with-ai"]')
    expect(fixBtn).not.toBeNull()
    fixBtn?.click()
    const fixMsg = posted.find((m) => m.payload.type === 'FLY_FIX_RUNTIME_ERROR')
    const fixErr = fixMsg?.payload.error as { message?: string } | undefined
    expect(fixMsg).toBeDefined()
    expect(fixMsg?.targetOrigin).toBe('http://localhost:5173')
    expect(fixErr?.message).toContain('Cannot read properties of undefined')

    // Click "Retry Preview" button in overlay
    const retryBtn = overlayAfterReact?.querySelector('[data-fly-action="retry-preview"]')
    expect(retryBtn).not.toBeNull()
    retryBtn?.click()
    expect(reloadCount).toBe(1)
    expect(posted.some((m) => m.payload.type === 'FLY_RETRY_PREVIEW')).toBe(true)

    // 2) Uncaught window.onerror runtime exception
    dispatchWin('error', {
      message: 'Uncaught ReferenceError: brokenVar is not defined',
      filename: 'http://127.0.0.1:41234/artboard/proj-1/ab-err-bridge/src/App.tsx?t=99',
      lineno: 42,
      colno: 7,
      error: new Error('brokenVar is not defined'),
    })
    const runtimeErrMsg = posted.find(
      (m) => m.payload.type === 'FLY_RUNTIME_ERROR' && (m.payload.error as { kind?: string })?.kind === 'runtime',
    )
    const runtimeErr = runtimeErrMsg?.payload.error as
      | { sourceFile?: string; line?: number }
      | undefined
    expect(runtimeErrMsg).toBeDefined()
    expect(runtimeErr?.sourceFile).toBe('src/App.tsx')
    expect(runtimeErr?.line).toBe(42)

    // 3) Unhandled promise rejection
    dispatchWin('unhandledrejection', {
      reason: new Error('Async data hydration failed'),
    })
    const rejErrMsg = posted.find(
      (m) =>
        m.payload.type === 'FLY_RUNTIME_ERROR' &&
        (m.payload.error as { kind?: string })?.kind === 'unhandledrejection',
    )
    const rejErr = rejErrMsg?.payload.error as { message?: string } | undefined
    expect(rejErrMsg).toBeDefined()
    expect(rejErr?.message).toContain('Async data hydration failed')

    // 4) CSS compilation error reported via bridge hook
    const reportHook = mockWindow.__FLY_REPORT_PREVIEW_ERROR__ as (err: Record<string, unknown>) => void
    expect(typeof reportHook).toBe('function')
    reportHook({
      kind: 'css',
      message: 'Cannot apply unknown utility class `bg-nonexistent`',
      sourceFile: 'src/index.css',
    })
    const cssErrMsg = posted.find(
      (m) => m.payload.type === 'FLY_RUNTIME_ERROR' && (m.payload.error as { kind?: string })?.kind === 'css',
    )
    const cssErr = cssErrMsg?.payload.error as { sourceFile?: string } | undefined
    expect(cssErrMsg).toBeDefined()
    expect(cssErr?.sourceFile).toBe('src/index.css')

    // 5) Direct stylesheet <link> CSS compile error via --fly-css-compile-error CSS variable
    const cssVarPosted: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = []
    const mockWinCssVar: Record<string, unknown> = {
      parent: {
        postMessage(payload: Record<string, unknown>, targetOrigin: string) {
          cssVarPosted.push({ payload, targetOrigin })
        },
      },
      location: {
        origin: 'http://127.0.0.1:41234',
        href: 'http://127.0.0.1:41234/artboard/proj-1/ab-err-bridge/',
        ancestorOrigins: ['http://localhost:5173'],
        reload() {},
      },
      navigator: { language: 'en-US' },
      addEventListener() {},
      getComputedStyle() {
        return {
          getPropertyValue: (prop: string) =>
            prop === '--fly-css-compile-error'
              ? '"Failed to resolve ./missing-theme.css"'
              : prop === '--fly-css-compile-source'
                ? '"src/index.css"'
                : '',
        }
      },
    }
    const runnerCssVar = new Function('window', 'document', 'CSS', 'MutationObserver', scriptBody)
    runnerCssVar(mockWinCssVar, mockDocument, { escape: (s: string) => s }, undefined)
    const cssVarErr = cssVarPosted.find(
      (m) => m.payload.type === 'FLY_RUNTIME_ERROR' && (m.payload.error as { kind?: string })?.kind === 'css',
    )
    const cssVarPayload = cssVarErr?.payload.error as { message?: string } | undefined
    expect(cssVarErr).toBeDefined()
    expect(cssVarPayload?.message).toContain('missing-theme.css')
  })
})

describe('Issue #23 Standalone React Project Verifier (typecheck, build, preview, dev, local assets & --real-install)', () => {
  it('parses CLI args including --real-install and verifies detached app-runtime with ./assets/ through typecheck, build, vite preview, and vite dev', async () => {
    const repoRoot = join(import.meta.dirname, '..')
    const standaloneScriptUrl = pathToFileURL(
      join(repoRoot, 'scripts', 'verify-standalone-react.mjs'),
    ).href
    const standaloneMod = (await import(standaloneScriptUrl)) as {
      parseStandaloneVerifyCliArgs?: (argv: string[]) => {
        artboardDir: string
        realInstall: boolean
        verifyDev: boolean
        verifyTypecheck: boolean
      }
      linkRepoNodeModules: (repoRoot: string, workDir: string) => void
      verifyStandaloneReactArtboard: (opts: Record<string, unknown>) => Promise<{
        ok: boolean
        typecheckOk?: boolean
        previewUrl: string
        devUrl?: string
        jsAssets: string[]
        cssAssets: string[]
        verifiedLocalAssets?: string[]
        realInstall?: boolean
      }>
    }

    expect(typeof standaloneMod.parseStandaloneVerifyCliArgs).toBe('function')
    const parsedCli = standaloneMod.parseStandaloneVerifyCliArgs!([
      '/tmp/sample-ab',
      '--real-install',
      '--skip-dev',
    ])
    expect(parsedCli.artboardDir).toBe('/tmp/sample-ab')
    expect(parsedCli.realInstall).toBe(true)
    expect(parsedCli.verifyDev).toBe(false)
    expect(parsedCli.verifyTypecheck).toBe(true)

    const { assembleArtboardItem } = await import('@main/agent/artifactAssembler')
    const { DEFAULT_PROJECT_TOKENS } = await import('@shared/constants/workbench')

    const root = makeTempDir('fly-ui-standalone-verify-')
    const db = new AppDatabase({ dbPath: join(root, 'app.db'), defaultTheme: 'obsidian' })
    const store = new ProjectWorkspaceStore({ database: db, userDataPath: root })
    try {
      store.bootstrap()
      const proj = store.createProject({
        name: 'Standalone Verify Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      const pngBytes = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf000002050102a729150d0000000049454e44ae426082',
        'hex',
      )
      const imgSource = join(root, 'standalone-hero.png')
      writeFileSync(imgSource, pngBytes)
      const imported = store.importProjectAsset({
        projectId: proj.id,
        sourcePath: imgSource,
        targetName: 'standalone-hero.png',
      })

      const staged = assembleArtboardItem(
        {
          title: '独立工程校验',
          titleEn: 'Standalone Verify App',
          artifactTier: 'app-runtime',
          files: {
            'src/App.tsx': [
              "import { useState } from 'react'",
              "import { Sparkles } from 'lucide-react'",
              '',
              'export default function App() {',
              '  const [count, setCount] = useState(0)',
              '  const unusedLocalHelper = "allowed-by-tsconfig"',
              '  return (',
              '    <main className="min-h-screen p-6 bg-[var(--proj-bg)] text-[var(--proj-text)]">',
              '      <div className="flex items-center gap-2">',
              '        <Sparkles className="w-4 h-4" />',
              '        <h1>Standalone Ready</h1>',
              '      </div>',
              `      <img src="./assets/${imported.fileName}" alt="Hero" width={64} height={64} />`,
              '      <button type="button" onClick={() => setCount((c) => c + 1)}>Count: {count}</button>',
              '    </main>',
              '  )',
              '}',
              '',
            ].join('\n'),
          },
        },
        0,
        DEFAULT_PROJECT_TOKENS,
      )

      const committed = store.commitGeneratedArtboards({
        projectId: proj.id,
        targetMode: 'new',
        items: [staged],
      })
      const abDir = store.getArtboardDir(proj.id, committed.activeArtboardId)

      // 1) Full standalone verification: typecheck + build + preview + dev + ./assets/ zero broken images
      const res = await standaloneMod.verifyStandaloneReactArtboard({
        artboardDir: abDir,
        repoRoot,
        verifyTypecheck: true,
        verifyDev: true,
      })
      expect(res.ok).toBe(true)
      expect(res.typecheckOk).toBe(true)
      expect(res.jsAssets.length).toBeGreaterThan(0)
      expect(res.cssAssets.length).toBeGreaterThan(0)
      expect(res.devUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
      expect(res.verifiedLocalAssets).toContain(imported.fileName)
      expect(res.realInstall).toBe(false)

      // 2) Verify --real-install path invokes installer instead of pre-symlinking repo node_modules
      let installCalledInDir = ''
      const realInstallRes = await standaloneMod.verifyStandaloneReactArtboard({
        artboardDir: abDir,
        repoRoot,
        realInstall: true,
        verifyTypecheck: true,
        verifyDev: false,
        runRealInstall: async (workDir: string) => {
          installCalledInDir = workDir
          standaloneMod.linkRepoNodeModules(repoRoot, workDir)
        },
      })
      expect(realInstallRes.ok).toBe(true)
      expect(realInstallRes.realInstall).toBe(true)
      expect(installCalledInDir).toBeTruthy()

      // 3) Type error is caught by standalone `npm run typecheck`
      writeFileSync(
        join(abDir, 'src/App.tsx'),
        'export default function App() {\n  const broken: number = "not-a-number"\n  return <div>{broken}</div>\n}\n',
        'utf8',
      )
      await expect(
        standaloneMod.verifyStandaloneReactArtboard({
          artboardDir: abDir,
          repoRoot,
          verifyTypecheck: true,
          verifyDev: false,
        }),
      ).rejects.toThrow(/typecheck/i)
    } finally {
      db.close()
    }
  }, 45000)
})

describe('PreviewEngine Pure CDP Observation Mode (?fly_cdp=1)', () => {
  it('omits flyPreviewBridge UI while preserving data-fly-loc and tokens for static artboards on ?fly_cdp=1', async () => {
    const engine = new PreviewEngine()
    const baseUrl = await engine.start()
    try {
      engine.activateProject('proj-cdp-static', [
        {
          artboardId: 'ab-static',
          artifactTier: 'static',
          html: `<!DOCTYPE html>
<html lang="en">
  <body>
    <main class="hero">
      <h1>Clean CDP Target</h1>
      <button type="button">Launch</button>
    </main>
  </body>
</html>`,
          tokens: { accent: '#10B981', radius: 12, fontFamily: 'Inter, sans-serif' },
        },
      ])

      // Normal interactive mode keeps flyPreviewBridge & data-fly-loc
      const normalRes = await fetch(`${baseUrl}/artboard/proj-cdp-static/ab-static/`)
      expect(normalRes.status).toBe(200)
      const normalHtml = await normalRes.text()
      expect(normalHtml).toContain('data-fly-bridge="true"')
      expect(normalHtml).toContain('data-fly-loc="index.html:')
      expect(normalHtml).toContain('--proj-accent:#10B981')

      // Pure CDP mode skips flyPreviewBridge but keeps data-fly-loc & project tokens
      const cdpRes = await fetch(`${baseUrl}/artboard/proj-cdp-static/ab-static/?fly_cdp=1`)
      expect(cdpRes.status).toBe(200)
      const cdpHtml = await cdpRes.text()
      expect(cdpHtml).not.toContain('data-fly-bridge')
      expect(cdpHtml).not.toContain('fly-bridge-selected')
      expect(cdpHtml).toContain('data-fly-loc="index.html:')
      expect(cdpHtml).toContain('--proj-accent:#10B981')
    } finally {
      await engine.stop()
    }
  })

  it('omits flyPreviewBridge UI on app-runtime ?fly_cdp=1 while keeping data-fly-loc, compile errors, and ErrorBoundary markers + console.error', async () => {
    const root = makeTempDir('fly-ui-cdp-app-')
    const abDir = join(root, 'ab-app')
    mkdirSync(join(abDir, 'src'), { recursive: true })
    writeFileSync(
      join(abDir, 'index.html'),
      '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
    )
    // Entry without custom ErrorBoundary to test injectPreviewErrorBoundaryIntoEntry
    writeFileSync(
      join(abDir, 'src/main.tsx'),
      [
        "import { createRoot } from 'react-dom/client'",
        "import App from './App'",
        "const root = document.getElementById('root')",
        'if (root) createRoot(root).render(<App />)',
      ].join('\n'),
    )
    writeFileSync(
      join(abDir, 'src/App.tsx'),
      'export default function App() {\n  return <section className="hero"><h1>App Runtime CDP</h1></section>\n}\n',
    )

    const abBrokenDir = join(root, 'ab-broken')
    mkdirSync(join(abBrokenDir, 'src'), { recursive: true })
    writeFileSync(
      join(abBrokenDir, 'index.html'),
      '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
    )
    writeFileSync(
      join(abBrokenDir, 'src/main.tsx'),
      "import App from './App'; console.log(App)\n",
    )
    writeFileSync(
      join(abBrokenDir, 'src/App.tsx'),
      'export default function App() { return <div><span>unclosed</div> }\n',
    )

    const engine = new PreviewEngine()
    const baseUrl = await engine.start()
    try {
      engine.activateProject('proj-cdp-app', [
        {
          artboardId: 'ab-app',
          artifactTier: 'app-runtime',
          artboardDir: abDir,
          html: '',
        },
        {
          artboardId: 'ab-broken',
          artifactTier: 'app-runtime',
          artboardDir: abBrokenDir,
          html: '',
        },
      ])

      // 1) Normal app-runtime HTML includes flyPreviewBridge
      const normalHtml = await (await fetch(`${baseUrl}/artboard/proj-cdp-app/ab-app/`)).text()
      expect(normalHtml).toContain('data-fly-bridge="true"')

      // 2) ?fly_cdp=1 HTML skips flyPreviewBridge
      const cdpHtml = await (await fetch(`${baseUrl}/artboard/proj-cdp-app/ab-app/?fly_cdp=1`)).text()
      expect(cdpHtml).not.toContain('data-fly-bridge')
      expect(cdpHtml).not.toContain('fly-bridge-selected')

      // 3) Babel JSX instrumentation retains data-fly-loc
      const appJs = await (await fetch(`${baseUrl}/artboard/proj-cdp-app/ab-app/src/App.tsx`)).text()
      expect(appJs).toContain('data-fly-loc')
      expect(appJs).toContain('src/App.tsx:')

      // 4) Injected ErrorBoundary emits data-fly-runtime-error DOM marker + console.error
      const mainJs = await (await fetch(`${baseUrl}/artboard/proj-cdp-app/ab-app/src/main.tsx`)).text()
      expect(mainJs).toContain('data-fly-runtime-error')
      expect(mainJs).toContain('console.error')

      // 5) Template preview-runtime/template/src/main.tsx also emits data-fly-runtime-error + console.error
      const templateMain = readFileSync(
        join(process.cwd(), 'resources', 'preview-runtime', 'template', 'src', 'main.tsx'),
        'utf8',
      )
      expect(templateMain).toContain('data-fly-runtime-error')
      expect(templateMain).toContain('console.error')

      // 6) Compile error overlay module keeps data-fly-compile-error + console.error without bridge
      const brokenRes = await fetch(`${baseUrl}/artboard/proj-cdp-app/ab-broken/src/App.tsx`)
      expect(brokenRes.headers.get('x-fly-compile-error')).toBe('1')
      const brokenJs = await brokenRes.text()
      expect(brokenJs).toContain('data-fly-compile-error')
      expect(brokenJs).toContain('data-fly-runtime-error')
      expect(brokenJs).toContain('console.error')
    } finally {
      await engine.stop()
    }
  }, 30000)
})
