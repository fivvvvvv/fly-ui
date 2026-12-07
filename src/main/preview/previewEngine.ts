import { existsSync, readFileSync, statSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, posix, resolve } from 'node:path'
import { DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import type { ArtifactTier } from '@shared/types/domain'
import { sanitizeSourceAssetReferences } from '../agent/htmlSanitizer'
import { resolveConfinedAssetFile } from '../assets/assetValidation'
import { inlineLucideIconsInHtml, resolveLucideIconSvg } from '../assets/lucideIconResolver'
import type { PlaceholderTokensInput } from '../assets/vectorPlaceholder'
import { injectPreviewBridge } from './flyPreviewBridge'
import { resolvePreviewRuntimeBase, resolveRuntimePackageAliases } from './previewRuntimeBase'
import { renderSourceTreeHtml } from './sourceTreeRenderer'

const STATIC_PREVIEW_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')

const APP_RUNTIME_PREVIEW_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')

export interface RegisteredArtboardHtml {
  projectId: string
  artboardId: string
  html: string
  artifactTier?: ArtifactTier
  artboardDir?: string
  tokens?: PlaceholderTokensInput
}

export interface PreviewArtboardInput {
  artboardId: string
  html: string
  artifactTier?: ArtifactTier
  artboardDir?: string
  tokens?: PlaceholderTokensInput
}

export interface ViteRuntimeStatus {
  loaded: boolean
  activeProjectId: string | null
  instanceCount: number
}

interface InternalArtboardRecord {
  projectId: string
  artboardId: string
  html: string
  artifactTier: ArtifactTier
  artboardDir?: string
  tokens: PlaceholderTokensInput
}

interface ViteServerLike {
  middlewares: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void
  transformIndexHtml: (url: string, html: string, originalUrl?: string) => Promise<string>
  close: () => Promise<void>
  config?: {
    server?: {
      fs?: {
        allow?: string[]
      }
    }
  }
}

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const SCRIPT_EXTS = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs']

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function normalizePosixFsPath(fsPath: string): string {
  const normalized = fsPath.replace(/\\/g, '/')
  return normalized.startsWith('/') ? normalized : `/${normalized}`
}

function defaultTokens(): PlaceholderTokensInput {
  return {
    accent: DEFAULT_PROJECT_TOKENS.accent,
    radius: DEFAULT_PROJECT_TOKENS.radius,
    fontFamily: DEFAULT_PROJECT_TOKENS.fontFamily,
  }
}

/**
 * Locate the exact `[innerStart, innerEnd]` character span for the HTML element
 * carrying `data-fly-loc="<loc>"`, respecting matching open/close tag depth.
 */
function findElementInnerSpan(
  html: string,
  loc: string,
): { tagName: string; innerStart: number; innerEnd: number } | null {
  const attrNeedle = `data-fly-loc="${loc}"`
  const attrIdx = html.indexOf(attrNeedle)
  if (attrIdx === -1) return null

  const openLt = html.lastIndexOf('<', attrIdx)
  if (openLt === -1) return null

  const tagMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(openLt))
  if (!tagMatch) return null
  const tagName = tagMatch[1].toLowerCase()

  const openGt = html.indexOf('>', attrIdx)
  if (openGt === -1 || openGt < attrIdx) return null
  if (VOID_HTML_TAGS.has(tagName) || html[openGt - 1] === '/') {
    return { tagName, innerStart: openGt + 1, innerEnd: openGt + 1 }
  }

  const innerStart = openGt + 1
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tagScanner = new RegExp(`<(\\/)?${escapedTag}(?=[\\s>/])[^>]*>`, 'gi')
  tagScanner.lastIndex = innerStart

  let depth = 1
  for (let token = tagScanner.exec(html); token !== null; token = tagScanner.exec(html)) {
    const isClosing = token[1] === '/'
    const isSelfClosing = token[0].endsWith('/>')
    if (isClosing) {
      depth -= 1
      if (depth === 0) {
        return { tagName, innerStart, innerEnd: token.index }
      }
    } else if (!isSelfClosing) {
      depth += 1
    }
  }
  return null
}

function buildCompileErrorOverlayModule(message: string): string {
  const safeMsg = JSON.stringify(message)
  return `
(function () {
  var msg = ${safeMsg};
  var existing = document.getElementById('fly-runtime-compile-error');
  if (existing) existing.remove();
  var overlay = document.createElement('div');
  overlay.id = 'fly-runtime-compile-error';
  overlay.setAttribute('data-fly-compile-error', 'true');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,23,42,0.92);color:#f8fafc;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;';
  var card = document.createElement('div');
  card.style.cssText = 'max-width:540px;width:100%;border:1px solid rgba(248,113,113,0.45);border-radius:10px;background:#111827;padding:18px;box-shadow:0 20px 50px rgba(0,0,0,0.45);';
  var title = document.createElement('div');
  title.style.cssText = 'font-size:13px;font-weight:600;color:#fca5a5;margin-bottom:8px;';
  title.textContent = 'App Runtime Compilation Error';
  var pre = document.createElement('pre');
  pre.style.cssText = 'margin:0 0 14px;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.5;color:#e2e8f0;max-height:240px;overflow:auto;';
  pre.textContent = msg;
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Retry Preview';
  btn.style.cssText = 'padding:6px 12px;font-size:12px;font-weight:500;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:#1e293b;color:#f8fafc;cursor:pointer;';
  btn.addEventListener('click', function () { window.location.reload(); });
  card.appendChild(title);
  card.appendChild(pre);
  card.appendChild(btn);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
})();
export default function FlyCompileErrorFallback() { return null; }
`
}

function buildCompileErrorHtml(artboardId: string, message: string): string {
  const safeMsg = escapeHtmlText(message)
  const rawHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Compile Error</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #e2e8f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
    .err-card { max-width: 520px; width: 100%; background: #111827; border: 1px solid rgba(248,113,113,0.4); border-radius: 10px; padding: 18px; }
    .err-title { font-size: 13px; font-weight: 600; color: #fca5a5; margin-bottom: 8px; }
    pre { margin: 0 0 12px; white-space: pre-wrap; word-break: break-word; font-size: 12px; line-height: 1.5; font-family: ui-monospace, Menlo, monospace; }
    button { padding: 6px 12px; border-radius: 6px; border: 1px solid rgba(148,163,184,0.35); background: #1e293b; color: #f8fafc; cursor: pointer; font-size: 12px; }
  </style>
</head>
<body>
  <div id="fly-runtime-compile-error" data-fly-compile-error="true" class="err-card">
    <div class="err-title">App Runtime Compilation Error</div>
    <pre>${safeMsg}</pre>
    <button type="button" onclick="window.location.reload()">Retry Preview</button>
  </div>
</body>
</html>`
  return injectPreviewBridge(rawHtml, artboardId)
}

/**
 * Unified single-origin loopback Preview Engine (`127.0.0.1:<port>`):
 * - `static`: <50ms zero-Vite HTML/SVG serve with offline Lucide & bridge injection
 * - `app-runtime`: lazy single-instance project-scoped Vite middlewareMode MPA + HMR WS
 * - `source-tree`: same-origin read-only code tree & Markdown preview (Slice 4)
 */
export class PreviewEngine {
  private server: http.Server | null = null
  private port = 0
  private activeProjectId: string | null = null
  private readonly pages = new Map<string, InternalArtboardRecord>()
  private readonly projectAssetsDirs = new Map<string, string>()
  private readonly dirToRecord = new Map<string, InternalArtboardRecord>()

  private viteLoaded = false
  private viteProjectId: string | null = null
  private viteServer: ViteServerLike | null = null
  private viteInitPromise: Promise<ViteServerLike> | null = null

  private key(projectId: string, artboardId: string): string {
    return `${projectId}/${artboardId}`
  }

  getViteRuntimeStatus(): ViteRuntimeStatus {
    return {
      loaded: this.viteLoaded,
      activeProjectId: this.viteProjectId,
      instanceCount: this.viteServer ? 1 : 0,
    }
  }

  activateProject(
    projectId: string,
    entries: PreviewArtboardInput[],
    options?: { assetsDir?: string },
  ): void {
    const projectChanged = this.activeProjectId !== null && this.activeProjectId !== projectId
    this.activeProjectId = projectId
    this.pages.clear()
    this.dirToRecord.clear()

    const preservedAssetsDir = this.projectAssetsDirs.get(projectId)
    this.projectAssetsDirs.clear()
    if (options?.assetsDir) {
      this.projectAssetsDirs.set(projectId, options.assetsDir)
    } else if (preservedAssetsDir) {
      this.projectAssetsDirs.set(projectId, preservedAssetsDir)
    }

    let hasAppRuntime = false
    for (const entry of entries) {
      const tier = entry.artifactTier ?? 'static'
      if (tier === 'app-runtime') {
        hasAppRuntime = true
      }
      const record: InternalArtboardRecord = {
        projectId,
        artboardId: entry.artboardId,
        html: entry.html,
        artifactTier: tier,
        artboardDir: entry.artboardDir,
        tokens: entry.tokens ?? defaultTokens(),
      }
      this.pages.set(this.key(projectId, entry.artboardId), record)
      if (entry.artboardDir) {
        this.dirToRecord.set(resolve(entry.artboardDir), record)
      }
    }

    if (projectChanged || !hasAppRuntime) {
      void this.closeViteServer()
    } else if (this.viteServer) {
      this.syncViteFsAllowList()
    }
  }

  setProjectAssetsDir(projectId: string, assetsDir: string): void {
    this.projectAssetsDirs.set(projectId, assetsDir)
  }

  registerArtboard(entry: RegisteredArtboardHtml): void {
    const k = this.key(entry.projectId, entry.artboardId)
    const prev = this.pages.get(k)
    const record: InternalArtboardRecord = {
      projectId: entry.projectId,
      artboardId: entry.artboardId,
      html: entry.html,
      artifactTier: entry.artifactTier ?? prev?.artifactTier ?? 'static',
      artboardDir: entry.artboardDir ?? prev?.artboardDir,
      tokens: entry.tokens ?? prev?.tokens ?? defaultTokens(),
    }
    this.pages.set(k, record)
    if (record.artboardDir) {
      this.dirToRecord.set(resolve(record.artboardDir), record)
      if (this.viteServer) {
        this.syncViteFsAllowList()
      }
    }
  }

  getRawHtml(projectId: string, artboardId: string): string | null {
    return this.pages.get(this.key(projectId, artboardId))?.html ?? null
  }

  patchElementHtml(
    projectId: string,
    artboardId: string,
    loc: string,
    patch: { text?: string },
  ): boolean {
    const k = this.key(projectId, artboardId)
    const record = this.pages.get(k)
    if (!record || !record.html) return false

    const span = findElementInnerSpan(record.html, loc)
    if (!span) return false
    if (typeof patch.text !== 'string') {
      return true
    }

    const innerHtml = record.html.slice(span.innerStart, span.innerEnd)
    const editableRegex = /(<span class="editable-text">)([\s\S]*?)(<\/span>)/
    if (!editableRegex.test(innerHtml)) {
      return false
    }

    const sanitized = escapeHtmlText(patch.text)
    const patchedInner = innerHtml.replace(
      editableRegex,
      (_match, open: string, _old: string, close: string) => `${open}${sanitized}${close}`,
    )
    record.html = `${record.html.slice(0, span.innerStart)}${patchedInner}${record.html.slice(span.innerEnd)}`
    return true
  }

  async start(): Promise<string> {
    if (this.server) {
      return this.getBaseUrl()
    }

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    await new Promise<void>((resolveListen, rejectListen) => {
      if (!this.server) return rejectListen(new Error('Server not created'))
      this.server.once('error', rejectListen)
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server?.address() as AddressInfo | null
        if (!addr) {
          rejectListen(new Error('Failed to bind preview server address'))
          return
        }
        this.port = addr.port
        resolveListen()
      })
    })

    return this.getBaseUrl()
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async stop(): Promise<void> {
    await this.closeViteServer()
    if (!this.server) return
    await new Promise<void>((resolveClose, rejectClose) => {
      this.server?.close((err) => {
        if (err) rejectClose(err)
        else resolveClose()
      })
    })
    this.server = null
    this.port = 0
  }

  private async closeViteServer(): Promise<void> {
    const pendingInit = this.viteInitPromise
    const activeVite = this.viteServer
    this.viteServer = null
    this.viteInitPromise = null
    this.viteProjectId = null

    if (pendingInit && !activeVite) {
      try {
        const created = await pendingInit
        await created.close()
      } catch {
        // ignore startup failure during teardown
      }
      return
    }

    if (activeVite) {
      try {
        await activeVite.close()
      } catch {
        // ignore close error on teardown
      }
    }
  }

  private syncViteFsAllowList(): void {
    const allowList = this.viteServer?.config?.server?.fs?.allow
    if (!allowList) return
    for (const record of this.pages.values()) {
      if (record.artboardDir) {
        const resolvedDir = resolve(record.artboardDir)
        if (!allowList.includes(resolvedDir)) {
          allowList.push(resolvedDir)
        }
      }
    }
  }

  private async ensureViteServer(projectId: string): Promise<ViteServerLike> {
    if (this.viteServer && this.viteProjectId === projectId) {
      return this.viteServer
    }
    if (this.viteInitPromise && this.viteProjectId === projectId) {
      return this.viteInitPromise
    }

    if (this.viteServer || this.viteInitPromise) {
      await this.closeViteServer()
    }

    this.viteProjectId = projectId
    const initPromise = this.createViteServerForProject(projectId)
    this.viteInitPromise = initPromise

    try {
      const server = await initPromise
      if (this.viteInitPromise !== initPromise || this.activeProjectId !== projectId) {
        await server.close()
        throw new Error('Preview project switched while Vite server was initializing')
      }
      this.viteServer = server
      this.viteInitPromise = null
      return server
    } catch (err) {
      if (this.viteInitPromise === initPromise) {
        this.viteInitPromise = null
        this.viteProjectId = null
      }
      throw err
    }
  }

  private findRecordForFile(filePath: string): InternalArtboardRecord | null {
    const cleanPath = resolve(filePath.split('?')[0] ?? filePath)
    for (const [dirPath, record] of this.dirToRecord.entries()) {
      if (cleanPath === dirPath || cleanPath.startsWith(`${dirPath}/`) || cleanPath.startsWith(`${dirPath}\\`)) {
        return record
      }
    }
    return null
  }

  private async createViteServerForProject(projectId: string): Promise<ViteServerLike> {
    this.viteLoaded = true
    const viteMod = await import('vite')
    const reactPluginMod = await import('@vitejs/plugin-react')
    const tailwindPluginMod = await import('@tailwindcss/vite')

    const runtimeBase = resolvePreviewRuntimeBase()
    const { aliases, allowDirs } = resolveRuntimePackageAliases()

    const artboardAllowDirs = new Set<string>(allowDirs)
    for (const record of this.pages.values()) {
      if (record.projectId === projectId && record.artboardDir) {
        artboardAllowDirs.add(resolve(record.artboardDir))
      }
    }

    const reactPluginFactory = reactPluginMod.default as unknown as () => unknown
    const tailwindPluginFactory = tailwindPluginMod.default as unknown as () => unknown

    const flyMpaPlugin = {
      name: 'fly-ui-artboard-mpa',
      enforce: 'pre' as const,
      configureServer: (server: {
        middlewares: {
          use: (
            fn: (
              err: unknown,
              req: IncomingMessage,
              res: ServerResponse,
              next: (err?: unknown) => void,
            ) => void,
          ) => void
        }
      }) => {
        return () => {
          server.middlewares.use((err, req, res, _next) => {
            if (!err || res.headersSent) return
            const msg = err instanceof Error ? err.message : String(err)
            const reqPath = (req.url ?? '').split('?')[0] ?? ''
            const ext = extname(reqPath).toLowerCase()
            if (ext === '.css') {
              res.writeHead(200, {
                'Content-Type': 'text/css; charset=utf-8',
                'Cache-Control': 'no-store',
                'X-Fly-Compile-Error': '1',
              })
              res.end(`/* Fly-UI CSS compile error: ${msg.replace(/\*\//g, '* /')} */`)
              return
            }
            res.writeHead(200, {
              'Content-Type': 'application/javascript; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Fly-Compile-Error': '1',
            })
            res.end(buildCompileErrorOverlayModule(msg))
          })
        }
      },
      transform: (code: string, id: string) => {
        const cleanId = id.split('?')[0] ?? id
        if (!/\.(?:tsx|ts|jsx|js|css)$/i.test(cleanId)) return null
        const record = this.findRecordForFile(cleanId)
        if (!record) return null
        const sanitized = sanitizeSourceAssetReferences(code, record.tokens)
        if (sanitized !== code) {
          return { code: sanitized, map: null }
        }
        return null
      },
      transformIndexHtml: (html: string, ctx: { originalUrl?: string }) => {
        const rawUrl = ctx.originalUrl ?? ''
        const m = /^\/artboard\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)/.exec(rawUrl)
        const artboardId = m?.[2] ?? 'artboard'
        const record = m ? this.pages.get(this.key(m[1], m[2])) : undefined

        let out = inlineLucideIconsInHtml(html)
        if (record && !out.includes('--proj-accent')) {
          const tokenStyle = `<style id="fly-proj-tokens">:root{--proj-accent:${record.tokens.accent};--proj-radius:${record.tokens.radius}px;--proj-font:${record.tokens.fontFamily};}</style>`
          out = /<\/head>/i.test(out)
            ? out.replace(/<\/head>/i, `${tokenStyle}</head>`)
            : `${tokenStyle}\n${out}`
        }
        return injectPreviewBridge(out, artboardId)
      },
    }

    const viteServer = await viteMod.createServer({
      root: runtimeBase.baseDir,
      cacheDir: runtimeBase.cacheDir,
      appType: 'custom',
      logLevel: 'silent',
      optimizeDeps: {
        include: [
          'react',
          'react-dom',
          'react-dom/client',
          'react/jsx-runtime',
          'react/jsx-dev-runtime',
          'lucide-react',
        ],
        entries: [],
      },
      resolve: {
        alias: aliases,
        dedupe: ['react', 'react-dom'],
      },
      server: {
        middlewareMode: true,
        hmr: this.server ? { server: this.server } : true,
        fs: {
          allow: [...artboardAllowDirs],
        },
      },
      plugins: [flyMpaPlugin, reactPluginFactory(), tailwindPluginFactory()] as never,
    })

    return viteServer as unknown as ViteServerLike
  }

  private resolveArtboardSubpath(artboardDir: string, subpath: string): string | null {
    const cleanSub = subpath.replace(/^\/+/, '')
    if (!cleanSub || cleanSub.includes('..') || cleanSub.includes('\\')) {
      return null
    }
    const baseDir = resolve(artboardDir)
    const direct = resolve(baseDir, cleanSub)
    if (
      direct !== baseDir &&
      !direct.startsWith(`${baseDir}/`) &&
      !direct.startsWith(`${baseDir}\\`)
    ) {
      return null
    }
    if (existsSync(direct) && statSync(direct).isFile()) {
      return direct
    }
    for (const ext of SCRIPT_EXTS) {
      const candidate = `${direct}${ext}`
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate
      }
    }
    return null
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Method Not Allowed')
      return
    }

    const rawUrl = req.url ?? '/'
    const qIdx = rawUrl.indexOf('?')
    const rawPathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
    const rawQuery = qIdx === -1 ? '' : rawUrl.slice(qIdx)
    let pathname = rawPathname
    try {
      pathname = decodeURIComponent(rawPathname)
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Bad Request')
      return
    }

    if (pathname.includes('..') || rawPathname.includes('..') || pathname.includes('\\')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden')
      return
    }

    if (this.tryServeProjectAsset(pathname, method, res)) return
    if (this.tryServeLucideAsset(pathname, method, res)) return

    // Route /artboard/:projectId/:artboardId(/...)
    const artboardMatch = /^\/artboard\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)(?:\/(.*))?$/.exec(
      pathname,
    )
    if (artboardMatch) {
      const [, projectId, artboardId, restRaw = ''] = artboardMatch
      if (this.activeProjectId !== null && projectId !== this.activeProjectId) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Artboard Not Found')
        return
      }
      const record = this.pages.get(this.key(projectId, artboardId))
      if (!record) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Artboard Not Found')
        return
      }

      const isIndexEntry = restRaw === '' || restRaw === 'index.html'
      if (isIndexEntry) {
        if (record.artifactTier === 'app-runtime') {
          await this.serveAppRuntimeHtml(req, res, method, record, rawUrl)
          return
        }
        if (record.artifactTier === 'source-tree') {
          this.serveSourceTreeHtml(res, method, record)
          return
        }
        this.serveStaticHtml(res, method, record)
        return
      }

      // Subpath under app-runtime artboard (e.g. ./src/main.tsx, ./src/App.tsx, ./src/index.css)
      if (record.artifactTier === 'app-runtime' && record.artboardDir) {
        const resolvedFile = this.resolveArtboardSubpath(record.artboardDir, restRaw)
        if (!resolvedFile) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Module Not Found')
          return
        }
        req.url = `/@fs${normalizePosixFsPath(resolvedFile)}${rawQuery}`
        await this.delegateToViteMiddleware(req, res, projectId, restRaw)
        return
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
      return
    }

    // Vite internal endpoints (/@vite/client, /@react-refresh, /@fs/*, /@id/*, /node_modules/*, etc.)
    if (this.viteServer && this.activeProjectId) {
      await this.delegateToViteMiddleware(req, res, this.activeProjectId, pathname)
      return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Artboard Not Found')
  }

  private tryServeProjectAsset(pathname: string, method: string, res: ServerResponse): boolean {
    const assetMatch = /^\/assets\/([a-zA-Z0-9_-]+)\/([^/]+)$/.exec(pathname)
    if (!assetMatch) return false

    const [, assetProjectId, fileName] = assetMatch
    if (this.activeProjectId !== null && assetProjectId !== this.activeProjectId) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Asset Not Found')
      return true
    }
    const assetsDir = this.projectAssetsDirs.get(assetProjectId)
    if (!assetsDir) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Asset Not Found')
      return true
    }
    const resolved = resolveConfinedAssetFile(assetsDir, fileName)
    if (!resolved.ok) {
      const status = resolved.reason === 'forbidden' ? 403 : 404
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(status === 403 ? 'Forbidden' : 'Asset Not Found')
      return true
    }
    const headers: Record<string, string> = {
      'Content-Type': resolved.mimeType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    }
    if (resolved.mimeType.startsWith('image/svg+xml')) {
      headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'"
    }
    res.writeHead(200, headers)
    if (method === 'HEAD') {
      res.end()
      return true
    }
    res.end(readFileSync(resolved.realPath))
    return true
  }

  private tryServeLucideAsset(pathname: string, method: string, res: ServerResponse): boolean {
    const lucideMatch = /^\/__fly_assets\/lucide\/([a-zA-Z0-9_-]+)\.svg$/.exec(pathname)
    if (!lucideMatch) return false

    const resolved = resolveLucideIconSvg(lucideMatch[1])
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    })
    if (method === 'HEAD') {
      res.end()
      return true
    }
    res.end(resolved.svg)
    return true
  }

  private serveStaticHtml(res: ServerResponse, method: string, record: InternalArtboardRecord): void {
    const withOfflineIcons = inlineLucideIconsInHtml(record.html)
    const instrumented = injectPreviewBridge(withOfflineIcons, record.artboardId)
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': STATIC_PREVIEW_CSP,
    })
    if (method === 'HEAD') {
      res.end()
      return
    }
    res.end(instrumented)
  }

  private async serveAppRuntimeHtml(
    _req: IncomingMessage,
    res: ServerResponse,
    method: string,
    record: InternalArtboardRecord,
    originalUrl: string,
  ): Promise<void> {
    try {
      const vite = await this.ensureViteServer(record.projectId)
      const runtimeBase = resolvePreviewRuntimeBase()
      const diskIndexPath = record.artboardDir ? join(record.artboardDir, 'index.html') : ''
      const rawHtml =
        (diskIndexPath && existsSync(diskIndexPath) ? readFileSync(diskIndexPath, 'utf8') : '') ||
        record.html ||
        readFileSync(join(runtimeBase.templateDir, 'index.html'), 'utf8')

      const baseRoute = `/artboard/${record.projectId}/${record.artboardId}/`
      const normalizedHtmlUrl = originalUrl.endsWith('.html')
        ? originalUrl
        : `${baseRoute}index.html`

      const transformed = await vite.transformIndexHtml(normalizedHtmlUrl, rawHtml, baseRoute)
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': APP_RUNTIME_PREVIEW_CSP,
      })
      if (method === 'HEAD') {
        res.end()
        return
      }
      res.end(transformed)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const errHtml = buildCompileErrorHtml(record.artboardId, message)
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': APP_RUNTIME_PREVIEW_CSP,
        'X-Fly-Compile-Error': '1',
      })
      if (method === 'HEAD') {
        res.end()
        return
      }
      res.end(errHtml)
    }
  }

  private async delegateToViteMiddleware(
    req: IncomingMessage,
    res: ServerResponse,
    projectId: string,
    subpath: string,
  ): Promise<void> {
    try {
      const vite = await this.ensureViteServer(projectId)
      await new Promise<void>((resolveMiddleware) => {
        vite.middlewares(req, res, (err?: unknown) => {
          if (err && !res.headersSent) {
            const msg = err instanceof Error ? err.message : String(err)
            const ext = extname(subpath.split('?')[0] ?? '').toLowerCase()
            if (ext === '.css') {
              res.writeHead(200, {
                'Content-Type': 'text/css; charset=utf-8',
                'Cache-Control': 'no-store',
                'X-Fly-Compile-Error': '1',
              })
              res.end(`/* Fly-UI CSS compile error: ${msg.replace(/\*\//g, '* /')} */`)
            } else {
              res.writeHead(200, {
                'Content-Type': 'application/javascript; charset=utf-8',
                'Cache-Control': 'no-store',
                'X-Fly-Compile-Error': '1',
              })
              res.end(buildCompileErrorOverlayModule(msg))
            }
          } else if (!res.headersSent) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('Not Found')
          }
          resolveMiddleware()
        })
      })
    } catch (err) {
      if (!res.headersSent) {
        const msg = err instanceof Error ? err.message : String(err)
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Fly-Compile-Error': '1',
        })
        res.end(buildCompileErrorOverlayModule(msg))
      }
    }
  }

  private serveSourceTreeHtml(
    res: ServerResponse,
    method: string,
    record: InternalArtboardRecord,
  ): void {
    const html = renderSourceTreeHtml({
      artboardId: record.artboardId,
      artboardDir: record.artboardDir,
      tokens: record.tokens,
    })
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': STATIC_PREVIEW_CSP,
    })
    if (method === 'HEAD') {
      res.end()
      return
    }
    res.end(html)
  }
}

export { posix }
