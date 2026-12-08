import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type { ProjectMeta } from '@shared/types/domain'
import { mergeProjectTokens } from '@shared/utils/workbenchMath'
import { registerIpcHandlers, type IpcRegistrar } from '@main/ipc/registerHandlers'
import { buildPreviewBridgeScript } from '@main/preview/flyPreviewBridge'
import { PreviewEngine } from '@main/preview/previewEngine'
import { AppDatabase } from '@main/storage/database'
import { ProjectWorkspaceStore } from '@main/storage/projectWorkspaceStore'
import { SafeStorageSecretStore, type SecretCipher } from '@main/storage/secretStore'
import {
  buildProjectTokenRootCssBlock,
  getProjectTokenCssEntries,
  PROJ_CSS_VAR_KEYS,
  replaceProjectTokenCssDeclarations,
} from '@main/utils/cssTokenStyles'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const mockCipher: SecretCipher = {
  backendName: 'safeStorage',
  isEncryptionAvailableAsync: async () => true,
  encryptStringAsync: async (s) => Buffer.from(s, 'utf8'),
  decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: b.toString('utf8') }),
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('Phase 4 Project Tokens Full-Sync & Multi-Artboard Linkage (#17)', () => {
  it('supports all 6 semantic colors, typography, radius scale, and shadows in cssTokenStyles while preserving surrounding CSS rules', () => {
    const tokens = mergeProjectTokens(DEFAULT_PROJECT_TOKENS, {
      accent: '#0D9488',
      radius: 14,
      fontFamily: "'Plus Jakarta Sans', sans-serif",
      colors: {
        accent: '#0D9488',
        background: '#F0FDFA',
        surface: '#FFFFFF',
        text: '#0F172A',
        muted: '#475569',
        border: '#CCFBF1',
      },
      typography: {
        fontFamily: "'Plus Jakarta Sans', sans-serif",
        headingFamily: "'Newsreader', Georgia, serif",
        baseSizePx: 16,
      },
      radiusTokens: {
        smPx: 8,
        mdPx: 14,
        lgPx: 22,
      },
      shadows: {
        card: '0 2px 8px rgba(15, 23, 42, 0.08)',
        elevated: '0 16px 36px -10px rgba(15, 23, 42, 0.22)',
      },
    })

    const entries = Object.fromEntries(getProjectTokenCssEntries(tokens))
    expect(entries[PROJ_CSS_VAR_KEYS.accent]).toBe('#0D9488')
    expect(entries[PROJ_CSS_VAR_KEYS.bg]).toBe('#F0FDFA')
    expect(entries[PROJ_CSS_VAR_KEYS.surface]).toBe('#FFFFFF')
    expect(entries[PROJ_CSS_VAR_KEYS.text]).toBe('#0F172A')
    expect(entries[PROJ_CSS_VAR_KEYS.muted]).toBe('#475569')
    expect(entries[PROJ_CSS_VAR_KEYS.border]).toBe('#CCFBF1')
    expect(entries[PROJ_CSS_VAR_KEYS.font]).toBe("'Plus Jakarta Sans', sans-serif")
    expect(entries[PROJ_CSS_VAR_KEYS.fontHeading]).toBe("'Newsreader', Georgia, serif")
    expect(entries[PROJ_CSS_VAR_KEYS.fontSizeBase]).toBe('16px')
    expect(entries[PROJ_CSS_VAR_KEYS.radius]).toBe('14px')
    expect(entries[PROJ_CSS_VAR_KEYS.radiusSm]).toBe('8px')
    expect(entries[PROJ_CSS_VAR_KEYS.radiusMd]).toBe('14px')
    expect(entries[PROJ_CSS_VAR_KEYS.radiusLg]).toBe('22px')
    expect(entries[PROJ_CSS_VAR_KEYS.shadowCard]).toBe('0 2px 8px rgba(15, 23, 42, 0.08)')
    expect(entries[PROJ_CSS_VAR_KEYS.shadowElevated]).toBe(
      '0 16px 36px -10px rgba(15, 23, 42, 0.22)',
    )

    const rootBlock = buildProjectTokenRootCssBlock(tokens)
    expect(rootBlock).toContain('--proj-font-heading:')
    expect(rootBlock).toContain('--proj-shadow-card:')

    const existingCss = [
      '@import "tailwindcss" source("../");',
      '',
      ':root {',
      '  --proj-accent: #2563EB;',
      '  --proj-radius: 10px;',
      '  --proj-font: sans-serif;',
      '}',
      '',
      '.brand-card {',
      '  border: 1px solid var(--proj-border);',
      '  box-shadow: var(--proj-shadow-card);',
      '}',
    ].join('\n')

    const updatedCss = replaceProjectTokenCssDeclarations(existingCss, tokens)
    expect(updatedCss).toContain('@import "tailwindcss" source("../");')
    expect(updatedCss).toContain('--proj-accent: #0D9488;')
    expect(updatedCss).toContain('--proj-bg: #F0FDFA;')
    expect(updatedCss).toContain("--proj-font-heading: 'Newsreader', Georgia, serif;")
    expect(updatedCss).toContain('--proj-font-size-base: 16px;')
    expect(updatedCss).toContain('--proj-radius-sm: 8px;')
    expect(updatedCss).toContain('--proj-radius-lg: 22px;')
    expect(updatedCss).toContain('--proj-shadow-card: 0 2px 8px rgba(15, 23, 42, 0.08);')
    expect(updatedCss).toContain(
      '--proj-shadow-elevated: 0 16px 36px -10px rgba(15, 23, 42, 0.22);',
    )
    expect(updatedCss).toContain(
      '.brand-card {\n  border: 1px solid var(--proj-border);\n  box-shadow: var(--proj-shadow-card);\n}',
    )
  })

  it('persists full tokens via project:updateTokens IPC, updates app-runtime entry CSS while preserving custom rules, and refreshes PreviewEngine cache', async () => {
    const root = makeTempDir('fly-p4-tokens-ipc-')
    const docsDir = join(root, 'docs')
    mkdirSync(docsDir, { recursive: true })

    const db = new AppDatabase({ dbPath: join(root, 'app.db'), defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockCipher)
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

      const project = await invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Token Sync Studio',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      const workspaceStore = new ProjectWorkspaceStore({
        database: db,
        userDataPath: root,
        documentsPath: docsDir,
        env: { ...process.env, FLY_UI_USER_DATA_DIR: root },
      })

      const appCss = [
        '@import "tailwindcss" source("../");',
        '',
        ':root {',
        '  --proj-accent: #2563EB;',
        '  --proj-radius: 10px;',
        '  --proj-font: sans-serif;',
        '}',
        '',
        '/* Preserve business CSS */',
        '.custom-shell {',
        '  min-height: 100vh;',
        '  letter-spacing: -0.02em;',
        '}',
      ].join('\n')

      const seeded = workspaceStore.commitGeneratedArtboards({
        projectId: project.id,
        targetMode: 'new',
        items: [
          {
            title: 'Static Artboard',
            titleEn: 'Static Artboard',
            themeMode: 'light',
            artifactTier: 'static',
            html: '<!DOCTYPE html><html><head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head><body><h1>Static</h1></body></html>',
          },
          {
            title: 'App Runtime Artboard',
            titleEn: 'App Runtime Artboard',
            themeMode: 'light',
            artifactTier: 'app-runtime',
            html: '<!DOCTYPE html><html><head><meta charset="UTF-8" /></head><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
            files: {
              'index.html':
                '<!DOCTYPE html><html><head><meta charset="UTF-8" /></head><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
              'src/main.tsx':
                "import { StrictMode } from 'react'\nimport { createRoot } from 'react-dom/client'\nimport './index.css'\nimport App from './App'\ncreateRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)\n",
              'src/index.css': appCss,
              'src/App.tsx':
                'export default function App() { return <main className="p-6">Runtime</main> }\n',
            },
          },
        ],
      })

      await invoke(IPC_CHANNELS.PROJECT_OPEN, { projectId: project.id })

      const staticAb = seeded.artboards.find((a) => a.artifactTier === 'static')!
      const appAb = seeded.artboards.find((a) => a.artifactTier === 'app-runtime')!

      const updated = await invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, {
        projectId: project.id,
        tokens: {
          accent: '#EA580C',
          radius: 18,
          colors: {
            accent: '#EA580C',
            background: '#FFF7ED',
            surface: '#FFFFFF',
            text: '#1C1917',
            muted: '#78716C',
            border: '#FED7AA',
          },
          typography: {
            fontFamily: "'Inter', sans-serif",
            headingFamily: "'Newsreader', serif",
            baseSizePx: 15,
          },
          radiusTokens: {
            smPx: 10,
            mdPx: 18,
            lgPx: 28,
          },
          shadows: {
            card: '0 4px 12px rgba(28, 25, 23, 0.08)',
            elevated: '0 20px 44px -12px rgba(28, 25, 23, 0.24)',
          },
        },
      })

      expect(updated.tokens.colors.background).toBe('#FFF7ED')
      expect(updated.tokens.typography.headingFamily).toBe("'Newsreader', serif")
      expect(updated.tokens.typography.baseSizePx).toBe(15)
      expect(updated.tokens.radiusTokens.lgPx).toBe(28)
      expect(updated.tokens.shadows.card).toBe('0 4px 12px rgba(28, 25, 23, 0.08)')

      // 1) .fly-ui/tokens.json persisted atomically
      const tokensJsonPath = join(project.rootPath, '.fly-ui', 'tokens.json')
      expect(existsSync(tokensJsonPath)).toBe(true)
      const persisted = JSON.parse(readFileSync(tokensJsonPath, 'utf8'))
      expect(persisted.colors.border).toBe('#FED7AA')
      expect(persisted.shadows.elevated).toBe('0 20px 44px -12px rgba(28, 25, 23, 0.24)')

      // 2) app-runtime src/index.css updated with all --proj-* tokens, custom CSS preserved
      const appCssPath = join(workspaceStore.getArtboardDir(project.id, appAb.id), 'src', 'index.css')
      const diskAppCss = readFileSync(appCssPath, 'utf8')
      expect(diskAppCss).toContain('@import "tailwindcss" source("../");')
      expect(diskAppCss).toContain('--proj-accent: #EA580C;')
      expect(diskAppCss).toContain('--proj-bg: #FFF7ED;')
      expect(diskAppCss).toContain("--proj-font-heading: 'Newsreader', serif;")
      expect(diskAppCss).toContain('--proj-font-size-base: 15px;')
      expect(diskAppCss).toContain('--proj-radius-lg: 28px;')
      expect(diskAppCss).toContain('--proj-shadow-card: 0 4px 12px rgba(28, 25, 23, 0.08);')
      expect(diskAppCss).toContain('/* Preserve business CSS */')
      expect(diskAppCss).toContain(
        '.custom-shell {\n  min-height: 100vh;\n  letter-spacing: -0.02em;\n}',
      )

      // 3) PreviewEngine in-memory cache refreshed for both static and app-runtime
      const [staticRes, appRes] = await Promise.all([
        fetch(`${engine.getBaseUrl()}${staticAb.previewPath}`),
        fetch(`${engine.getBaseUrl()}${appAb.previewPath}`),
      ])
      expect(staticRes.status).toBe(200)
      expect(appRes.status).toBe(200)
      const staticServed = await staticRes.text()
      const appServed = await appRes.text()
      expect(staticServed).toContain('--proj-accent:#EA580C;')
      expect(staticServed).toContain('--proj-bg:#FFF7ED;')
      expect(appServed).toContain('--proj-accent:#EA580C;')
      expect(appServed).toContain('--proj-shadow-card:0 4px 12px rgba(28, 25, 23, 0.08);')

      // 4) Restoring full initial tokens via project:updateTokens rolls back disk & entry CSS cleanly
      await invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, {
        projectId: project.id,
        tokens: DEFAULT_PROJECT_TOKENS,
      })
      const rolledBackCss = readFileSync(appCssPath, 'utf8')
      expect(rolledBackCss).toContain('--proj-accent: #2563EB;')
      expect(rolledBackCss).toContain('--proj-bg: #FAF9F6;')
      expect(rolledBackCss).toContain('.custom-shell {\n  min-height: 100vh;\n  letter-spacing: -0.02em;\n}')
    } finally {
      await engine.stop()
      db.close()
    }
  })

  it('applies all semantic CSS variables in flyPreviewBridge on FLY_APPLY_TOKENS without reloading the iframe', () => {
    const scriptHtml = buildPreviewBridgeScript('ab-bridge-1')
    const match = /<script[^>]*>([\s\S]*)<\/script>/.exec(scriptHtml)
    expect(match).not.toBeNull()
    const jsCode = match![1]

    const rootVars = new Map<string, string>()
    const listeners = new Map<string, Array<(ev: unknown) => void>>()
    const reloadSpy = vi.fn()
    const parentPostSpy = vi.fn()

    const fakeParent = { postMessage: parentPostSpy }
    const fakeDocEl = {
      setAttribute: vi.fn(),
      style: {
        setProperty: (k: string, v: string) => rootVars.set(k, v),
      },
    }
    const fakeWindow: Record<string, unknown> = {
      parent: fakeParent,
      location: { reload: reloadSpy },
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
    }
    const fakeDocument = {
      referrer: 'http://127.0.0.1:43210/',
      documentElement: fakeDocEl,
      head: { appendChild: vi.fn() },
      createElement: () => ({ setAttribute: vi.fn(), textContent: '' }),
      addEventListener: vi.fn(),
    }

    vm.runInNewContext(jsCode, {
      window: fakeWindow,
      document: fakeDocument,
      URL,
      CSS: { escape: (s: string) => s },
    })

    const msgListeners = listeners.get('message') ?? []
    expect(msgListeners.length).toBeGreaterThan(0)

    const payload = {
      type: 'FLY_APPLY_TOKENS',
      tokens: {
        accent: '#0D9488',
        radius: 16,
        fontFamily: "'Space Grotesk', sans-serif",
        colors: {
          accent: '#0D9488',
          background: '#F0FDFA',
          surface: '#FFFFFF',
          text: '#0F172A',
          muted: '#64748B',
          border: '#99F6E4',
        },
        typography: {
          fontFamily: "'Space Grotesk', sans-serif",
          headingFamily: "'Newsreader', serif",
          baseSizePx: 16,
          scaleRatio: 1.25,
        },
        radiusTokens: {
          smPx: 8,
          mdPx: 16,
          lgPx: 24,
        },
        shadows: {
          card: '0 2px 6px rgba(0, 0, 0, 0.08)',
          elevated: '0 16px 32px rgba(0, 0, 0, 0.18)',
        },
      },
    }

    for (const fn of msgListeners) {
      fn({ source: fakeParent, data: payload })
    }

    expect(reloadSpy).not.toHaveBeenCalled()
    expect(rootVars.get('--proj-accent')).toBe('#0D9488')
    expect(rootVars.get('--proj-bg')).toBe('#F0FDFA')
    expect(rootVars.get('--proj-surface')).toBe('#FFFFFF')
    expect(rootVars.get('--proj-text')).toBe('#0F172A')
    expect(rootVars.get('--proj-muted')).toBe('#64748B')
    expect(rootVars.get('--proj-border')).toBe('#99F6E4')
    expect(rootVars.get('--proj-font')).toBe("'Space Grotesk', sans-serif")
    expect(rootVars.get('--proj-font-heading')).toBe("'Newsreader', serif")
    expect(rootVars.get('--proj-font-size-base')).toBe('16px')
    expect(rootVars.get('--proj-radius')).toBe('16px')
    expect(rootVars.get('--proj-radius-sm')).toBe('8px')
    expect(rootVars.get('--proj-radius-md')).toBe('16px')
    expect(rootVars.get('--proj-radius-lg')).toBe('24px')
    expect(rootVars.get('--proj-shadow-card')).toBe('0 2px 6px rgba(0, 0, 0, 0.08)')
    expect(rootVars.get('--proj-shadow-elevated')).toBe('0 16px 32px rgba(0, 0, 0, 0.18)')
  })
})
