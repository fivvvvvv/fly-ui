import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { DEFAULT_PROJECT_TOKENS, ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type { Artboard, ProjectMeta, SourceContextResult } from '@shared/types/domain'
import { sanitizeSelfContainedHtml } from '@main/agent/htmlSanitizer'
import { createDemoArtboards, DEMO_PROJECT_ID } from '@main/demo/demoProject'
import { registerIpcHandlers, type IpcRegistrar } from '@main/ipc/registerHandlers'
import { buildPreviewBridgeScript } from '@main/preview/flyPreviewBridge'
import { PreviewEngine } from '@main/preview/previewEngine'
import { AppDatabase } from '@main/storage/database'
import { ProjectWorkspaceStore } from '@main/storage/projectWorkspaceStore'
import { SafeStorageSecretStore, type SecretCipher } from '@main/storage/secretStore'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('Phase 4 Zero-Pollution Source Locator Instrumentation (#15)', () => {
  it('auto-instruments static HTML in memory via parse5 without modifying disk files or slowing <50ms serve', async () => {
    const root = makeTempDir('fly-p4-static-')
    const abDir = join(root, 'artboards', 'ab-clean')
    mkdirSync(abDir, { recursive: true })

    const diskHtml = [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8" />',
      '  <title>Clean Static</title>',
      '</head>',
      '<body>',
      '  <main class="p-6">',
      '    <h1 class="text-2xl">Clean Heading</h1>',
      '    <button type="button" class="btn"><i data-lucide="sparkles"></i> Launch</button>',
      '    <img src="./assets/hero.png" alt="Hero" />',
      '    <div class="metric" data-el-kind="dynamic" data-expr="{stats.mrr}">$12,400</div>',
      '  </main>',
      '</body>',
      '</html>',
    ].join('\n')

    const diskPath = join(abDir, 'index.html')
    writeFileSync(diskPath, diskHtml, 'utf8')

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-static-p4', [
        {
          artboardId: 'ab-clean',
          artifactTier: 'static',
          artboardDir: abDir,
          html: diskHtml,
        },
      ])

      // Warm up undici fetch & parse5 JIT once so parallel CI CPU jitter does not skew steady-state <50ms check
      const warmRes = await fetch(`${baseUrl}/artboard/proj-static-p4/ab-clean/`)
      expect(warmRes.status).toBe(200)
      await warmRes.text()

      const t0 = performance.now()
      const res = await fetch(`${baseUrl}/artboard/proj-static-p4/ab-clean/`)
      const elapsedMs = performance.now() - t0
      expect(res.status).toBe(200)
      expect(elapsedMs).toBeLessThan(50)

      const served = await res.text()
      // Exact 1-based line:col Source Locators matching disk index.html
      expect(served).toContain('<main class="p-6" data-fly-loc="index.html:8:3"')
      expect(served).toContain('<h1 class="text-2xl" data-fly-loc="index.html:9:5" data-fly-loc-end="9:44">')
      expect(served).toContain('<button type="button" class="btn" data-fly-loc="index.html:10:5"')
      expect(served).toContain('<img src="./assets/hero.png" alt="Hero" data-fly-loc="index.html:11:5" data-fly-loc-end="11:47"')
      // Lucide inlined <svg> keeps the <i>'s Source Locator while SVG <path> children are NOT instrumented
      expect(served).toContain('data-fly-loc="index.html:10:39"')
      expect(served).not.toMatch(/<path[^>]*data-fly-loc=/)
      // Legacy data-el-kind="dynamic" + data-expr preserved and normalized to data-fly-* attributes
      expect(served).toContain('data-fly-loc="index.html:12:5"')
      expect(served).toContain('data-el-kind="dynamic"')
      expect(served).toContain('data-expr="{stats.mrr}"')
      expect(served).toContain('data-fly-text-dynamic="true"')
      expect(served).toContain('data-fly-expr="{stats.mrr}"')
      // Non-visual html/head/body/meta/title tags are NOT instrumented
      expect(served).not.toMatch(/<(?:html|head|body|meta|title)\b[^>]*data-fly-loc=/)

      // Zero disk & raw HTML pollution
      expect(readFileSync(diskPath, 'utf8')).toBe(diskHtml)
      expect(readFileSync(diskPath, 'utf8')).not.toContain('data-fly-loc')
      expect(readFileSync(diskPath, 'utf8')).not.toContain('editable-text')
      expect(engine.getRawHtml('proj-static-p4', 'ab-clean')).toBe(diskHtml)
    } finally {
      await engine.stop()
    }
  })

  it('auto-instruments multi-file app-runtime TSX in memory via Babel AST, detects dynamic/loop attributes, keeps disk clean, and skips source-tree and /repo-preview/', async () => {
    const root = makeTempDir('fly-p4-app-')
    const abAppDir = join(root, 'artboards', 'ab-app')
    const abTreeDir = join(root, 'artboards', 'ab-tree')
    mkdirSync(join(abAppDir, 'src', 'components'), { recursive: true })
    mkdirSync(abTreeDir, { recursive: true })

    writeFileSync(
      join(abAppDir, 'index.html'),
      `<!DOCTYPE html><html><head><meta charset="UTF-8" /></head><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>`,
      'utf8',
    )
    writeFileSync(
      join(abAppDir, 'src', 'index.css'),
      `@import "tailwindcss" source("../");\n`,
      'utf8',
    )
    writeFileSync(
      join(abAppDir, 'src', 'main.tsx'),
      `import { StrictMode } from 'react'\nimport { createRoot } from 'react-dom/client'\nimport './index.css'\nimport App from './App'\ncreateRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)\n`,
      'utf8',
    )

    const heroCardTsx = [
      'export interface HeroCardProps { title: string; active: boolean; coverUrl: string }',
      'export function HeroCard({ title, active, coverUrl }: HeroCardProps) {',
      '  return (',
      "    <section className={active ? 'bg-blue-500 p-4' : 'bg-slate-200 p-4'}>",
      '      <h2 className="text-xl font-bold">{title}</h2>',
      '      <img src={coverUrl} alt="Cover" />',
      '    </section>',
      '  )',
      '}',
    ].join('\n')

    const appTsx = [
      "import { HeroCard } from './components/HeroCard'",
      "const items = [{ id: 1, label: 'Alpha' }, { id: 2, label: 'Beta' }]",
      'export default function App() {',
      '  return (',
      '    <main className="p-6">',
      '      <h1 className="text-2xl font-bold">Static Title</h1>',
      '      <HeroCard title="Dynamic Sub" active={true} coverUrl="./assets/hero.png" />',
      '      <ul className="space-y-2">',
      '        {items.map((item) => (',
      '          <li key={item.id} className="p-4 rounded-lg">{item.label}</li>',
      '        ))}',
      '      </ul>',
      '    </main>',
      '  )',
      '}',
    ].join('\n')

    const heroCardPath = join(abAppDir, 'src', 'components', 'HeroCard.tsx')
    const appPath = join(abAppDir, 'src', 'App.tsx')
    writeFileSync(heroCardPath, heroCardTsx, 'utf8')
    writeFileSync(appPath, appTsx, 'utf8')

    writeFileSync(join(abTreeDir, 'View.swift'), 'struct ContentView { var body: String { "Hello" } }\n', 'utf8')

    // Loopback upstream for /repo-preview/
    const upstreamHtml = '<!DOCTYPE html><html><body><h1 class="repo-h1">Mounted Repo</h1></body></html>'
    const upstreamServer = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(upstreamHtml)
    })
    await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve))
    const upstreamAddr = upstreamServer.address() as { port: number }

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('proj-app-p4', [
        {
          artboardId: 'ab-app',
          artifactTier: 'app-runtime',
          artboardDir: abAppDir,
          html: readFileSync(join(abAppDir, 'index.html'), 'utf8'),
        },
        {
          artboardId: 'ab-tree',
          artifactTier: 'source-tree',
          artboardDir: abTreeDir,
          html: '',
        },
      ])
      engine.registerRepoProxy('proj-app-p4', `http://127.0.0.1:${upstreamAddr.port}`)

      const [appJsRes, heroJsRes, treeRes, repoRes] = await Promise.all([
        fetch(`${baseUrl}/artboard/proj-app-p4/ab-app/src/App.tsx`),
        fetch(`${baseUrl}/artboard/proj-app-p4/ab-app/src/components/HeroCard.tsx`),
        fetch(`${baseUrl}/artboard/proj-app-p4/ab-tree/`),
        fetch(`${baseUrl}/repo-preview/proj-app-p4/`),
      ])

      expect(appJsRes.status).toBe(200)
      expect(heroJsRes.status).toBe(200)
      expect(treeRes.status).toBe(200)
      expect(repoRes.status).toBe(200)

      const appJs = await appJsRes.text()
      const heroJs = await heroJsRes.text()
      const treeHtml = await treeRes.text()
      const repoHtml = await repoRes.text()

      // App.tsx intrinsic elements receive relative POSIX path locators
      expect(appJs).toContain('"data-fly-loc": "src/App.tsx:5:5"')
      expect(appJs).toContain('"data-fly-loc": "src/App.tsx:6:7"')
      expect(appJs).toContain('"data-fly-loc-end": "6:59"')
      expect(appJs).toContain('"data-fly-loc": "src/App.tsx:8:7"')
      // .map() template <li> gets loop + text dynamic + expr
      expect(appJs).toContain('"data-fly-loc": "src/App.tsx:10:11"')
      expect(appJs).toContain('"data-fly-loop": "true"')
      expect(appJs).toContain('"data-fly-text-dynamic": "true"')
      expect(appJs).toContain('"data-fly-expr": "{item.label}"')
      // Custom PascalCase <HeroCard /> callsite is NOT polluted with data-fly-loc
      expect(appJs).not.toContain('"data-fly-loc": "src/App.tsx:7:7"')
      // Static <ul> wrapping .map() is NOT falsely marked as data-fly-text-dynamic
      expect(appJs).not.toMatch(/src\/App\.tsx:8:7[\s\S]{0,120}data-fly-text-dynamic/)

      // HeroCard.tsx intrinsic elements receive relative POSIX path locators + dynamic flags
      expect(heroJs).toContain('"data-fly-loc": "src/components/HeroCard.tsx:4:5"')
      expect(heroJs).toContain('"data-fly-class-dynamic": "true"')
      expect(heroJs).toContain('"data-fly-class-expr"')
      expect(heroJs).toContain('"data-fly-loc": "src/components/HeroCard.tsx:5:7"')
      expect(heroJs).toContain('"data-fly-text-dynamic": "true"')
      expect(heroJs).toContain('"data-fly-expr": "{title}"')
      expect(heroJs).toContain('"data-fly-loc": "src/components/HeroCard.tsx:6:7"')
      expect(heroJs).toContain('"data-fly-src-dynamic": "true"')

      // Disk files remain 100% clean
      expect(readFileSync(appPath, 'utf8')).toBe(appTsx)
      expect(readFileSync(heroCardPath, 'utf8')).toBe(heroCardTsx)
      expect(readFileSync(appPath, 'utf8')).not.toContain('data-fly-loc')
      expect(readFileSync(heroCardPath, 'utf8')).not.toContain('data-fly-loc')

      // source-tree and /repo-preview/ skip AST instrumentation (outside injected bridge script)
      expect(treeHtml.split('<script data-fly-bridge="true">')[0]).not.toContain('data-fly-loc=')
      expect(repoHtml.split('<script data-fly-bridge="true">')[0]).not.toContain('data-fly-loc=')
    } finally {
      await engine.stop()
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
    }
  })

  it('serves /artboard/:projectId/:artboardId/assets/:fileName via confined asset validation and blocks traversal/symlinks', async () => {
    const root = makeTempDir('fly-p4-assets-')
    const assetsDir = join(root, 'assets')
    const outsideDir = join(root, 'outside')
    const abAppDir = join(root, 'artboards', 'ab-app')
    mkdirSync(assetsDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    mkdirSync(join(abAppDir, 'src'), { recursive: true })

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
    writeFileSync(join(assetsDir, 'banner.png'), pngBytes)
    writeFileSync(join(assetsDir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    writeFileSync(join(assetsDir, 'evil.html'), '<script>alert(1)</script>')
    writeFileSync(join(outsideDir, 'secret.png'), pngBytes)
    symlinkSync(join(outsideDir, 'secret.png'), join(assetsDir, 'escaped.png'))

    writeFileSync(
      join(abAppDir, 'index.html'),
      '<!DOCTYPE html><html><body><div id="root"></div></body></html>',
      'utf8',
    )

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject(
        'proj-assets-p4',
        [
          {
            artboardId: 'ab-static',
            artifactTier: 'static',
            html: '<!DOCTYPE html><html><body><img src="./assets/banner.png" /></body></html>',
          },
          {
            artboardId: 'ab-app',
            artifactTier: 'app-runtime',
            artboardDir: abAppDir,
            html: '<!DOCTYPE html><html><body><div id="root"></div></body></html>',
          },
        ],
        { assetsDir },
      )

      const staticPng = await fetch(`${baseUrl}/artboard/proj-assets-p4/ab-static/assets/banner.png`)
      expect(staticPng.status).toBe(200)
      expect(staticPng.headers.get('content-type')).toBe('image/png')
      expect(staticPng.headers.get('x-content-type-options')).toBe('nosniff')
      expect(Buffer.from(await staticPng.arrayBuffer()).equals(pngBytes)).toBe(true)

      const appPng = await fetch(`${baseUrl}/artboard/proj-assets-p4/ab-app/assets/banner.png`)
      expect(appPng.status).toBe(200)
      expect(Buffer.from(await appPng.arrayBuffer()).equals(pngBytes)).toBe(true)

      const svgRes = await fetch(`${baseUrl}/artboard/proj-assets-p4/ab-static/assets/logo.svg`)
      expect(svgRes.status).toBe(200)
      expect(svgRes.headers.get('content-type')).toContain('image/svg+xml')
      expect(svgRes.headers.get('content-security-policy')).toContain("default-src 'none'")

      const symlinkRes = await fetch(`${baseUrl}/artboard/proj-assets-p4/ab-static/assets/escaped.png`)
      expect(symlinkRes.status).toBe(403)

      const travRes = await fetch(`${baseUrl}/artboard/proj-assets-p4/ab-static/assets/%2e%2e%2fsecret.png`)
      expect(travRes.status).toBe(403)

      const nestedRes = await fetch(`${baseUrl}/artboard/proj-assets-p4/ab-static/assets/sub/banner.png`)
      expect(nestedRes.status).toBe(403)

      const badExtRes = await fetch(`${baseUrl}/artboard/proj-assets-p4/ab-static/assets/evil.html`)
      expect(badExtRes.status).toBe(403)

      const missingRes = await fetch(`${baseUrl}/artboard/proj-assets-p4/ab-static/assets/missing.png`)
      expect(missingRes.status).toBe(404)

      const wrongProjRes = await fetch(`${baseUrl}/artboard/other-proj/ab-static/assets/banner.png`)
      expect(wrongProjRes.status).toBe(404)

      // Legacy route still works
      const legacyRes = await fetch(`${baseUrl}/assets/proj-assets-p4/banner.png`)
      expect(legacyRes.status).toBe(200)
    } finally {
      await engine.stop()
    }
  })

  it('removes manual data-fly-loc and .editable-text from demoProject, htmlSanitizer, and preview-runtime template while keeping legacy compatibility', async () => {
    // 1) demoProject clean raw HTML
    const bundles = createDemoArtboards(DEMO_PROJECT_ID)
    expect(bundles).toHaveLength(3)
    for (const bundle of bundles) {
      expect(bundle.html).not.toContain('data-fly-loc')
      expect(bundle.html).not.toContain('editable-text')
    }
    expect(bundles[0].html).toContain('data-el-kind="dynamic"')
    expect(bundles[0].html).toContain('data-expr="{stats.lufsTarget}"')

    // 2) htmlSanitizer does not inject Generated.tsx:1:2 or data-fly-loc
    const sanitized = sanitizeSelfContainedHtml(
      '<main><h1>Clean Generated</h1></main>',
      DEFAULT_PROJECT_TOKENS,
    )
    expect(sanitized).not.toContain('data-fly-loc')
    expect(sanitized).not.toContain('editable-text')

    // 3) preview-runtime template/src/App.tsx has zero manual instrumentation
    const templateAppPath = resolve(
      import.meta.dirname,
      '../resources/preview-runtime/template/src/App.tsx',
    )
    const templateApp = readFileSync(templateAppPath, 'utf8')
    expect(templateApp).not.toContain('data-fly-loc')
    expect(templateApp).not.toContain('editable-text')

    // 4) PreviewEngine instruments demoProject on serve and patches both clean index.html loc & legacy .editable-text
    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject(DEMO_PROJECT_ID, [
        { artboardId: 'ab-v1', html: bundles[0].html },
        {
          artboardId: 'ab-legacy',
          html: '<!DOCTYPE html><html><body><h1 data-fly-loc="Hero.tsx:26:6"><span class="editable-text">Legacy</span></h1></body></html>',
        },
      ])

      const res = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
      const served = await res.text()
      const h1LocMatch = /<h1[^>]*data-fly-loc="(index\.html:\d+:\d+)"/.exec(served)
      expect(h1LocMatch).not.toBeNull()
      const h1Loc = h1LocMatch![1]

      const dynLocMatch = /data-el-kind="dynamic"[^>]*data-fly-loc="(index\.html:\d+:\d+)"|data-fly-loc="(index\.html:\d+:\d+)"[^>]*data-el-kind="dynamic"/.exec(
        served,
      )
      expect(dynLocMatch).not.toBeNull()
      const dynLoc = (dynLocMatch![1] ?? dynLocMatch![2])!

      expect(engine.patchElementHtml(DEMO_PROJECT_ID, 'ab-v1', h1Loc, { text: 'Updated Clean H1' })).toBe(true)
      expect(engine.getRawHtml(DEMO_PROJECT_ID, 'ab-v1')).toContain('Updated Clean H1')
      expect(engine.patchElementHtml(DEMO_PROJECT_ID, 'ab-v1', dynLoc, { text: 'Blocked' })).toBe(false)

      // Legacy compatibility
      expect(engine.patchElementHtml(DEMO_PROJECT_ID, 'ab-legacy', 'Hero.tsx:26:6', { text: 'Updated Legacy' })).toBe(true)
      expect(engine.getRawHtml(DEMO_PROJECT_ID, 'ab-legacy')).toContain('Updated Legacy')
    } finally {
      await engine.stop()
    }
  })

  it('reads confined disk source context via canvas:readSourceContext IPC, rejects escapes/symlinks, and emits extended bridge telemetry', async () => {
    const root = makeTempDir('fly-p4-ipc-')
    const docsDir = join(root, 'docs')
    const outsideSecret = join(root, 'outside-secret.txt')
    mkdirSync(docsDir, { recursive: true })
    writeFileSync(outsideSecret, 'TOP_SECRET_HOST_DATA', 'utf8')

    const db = new AppDatabase({ dbPath: join(root, 'app.db'), defaultTheme: 'obsidian' })
    const cipher: SecretCipher = {
      backendName: 'safeStorage',
      isEncryptionAvailableAsync: async () => true,
      encryptStringAsync: async (s) => Buffer.from(s, 'utf8'),
      decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: b.toString('utf8') }),
    }
    const secretStore = new SafeStorageSecretStore(db.db, cipher)
    const engine = new PreviewEngine()
    await engine.start()

    const handlers = new Map<string, (e: IpcMainInvokeEvent, raw: unknown) => unknown>()
    const ipc: IpcRegistrar = {
      handle(channel, listener) {
        handlers.set(channel, listener)
      },
    }
    const invoke = async <T = unknown>(channel: string, payload?: unknown): Promise<T> => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`Missing handler ${channel}`)
      return (await fn({} as IpcMainInvokeEvent, payload)) as T
    }

    try {
      registerIpcHandlers({
        ipcMain: ipc,
        database: db,
        secretStore,
        previewServer: engine,
        platform: 'darwin',
        userDataPath: root,
        documentsPath: docsDir,
        env: { ...process.env, FLY_UI_USER_DATA_DIR: root },
        encryptionAvailable: true,
      })

      // 1) Static demo artboard: read real index.html line range
      const demoProj = await invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_OPEN, {
        projectId: DEMO_PROJECT_ID,
      })
      const demoAbs = await invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: demoProj.id,
      })
      const ab1 = demoAbs[0]
      const ab1Served = await (await fetch(`${engine.getBaseUrl()}${ab1.previewPath}`)).text()
      const h1LocMatch = /<h1[^>]*data-fly-loc="(index\.html:\d+:\d+)"/.exec(ab1Served)
      expect(h1LocMatch).not.toBeNull()

      const staticCtx = await invoke<SourceContextResult>(IPC_CHANNELS.CANVAS_READ_SOURCE_CONTEXT, {
        projectId: demoProj.id,
        artboardId: ab1.id,
        loc: h1LocMatch![1],
        contextLines: 3,
      })
      expect(staticCtx.ok).toBe(true)
      expect(staticCtx.relPath).toBe('index.html')
      expect(staticCtx.textDynamic).toBe(false)
      expect(staticCtx.endLine).toBeGreaterThanOrEqual(staticCtx.startLine)
      expect(staticCtx.lines.some((l) => l.highlighted && l.text.includes('demo-h1'))).toBe(true)
      expect(staticCtx.snippet).toContain('demo-h1')

      // 2) Multi-file app-runtime artboard with dynamic/loop component
      const store = new ProjectWorkspaceStore({
        database: db,
        userDataPath: root,
        documentsPath: docsDir,
      })
      const appAbDir = store.getArtboardDir(demoProj.id, 'ab-app-ctx')
      mkdirSync(join(appAbDir, 'src', 'components'), { recursive: true })
      const cardTsx = [
        'export function ListCard({ items, active }: { items: string[]; active: boolean }) {',
        '  return (',
        "    <ul className={active ? 'grid gap-2' : 'flex gap-2'}>",
        '      {items.map((item) => (',
        '        <li key={item} className="rounded-lg p-3">',
        '          <span>{item}</span>',
        '        </li>',
        '      ))}',
        '    </ul>',
        '  )',
        '}',
      ].join('\n')
      writeFileSync(join(appAbDir, 'src', 'components', 'ListCard.tsx'), cardTsx, 'utf8')
      symlinkSync(outsideSecret, join(appAbDir, 'escaped.txt'))

      const listCtx = await invoke<SourceContextResult>(IPC_CHANNELS.CANVAS_READ_SOURCE_CONTEXT, {
        projectId: demoProj.id,
        artboardId: 'ab-app-ctx',
        loc: 'src/components/ListCard.tsx:5:9',
        contextLines: 2,
      })
      expect(listCtx.ok).toBe(true)
      expect(listCtx.relPath).toBe('src/components/ListCard.tsx')
      expect(listCtx.startLine).toBe(5)
      expect(listCtx.endLine).toBe(7)
      expect(listCtx.inLoop).toBe(true)
      expect(listCtx.lines.filter((l) => l.highlighted)).toHaveLength(3)
      expect(listCtx.snippet).toContain('<li key={item}')

      const dynClassCtx = await invoke<SourceContextResult>(IPC_CHANNELS.CANVAS_READ_SOURCE_CONTEXT, {
        projectId: demoProj.id,
        artboardId: 'ab-app-ctx',
        loc: 'src/components/ListCard.tsx:3:5',
        contextLines: 1,
      })
      expect(dynClassCtx.ok).toBe(true)
      expect(dynClassCtx.classDynamic).toBe(true)
      expect(dynClassCtx.classExpr).toContain('active ?')

      // 3) Path traversal, absolute paths, and symlink escapes MUST be rejected
      await expect(
        invoke(IPC_CHANNELS.CANVAS_READ_SOURCE_CONTEXT, {
          projectId: demoProj.id,
          artboardId: 'ab-app-ctx',
          loc: '../../outside-secret.txt:1:1',
        }),
      ).rejects.toThrow(new RegExp(ERROR_CODES.SECURITY_VIOLATION))

      await expect(
        invoke(IPC_CHANNELS.CANVAS_READ_SOURCE_CONTEXT, {
          projectId: demoProj.id,
          artboardId: 'ab-app-ctx',
          loc: `${outsideSecret}:1:1`,
        }),
      ).rejects.toThrow(new RegExp(ERROR_CODES.SECURITY_VIOLATION))

      await expect(
        invoke(IPC_CHANNELS.CANVAS_READ_SOURCE_CONTEXT, {
          projectId: demoProj.id,
          artboardId: 'ab-app-ctx',
          loc: 'escaped.txt:1:1',
        }),
      ).rejects.toThrow(new RegExp(ERROR_CODES.SECURITY_VIOLATION))

      // 4) Preview bridge script emits full computed summary & dynamic/loop telemetry fields
      const bridge = buildPreviewBridgeScript('ab-app-ctx')
      for (const expectedField of [
        'endLine',
        'textDynamic',
        'classDynamic',
        'srcDynamic',
        'inLoop',
        'textExpr',
        'classExpr',
        'fontFamily',
        'fontWeight',
        'paddingRight',
        'marginTop',
        'boxShadow',
        'borderWidth',
        'borderColor',
        'imageSrc',
        'className',
      ]) {
        expect(bridge).toContain(expectedField)
      }
    } finally {
      await engine.stop()
      db.close()
    }
  })
})
