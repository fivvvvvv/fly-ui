import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it } from 'vitest'
import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type {
  AgentStreamEvent,
  Artboard,
  EnsureGitignoreResult,
  ProjectMeta,
  RepoDevServerStatus,
  RepoInspectionResult,
} from '@shared/types/domain'
import { type AgentRuntimeOverlayState, reduceSandboxStreamOverlay } from '@shared/utils/agentPermissions'
import { registerIpcHandlers, type IpcRegistrar } from '@main/ipc/registerHandlers'
import { assertLoopbackUpstreamUrl, PreviewEngine } from '@main/preview/previewEngine'
import { ensureGitignoreHasFlyUi, inspectLocalRepo } from '@main/project/repoInspector'
import { AppDatabase } from '@main/storage/database'
import { SafeStorageSecretStore, type SecretCipher } from '@main/storage/secretStore'

class MockIpcRegistrar implements IpcRegistrar {
  public readonly handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>
  >()

  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>,
  ): void {
    this.handlers.set(channel, listener)
  }

  async invoke<T = unknown>(channel: string, payload?: unknown): Promise<T> {
    const fn = this.handlers.get(channel)
    if (!fn) throw new Error(`Missing handler for ${channel}`)
    return (await fn({} as IpcMainInvokeEvent, payload)) as T
  }
}

const mockCipher: SecretCipher = {
  backendName: 'safeStorage',
  isEncryptionAvailableAsync: async () => true,
  encryptStringAsync: async (s: string) => Buffer.from(s, 'utf8'),
  decryptStringAsync: async (b: Buffer) => ({ shouldReEncrypt: false, result: b.toString('utf8') }),
}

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

describe('Read-only Mounted Repo Inspector & .gitignore Protection', () => {
  it('read-only scans Next.js + pnpm repo, extracts Tailwind/CSS tokens without modifying disk', () => {
    const repoDir = makeTempDir('fly-ui-next-repo-')
    mkdirSync(join(repoDir, 'src', 'app'), { recursive: true })
    writeFileSync(
      join(repoDir, 'package.json'),
      JSON.stringify(
        {
          name: 'acme-commerce',
          scripts: {
            dev: 'next dev --turbopack',
            build: 'next build',
            start: 'next start',
          },
          dependencies: {
            next: '15.1.0',
            react: '19.0.0',
            'react-dom': '19.0.0',
          },
          devDependencies: {
            tailwindcss: '^4.0.0',
          },
        },
        null,
        2,
      ),
    )
    writeFileSync(join(repoDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    writeFileSync(
      join(repoDir, 'tailwind.config.ts'),
      `export default {
  theme: {
    extend: {
      colors: {
        primary: '#0ea5e9',
        surface: '#f8fafc',
      },
      borderRadius: {
        DEFAULT: '12px',
      },
      fontFamily: {
        sans: ['Plus Jakarta Sans', 'sans-serif'],
      },
    },
  },
}\n`,
    )
    writeFileSync(
      join(repoDir, 'src', 'app', 'globals.css'),
      `@import "tailwindcss";
@theme {
  --color-accent: #e11d48;
  --color-background: #fffbeb;
  --font-sans: "Plus Jakarta Sans", system-ui, sans-serif;
  --radius-md: 0.75rem;
}
:root {
  --foreground: 222.2 84% 4.9%;
  --muted: #64748b;
  --border: rgb(226, 232, 240);
}
`,
    )
    writeFileSync(join(repoDir, '.gitignore'), 'node_modules/\n.next/\n')

    const res = inspectLocalRepo(repoDir)

    expect(res.repoName).toBe('acme-commerce')
    expect(res.framework).toBe('nextjs')
    expect(res.packageManager).toBe('pnpm')
    expect(res.recommendedScript).toBe('dev')
    expect(res.candidateScripts.map((s) => s.name)).toContain('dev')
    expect(res.candidateScripts[0]).toMatchObject({
      name: 'dev',
      command: 'pnpm',
      args: ['run', 'dev'],
    })

    // Extracted tokens from Tailwind & CSS custom properties
    expect(res.extractedTokens.accent).toBe('#E11D48')
    expect(res.extractedTokens.colors?.background).toBe('#FFFBEB')
    expect(res.extractedTokens.colors?.surface).toBe('#F8FAFC')
    expect(res.extractedTokens.colors?.muted).toBe('#64748B')
    expect(res.extractedTokens.colors?.border).toBe('#E2E8F0')
    expect(res.extractedTokens.radius).toBe(12)
    expect(res.extractedTokens.fontFamily).toContain('Plus Jakarta Sans')
    expect(res.tokenSources.length).toBeGreaterThan(0)

    // .gitignore inspection
    expect(res.gitignoreExists).toBe(true)
    expect(res.hasFlyUiIgnore).toBe(false)

    // Strictly read-only: no .fly-ui directory or modifications created on disk
    expect(existsSync(join(repoDir, '.fly-ui'))).toBe(false)
    expect(readFileSync(join(repoDir, '.gitignore'), 'utf8')).toBe('node_modules/\n.next/\n')
  })

  it('detects Vite+React, Vue, Svelte frameworks and yarn/bun/npm package managers', () => {
    const viteReactDir = makeTempDir('fly-ui-vite-react-')
    writeFileSync(
      join(viteReactDir, 'package.json'),
      JSON.stringify({
        name: 'vite-react-app',
        scripts: { dev: 'vite' },
        dependencies: { react: '^19.0.0' },
        devDependencies: { vite: '^6.0.0' },
      }),
    )
    writeFileSync(join(viteReactDir, 'yarn.lock'), '')
    const vr = inspectLocalRepo(viteReactDir)
    expect(vr.framework).toBe('vite-react')
    expect(vr.packageManager).toBe('yarn')

    const vueDir = makeTempDir('fly-ui-vue-')
    writeFileSync(
      join(vueDir, 'package.json'),
      JSON.stringify({
        name: 'vue-app',
        scripts: { serve: 'vite --port 4000' },
        dependencies: { vue: '^3.5.0' },
      }),
    )
    writeFileSync(join(vueDir, 'bun.lockb'), '')
    const vu = inspectLocalRepo(vueDir)
    expect(vu.framework).toBe('vue')
    expect(vu.packageManager).toBe('bun')
    expect(vu.recommendedScript).toBe('serve')

    const svelteDir = makeTempDir('fly-ui-svelte-')
    writeFileSync(
      join(svelteDir, 'package.json'),
      JSON.stringify({
        name: 'svelte-app',
        devDependencies: { svelte: '^5.0.0' },
      }),
    )
    const sv = inspectLocalRepo(svelteDir)
    expect(sv.framework).toBe('svelte')
    expect(sv.packageManager).toBe('npm')
  })

  it('idempotently appends .fly-ui/ to .gitignore without altering existing content or duplicating', () => {
    const repoDir = makeTempDir('fly-ui-gitignore-')
    const gitignorePath = join(repoDir, '.gitignore')

    // Case 1: .gitignore missing -> creates it cleanly
    const created = ensureGitignoreHasFlyUi(repoDir)
    expect(created.created).toBe(true)
    expect(created.updated).toBe(true)
    expect(created.alreadyIgnored).toBe(false)
    expect(readFileSync(gitignorePath, 'utf8')).toBe('.fly-ui/\n')
    expect(inspectLocalRepo(repoDir).hasFlyUiIgnore).toBe(true)

    // Case 2: already ignored -> idempotent no-op
    const noop = ensureGitignoreHasFlyUi(repoDir)
    expect(noop.updated).toBe(false)
    expect(noop.alreadyIgnored).toBe(true)
    expect(readFileSync(gitignorePath, 'utf8')).toBe('.fly-ui/\n')

    // Case 3: existing CRLF content without trailing newline -> preserves CRLF & prior lines
    writeFileSync(gitignorePath, 'node_modules/\r\n# keep comment\r\ndist/')
    const appended = ensureGitignoreHasFlyUi(repoDir)
    expect(appended.updated).toBe(true)
    expect(appended.created).toBe(false)
    expect(readFileSync(gitignorePath, 'utf8')).toBe('node_modules/\r\n# keep comment\r\ndist/\r\n.fly-ui/\r\n')

    // Second call remains idempotent
    const second = ensureGitignoreHasFlyUi(repoDir)
    expect(second.updated).toBe(false)
    expect(second.alreadyIgnored).toBe(true)
    expect(readFileSync(gitignorePath, 'utf8')).toBe('node_modules/\r\n# keep comment\r\ndist/\r\n.fly-ui/\r\n')
  })

  it('rejects .gitignore symlinks escaping outside the repository boundary', () => {
    const outerRoot = makeTempDir('fly-ui-gitignore-symlink-')
    const repoDir = join(outerRoot, 'repo')
    const outsideFile = join(outerRoot, 'outside-secret.txt')
    mkdirSync(repoDir, { recursive: true })
    writeFileSync(outsideFile, 'DO_NOT_MODIFY\n', 'utf8')
    symlinkSync(outsideFile, join(repoDir, '.gitignore'))

    expect(() => ensureGitignoreHasFlyUi(repoDir)).toThrow(ERROR_CODES.SECURITY_VIOLATION)
    expect(readFileSync(outsideFile, 'utf8')).toBe('DO_NOT_MODIFY\n')
  })
})

describe('Zero-Pollution project:mountRepo IPC & .fly-ui/ Isolation', () => {
  it('mounts a local repo with extracted tokens, zero Demo HTML, zero src/ mutation, and explicit .gitignore protection', async () => {
    const userDataDir = makeTempDir('fly-ui-userdata-')
    const repoDir = makeTempDir('fly-ui-mount-ipc-')
    mkdirSync(join(repoDir, 'src'), { recursive: true })
    const originalPkg = JSON.stringify({
      name: 'studio-web',
      scripts: { dev: 'vite' },
      dependencies: { react: '^19.0.0' },
      devDependencies: { vite: '^6.0.0' },
    })
    const originalCss = ':root {\n  --accent: #e11d48;\n  --radius: 14px;\n}\n'
    const originalApp = 'export default function App() { return <main>Keep Clean</main> }\n'
    const originalGitignore = 'node_modules/\n'
    writeFileSync(join(repoDir, 'package.json'), originalPkg)
    writeFileSync(join(repoDir, 'src', 'index.css'), originalCss)
    writeFileSync(join(repoDir, 'src', 'App.tsx'), originalApp)
    writeFileSync(join(repoDir, '.gitignore'), originalGitignore)

    const db = new AppDatabase({ dbPath: join(userDataDir, 'app.db'), defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockCipher)
    const previewServer = new PreviewEngine()
    await previewServer.start()
    const ipc = new MockIpcRegistrar()

    try {
      registerIpcHandlers({
        ipcMain: ipc,
        database: db,
        secretStore,
        previewServer,
        platform: process.platform,
        userDataPath: userDataDir,
        env: { ...process.env, FLY_UI_USER_DATA_DIR: userDataDir },
        encryptionAvailable: true,
      })

      const inspected = await ipc.invoke<RepoInspectionResult>(IPC_CHANNELS.PROJECT_INSPECT_REPO, {
        repoPath: repoDir,
      })
      expect(inspected.framework).toBe('vite-react')
      expect(inspected.extractedTokens.accent).toBe('#E11D48')
      expect(inspected.hasFlyUiIgnore).toBe(false)

      const mounted = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_MOUNT_REPO, {
        repoPath: repoDir,
        addToGitignore: false,
      })
      expect(mounted.mode).toBe('repo')
      expect(mounted.rootPath).toBe(repoDir)
      expect(mounted.tokens.accent).toBe('#E11D48')
      expect(mounted.tokens.radius).toBe(14)

      // Zero Demo HTML written
      const artboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: mounted.id,
      })
      expect(artboards).toHaveLength(0)
      expect(existsSync(join(repoDir, 'artboards'))).toBe(false)
      expect(existsSync(join(repoDir, '.fly-ui', 'artboards', 'ab-v1'))).toBe(false)

      // User repo files remain 100% untouched when addToGitignore is false
      expect(readFileSync(join(repoDir, 'package.json'), 'utf8')).toBe(originalPkg)
      expect(readFileSync(join(repoDir, 'src', 'index.css'), 'utf8')).toBe(originalCss)
      expect(readFileSync(join(repoDir, 'src', 'App.tsx'), 'utf8')).toBe(originalApp)
      expect(readFileSync(join(repoDir, '.gitignore'), 'utf8')).toBe(originalGitignore)

      // Tokens saved inside .fly-ui/tokens.json
      const savedTokens = JSON.parse(
        readFileSync(join(repoDir, '.fly-ui', 'tokens.json'), 'utf8'),
      ) as { accent: string }
      expect(savedTokens.accent).toBe('#E11D48')

      // Explicit user confirmation updates .gitignore idempotently
      const gitRes = await ipc.invoke<EnsureGitignoreResult>(IPC_CHANNELS.PROJECT_ENSURE_GITIGNORE, {
        repoPath: repoDir,
      })
      expect(gitRes.updated).toBe(true)
      expect(readFileSync(join(repoDir, '.gitignore'), 'utf8')).toBe('node_modules/\n.fly-ui/\n')
    } finally {
      await previewServer.stop()
      db.close()
    }
  })
})

function probeWsProxyUpgrade(
  baseUrl: string,
  path: string,
  expectEcho = true,
): Promise<{ statusCode: number; acceptHeader: string | undefined; wsKey: string; echoText: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(baseUrl)
    const wsKey = Buffer.from('fly-repo-ws-key1').toString('base64')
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
        'Sec-WebSocket-Protocol': 'vite-hmr',
      },
    })
    req.on('upgrade', (res, socket, head) => {
      const acceptHeader = res.headers['sec-websocket-accept']
      const statusCode = res.statusCode ?? 0
      if (!expectEcho) {
        socket.destroy()
        resolve({ statusCode, acceptHeader, wsKey, echoText: '' })
        return
      }
      const chunks: Buffer[] = head.length > 0 ? [head] : []
      socket.on('data', (d) => {
        chunks.push(d)
        const text = Buffer.concat(chunks).toString('utf8')
        if (text.includes('HMR_PONG')) {
          socket.destroy()
          resolve({ statusCode, acceptHeader, wsKey, echoText: text })
        }
      })
      socket.write('HMR_PING')
    })
    req.on('response', (res) => {
      res.resume()
      resolve({ statusCode: res.statusCode ?? 0, acceptHeader: undefined, wsKey, echoText: '' })
    })
    req.on('error', reject)
    req.end()
  })
}

describe('PreviewEngine Strict Loopback Reverse Proxy (HTTP + WS + Anti-SSRF)', () => {
  it('strictly rejects non-loopback upstream URLs and invalid protocols to prevent SSRF', async () => {
    const blockedUrls = [
      'https://example.com:3000',
      'http://example.com:3000',
      'http://192.168.1.42:5173',
      'http://10.0.0.5:3000',
      'http://169.254.169.254/latest/meta-data',
      'http://0.0.0.0:3000',
      'http://localtest.me:3000',
      'http://127.0.0.1.nip.io:3000',
      'http://user:secret@127.0.0.1:3000',
      'ftp://127.0.0.1:21',
      'file:///etc/passwd',
    ]

    for (const bad of blockedUrls) {
      expect(() => assertLoopbackUpstreamUrl(bad)).toThrow(ERROR_CODES.SECURITY_VIOLATION)
    }

    expect(assertLoopbackUpstreamUrl('http://127.0.0.1:5173').hostname).toBe('127.0.0.1')
    expect(assertLoopbackUpstreamUrl('http://localhost:3000').hostname).toBe('localhost')
    expect(assertLoopbackUpstreamUrl('http://[::1]:4321').hostname).toBe('[::1]')

    const engine = new PreviewEngine()
    await engine.start()
    try {
      expect(() => engine.registerRepoProxy('repo-1', 'http://192.168.1.10:3000')).toThrow(
        ERROR_CODES.SECURITY_VIOLATION,
      )
      expect(() => engine.registerRepoProxy('repo-1', 'https://evil.example')).toThrow(
        ERROR_CODES.SECURITY_VIOLATION,
      )
    } finally {
      await engine.stop()
    }
  })

  it('forwards HTTP + WebSocket HMR for loopback upstreams, strips X-Frame-Options & frame-ancestors, and injects fly-preview-bridge', async () => {
    // Upstream loopback dev server stub with restrictive frame headers + WS HMR
    const upstream = http.createServer((req, res) => {
      if (req.url === '/app.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
        res.end('console.log("upstream-repo-js");')
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy':
          "default-src 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'",
      })
      res.end(
        '<!doctype html><html><head><title>Repo Dev</title></head><body><h1 data-fly-loc="App.tsx:1:1">Baseline Repo</h1><script src="/app.js"></script></body></html>',
      )
    })

    upstream.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'] ?? ''
      const accept = createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      socket.write(
        `${[
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          'Sec-WebSocket-Protocol: vite-hmr',
          '',
        ].join('\r\n')}\r\n`,
      )
      socket.on('end', () => socket.destroy())
      socket.on('data', (buf) => {
        if (buf.toString('utf8').includes('HMR_PING')) {
          socket.write('HMR_PONG')
        }
      })
    })

    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const upstreamUrl = `http://127.0.0.1:${upstreamPort}`

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('repo-proxy-proj', [])
      const proxyPath = engine.registerRepoProxy('repo-proxy-proj', upstreamUrl)
      expect(proxyPath).toBe('/repo-preview/repo-proxy-proj/')

      const htmlRes = await fetch(`${baseUrl}${proxyPath}`)
      expect(htmlRes.status).toBe(200)
      expect(htmlRes.headers.get('x-frame-options')).toBeNull()
      const csp = htmlRes.headers.get('content-security-policy') ?? ''
      expect(csp).not.toContain('frame-ancestors')
      expect(csp).toContain("style-src 'self' 'unsafe-inline'")

      const html = await htmlRes.text()
      expect(html).toContain('Baseline Repo')
      expect(html).toContain('data-fly-bridge="true"')

      // Subpath forwarding + root-relative asset forwarding
      const jsRes = await fetch(`${baseUrl}/repo-preview/repo-proxy-proj/app.js`)
      expect(jsRes.status).toBe(200)
      expect(await jsRes.text()).toContain('upstream-repo-js')

      const rootAssetRes = await fetch(`${baseUrl}/app.js`, {
        headers: { Referer: `${baseUrl}${proxyPath}` },
      })
      expect(rootAssetRes.status).toBe(200)
      expect(await rootAssetRes.text()).toContain('upstream-repo-js')

      // WebSocket HMR upgrade forwarding
      const ws = await probeWsProxyUpgrade(baseUrl, '/repo-preview/repo-proxy-proj/__hmr')
      expect(ws.statusCode).toBe(101)
      const expectedAccept = createHash('sha1')
        .update(`${ws.wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      expect(ws.acceptHeader).toBe(expectedAccept)
      expect(ws.echoText).toContain('HMR_PONG')
    } finally {
      await engine.stop()
      await new Promise<void>((resolve) => {
        upstream.close(() => resolve())
        upstream.closeAllConnections?.()
      })
    }
  })

  it('coexists cleanly with active app-runtime Vite server and forwards Repo WS upgrades even without Referer', async () => {
    const appDir = makeTempDir('fly-ui-coexist-app-')
    mkdirSync(join(appDir, 'src'), { recursive: true })
    writeFileSync(
      join(appDir, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
    )
    writeFileSync(
      join(appDir, 'src', 'main.tsx'),
      'import App from "./App"; console.log(App);',
    )
    writeFileSync(
      join(appDir, 'src', 'App.tsx'),
      'export default function App() { return <div>Coexist</div> }',
    )

    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><body>Repo Live</body></html>')
    })
    upstream.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'] ?? ''
      const accept = createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      socket.write(
        `${[
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          'Sec-WebSocket-Protocol: vite-hmr',
          '',
        ].join('\r\n')}\r\n`,
      )
      socket.on('end', () => socket.destroy())
      socket.on('data', (buf) => {
        if (buf.toString('utf8').includes('HMR_PING')) {
          socket.write('HMR_PONG')
        }
      })
    })

    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const upstreamUrl = `http://127.0.0.1:${upstreamPort}`

    const engine = new PreviewEngine()
    try {
      const baseUrl = await engine.start()
      engine.activateProject('coexist-proj', [
        {
          artboardId: 'ab-app',
          artifactTier: 'app-runtime',
          artboardDir: appDir,
          html: readFileSync(join(appDir, 'index.html'), 'utf8'),
        },
      ])
      engine.registerRepoProxy('coexist-proj', upstreamUrl)

      // Trigger app-runtime Vite server initialization so this.viteServer is active
      const appRes = await fetch(`${baseUrl}/artboard/coexist-proj/ab-app/src/App.tsx`)
      expect(appRes.status).toBe(200)
      expect(engine.getViteRuntimeStatus().instanceCount).toBe(1)

      // 1) /repo-preview/:id/... WS upgrade without Referer
      const wsPrefixed = await probeWsProxyUpgrade(baseUrl, '/repo-preview/coexist-proj/__hmr')
      expect(wsPrefixed.statusCode).toBe(101)
      expect(wsPrefixed.echoText).toContain('HMR_PONG')

      // 2) Non-prefixed Repo WS paths (e.g. /__hmr, /_next/webpack-hmr) without Referer while Vite is active!
      const wsRootHmr = await probeWsProxyUpgrade(baseUrl, '/__hmr')
      expect(wsRootHmr.statusCode).toBe(101)
      expect(wsRootHmr.echoText).toContain('HMR_PONG')

      const wsNextHmr = await probeWsProxyUpgrade(baseUrl, '/_next/webpack-hmr')
      expect(wsNextHmr.statusCode).toBe(101)
      expect(wsNextHmr.echoText).toContain('HMR_PONG')

      // 3) app-runtime Vite's own HMR WS still upgrades cleanly
      const viteClientText = await (await fetch(`${baseUrl}/@vite/client`)).text()
      const tokenMatch = /wsToken\s*=\s*["']([^"']+)["']/.exec(viteClientText)
      const viteWsPath = tokenMatch ? `/?token=${encodeURIComponent(tokenMatch[1])}` : '/'
      const viteWs = await probeWsProxyUpgrade(baseUrl, viteWsPath, false)
      expect(viteWs.statusCode).toBe(101)
    } finally {
      await engine.stop()
      await new Promise<void>((resolve) => {
        upstream.close(() => resolve())
        upstream.closeAllConnections?.()
      })
    }
  }, 15000)
})

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('L2 Approval-Protected Repo Dev Server Lifecycle & Cleanup', () => {
  it('suspends on L2 Permission Prompt, spawns zero processes on deny, strips host secrets on allow, respects trustMode hard-floor, and kills process tree on stop/switch', async () => {
    const userDataDir = makeTempDir('fly-ui-repodev-ud-')
    const repoDir = makeTempDir('fly-ui-repodev-repo-')
    const markerFile = join(repoDir, '.fly-ui-spawn-marker')
    const devScriptPath = join(repoDir, 'dev-server.cjs')

    writeFileSync(
      devScriptPath,
      `const fs = require('node:fs');
const http = require('node:http');
fs.writeFileSync(${JSON.stringify(markerFile)}, 'spawned', 'utf8');
const envCheck = {
  openai: process.env.OPENAI_API_KEY || null,
  anthropic: process.env.ANTHROPIC_API_KEY || null,
  aws: process.env.AWS_SECRET_ACCESS_KEY || null,
  projectDir: process.env.FLY_UI_PROJECT_DIR || null,
};
const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
  });
  res.end('<!doctype html><html><body><h1>Repo Dev Live</h1><pre id="env">' + JSON.stringify(envCheck) + '</pre></body></html>');
});
server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  console.log('  Local:   http://127.0.0.1:' + addr.port + '/');
});
setInterval(() => {}, 60000);
`,
    )

    writeFileSync(
      join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'controlled-dev-repo',
        scripts: {
          dev: 'node dev-server.cjs',
          evil: 'cat ~/.ssh/id_rsa',
        },
        dependencies: { react: '^19.0.0' },
        devDependencies: { vite: '^6.0.0' },
      }),
    )

    const db = new AppDatabase({ dbPath: join(userDataDir, 'app.db'), defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockCipher)
    const previewServer = new PreviewEngine()
    await previewServer.start()
    const ipc = new MockIpcRegistrar()
    const events: AgentStreamEvent[] = []

    const hostEnvWithSecrets: NodeJS.ProcessEnv = {
      ...process.env,
      FLY_UI_USER_DATA_DIR: userDataDir,
      OPENAI_API_KEY: 'sk-host-secret-openai',
      ANTHROPIC_API_KEY: 'sk-ant-host-secret',
      AWS_SECRET_ACCESS_KEY: 'aws-host-secret',
    }

    const runtime = registerIpcHandlers({
      ipcMain: ipc,
      database: db,
      secretStore,
      previewServer,
      platform: process.platform,
      userDataPath: userDataDir,
      env: hostEnvWithSecrets,
      encryptionAvailable: true,
      emitAgentEvent: (ev) => events.push(ev),
    })

    try {
      const mounted = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_MOUNT_REPO, {
        repoPath: repoDir,
      })

      // 1) Deny flow: emits L2 permission_request and spawns ZERO child processes
      const denyPromise = ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_START_REPO_DEV, {
        projectId: mounted.id,
      })
      await new Promise((r) => setTimeout(r, 40))
      const permEv1 = events.find((e) => e.type === 'permission_request')?.permissionRequest
      expect(permEv1).toBeDefined()
      expect(permEv1?.tier).toBe('L2')
      expect(permEv1?.target).toBe(repoDir)
      expect(permEv1?.command).toContain('run dev')

      await ipc.invoke(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, {
        runId: permEv1!.runId,
        requestId: permEv1!.requestId,
        decision: 'deny',
      })
      const deniedStatus = await denyPromise
      expect(deniedStatus.status).toBe('denied')
      expect(existsSync(markerFile)).toBe(false)

      // 2) Allow-once flow: spawns dev server in sanitized env and serves via PreviewEngine proxy
      events.length = 0
      const allowPromise = ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_START_REPO_DEV, {
        projectId: mounted.id,
      })
      await new Promise((r) => setTimeout(r, 40))
      const permEv2 = events.find((e) => e.type === 'permission_request')?.permissionRequest
      expect(permEv2).toBeDefined()

      await ipc.invoke(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, {
        runId: permEv2!.runId,
        requestId: permEv2!.requestId,
        decision: 'allow-once',
      })
      const runningStatus = await allowPromise
      expect(runningStatus.status).toBe('running')
      expect(runningStatus.pid).toBeGreaterThan(0)
      expect(runningStatus.proxyPath).toBe(`/repo-preview/${mounted.id}/`)
      expect(existsSync(markerFile)).toBe(true)

      const proxiedRes = await fetch(`${previewServer.getBaseUrl()}${runningStatus.proxyPath}`)
      expect(proxiedRes.status).toBe(200)
      expect(proxiedRes.headers.get('x-frame-options')).toBeNull()
      expect(proxiedRes.headers.get('content-security-policy') ?? '').not.toContain('frame-ancestors')
      const proxiedHtml = await proxiedRes.text()
      expect(proxiedHtml).toContain('Repo Dev Live')
      expect(proxiedHtml).toContain('data-fly-bridge="true"')
      expect(proxiedHtml).not.toContain('sk-host-secret-openai')
      expect(proxiedHtml).not.toContain('sk-ant-host-secret')
      expect(proxiedHtml).not.toContain('aws-host-secret')
      expect(proxiedHtml).toContain('"openai":null')
      expect(proxiedHtml).toContain('"anthropic":null')
      expect(proxiedHtml).toContain('"aws":null')

      const runningPid = runningStatus.pid!
      expect(isProcessAlive(runningPid)).toBe(true)

      // 3) Switching to another project kills the old repo dev server process tree
      const otherProj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Other Standalone',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      expect(otherProj.id).not.toBe(mounted.id)
      await new Promise((r) => setTimeout(r, 80))
      expect(isProcessAlive(runningPid)).toBe(false)
      const afterSwitchStatus = await ipc.invoke<RepoDevServerStatus>(
        IPC_CHANNELS.PROJECT_GET_REPO_DEV_STATUS,
        { projectId: mounted.id },
      )
      expect(afterSwitchStatus.status).toBe('stopped')

      // 4) trustMode NEVER bypasses sensitive credential path hard-floor
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, { trustMode: true })
      await expect(
        ipc.invoke(IPC_CHANNELS.PROJECT_START_REPO_DEV, {
          projectId: mounted.id,
          scriptName: 'evil',
        }),
      ).rejects.toThrow(ERROR_CODES.SECURITY_VIOLATION)

      // 5) Reset trustMode=false: allow-session caches approval and stopRepoDev terminates process tree
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, { trustMode: false })
      events.length = 0
      const sessionStart1 = ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_START_REPO_DEV, {
        projectId: mounted.id,
      })
      await new Promise((r) => setTimeout(r, 40))
      const permEv3 = events.find((e) => e.type === 'permission_request')?.permissionRequest
      expect(permEv3).toBeDefined()
      await ipc.invoke(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, {
        runId: permEv3!.runId,
        requestId: permEv3!.requestId,
        decision: 'allow-session',
      })
      const started1 = await sessionStart1
      expect(started1.status).toBe('running')
      const pid1 = started1.pid!
      expect(isProcessAlive(pid1)).toBe(true)

      const stopped1 = await ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_STOP_REPO_DEV, {
        projectId: mounted.id,
      })
      expect(stopped1.status).toBe('stopped')
      expect(isProcessAlive(pid1)).toBe(false)

      // Subsequent start in same session reuses allow-session without re-prompting
      events.length = 0
      const started2 = await ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_START_REPO_DEV, {
        projectId: mounted.id,
      })
      expect(started2.status).toBe('running')
      expect(events.some((e) => e.type === 'permission_request')).toBe(false)
      await ipc.invoke(IPC_CHANNELS.PROJECT_STOP_REPO_DEV, { projectId: mounted.id })
      expect(isProcessAlive(started2.pid!)).toBe(false)
    } finally {
      runtime?.repoDevManager?.stopAll?.()
      await previewServer.stop()
      db.close()
    }
  }, 15000)

  it('resolves startDevServer promptly when stopDevServer is called during waitForLoopbackTcpReady', async () => {
    const userDataDir = makeTempDir('fly-ui-earlystop-ud-')
    const repoDir = makeTempDir('fly-ui-earlystop-repo-')
    // Reserve an unused loopback port so TCP readiness check has to poll
    const tempProbe = http.createServer()
    await new Promise<void>((r) => tempProbe.listen(0, '127.0.0.1', () => r()))
    const unusedPort = (tempProbe.address() as AddressInfo).port
    await new Promise<void>((r) => tempProbe.close(() => r()))

    const markerFile = join(repoDir, '.url-printed')
    writeFileSync(
      join(repoDir, 'dev-slow-tcp.cjs'),
      `const fs = require('node:fs');\nconsole.log('  Local: http://127.0.0.1:${unusedPort}/');\nfs.writeFileSync(${JSON.stringify(markerFile)}, '1');\nsetInterval(() => {}, 60000);\n`,
    )
    writeFileSync(
      join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'early-stop-repo',
        scripts: { dev: 'node dev-slow-tcp.cjs' },
      }),
    )

    const db = new AppDatabase({ dbPath: join(userDataDir, 'app.db'), defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockCipher)
    const previewServer = new PreviewEngine()
    await previewServer.start()
    const ipc = new MockIpcRegistrar()

    const runtime = registerIpcHandlers({
      ipcMain: ipc,
      database: db,
      secretStore,
      previewServer,
      platform: process.platform,
      userDataPath: userDataDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: userDataDir },
      encryptionAvailable: true,
    })

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, { trustMode: true })
      const mounted = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_MOUNT_REPO, {
        repoPath: repoDir,
      })

      const startPromise = ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_START_REPO_DEV, {
        projectId: mounted.id,
      })

      // Wait until the child actually printed the loopback URL and entered waitForLoopbackTcpReady
      const deadline = Date.now() + 2000
      while (!existsSync(markerFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(existsSync(markerFile)).toBe(true)
      await new Promise((r) => setTimeout(r, 40))

      const stopRes = await ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_STOP_REPO_DEV, {
        projectId: mounted.id,
      })
      expect(stopRes.status).toBe('stopped')

      // startDevServer MUST resolve (not hang indefinitely)
      const raceResult = await Promise.race([
        startPromise.then((st) => ({ resolved: true as const, status: st })),
        new Promise<{ resolved: false }>((r) => setTimeout(() => r({ resolved: false }), 1000)),
      ])
      expect(raceResult.resolved).toBe(true)
      if (raceResult.resolved) {
        expect(raceResult.status.status).toBe('stopped')
      }
    } finally {
      runtime?.repoDevManager?.stopAll?.()
      await previewServer.stop()
      db.close()
    }
  }, 10000)

  it('cancels pending L2 Repo Dev approval cleanly via stopDevServer, emitting cancelled event and clearing pendingPermissions', async () => {
    const userDataDir = makeTempDir('fly-ui-cancel-l2-ud-')
    const repoDir = makeTempDir('fly-ui-cancel-l2-repo-')
    writeFileSync(
      join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'cancel-l2-repo',
        scripts: { dev: 'node -e "setInterval(()=>{},60000)"' },
      }),
    )

    const db = new AppDatabase({ dbPath: join(userDataDir, 'app.db'), defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockCipher)
    const previewServer = new PreviewEngine()
    await previewServer.start()
    const ipc = new MockIpcRegistrar()
    const events: AgentStreamEvent[] = []

    let overlayState: AgentRuntimeOverlayState = {
      pendingPermissions: [],
      runtimeProgress: null,
    }

    const runtime = registerIpcHandlers({
      ipcMain: ipc,
      database: db,
      secretStore,
      previewServer,
      platform: process.platform,
      userDataPath: userDataDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: userDataDir },
      encryptionAvailable: true,
      emitAgentEvent: (ev) => {
        events.push(ev)
        overlayState = reduceSandboxStreamOverlay(overlayState, ev)
      },
    })

    try {
      const mounted = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_MOUNT_REPO, {
        repoPath: repoDir,
      })

      const startPromise = ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_START_REPO_DEV, {
        projectId: mounted.id,
      })
      await new Promise((r) => setTimeout(r, 40))

      const permEv = events.find((e) => e.type === 'permission_request')?.permissionRequest
      expect(permEv).toBeDefined()
      expect(overlayState.pendingPermissions).toHaveLength(1)

      const stopRes = await ipc.invoke<RepoDevServerStatus>(IPC_CHANNELS.PROJECT_STOP_REPO_DEV, {
        projectId: mounted.id,
      })
      expect(stopRes.status).toBe('stopped')

      const startRes = await startPromise
      expect(startRes.status).toBe('stopped')

      const cancelEv = events.find(
        (e) => e.type === 'cancelled' && e.runId === permEv!.runId,
      )
      expect(cancelEv).toBeDefined()
      expect(overlayState.pendingPermissions).toHaveLength(0)
    } finally {
      runtime?.repoDevManager?.stopAll?.()
      await previewServer.stop()
      db.close()
    }
  }, 10000)
})
