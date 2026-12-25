import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type {
  Artboard,
  PatchElementResult,
  ProjectMeta,
  RestoreSourceResult,
  Snapshot,
} from '@shared/types/domain'
import { applyDirectSourcePatch } from '@main/ast/directPatchEngine'
import { hasTailwindUtilityClasses, mergeTailwindClasses } from '@main/ast/tailwindMerger'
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

describe('Phase 4 Tailwind Semantic Merger (#16)', () => {
  it('replaces conflicting semantic classes while preserving non-conflicting, responsive (md:*), and pseudo (hover:*) variants', () => {
    const base = 'flex items-center gap-3 bg-blue-500 text-white text-xl font-bold p-4 md:p-8 hover:bg-blue-600 rounded-lg shadow-sm border border-slate-200'
    const merged = mergeTailwindClasses(base, {
      backgroundColor: '#1E293B',
      color: '#F8FAFC',
      fontSize: 24,
      fontWeight: 600,
      fontFamily: 'Inter, sans-serif',
      padding: 20,
      borderRadius: 12,
      boxShadow: 'lg',
      borderWidth: 2,
      borderColor: '#2563EB',
    })

    const tokens = merged.split(/\s+/)
    expect(tokens).toContain('flex')
    expect(tokens).toContain('items-center')
    expect(tokens).toContain('gap-3')
    expect(tokens).toContain('md:p-8')
    expect(tokens).toContain('hover:bg-blue-600')

    // Replaced semantic classes
    expect(tokens).not.toContain('bg-blue-500')
    expect(tokens).toContain('bg-[#1E293B]')
    expect(tokens).not.toContain('text-white')
    expect(tokens).toContain('text-[#F8FAFC]')
    expect(tokens).not.toContain('text-xl')
    expect(tokens).toContain('text-[24px]')
    expect(tokens).not.toContain('font-bold')
    expect(tokens).toContain('font-semibold')
    expect(tokens).toContain('font-[family-name:Inter,sans-serif]')
    expect(tokens).not.toContain('p-4')
    expect(tokens).toContain('p-[20px]')
    expect(tokens).not.toContain('rounded-lg')
    expect(tokens).toContain('rounded-[12px]')
    expect(tokens).not.toContain('shadow-sm')
    expect(tokens).toContain('shadow-lg')
    expect(tokens).not.toContain('border')
    expect(tokens).toContain('border-2')
    expect(tokens).not.toContain('border-slate-200')
    expect(tokens).toContain('border-[#2563EB]')
  })

  it('supports 4-way padding/margin, transparent/none resets, and distinguishes Tailwind vs non-Tailwind classes', () => {
    const fourWay = mergeTailwindClasses('pt-2 pr-4 m-2', {
      padding: { top: 12, right: 16, bottom: 20, left: 24 },
      margin: { top: 8, bottom: 16 },
    })
    const tokens = fourWay.split(/\s+/)
    expect(tokens).toContain('pt-[12px]')
    expect(tokens).toContain('pr-[16px]')
    expect(tokens).toContain('pb-[20px]')
    expect(tokens).toContain('pl-[24px]')
    expect(tokens).not.toContain('pt-2')
    expect(tokens).not.toContain('pr-4')
    expect(tokens).toContain('m-2')
    expect(tokens).toContain('mt-[8px]')
    expect(tokens).toContain('mb-[16px]')

    const reset = mergeTailwindClasses('bg-red-500 border-2 shadow-md rounded-xl', {
      backgroundColor: 'transparent',
      borderWidth: 0,
      boxShadow: 'none',
      borderRadius: 0,
    })
    expect(reset.split(/\s+/)).toEqual(
      expect.arrayContaining(['bg-transparent', 'border-0', 'shadow-none', 'rounded-none']),
    )

    expect(hasTailwindUtilityClasses('bg-blue-500 p-4 rounded-lg')).toBe(true)
    expect(hasTailwindUtilityClasses('md:flex hover:text-white')).toBe(true)
    expect(hasTailwindUtilityClasses('hero-card editable-text')).toBe(false)
    expect(hasTailwindUtilityClasses('')).toBe(false)
  })
})

describe('Phase 4 Format-Preserving AST Direct Patch Engine (#16)', () => {
  it('patches static HTML Tailwind classes, inline styles, direct text without .editable-text, and ./assets/ img src while preserving exact formatting', () => {
    const root = makeTempDir('fly-p4-patch-static-')
    const abDir = join(root, 'ab-static')
    mkdirSync(abDir, { recursive: true })

    const initialHtml = [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8" />',
      '  <title>Static Patch</title>',
      '</head>',
      '<body>',
      '  <!-- Keep this comment & blank line intact -->',
      '',
      '  <main class="p-6">',
      '    <h1 class="text-2xl font-bold text-slate-900">Hello World</h1>',
      '    <p class="lead-copy" style="color: #111111; margin: 4px">Body Copy</p>',
      '    <img src="./assets/old.png" alt="Hero" />',
      '  </main>',
      '</body>',
      '</html>',
    ].join('\n')

    const indexPath = join(abDir, 'index.html')
    writeFileSync(indexPath, initialHtml, 'utf8')

    // 1) Patch Tailwind-classed <h1> directly (text + styles, no .editable-text needed)
    const r1 = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'static',
      loc: 'index.html:11:5',
      patch: {
        text: 'Refined & Bold <Title>',
        color: '#2563EB',
        fontSize: 32,
        padding: { top: 12, bottom: 16 },
      },
    })
    expect(r1.ok).toBe(true)
    expect(r1.relPath).toBe('index.html')
    expect(r1.nextLoc).toBe('index.html:11:5')
    expect(r1.beforeContent).toBe(initialHtml)
    expect(r1.afterContent).toContain('<!-- Keep this comment & blank line intact -->\n\n  <main class="p-6">')
    expect(r1.afterContent).toContain('>Refined &amp; Bold &lt;Title&gt;</h1>')
    expect(r1.afterContent).toContain('font-bold')
    expect(r1.afterContent).toContain('text-[#2563EB]')
    expect(r1.afterContent).toContain('text-[32px]')
    expect(r1.afterContent).toContain('pt-[12px]')
    expect(r1.afterContent).toContain('pb-[16px]')
    expect(r1.afterContent).not.toContain('text-slate-900')
    expect(r1.afterContent).not.toContain('data-fly-loc')

    // 2) Patch non-Tailwind <p class="lead-copy" style="..."> via inline style merge + direct text
    const r2 = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'static',
      loc: 'index.html:12:5',
      patch: {
        text: 'Updated Body',
        backgroundColor: '#F8FAFC',
        borderRadius: 8,
        borderWidth: 1,
        borderColor: '#CBD5E1',
        boxShadow: 'md',
        margin: { top: 10, bottom: 20 },
      },
    })
    expect(r2.ok).toBe(true)
    const afterP = readFileSync(indexPath, 'utf8')
    expect(afterP).toContain('class="lead-copy"')
    expect(afterP).toContain('color: #111111')
    expect(afterP).toContain('background-color: #F8FAFC')
    expect(afterP).toContain('border-radius: 8px')
    expect(afterP).toContain('border-width: 1px')
    expect(afterP).toContain('border-color: #CBD5E1')
    expect(afterP).toContain('border-style: solid')
    expect(afterP).toContain('box-shadow:')
    expect(afterP).toContain('margin-top: 10px')
    expect(afterP).toContain('margin-bottom: 20px')
    expect(afterP).toContain('>Updated Body</p>')

    // 3) Patch <img> src to clean ./assets/<fileName> and reject traversal
    const rImg = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'static',
      loc: 'index.html:13:5',
      patch: { imageSrc: './assets/new-hero.webp' },
    })
    expect(rImg.ok).toBe(true)
    expect(readFileSync(indexPath, 'utf8')).toContain('<img src="./assets/new-hero.webp" alt="Hero" />')

    const rBadImg = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'static',
      loc: 'index.html:13:5',
      patch: { imageSrc: '../../etc/passwd.png' },
    })
    expect(rBadImg.ok).toBe(false)
    expect(rBadImg.code).toBe('INVALID_ASSET_SRC')
  })

  it('patches multi-file app-runtime TSX via Tailwind semantic merge, preserves comments/formatting/imports, and computes nextLoc', () => {
    const root = makeTempDir('fly-p4-patch-tsx-')
    const abDir = join(root, 'ab-app')
    mkdirSync(join(abDir, 'src', 'components'), { recursive: true })

    const cardTsx = [
      "import type { ReactNode } from 'react'",
      '',
      '// Preserved component header comment',
      'export function FeatureCard({ icon }: { icon?: ReactNode }) {',
      '  return (',
      '    <article className="flex flex-col gap-3 bg-blue-500 text-white p-4 rounded-lg md:p-6 hover:bg-blue-600">',
      '      <h2 className="text-xl font-bold">Original Feature</h2>',
      '      <img src="./assets/old-cover.png" alt="Cover" />',
      '      {icon}',
      '    </article>',
      '  )',
      '}',
      '',
    ].join('\n')

    const cardPath = join(abDir, 'src', 'components', 'FeatureCard.tsx')
    writeFileSync(cardPath, cardTsx, 'utf8')

    // 1) Style patch on <article>
    const res1 = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/components/FeatureCard.tsx:6:5',
      patch: {
        backgroundColor: '#1E293B',
        color: '#F8FAFC',
        padding: 20,
        borderRadius: 16,
        boxShadow: 'lg',
        borderWidth: 1,
        borderColor: '#334155',
      },
    })
    expect(res1.ok).toBe(true)
    expect(res1.relPath).toBe('src/components/FeatureCard.tsx')
    expect(res1.nextLoc).toBe('src/components/FeatureCard.tsx:6:5')
    expect(res1.beforeContent).toBe(cardTsx)

    const diskAfter1 = readFileSync(cardPath, 'utf8')
    expect(diskAfter1).toContain("import type { ReactNode } from 'react'")
    expect(diskAfter1).toContain('// Preserved component header comment')
    expect(diskAfter1).toContain('flex flex-col gap-3')
    expect(diskAfter1).toContain('md:p-6')
    expect(diskAfter1).toContain('hover:bg-blue-600')
    expect(diskAfter1).toContain('bg-[#1E293B]')
    expect(diskAfter1).not.toContain('bg-blue-500')
    expect(diskAfter1).toContain('p-[20px]')
    expect(diskAfter1).not.toContain(' p-4 ')
    expect(diskAfter1).toContain('rounded-[16px]')
    expect(diskAfter1).not.toContain('rounded-lg')
    expect(diskAfter1).toContain('shadow-lg')
    expect(diskAfter1).toContain('border')
    expect(diskAfter1).toContain('border-[#334155]')
    expect(diskAfter1).not.toContain('data-fly-loc')

    // 2) Static text + typography patch on <h2>, plus <img> src patch
    const res2 = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/components/FeatureCard.tsx:7:7',
      patch: {
        text: 'Studio Mastering',
        fontFamily: 'Georgia, serif',
        fontSize: 28,
        fontWeight: 600,
      },
    })
    expect(res2.ok).toBe(true)
    const diskAfter2 = readFileSync(cardPath, 'utf8')
    expect(diskAfter2).toContain('>Studio Mastering</h2>')
    expect(diskAfter2).toContain('font-[family-name:Georgia,serif]')
    expect(diskAfter2).toContain('text-[28px]')
    expect(diskAfter2).toContain('font-semibold')
    expect(diskAfter2).not.toContain('font-bold')

    const res3 = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/components/FeatureCard.tsx:8:7',
      patch: { imageSrc: './assets/studio-cover.png' },
    })
    expect(res3.ok).toBe(true)
    expect(readFileSync(cardPath, 'utf8')).toContain('src="./assets/studio-cover.png"')
  })

  it('enforces Dynamic Guard on dynamic text/className/src and allows shared style edits inside .map() loops', () => {
    const root = makeTempDir('fly-p4-patch-dyn-')
    const abDir = join(root, 'ab-dyn')
    mkdirSync(join(abDir, 'src'), { recursive: true })

    const appTsx = [
      "import clsx from 'clsx'",
      'export function DynamicDemo({ title, active, coverUrl, items }: { title: string; active: boolean; coverUrl: string; items: Array<{ id: string; label: string }> }) {',
      '  return (',
      '    <section className="p-4">',
      "      <div className={active ? 'bg-blue-500 p-4' : 'bg-slate-200 p-4'}>",
      '        <h2>{title}</h2>',
      '        <img src={coverUrl} alt="Cover" />',
      '      </div>',
      '      <p className={clsx("text-sm", active && "font-bold")}>Status</p>',
      '      <ul>',
      '        {items.map((item) => (',
      '          <li key={item.id} className="p-4 bg-white rounded-md">{item.label}</li>',
      '        ))}',
      '      </ul>',
      '    </section>',
      '  )',
      '}',
    ].join('\n')

    const appPath = join(abDir, 'src', 'App.tsx')
    writeFileSync(appPath, appTsx, 'utf8')

    // 1) Dynamic ternary className blocked
    const rDynClass1 = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/App.tsx:5:7',
      patch: { backgroundColor: '#1E293B' },
    })
    expect(rDynClass1.ok).toBe(false)
    expect(rDynClass1.code).toBe('DYNAMIC_GUARD_CLASS')

    // 2) Dynamic clsx() className blocked
    const rDynClass2 = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/App.tsx:9:7',
      patch: { color: '#EF4444' },
    })
    expect(rDynClass2.ok).toBe(false)
    expect(rDynClass2.code).toBe('DYNAMIC_GUARD_CLASS')

    // 3) Dynamic text {title} blocked
    const rDynText = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/App.tsx:6:9',
      patch: { text: 'Hardcoded Override' },
    })
    expect(rDynText.ok).toBe(false)
    expect(rDynText.code).toBe('DYNAMIC_GUARD_TEXT')

    // 4) Dynamic src={coverUrl} blocked
    const rDynSrc = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/App.tsx:7:9',
      patch: { imageSrc: './assets/override.png' },
    })
    expect(rDynSrc.ok).toBe(false)
    expect(rDynSrc.code).toBe('DYNAMIC_GUARD_SRC')

    // Disk untouched across all 4 Dynamic Guard rejections
    expect(readFileSync(appPath, 'utf8')).toBe(appTsx)

    // 5) .map() loop item blocks dynamic text, but ALLOWS static shared style edits
    const rLoopText = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/App.tsx:12:11',
      patch: { text: 'Static Override' },
    })
    expect(rLoopText.ok).toBe(false)
    expect(rLoopText.code).toBe('DYNAMIC_GUARD_TEXT')

    const rLoopStyle = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/App.tsx:12:11',
      patch: { backgroundColor: '#1E293B', borderRadius: 12 },
    })
    expect(rLoopStyle.ok).toBe(true)
    const afterLoop = readFileSync(appPath, 'utf8')
    expect(afterLoop).toContain('bg-[#1E293B]')
    expect(afterLoop).toContain('rounded-[12px]')
    expect(afterLoop).toContain('{item.label}')
  })

  it('allows direct text patching on JSX and HTML headings that contain only <br /> line-break tags', () => {
    const abDir = makeTempDir('fly-p4-br-text-')
    mkdirSync(join(abDir, 'src'), { recursive: true })
    const appPath = join(abDir, 'src', 'App.tsx')
    const appTsx = [
      'export default function App() {',
      '  return (',
      '    <main className="p-6">',
      '      <h1 className="text-4xl font-bold">',
      '        让每一次发声，',
      '        <br />',
      '        都被认真听见。',
      '      </h1>',
      '    </main>',
      '  )',
      '}',
      '',
    ].join('\n')
    writeFileSync(appPath, appTsx, 'utf8')

    const rJsx = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'app-runtime',
      loc: 'src/App.tsx:4:7',
      patch: { text: '声学精修工作台 2026' },
    })
    expect(rJsx.ok).toBe(true)
    expect(readFileSync(appPath, 'utf8')).toContain('<h1 className="text-4xl font-bold">声学精修工作台 2026</h1>')

    const htmlPath = join(abDir, 'index.html')
    const html = [
      '<!doctype html>',
      '<html><body>',
      '  <h1 class="title">Line One<br />Line Two</h1>',
      '</body></html>',
      '',
    ].join('\n')
    writeFileSync(htmlPath, html, 'utf8')

    const rHtml = applyDirectSourcePatch({
      artboardDir: abDir,
      artifactTier: 'static',
      loc: 'index.html:3:3',
      patch: { text: 'Unified Headline' },
    })
    expect(rHtml.ok).toBe(true)
    expect(readFileSync(htmlPath, 'utf8')).toContain('<h1 class="title">Unified Headline</h1>')
  })
})

describe('Phase 4 IPC Direct Patch, Byte-Level Restore & On-Demand Snapshot (#16)', () => {
  it('patches app-runtime and static artboards via canvas:patchElement, restores exact original Tailwind classes via canvas:restoreSource with path confinement, and creates snapshots only on demand', async () => {
    const root = makeTempDir('fly-p4-ipc-patch-')
    const docsDir = join(root, 'docs')
    const outsideFile = join(root, 'outside.txt')
    mkdirSync(docsDir, { recursive: true })
    writeFileSync(outsideFile, 'OUTSIDE_SECRET', 'utf8')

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

      const proj = await invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Direct Patch Integration',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      const store = new ProjectWorkspaceStore({
        database: db,
        userDataPath: root,
        documentsPath: docsDir,
        env: { ...process.env, FLY_UI_USER_DATA_DIR: root },
      })

      const initialAppTsx = [
        'export default function App() {',
        '  return (',
        '    <main className="p-6 bg-blue-500 text-white">',
        '      <h1 className="text-2xl font-bold">Launch Studio</h1>',
        '    </main>',
        '  )',
        '}',
      ].join('\n')

      const seeded = store.commitGeneratedArtboards({
        projectId: proj.id,
        targetMode: 'new',
        items: [
          {
            title: 'App Artboard',
            titleEn: 'App Artboard',
            themeMode: 'light',
            artifactTier: 'app-runtime',
            html: '<!DOCTYPE html><html><head><meta charset="UTF-8" /></head><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
            files: {
              'index.html':
                '<!DOCTYPE html><html><head><meta charset="UTF-8" /></head><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
              'src/index.css': '@import "tailwindcss" source("../");\n',
              'src/main.tsx':
                "import { StrictMode } from 'react'\nimport { createRoot } from 'react-dom/client'\nimport './index.css'\nimport App from './App'\ncreateRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)\n",
              'src/App.tsx': initialAppTsx,
            },
          },
        ],
      })

      const artboardId = seeded.artboards[0].id
      const initialSnapCount = seeded.artboards[0].snapshots.length

      // List artboards to sync PreviewEngine
      await invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })

      // Warm up Vite module graph before patching
      const preJsRes = await fetch(`${engine.getBaseUrl()}/artboard/${proj.id}/${artboardId}/src/App.tsx`)
      expect(preJsRes.status).toBe(200)
      expect(await preJsRes.text()).toContain('bg-blue-500')

      // 1) Patch <main> bg-blue-500 -> #1E293B via IPC
      const patchRes = await invoke<PatchElementResult>(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, {
        projectId: proj.id,
        artboardId,
        loc: 'src/App.tsx:3:5',
        patch: { backgroundColor: '#1E293B' },
      })
      expect(patchRes.ok).toBe(true)
      expect(patchRes.relPath).toBe('src/App.tsx')
      expect(patchRes.nextLoc).toBe('src/App.tsx:3:5')
      expect(patchRes.beforeContent).toBe(initialAppTsx)
      expect(patchRes.afterContent).toContain('bg-[#1E293B]')
      expect(patchRes.afterContent).not.toContain('bg-blue-500')

      // Verify Vite module graph invalidated & serves updated TSX
      const postJsRes = await fetch(`${engine.getBaseUrl()}/artboard/${proj.id}/${artboardId}/src/App.tsx`)
      expect(postJsRes.status).toBe(200)
      expect(await postJsRes.text()).toContain('bg-[#1E293B]')

      // Verify direct patch did NOT add noisy Snapshot entries
      const listAfterPatch = await invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      expect(listAfterPatch[0].snapshots).toHaveLength(initialSnapCount)

      // 2) Byte-level restore back to exact original `bg-blue-500` via canvas:restoreSource
      const restoreRes = await invoke<RestoreSourceResult>(IPC_CHANNELS.CANVAS_RESTORE_SOURCE, {
        projectId: proj.id,
        artboardId,
        relPath: patchRes.relPath!,
        content: patchRes.beforeContent!,
        focusLoc: 'src/App.tsx:3:5',
      })
      expect(restoreRes.ok).toBe(true)
      expect(restoreRes.relPath).toBe('src/App.tsx')

      const abDir = store.getArtboardDir(proj.id, artboardId)
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toBe(initialAppTsx)

      const postRestoreRes = await fetch(
        `${engine.getBaseUrl()}/artboard/${proj.id}/${artboardId}/src/App.tsx`,
      )
      expect(await postRestoreRes.text()).toContain('bg-blue-500')

      // 3) On-demand Snapshot creation via canvas:createSnapshot
      const createdSnap = await invoke<Snapshot>(IPC_CHANNELS.CANVAS_CREATE_SNAPSHOT, {
        projectId: proj.id,
        artboardId,
      })
      expect(createdSnap.id).toMatch(/^snap-/)
      const listAfterSnap = await invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      expect(listAfterSnap[0].snapshots).toHaveLength(initialSnapCount + 1)

      // 4) Path confinement on canvas:restoreSource
      symlinkSync(outsideFile, join(abDir, 'escaped.tsx'))
      await expect(
        invoke(IPC_CHANNELS.CANVAS_RESTORE_SOURCE, {
          projectId: proj.id,
          artboardId,
          relPath: '../../outside.txt',
          content: 'pwned',
        }),
      ).rejects.toThrow(new RegExp(ERROR_CODES.SECURITY_VIOLATION))
      await expect(
        invoke(IPC_CHANNELS.CANVAS_RESTORE_SOURCE, {
          projectId: proj.id,
          artboardId,
          relPath: 'escaped.tsx',
          content: 'pwned',
        }),
      ).rejects.toThrow(new RegExp(ERROR_CODES.SECURITY_VIOLATION))
      rmSync(join(abDir, 'escaped.tsx'), { force: true })
      expect(readFileSync(outsideFile, 'utf8')).toBe('OUTSIDE_SECRET')

      // 5) Static HTML artboard via canvas:patchElement & canvas:restoreSource
      const staticHtml = [
        '<!DOCTYPE html>',
        '<html>',
        '<body>',
        '  <h1 class="text-xl text-blue-600">Static Title</h1>',
        '  <img src="./assets/old.png" alt="Old" />',
        '</body>',
        '</html>',
      ].join('\n')
      const seededStatic = store.commitGeneratedArtboards({
        projectId: proj.id,
        targetMode: 'new',
        items: [
          {
            title: 'Static Artboard',
            titleEn: 'Static Artboard',
            themeMode: 'light',
            artifactTier: 'static',
            html: staticHtml,
          },
        ],
      })
      const staticId = seededStatic.activeArtboardId
      await invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })

      const staticPatchRes = await invoke<PatchElementResult>(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, {
        projectId: proj.id,
        artboardId: staticId,
        loc: 'index.html:4:3',
        patch: {
          text: 'Updated Static',
          color: '#0F172A',
          padding: 16,
        },
      })
      expect(staticPatchRes.ok).toBe(true)
      expect(staticPatchRes.relPath).toBe('index.html')
      expect(staticPatchRes.afterContent).toContain('text-[#0F172A]')
      expect(staticPatchRes.afterContent).toContain('p-[16px]')
      expect(staticPatchRes.afterContent).toContain('>Updated Static</h1>')
      expect(staticPatchRes.afterContent).not.toContain('text-blue-600')

      const staticServedRes = await fetch(`${engine.getBaseUrl()}/artboard/${proj.id}/${staticId}/`)
      expect(await staticServedRes.text()).toContain('Updated Static')

      await invoke<RestoreSourceResult>(IPC_CHANNELS.CANVAS_RESTORE_SOURCE, {
        projectId: proj.id,
        artboardId: staticId,
        relPath: 'index.html',
        content: staticPatchRes.beforeContent!,
        focusLoc: 'index.html:4:3',
      })
      const staticRestoredRes = await fetch(`${engine.getBaseUrl()}/artboard/${proj.id}/${staticId}/`)
      const staticRestoredText = await staticRestoredRes.text()
      expect(staticRestoredText).toContain('Static Title')
      expect(staticRestoredText).toContain('text-blue-600')

      // 6) Preview bridge handles FLY_PATCH_COMMITTED, HMR optimistic style cleanup, nextLoc rebinding, React-safe text updates, and V1 properties
      const bridge = buildPreviewBridgeScript(artboardId)
      expect(bridge).toContain('FLY_PATCH_COMMITTED')
      expect(bridge).toContain('MutationObserver')
      expect(bridge).toContain('nextLoc')
      expect(bridge).toContain('borderWidth')
      expect(bridge).toContain('imageSrc')
      expect(bridge).toContain('applyReactSafeOptimisticText')
      expect(bridge).not.toContain('tn.textContent =')
    } finally {
      await engine.stop()
      db.close()
    }
  }, 15000)

  it('syncs ./assets/<file> into app-runtime public/assets/<file> when replacing an image via Direct Patch IPC', async () => {
    const root = makeTempDir('fly-p4-direct-asset-sync-')
    const userDataPath = join(root, 'user-data')
    mkdirSync(userDataPath, { recursive: true })

    const db = new AppDatabase({ dbPath: join(userDataPath, 'app.db'), defaultTheme: 'obsidian' })
    const cipher: SecretCipher = {
      backendName: 'safeStorage',
      isEncryptionAvailableAsync: async () => true,
      encryptStringAsync: async (s) => Buffer.from(s, 'utf8'),
      decryptStringAsync: async (b) => ({ result: b.toString('utf8'), shouldReEncrypt: false }),
    }
    const secretStore = new SafeStorageSecretStore(db.db, cipher)
    const engine = new PreviewEngine()
    await engine.start()

    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const registrar: IpcRegistrar = {
      handle: (channel, listener) => {
        handlers.set(channel, listener as (...args: unknown[]) => unknown)
      },
    }

    const workspaceStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: userDataPath },
    })
    registerIpcHandlers({
      ipcMain: registrar,
      database: db,
      secretStore,
      previewServer: engine,
      platform: 'darwin',
      userDataPath,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: userDataPath },
      encryptionAvailable: true,
      emitAgentEvent: () => {},
    })

    const invoke = async <T,>(channel: string, payload?: unknown): Promise<T> => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`Missing handler ${channel}`)
      return (await fn({} as IpcMainInvokeEvent, payload)) as T
    }

    try {
      const proj = await invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Direct Patch Asset Sync',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      const pngBytes = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf000002050102a729150d0000000049454e44ae426082',
        'hex',
      )
      const imgFile = join(root, 'direct-hero.png')
      writeFileSync(imgFile, pngBytes)
      const imported = workspaceStore.importProjectAsset({
        projectId: proj.id,
        sourcePath: imgFile,
        targetName: 'direct-hero.png',
      })

      const appTsx = [
        'export default function App() {',
        '  return (',
        '    <main className="p-6">',
        '      <img src="./assets/placeholder.png" alt="Hero" />',
        '    </main>',
        '  )',
        '}',
        '',
      ].join('\n')

      const seeded = workspaceStore.commitGeneratedArtboards({
        projectId: proj.id,
        targetMode: 'new',
        items: [
          {
            title: 'Direct Image App',
            titleEn: 'Direct Image App',
            themeMode: 'light',
            artifactTier: 'app-runtime',
            html: '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
            files: {
              'index.html':
                '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
              'src/main.tsx': "import App from './App'\nexport default App\n",
              'src/index.css': '@import "tailwindcss" source("../");\n',
              'src/App.tsx': appTsx,
            },
          },
        ],
      })
      const abId = seeded.activeArtboardId
      const abDir = workspaceStore.getArtboardDir(proj.id, abId)
      expect(existsSync(join(abDir, 'public', 'assets', imported.fileName))).toBe(false)

      await invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })

      const patchRes = await invoke<PatchElementResult>(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, {
        projectId: proj.id,
        artboardId: abId,
        loc: 'src/App.tsx:4:7',
        patch: { imageSrc: `./assets/${imported.fileName}` },
      })
      expect(patchRes.ok).toBe(true)

      const syncedAssetPath = join(abDir, 'public', 'assets', imported.fileName)
      expect(existsSync(syncedAssetPath)).toBe(true)
      expect(readFileSync(syncedAssetPath)).toEqual(pngBytes)
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain(
        `src="./assets/${imported.fileName}"`,
      )

      const servedImg = await fetch(
        `${engine.getBaseUrl()}/artboard/${proj.id}/${abId}/assets/${imported.fileName}`,
      )
      expect(servedImg.status).toBe(200)
      expect(Buffer.from(await servedImg.arrayBuffer())).toEqual(pngBytes)
    } finally {
      await engine.stop()
      db.close()
    }
  }, 15000)
})

