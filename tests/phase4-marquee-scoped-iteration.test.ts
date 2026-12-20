import { createServer, type IncomingMessage, type Server } from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyScopedSourcePatches,
  extractScopedIterationContext,
  validateArtboardSourceSyntax,
} from '@main/ast/scopedSourcePatcher'
import { registerIpcHandlers, type IpcRegistrar } from '@main/ipc/registerHandlers'
import { buildPreviewBridgeScript } from '@main/preview/flyPreviewBridge'
import { PreviewEngine } from '@main/preview/previewEngine'
import { AppDatabase } from '@main/storage/database'
import { ProjectWorkspaceStore } from '@main/storage/projectWorkspaceStore'
import { SafeStorageSecretStore, type SecretCipher } from '@main/storage/secretStore'
import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { dispatchGlobalShortcut } from '@renderer/utils/shortcuts'
import {
  deduplicateTopLevelMarqueeNodes,
  rectsIntersect,
  summarizeSelectedLocs,
  type MarqueeNodeCandidate,
} from '@shared/utils/marqueeSelection'
import type { AgentStreamEvent, Artboard, ProjectMeta, SelectedElementRect } from '@shared/types/domain'

function makeRect(left: number, top: number, width: number, height: number): SelectedElementRect {
  return { left, top, width, height }
}

describe('Phase 4 Marquee Selection & Deduplication (#18)', () => {
  it('intersects rects and deduplicates ancestor-descendant nesting to keep top-level matched nodes', () => {
    const marquee = makeRect(20, 40, 320, 180)
    // Enclosing page root <main> strictly wraps the entire marquee and has matched descendants
    const candidates: MarqueeNodeCandidate[] = [
      {
        id: 'main',
        loc: 'src/App.tsx:4:5',
        endLine: 30,
        rect: makeRect(0, 0, 560, 520),
        ancestorIds: [],
      },
      {
        id: 'card-1',
        loc: 'src/App.tsx:6:7',
        endLine: 14,
        rect: makeRect(30, 50, 140, 120),
        ancestorIds: ['main'],
      },
      {
        id: 'card-1-title',
        loc: 'src/App.tsx:7:9',
        endLine: 7,
        rect: makeRect(40, 60, 100, 24),
        ancestorIds: ['main', 'card-1'],
      },
      {
        id: 'card-1-btn',
        loc: 'src/App.tsx:10:9',
        endLine: 12,
        rect: makeRect(40, 120, 80, 32),
        ancestorIds: ['main', 'card-1'],
      },
      {
        id: 'card-2',
        loc: 'src/App.tsx:16:7',
        endLine: 24,
        rect: makeRect(190, 50, 140, 120),
        ancestorIds: ['main'],
      },
      {
        id: 'card-2-title',
        loc: 'src/App.tsx:17:9',
        endLine: 17,
        rect: makeRect(200, 60, 100, 24),
        ancestorIds: ['main', 'card-2'],
      },
      {
        id: 'outside-footer',
        loc: 'src/App.tsx:26:7',
        endLine: 28,
        rect: makeRect(30, 400, 500, 40),
        ancestorIds: ['main'],
      },
    ]

    expect(rectsIntersect(marquee, candidates[1].rect)).toBe(true)
    expect(rectsIntersect(marquee, candidates[6].rect)).toBe(false)

    const topLevel = deduplicateTopLevelMarqueeNodes(candidates, marquee)
    expect(topLevel.map((n) => n.id)).toEqual(['card-1', 'card-2'])

    const summary = summarizeSelectedLocs(
      topLevel.map((n) => n.loc),
      topLevel.map((n) => n.endLine),
    )
    expect(summary).toEqual({
      count: 2,
      relPath: 'src/App.tsx',
      startLine: 6,
      endLine: 24,
    })

    // Cross-file summary omits single relPath/startLine/endLine
    const multiFileSummary = summarizeSelectedLocs(
      ['src/App.tsx:10:5', 'src/components/Hero.tsx:4:3'],
      [15, 22],
    )
    expect(multiFileSummary.count).toBe(2)
    expect(multiFileSummary.relPath).toBeUndefined()
  })

  it('supports marquee mode and Shift+drag inside flyPreviewBridge, deduplicates nested nodes, cancels on Esc, and emits FLY_REGION_SELECTED', () => {
    const scriptHtml = buildPreviewBridgeScript('ab-marquee')
    const match = /<script data-fly-bridge="true">([\s\S]*)<\/script>/.exec(scriptHtml)
    expect(match).not.toBeNull()
    const scriptBody = match![1]

    // Lightweight DOM harness inside Vitest to exercise the real bridge IIFE
    const docListeners = new Map<string, Array<(e: unknown) => void>>()
    const winListeners = new Map<string, Array<(e: unknown) => void>>()
    const postedMessages: Array<{ payload: unknown; targetOrigin: string }> = []
    const rootAttrs = new Map<string, string>()

    interface MockEl {
      tagName: string
      attrs: Record<string, string>
      style: Record<string, string>
      classList: {
        items: Set<string>
        add: (c: string) => void
        remove: (c: string) => void
        contains: (c: string) => boolean
      }
      rect: SelectedElementRect
      children: MockEl[]
      parent: MockEl | null
      setAttribute: (k: string, v: string) => void
      getAttribute: (k: string) => string | null
      getBoundingClientRect: () => SelectedElementRect
      closest: (sel: string) => MockEl | null
      contains: (other: unknown) => boolean
      appendChild: (c: MockEl) => MockEl
      remove: () => void
      textContent: string
      className: string
    }

    const createMockEl = (
      tagName: string,
      attrs: Record<string, string>,
      rect: SelectedElementRect,
    ): MockEl => {
      const el: MockEl = {
        tagName,
        attrs: { ...attrs },
        style: {},
        classList: {
          items: new Set<string>(),
          add(c) {
            this.items.add(c)
          },
          remove(c) {
            this.items.delete(c)
          },
          contains(c) {
            return this.items.has(c)
          },
        },
        rect,
        children: [],
        parent: null,
        setAttribute(k, v) {
          this.attrs[k] = v
        },
        getAttribute(k) {
          return k in this.attrs ? this.attrs[k] : null
        },
        getBoundingClientRect() {
          return this.rect
        },
        closest(sel) {
          let cur: MockEl | null = this
          while (cur) {
            if (sel === '[data-fly-loc]' && cur.attrs['data-fly-loc']) return cur
            if (sel === '[data-fly-interactive="true"]' && cur.attrs['data-fly-interactive'] === 'true') {
              return cur
            }
            cur = cur.parent
          }
          return null
        },
        contains(other) {
          if (!other || typeof other !== 'object') return false
          let cur: MockEl | null = (other as MockEl).parent
          while (cur) {
            if (cur === this) return true
            cur = cur.parent
          }
          return false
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
        },
        textContent: '',
        className: '',
      }
      return el
    }

    const bodyEl = createMockEl('BODY', {}, makeRect(0, 0, 560, 520))
    const cardEl = createMockEl(
      'SECTION',
      { 'data-fly-loc': 'src/App.tsx:42:5', 'data-fly-loc-end': '55:15' },
      makeRect(20, 40, 200, 120),
    )
    const h2El = createMockEl(
      'H2',
      { 'data-fly-loc': 'src/App.tsx:43:7', 'data-fly-loc-end': '43:35' },
      makeRect(32, 52, 160, 28),
    )
    const btnEl = createMockEl(
      'BUTTON',
      { 'data-fly-loc': 'src/App.tsx:60:5', 'data-fly-loc-end': '65:14' },
      makeRect(240, 40, 120, 44),
    )
    cardEl.appendChild(h2El)
    bodyEl.appendChild(cardEl)
    bodyEl.appendChild(btnEl)

    const allLocEls = [cardEl, h2El, btnEl]
    const headChildren: MockEl[] = []

    const mockDocument = {
      referrer: 'http://127.0.0.1:5173/workbench',
      documentElement: {
        setAttribute: (k: string, v: string) => rootAttrs.set(k, v),
        getAttribute: (k: string) => rootAttrs.get(k) ?? null,
        style: { setProperty: vi.fn() },
      },
      head: {
        appendChild: (el: MockEl) => {
          headChildren.push(el)
          return el
        },
      },
      body: bodyEl,
      activeElement: bodyEl,
      createElement: (tag: string) => createMockEl(tag.toUpperCase(), {}, makeRect(0, 0, 0, 0)),
      querySelectorAll: (sel: string) => {
        if (sel === '[data-fly-loc]') return allLocEls
        return []
      },
      querySelector: () => null,
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        const list = docListeners.get(type) ?? []
        list.push(fn)
        docListeners.set(type, list)
      },
    }

    const parentRef = {
      postMessage: (payload: unknown, targetOrigin: string) => {
        postedMessages.push({ payload, targetOrigin })
      },
    }
    const mockWindow = {
      parent: parentRef,
      getComputedStyle: () => ({}),
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        const list = winListeners.get(type) ?? []
        list.push(fn)
        winListeners.set(type, list)
      },
    }

    const runner = new Function('window', 'document', 'CSS', scriptBody)
    runner(mockWindow, mockDocument, { escape: (s: string) => s })

    const fireDoc = (type: string, ev: Record<string, unknown>) => {
      for (const fn of docListeners.get(type) ?? []) {
        fn({ preventDefault: vi.fn(), stopPropagation: vi.fn(), ...ev })
      }
    }
    const fireWin = (type: string, ev: Record<string, unknown>) => {
      for (const fn of winListeners.get(type) ?? []) {
        fn({ preventDefault: vi.fn(), stopPropagation: vi.fn(), ...ev })
      }
    }

    // 1) Shift+drag in default select mode draws marquee & emits deduplicated FLY_REGION_SELECTED
    postedMessages.length = 0
    fireDoc('mousedown', { button: 0, clientX: 10, clientY: 30, shiftKey: true, target: bodyEl })
    fireDoc('mousemove', { clientX: 300, clientY: 180, shiftKey: true })
    // Verify 1.5px blue marquee overlay element was mounted in body
    const overlay = bodyEl.children.find((c) => c.attrs['data-fly-bridge'] === 'true')
    expect(overlay).toBeDefined()
    expect(overlay!.style.border).toContain('1.5px solid')
    fireDoc('mouseup', { button: 0, clientX: 300, clientY: 180, shiftKey: true })

    const regionMsg = postedMessages.find(
      (m) => (m.payload as { type?: string }).type === 'FLY_REGION_SELECTED',
    )
    expect(regionMsg).toBeDefined()
    expect(regionMsg!.targetOrigin).toBe('http://127.0.0.1:5173')
    expect(regionMsg!.payload).toMatchObject({
      type: 'FLY_REGION_SELECTED',
      artboardId: 'ab-marquee',
      // h2El is nested inside cardEl -> deduplicated!
      locs: ['src/App.tsx:42:5', 'src/App.tsx:60:5'],
      regionSummary: {
        count: 2,
        relPath: 'src/App.tsx',
        startLine: 42,
        endLine: 65,
      },
    })

    // 2) Switch to marquee tool mode via FLY_SET_TOOL_MODE, drag without Shift, then cancel with Esc
    fireWin('message', {
      source: parentRef,
      data: { type: 'FLY_SET_TOOL_MODE', toolMode: 'marquee' },
    })
    expect(rootAttrs.get('data-fly-tool')).toBe('marquee')

    postedMessages.length = 0
    fireDoc('mousedown', { button: 0, clientX: 10, clientY: 30, shiftKey: false, target: bodyEl })
    fireDoc('mousemove', { clientX: 250, clientY: 150, shiftKey: false })
    fireWin('keydown', { key: 'Escape', code: 'Escape' })
    fireDoc('mouseup', { button: 0, clientX: 250, clientY: 150, shiftKey: false })

    // Cancelled by Esc -> must NOT emit FLY_REGION_SELECTED
    expect(
      postedMessages.some((m) => (m.payload as { type?: string }).type === 'FLY_REGION_SELECTED'),
    ).toBe(false)
    expect(
      postedMessages.some(
        (m) =>
          (m.payload as { type?: string; key?: string }).type === 'FLY_SHORTCUT' &&
          (m.payload as { key?: string }).key === 'Escape',
      ),
    ).toBe(true)
  })

  it('guards M shortcut against input/modal focus and allows toggling marquee mode on canvas focus', () => {
    const onToggleMarqueeMode = vi.fn()
    const onEscape = vi.fn()
    const baseHandlers = {
      onTogglePrdEditor: vi.fn(),
      onToggleCmdk: vi.fn(),
      onSetLayout: vi.fn(),
      onToggleLeft: vi.fn(),
      onToggleRight: vi.fn(),
      onFitStage: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onEscape,
      onToggleMarqueeMode,
    }

    // M blocked when inInput=true or modalOpen=true
    expect(
      dispatchGlobalShortcut(
        { key: 'm', code: 'KeyM', metaKey: false, ctrlKey: false, shiftKey: false },
        baseHandlers,
        { inInput: true, modalOpen: false },
      ),
    ).toBe(false)
    expect(
      dispatchGlobalShortcut(
        { key: 'M', code: 'KeyM', metaKey: false, ctrlKey: false, shiftKey: false },
        baseHandlers,
        { inInput: false, modalOpen: true },
      ),
    ).toBe(false)
    expect(onToggleMarqueeMode).not.toHaveBeenCalled()

    // M allowed when focused on canvas/stage
    expect(
      dispatchGlobalShortcut(
        { key: 'm', code: 'KeyM', metaKey: false, ctrlKey: false, shiftKey: false },
        baseHandlers,
        { inInput: false, modalOpen: false },
      ),
    ).toBe(true)
    expect(onToggleMarqueeMode).toHaveBeenCalledTimes(1)
  })
})

const scopedTempDirs: string[] = []
function makeScopedTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  scopedTempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (scopedTempDirs.length > 0) {
    const dir = scopedTempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('Phase 4 ScopedSourcePatcher (#18)', () => {
  it('extracts ~20-line surrounding context across 1..N matched files, lists artboard files, and rejects path/symlink escapes', () => {
    const root = makeScopedTempDir('fly-p4-scoped-ctx-')
    const abDir = join(root, 'ab')
    const outsideFile = join(root, 'secret.txt')
    mkdirSync(join(abDir, 'src', 'components'), { recursive: true })
    writeFileSync(outsideFile, 'SECRET', 'utf8')

    const appLines = Array.from({ length: 45 }, (_, idx) => {
      const ln = idx + 1
      if (ln === 25) return '      <h1 className="text-2xl">Dashboard</h1>'
      if (ln === 26) return '      <Card />'
      return `      {/* line ${ln} */}`
    })
    appLines[0] = "import { Card } from './components/Card'"
    appLines[1] = 'export default function App() {'
    appLines[2] = '  return ('
    appLines[3] = '    <main>'
    appLines[43] = '    </main>'
    appLines[44] = '  )}'
    const appCode = appLines.join('\n')

    const cardCode = [
      'export function Card() {',
      '  return (',
      '    <div className="rounded-lg p-4">',
      '      <span>Card Title</span>',
      '    </div>',
      '  )',
      '}',
    ].join('\n')

    writeFileSync(join(abDir, 'src', 'App.tsx'), appCode, 'utf8')
    writeFileSync(join(abDir, 'src', 'components', 'Card.tsx'), cardCode, 'utf8')
    writeFileSync(join(abDir, 'src', 'components', 'Sidebar.tsx'), 'export const Sidebar = () => <aside />\n', 'utf8')

    const ctx = extractScopedIterationContext({
      artboardDir: abDir,
      locs: ['src/App.tsx:25:7', 'src/components/Card.tsx:3:5'],
      contextLines: 20,
    })

    expect(ctx.artboardFiles).toEqual([
      'src/App.tsx',
      'src/components/Card.tsx',
      'src/components/Sidebar.tsx',
    ])
    expect(ctx.matchedRelPaths).toEqual(['src/App.tsx', 'src/components/Card.tsx'])
    expect(ctx.promptBlock).toContain('src/App.tsx')
    expect(ctx.promptBlock).toContain('src/components/Card.tsx')
    expect(ctx.promptBlock).toContain('25:       <h1 className="text-2xl">Dashboard</h1>')
    expect(ctx.promptBlock).toContain('5:       {/* line 5 */}')
    expect(ctx.promptBlock).toContain('45:   )}')

    expect(() =>
      extractScopedIterationContext({
        artboardDir: abDir,
        locs: ['../../secret.txt:1:1'],
      }),
    ).toThrow(new RegExp(ERROR_CODES.SECURITY_VIOLATION))

    symlinkSync(outsideFile, join(abDir, 'escaped.tsx'))
    expect(() =>
      extractScopedIterationContext({
        artboardDir: abDir,
        locs: ['escaped.tsx:1:1'],
      }),
    ).toThrow(new RegExp(ERROR_CODES.SECURITY_VIOLATION))
  })

  it('validates HTML/TSX syntax and patches 1..N matched files atomically while preserving untouched files & $ chars', () => {
    expect(validateArtboardSourceSyntax('src/App.tsx', 'export default function App(){ return <div /> }').ok).toBe(true)
    expect(validateArtboardSourceSyntax('src/App.tsx', 'export default function App(){ return <div> }').ok).toBe(false)
    expect(validateArtboardSourceSyntax('index.html', '<!DOCTYPE html><html><body><h1>Ok</h1></body></html>').ok).toBe(true)
    expect(validateArtboardSourceSyntax('index.html', '<div class="unclosed').ok).toBe(false)

    const initialFiles: Record<string, string> = {
      'src/App.tsx': 'export function App() {\n  return <main><h1>Old</h1></main>\n}\n',
      'src/components/Card.tsx': 'export function Card() {\n  return <div className="p-4">$99</div>\n}\n',
      'src/components/Sidebar.tsx': 'export function Sidebar() {\n  return <aside>Untouched</aside>\n}\n',
    }

    const res = applyScopedSourcePatches({
      currentFiles: initialFiles,
      patches: [
        {
          filePath: 'src/App.tsx',
          targetText: '<h1>Old</h1>',
          replacementText: '<h1>$100 &amp; New</h1>',
        },
        {
          filePath: 'src/components/Card.tsx',
          targetText: 'className="p-4"',
          replacementText: 'className="p-6 shadow-md"',
        },
      ],
    })

    expect(res.touchedPaths).toEqual(['src/App.tsx', 'src/components/Card.tsx'])
    expect(res.nextFiles['src/App.tsx']).toContain('<h1>$100 &amp; New</h1>')
    expect(res.nextFiles['src/components/Card.tsx']).toContain('className="p-6 shadow-md"')
    expect(res.nextFiles['src/components/Sidebar.tsx']).toBe(initialFiles['src/components/Sidebar.tsx'])

    // Syntax error in patch 2 must fail atomically without modifying nextFiles
    expect(() =>
      applyScopedSourcePatches({
        currentFiles: initialFiles,
        patches: [
          {
            filePath: 'src/App.tsx',
            targetText: '<h1>Old</h1>',
            replacementText: '<h1>Valid</h1>',
          },
          {
            filePath: 'src/components/Card.tsx',
            targetText: '<div className="p-4">$99</div>',
            replacementText: '<div className="p-4">$99',
          },
        ],
      }),
    ).toThrow(new RegExp(ERROR_CODES.INVALID_PAYLOAD))

    // Path traversal rejected
    expect(() =>
      applyScopedSourcePatches({
        currentFiles: initialFiles,
        patches: [
          {
            filePath: '../outside.tsx',
            targetText: 'a',
            replacementText: 'b',
          },
        ],
      }),
    ).toThrow(new RegExp(ERROR_CODES.INVALID_PAYLOAD))

    // Missing anchor rejected
    expect(() =>
      applyScopedSourcePatches({
        currentFiles: initialFiles,
        patches: [
          {
            filePath: 'src/App.tsx',
            targetText: 'NON_EXISTENT_ANCHOR',
            replacementText: 'x',
          },
        ],
      }),
    ).toThrow(new RegExp(ERROR_CODES.INVALID_PAYLOAD))

    // Un-matched file rejected when allowedRelPaths fence is active
    expect(() =>
      applyScopedSourcePatches({
        currentFiles: initialFiles,
        allowedRelPaths: new Set(['src/App.tsx']),
        patches: [
          {
            filePath: 'src/components/Sidebar.tsx',
            targetText: '<aside>Untouched</aside>',
            replacementText: '<aside>Tampered</aside>',
          },
        ],
      }),
    ).toThrow(new RegExp(ERROR_CODES.SECURITY_VIOLATION))
  })
})

describe('Phase 4 Scoped Iteration IPC + Loopback LLM Integration (#18)', () => {
  async function createIntegrationHarness() {
    const tempDir = makeScopedTempDir('fly-p4-scoped-e2e-')
    const docsDir = join(tempDir, 'docs')
    mkdirSync(docsDir, { recursive: true })

    const db = new AppDatabase({ dbPath: join(tempDir, 'app.db'), defaultTheme: 'obsidian' })
    const cipher: SecretCipher = {
      backendName: 'safeStorage',
      isEncryptionAvailableAsync: async () => true,
      encryptStringAsync: async (s) => Buffer.from(s, 'utf8'),
      decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: b.toString('utf8') }),
    }
    const secretStore = new SafeStorageSecretStore(db.db, cipher)
    const previewServer = new PreviewEngine()
    await previewServer.start()

    const handlers = new Map<string, (e: IpcMainInvokeEvent, raw: unknown) => unknown>()
    const ipc: IpcRegistrar = {
      handle(channel, listener) {
        handlers.set(channel, listener)
      },
    }
    const events: AgentStreamEvent[] = []
    const invoke = async <T = unknown>(channel: string, payload?: unknown): Promise<T> => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`Missing handler ${channel}`)
      return (await fn({} as IpcMainInvokeEvent, payload)) as T
    }

    registerIpcHandlers({
      ipcMain: ipc,
      database: db,
      secretStore,
      previewServer,
      platform: 'darwin',
      userDataPath: tempDir,
      documentsPath: docsDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
      encryptionAvailable: true,
      emitAgentEvent: (ev) => events.push(ev),
    })

    const workspaceStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
      documentsPath: docsDir,
    })

    return {
      tempDir,
      db,
      previewServer,
      workspaceStore,
      events,
      invoke,
      close: async () => {
        await previewServer.stop()
        db.close()
      },
    }
  }

  function createMultiFileAppArtboard(
    workspaceStore: ProjectWorkspaceStore,
    projectId: string,
    artboardId: string,
  ) {
    const indexHtml =
      '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /></head><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>'
    const mainTsx =
      "import { StrictMode } from 'react'\nimport { createRoot } from 'react-dom/client'\nimport './index.css'\nimport App from './App'\ncreateRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)\n"
    const indexCss = '@import "tailwindcss" source("../");\n:root { --proj-accent: #2563EB; }\n'
    const appTsx = [
      "import { HeroCard } from './components/HeroCard'",
      "import { Footer } from './components/Footer'",
      'export default function App() {',
      '  return (',
      '    <main className="p-6">',
      '      <h1 className="text-2xl font-bold">ORIGINAL_APP_TITLE</h1>',
      '      <HeroCard title="Initial Hero" />',
      '      <Footer />',
      '    </main>',
      '  )',
      '}',
      '',
    ].join('\n')
    const heroTsx = [
      'export function HeroCard({ title }: { title: string }) {',
      '  return (',
      '    <section className="rounded-xl p-4 bg-slate-100">',
      '      <h2 className="text-lg font-semibold">{title}</h2>',
      '      <p className="text-sm">HERO_BODY_V1</p>',
      '    </section>',
      '  )',
      '}',
      '',
    ].join('\n')
    const footerTsx = [
      'export function Footer() {',
      '  return <footer className="mt-8 text-xs">FOOTER_UNTOUCHED_V1</footer>',
      '}',
      '',
    ].join('\n')

    workspaceStore.writeArtboardFiles(
      projectId,
      artboardId,
      {
        'index.html': indexHtml,
        'src/main.tsx': mainTsx,
        'src/index.css': indexCss,
        'src/App.tsx': appTsx,
        'src/components/HeroCard.tsx': heroTsx,
        'src/components/Footer.tsx': footerTsx,
      },
      { replace: true },
    )
    const abDir = workspaceStore.getArtboardDir(projectId, artboardId)
    const meta = workspaceStore.getProjectMeta(projectId)!
    const artboardsFile = join(meta.rootPath, '.fly-ui', 'artboards.json')
    const existing = JSON.parse(readFileSync(artboardsFile, 'utf8')) as {
      schemaVersion: number
      artboards: Artboard[]
    }
    const newAb: Artboard = {
      id: artboardId,
      projectId,
      title: '多文件框选测试画框',
      titleEn: 'Multi-file Marquee Artboard',
      parentId: null,
      artifactTier: 'app-runtime',
      sourceFile: `artboards/${artboardId}/index.html`,
      previewPath: `/artboard/${projectId}/${artboardId}/`,
      x: 64,
      y: 40,
      width: 560,
      height: 520,
      snapshots: [
        {
          id: 'snap-init',
          artboardId,
          label: '#1 初始',
          labelEn: '#1 Initial',
          reason: 'Initial',
          timestamp: '10:00',
          accentHex: meta.tokens.accent,
          radiusPx: meta.tokens.radius,
        },
      ],
      activeSnapshotId: 'snap-init',
      themeMode: 'light',
    }
    existing.artboards.push(newAb)
    writeFileSync(artboardsFile, JSON.stringify(existing, null, 2), 'utf8')
    return { abDir, appTsx, heroTsx, footerTsx }
  }

  async function waitForEvent(
    events: AgentStreamEvent[],
    runId: string,
    types: AgentStreamEvent['type'][],
    timeoutMs = 5000,
  ): Promise<AgentStreamEvent> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = events.find((e) => e.runId === runId && types.includes(e.type))
      if (found) return found
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`Timed out waiting for [${types.join(',')}] on run ${runId}`)
  }

  it('routes canvas:selectAreaForAI to fast (falling back to architect), injects scoped context + ProjectTokens, patches 1..N files via patch_artboard_source with Pre-edit Snapshot, and refreshes PreviewEngine', async () => {
    const harness = await createIntegrationHarness()
    let scenario: 'patch_multi' | 'fallback_merge' = 'patch_multi'
    const capturedRequests: Array<{ model?: string; systemPrompt: string }> = []

    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        model?: string
        messages?: Array<{ role: string; content: string }>
      }
      const sysMsg = body.messages?.find((m) => m.role === 'system')?.content ?? ''
      const hasToolMsg = body.messages?.some((m) => m.role === 'tool') ?? false
      if (!hasToolMsg) {
        capturedRequests.push({ model: body.model, systemPrompt: sysMsg })
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (hasToolMsg) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: { content: JSON.stringify({ summary: '完成局部补丁', summaryEn: 'Scoped patch applied' }) },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else if (scenario === 'patch_multi') {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_patch_1',
                      function: {
                        name: 'patch_artboard_source',
                        arguments: JSON.stringify({
                          patches: [
                            {
                              filePath: 'src/App.tsx',
                              targetText: '<h1 className="text-2xl font-bold">ORIGINAL_APP_TITLE</h1>',
                              replacementText: '<h1 className="text-2xl font-bold">PATCHED_APP_TITLE</h1>',
                            },
                            {
                              filePath: 'src/components/HeroCard.tsx',
                              targetText: '<p className="text-sm">HERO_BODY_V1</p>',
                              replacementText: '<p className="text-sm">PATCHED_HERO_V2</p>',
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_fallback_write',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: 'Merged',
                              titleEn: 'Merged',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/components/HeroCard.tsx':
                                  'export function HeroCard({ title }: { title: string }) {\n  return <section className="p-6"><h2>{title}</h2><p>FALLBACK_MERGED_HERO</p></section>\n}\n',
                              },
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await harness.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:arch',
        plaintext: 'sk-arch',
      })
      await harness.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Arch',
        baseUrl: stubUrl,
        modelName: 'arch-fallback-model',
        priority: 1,
        enabled: true,
        secretRef: 'route:arch',
      })

      const proj = await harness.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Scoped Multi-File Studio',
        mode: 'standalone',
      })
      const { abDir, footerTsx } = createMultiFileAppArtboard(
        harness.workspaceStore,
        proj.id,
        'ab-multi',
      )
      await harness.invoke(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })

      const run1 = await harness.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: 'ab-multi',
        loc: 'src/App.tsx:6:7',
        locs: ['src/App.tsx:6:7', 'src/components/HeroCard.tsx:5:7'],
        regionSummary: { count: 2 },
        instruction: 'Update title and hero body copy',
      })
      const ev1 = await waitForEvent(harness.events, run1.runId, ['complete', 'error'])
      expect(ev1.type, `run1 failed: ${ev1.messageEn ?? ev1.message}`).toBe('complete')

      expect(capturedRequests[0].model).toBe('arch-fallback-model')
      expect(capturedRequests[0].systemPrompt).toContain('src/App.tsx')
      expect(capturedRequests[0].systemPrompt).toContain('src/components/HeroCard.tsx')
      expect(capturedRequests[0].systemPrompt).toContain('src/components/Footer.tsx')
      expect(capturedRequests[0].systemPrompt).toContain('ORIGINAL_APP_TITLE')
      expect(capturedRequests[0].systemPrompt).toContain('HERO_BODY_V1')
      expect(capturedRequests[0].systemPrompt).toContain(proj.tokens.accent)

      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('PATCHED_APP_TITLE')
      expect(readFileSync(join(abDir, 'src', 'components', 'HeroCard.tsx'), 'utf8')).toContain(
        'PATCHED_HERO_V2',
      )
      expect(readFileSync(join(abDir, 'src', 'components', 'Footer.tsx'), 'utf8')).toBe(footerTsx)

      const previewAppRes = await fetch(
        `${harness.previewServer.getBaseUrl()}/artboard/${proj.id}/ab-multi/src/App.tsx`,
      )
      expect(previewAppRes.status).toBe(200)
      expect(await previewAppRes.text()).toContain('PATCHED_APP_TITLE')

      const boardsAfterPatch = await harness.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const abAfter = boardsAfterPatch.find((a) => a.id === 'ab-multi')!
      const preSnap = abAfter.snapshots.find((s) => s.reason === 'Pre-edit Snapshot')
      expect(preSnap).toBeDefined()

      // Rolling back to Pre-edit Snapshot restores original multi-file state, then re-restore post-patch or verify
      const postSnapId = abAfter.activeSnapshotId
      await harness.invoke(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, {
        projectId: proj.id,
        artboardId: 'ab-multi',
        snapshotId: preSnap!.id,
      })
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('ORIGINAL_APP_TITLE')
      expect(readFileSync(join(abDir, 'src', 'components', 'HeroCard.tsx'), 'utf8')).toContain('HERO_BODY_V1')
      await harness.invoke(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, {
        projectId: proj.id,
        artboardId: 'ab-multi',
        snapshotId: postSnapId,
      })
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('PATCHED_APP_TITLE')

      await harness.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:fast',
        plaintext: 'sk-fast',
      })
      await harness.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'fast',
        provider: 'openai',
        label: 'Fast',
        baseUrl: stubUrl,
        modelName: 'fast-slot-model',
        priority: 1,
        enabled: true,
        secretRef: 'route:fast',
      })

      scenario = 'fallback_merge'
      capturedRequests.length = 0
      const run2 = await harness.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: 'ab-multi',
        loc: 'src/components/HeroCard.tsx:4:7',
        instruction: 'Refactor HeroCard markup',
      })
      const ev2 = await waitForEvent(harness.events, run2.runId, ['complete', 'error'])
      expect(ev2.type, `run2 failed: ${ev2.messageEn ?? ev2.message}`).toBe('complete')
      expect(capturedRequests[0].model).toBe('fast-slot-model')

      expect(readFileSync(join(abDir, 'src', 'components', 'HeroCard.tsx'), 'utf8')).toContain(
        'FALLBACK_MERGED_HERO',
      )
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('PATCHED_APP_TITLE')
      expect(readFileSync(join(abDir, 'src', 'components', 'Footer.tsx'), 'utf8')).toBe(footerTsx)
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
      await harness.close()
    }
  })

  it('rejects invalid TSX syntax, path traversal, and agent:cancelRun with atomic zero-dirty-write rollback', async () => {
    const harness = await createIntegrationHarness()
    let mode: 'syntax_error' | 'traversal' | 'slow_cancel' = 'syntax_error'
    const outsideProbe = join(harness.tempDir, 'outside-target.txt')
    writeFileSync(outsideProbe, 'CLEAN_OUTSIDE', 'utf8')

    const toolResponses: string[] = []
    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const toolMsgs = body.messages?.filter((m) => m.role === 'tool') ?? []
      for (const tm of toolMsgs) {
        toolResponses.push(tm.content)
      }
      const hasToolMsg = toolMsgs.length > 0

      if (mode === 'slow_cancel') {
        await new Promise((r) => setTimeout(r, 250))
        if (res.writableEnded || res.destroyed) return
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (hasToolMsg) {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Stopped after tool validation failure' }, finish_reason: 'stop' }],
          })}\n\n`,
        )
      } else {
        const patches =
          mode === 'syntax_error'
            ? [
                {
                  filePath: 'src/App.tsx',
                  targetText: '<h1 className="text-2xl font-bold">ORIGINAL_APP_TITLE</h1>',
                  replacementText: '<h1 className="text-2xl">BROKEN_UNCLOSED_TAG',
                },
              ]
            : mode === 'traversal'
              ? [
                  {
                    filePath: '../../outside-target.txt',
                    targetText: 'CLEAN_OUTSIDE',
                    replacementText: 'PWNED',
                  },
                ]
              : [
                  {
                    filePath: 'src/App.tsx',
                    targetText: '<h1 className="text-2xl font-bold">ORIGINAL_APP_TITLE</h1>',
                    replacementText: '<h1 className="text-2xl font-bold">SHOULD_NOT_BE_WRITTEN</h1>',
                  },
                ]

        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_err_${mode}`,
                      function: {
                        name: 'patch_artboard_source',
                        arguments: JSON.stringify({ patches }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await harness.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:fast-err',
        plaintext: 'sk-fast-err',
      })
      await harness.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'fast',
        provider: 'openai',
        label: 'Fast Err',
        baseUrl: stubUrl,
        modelName: 'fast-err-model',
        priority: 1,
        enabled: true,
        secretRef: 'route:fast-err',
      })

      const proj = await harness.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Scoped Rollback Guard',
        mode: 'standalone',
      })
      const { abDir, appTsx } = createMultiFileAppArtboard(
        harness.workspaceStore,
        proj.id,
        'ab-guard',
      )
      await harness.invoke(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })

      mode = 'syntax_error'
      const runSyntax = await harness.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: 'ab-guard',
        loc: 'src/App.tsx:6:7',
        instruction: 'Break syntax',
      })
      const evSyntax = await waitForEvent(harness.events, runSyntax.runId, ['error', 'complete'])
      expect(evSyntax.type).toBe('error')
      expect(evSyntax.messageEn).toContain('Syntax validation failed')
      expect(toolResponses.some((r) => r.includes('Syntax validation failed'))).toBe(true)
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toBe(appTsx)

      mode = 'traversal'
      const runTrav = await harness.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: 'ab-guard',
        loc: 'src/App.tsx:6:7',
        instruction: 'Escape path',
      })
      const evTrav = await waitForEvent(harness.events, runTrav.runId, ['error', 'complete'])
      expect(evTrav.type).toBe('error')
      expect(evTrav.messageEn).toContain(ERROR_CODES.INVALID_PAYLOAD)
      expect(toolResponses.some((r) => r.includes('Unsafe path segment'))).toBe(true)
      expect(readFileSync(outsideProbe, 'utf8')).toBe('CLEAN_OUTSIDE')
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toBe(appTsx)

      mode = 'slow_cancel'
      const runCancel = await harness.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: 'ab-guard',
        loc: 'src/App.tsx:6:7',
        instruction: 'Slow edit to cancel',
      })
      await new Promise((r) => setTimeout(r, 40))
      const cancelRes = await harness.invoke<{ cancelled: boolean }>(IPC_CHANNELS.AGENT_CANCEL_RUN, {
        runId: runCancel.runId,
      })
      expect(cancelRes.cancelled).toBe(true)
      const evCancel = await waitForEvent(harness.events, runCancel.runId, ['cancelled', 'complete', 'error'])
      expect(evCancel.type).toBe('cancelled')
      await new Promise((r) => setTimeout(r, 300))
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toBe(appTsx)
      expect(existsSync(outsideProbe)).toBe(true)
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
      await harness.close()
    }
  })

  it('enforces allowedRelPaths fence on patch_artboard_source, falls back from unconfigured fast to architect, and keeps bilingual session messages clean', async () => {
    const harness = await createIntegrationHarness()
    let scenario: 'unmatched_file' | 'valid_fallback' = 'unmatched_file'
    const capturedRequests: Array<{ model?: string }> = []
    const toolResponses: string[] = []

    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        model?: string
        messages?: Array<{ role: string; content: string }>
      }
      const toolMsgs = body.messages?.filter((m) => m.role === 'tool') ?? []
      for (const tm of toolMsgs) toolResponses.push(tm.content)
      if (toolMsgs.length === 0) {
        capturedRequests.push({ model: body.model })
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (toolMsgs.length > 0) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: { content: JSON.stringify({ summary: '完成校验', summaryEn: 'Verified' }) },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else {
        const patches =
          scenario === 'unmatched_file'
            ? [
                {
                  filePath: 'src/components/Footer.tsx',
                  targetText: 'FOOTER_UNTOUCHED_V1',
                  replacementText: 'FOOTER_HIJACKED',
                },
              ]
            : [
                {
                  filePath: 'src/App.tsx',
                  targetText: '<h1 className="text-2xl font-bold">ORIGINAL_APP_TITLE</h1>',
                  replacementText: '<h1 className="text-2xl font-bold">ARCH_FALLBACK_TITLE</h1>',
                },
              ]

        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_fence_${scenario}`,
                      function: {
                        name: 'patch_artboard_source',
                        arguments: JSON.stringify({ patches }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      // Configure healthy architect route AND an enabled fast route WITHOUT secret
      await harness.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:arch-ok',
        plaintext: 'sk-arch-ok',
      })
      await harness.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Architect Ok',
        baseUrl: stubUrl,
        modelName: 'arch-ok-model',
        priority: 1,
        enabled: true,
        secretRef: 'route:arch-ok',
      })
      harness.db.saveModelRoute({
        id: 'route-fast-missing-key',
        roleSlot: 'fast',
        provider: 'openai',
        label: 'Fast Unconfigured',
        baseUrl: stubUrl,
        modelName: 'fast-no-key',
        priority: 1,
        enabled: true,
        secretRef: 'route:fast-missing-key',
      })

      const proj = await harness.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Scoped Fence & Fallback',
        mode: 'standalone',
      })
      const { abDir, appTsx, footerTsx } = createMultiFileAppArtboard(
        harness.workspaceStore,
        proj.id,
        'ab-fence',
      )
      await harness.invoke(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })

      // 1) Target only src/App.tsx; patch_artboard_source attempting to edit Footer.tsx must be rejected
      scenario = 'unmatched_file'
      const runFence = await harness.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI,
        {
          projectId: proj.id,
          artboardId: 'ab-fence',
          loc: 'src/App.tsx:6:7',
          locs: ['src/App.tsx:6:7'],
          regionSummary: { count: 2, relPath: 'src/App.tsx', startLine: 6, endLine: 7 },
          instruction: 'Try modifying unmatched file',
        },
      )
      expect(runFence.code).toBeUndefined()
      const evFence = await waitForEvent(harness.events, runFence.runId, ['error', 'complete'])
      expect(evFence.type).toBe('error')
      expect(evFence.messageEn).toContain(ERROR_CODES.SECURITY_VIOLATION)
      expect(toolResponses.some((r) => r.includes('not in the matched target files'))).toBe(true)
      expect(readFileSync(join(abDir, 'src', 'components', 'Footer.tsx'), 'utf8')).toBe(footerTsx)
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toBe(appTsx)

      // Verify persisted user session message keeps zh/en cleanly separated (no "2 elements" in zh)
      const session = await harness.invoke<{ messages: Array<{ role: string; text: string; textEn?: string }> }>(
        IPC_CHANNELS.AGENT_GET_SESSION,
        { projectId: proj.id },
      )
      const scopedUserMsg = session.messages.find((m) =>
        m.text.includes('Try modifying unmatched file'),
      )
      expect(scopedUserMsg?.text).toContain('2 个元素')
      expect(scopedUserMsg?.text).not.toContain('elements')
      expect(scopedUserMsg?.textEn).toContain('2 elements')
      expect(/[\u4e00-\u9fff]/.test(scopedUserMsg?.textEn ?? '')).toBe(false)

      // 2) Valid patch on src/App.tsx smoothly routed via architect fallback when fast has no secret
      scenario = 'valid_fallback'
      capturedRequests.length = 0
      const runOk = await harness.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI,
        {
          projectId: proj.id,
          artboardId: 'ab-fence',
          loc: 'src/App.tsx:6:7',
          instruction: 'Update title via fallback',
        },
      )
      expect(runOk.code).toBeUndefined()
      const evOk = await waitForEvent(harness.events, runOk.runId, ['error', 'complete'])
      expect(evOk.type, `runOk failed: ${evOk.messageEn ?? evOk.message}`).toBe('complete')
      expect(capturedRequests[0]?.model).toBe('arch-ok-model')
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('ARCH_FALLBACK_TITLE')
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
      await harness.close()
    }
  })
})
