import { lookup, type LookupAddress, type LookupOptions } from 'node:dns'
import { existsSync, readFileSync, statSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo, LookupFunction } from 'node:net'
import { extname, join, posix, relative, resolve, sep } from 'node:path'
import type { Duplex } from 'node:stream'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
import { DEFAULT_PROJECT_TOKENS, ERROR_CODES } from '@shared/constants/workbench'
import type { ArtifactTier, ElementPatchValues } from '@shared/types/domain'
import { normalizeAppRuntimeEntryPaths, sanitizeSourceAssetReferences } from '../agent/htmlSanitizer'
import { patchHtmlSourceString } from '../ast/directPatchEngine'
import { instrumentHtmlSource, instrumentJsxSource } from '../ast/sourceInstrumentation'
import { resolveConfinedAssetFile } from '../assets/assetValidation'
import { inlineLucideIconsInHtml, resolveLucideIconSvg } from '../assets/lucideIconResolver'
import type { PlaceholderTokensInput } from '../assets/vectorPlaceholder'
import { escapeHtmlText, injectProjectTokenStyleIntoHtml } from '../utils/cssTokenStyles'
import { isPathWithin, realpathNativeSync, resolveRealOrNormalizedPath } from '../utils/pathConfinement'
import { collectArtboardRelativeFiles } from './artifactDetector'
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
  "worker-src 'self' blob:",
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

interface ViteModuleNodeLike {
  id?: string | null
  url?: string
}

interface ViteServerLike {
  middlewares: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void
  transformIndexHtml: (url: string, html: string, originalUrl?: string) => Promise<string>
  close: () => Promise<void>
  moduleGraph?: {
    getModulesByFile: (file: string) => Set<ViteModuleNodeLike> | undefined
    invalidateModule: (mod: ViteModuleNodeLike) => void
  }
  environments?: {
    client?: {
      moduleGraph?: {
        getModulesByFile: (file: string) => Set<ViteModuleNodeLike> | undefined
        invalidateModule: (mod: ViteModuleNodeLike) => void
      }
    }
  }
  watcher?: {
    add: (paths: string | string[]) => void
    emit: (event: string, ...args: unknown[]) => boolean
  }
  ws?: {
    send: (payload: { type: string; [key: string]: unknown }) => void
  }
  config?: {
    webSocketToken?: string
    server?: {
      fs?: {
        allow?: string[]
      }
    }
  }
}

const SCRIPT_EXTS = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs']

function normalizePosixFsPath(fsPath: string): string {
  const normalized = fsPath.replace(/\\/g, '/')
  return normalized.startsWith('/') ? normalized : `/${normalized}`
}

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'ws:'])
const ALLOWED_PROXY_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/**
 * Strictly validates that an upstream Dev Server URL targets a local loopback
 * address (`127.0.0.1`, `localhost`, or `[::1]`) using `http:` or `ws:`.
 */
export function assertLoopbackUpstreamUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Empty upstream URL`)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Invalid upstream URL "${rawUrl}"`)
  }
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `${ERROR_CODES.SECURITY_VIOLATION}: Unsupported proxy protocol "${parsed.protocol}"`,
    )
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Credentials are not allowed in proxy URL`)
  }
  const host = parsed.hostname.toLowerCase()
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `${ERROR_CODES.SECURITY_VIOLATION}: Non-loopback proxy upstream blocked (${parsed.hostname})`,
    )
  }
  if (parsed.port) {
    const portNum = Number(parsed.port)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Invalid upstream port "${parsed.port}"`)
    }
  }
  return parsed
}

function isLoopbackIpAddress(addr: string): boolean {
  return addr === '127.0.0.1' || addr === '::1'
}

const loopbackOnlyLookup: LookupFunction = (
  hostname: string,
  options: LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
) => {
  lookup(hostname, options, (err, address, family) => {
    if (err) {
      callback(err, address as string, family)
      return
    }
    if (Array.isArray(address)) {
      const invalid = address.find((entry) => !isLoopbackIpAddress(entry.address))
      if (invalid) {
        callback(
          new Error(
            `${ERROR_CODES.SECURITY_VIOLATION}: DNS resolution escaped loopback (${invalid.address})`,
          ),
          '',
          4,
        )
        return
      }
      callback(null, address)
      return
    }
    if (!isLoopbackIpAddress(address)) {
      callback(
        new Error(
          `${ERROR_CODES.SECURITY_VIOLATION}: DNS resolution escaped loopback (${address})`,
        ),
        '',
        4,
      )
      return
    }
    callback(null, address, family)
  })
}

function stripFrameAncestorsDirective(cspValue: string): string | null {
  const remaining = cspValue
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^frame-ancestors(?:\s|$)/i.test(part))
  return remaining.length > 0 ? remaining.join('; ') : null
}

function sanitizeProxyResponseHeaders(
  rawHeaders: http.IncomingHttpHeaders,
  upstreamOrigin: string,
  proxyBasePath: string,
  stripBodyFraming: boolean,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [rawKey, val] of Object.entries(rawHeaders)) {
    if (val === undefined) continue
    const key = rawKey.toLowerCase()
    if (key === 'x-frame-options' || key === 'transfer-encoding' || key === 'connection') {
      continue
    }
    if (stripBodyFraming && (key === 'content-length' || key === 'content-encoding')) {
      continue
    }
    if (key === 'content-security-policy' || key === 'content-security-policy-report-only') {
      const joined = Array.isArray(val) ? val.join('; ') : val
      const cleaned = stripFrameAncestorsDirective(joined)
      if (cleaned) {
        out[rawKey] = cleaned
      }
      continue
    }
    if (key === 'location' && typeof val === 'string') {
      try {
        const locUrl = new URL(val, upstreamOrigin)
        if (locUrl.origin === upstreamOrigin) {
          out[rawKey] = `${proxyBasePath}${locUrl.pathname}${locUrl.search}${locUrl.hash}`
          continue
        }
        assertLoopbackUpstreamUrl(locUrl.href)
      } catch {
        continue
      }
    }
    out[rawKey] = val
  }
  return out
}

function decompressBodyIfNeeded(body: Buffer, contentEncoding: string | undefined): Buffer {
  const enc = (contentEncoding ?? '').toLowerCase().trim()
  if (!enc || enc === 'identity') return body
  if (enc === 'gzip') return gunzipSync(body)
  if (enc === 'deflate') return inflateSync(body)
  if (enc === 'br') return brotliDecompressSync(body)
  return body
}

function defaultTokens(): PlaceholderTokensInput {
  return {
    accent: DEFAULT_PROJECT_TOKENS.accent,
    radius: DEFAULT_PROJECT_TOKENS.radius,
    fontFamily: DEFAULT_PROJECT_TOKENS.fontFamily,
  }
}

function isPureCdpObservationQuery(rawQueryOrUrl: string): boolean {
  if (!rawQueryOrUrl) return false
  const qIdx = rawQueryOrUrl.indexOf('?')
  const query = qIdx === -1 ? rawQueryOrUrl : rawQueryOrUrl.slice(qIdx + 1)
  if (!query) return false
  return new URLSearchParams(query).get('fly_cdp') === '1'
}

function buildCompileErrorOverlayModule(
  message: string,
  options?: { kind?: 'compile' | 'css'; sourceFile?: string },
): string {
  const kind = options?.kind ?? 'compile'
  const sourceFile = options?.sourceFile ?? ''
  const payloadJson = JSON.stringify({
    kind,
    message,
    ...(sourceFile ? { sourceFile } : {}),
  })
  const safeMsg = JSON.stringify(message)
  const safeTitle = JSON.stringify(
    kind === 'css' ? 'CSS Compilation Error' : 'App Runtime Compilation Error',
  )
  return `
(function () {
  var errPayload = ${payloadJson};
  if (typeof console !== 'undefined' && typeof console.error === 'function') {
    console.error('[Fly-UI compile error]', errPayload.message, errPayload);
  }
  if (typeof window.__FLY_REPORT_PREVIEW_ERROR__ === 'function') {
    window.__FLY_REPORT_PREVIEW_ERROR__(errPayload);
    return;
  }
  window.__FLY_PENDING_ERRORS__ = window.__FLY_PENDING_ERRORS__ || [];
  window.__FLY_PENDING_ERRORS__.push(errPayload);
  var msg = ${safeMsg};
  var existing = document.getElementById('fly-runtime-compile-error');
  if (existing) existing.remove();
  var overlay = document.createElement('div');
  overlay.id = 'fly-runtime-compile-error';
  overlay.setAttribute('data-fly-compile-error', 'true');
  overlay.setAttribute('data-fly-runtime-error', 'true');
  overlay.setAttribute('data-fly-error-kind', errPayload.kind);
  overlay.setAttribute('data-fly-interactive', 'true');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,23,42,0.92);color:#f8fafc;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;';
  var card = document.createElement('div');
  card.style.cssText = 'max-width:540px;width:100%;border:1px solid rgba(248,113,113,0.45);border-radius:10px;background:#111827;padding:18px;box-shadow:0 20px 50px rgba(0,0,0,0.45);';
  var title = document.createElement('div');
  title.style.cssText = 'font-size:13px;font-weight:600;color:#fca5a5;margin-bottom:8px;';
  title.textContent = ${safeTitle};
  var pre = document.createElement('pre');
  pre.style.cssText = 'margin:0 0 14px;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.5;color:#e2e8f0;max-height:240px;overflow:auto;';
  pre.textContent = msg;
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-fly-action', 'retry-preview');
  btn.textContent = 'Retry Preview';
  btn.style.cssText = 'padding:6px 12px;font-size:12px;font-weight:500;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:#1e293b;color:#f8fafc;cursor:pointer;';
  btn.addEventListener('click', function () { window.location.reload(); });
  card.appendChild(title);
  card.appendChild(pre);
  card.appendChild(btn);
  overlay.appendChild(card);
  (document.body || document.documentElement).appendChild(overlay);
})();
export default function FlyCompileErrorFallback() { return null; }
`
}

function buildCompileErrorHtml(
  artboardId: string,
  message: string,
  sourceFile?: string,
  pureCdpMode = false,
): string {
  const safeMsg = escapeHtmlText(message)
  const pendingPayload = JSON.stringify({
    kind: 'compile',
    message,
    ...(sourceFile ? { sourceFile } : {}),
  })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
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
  <div id="fly-runtime-compile-error" data-fly-compile-error="true" data-fly-runtime-error="true" data-fly-interactive="true" class="err-card">
    <div class="err-title">App Runtime Compilation Error</div>
    <pre>${safeMsg}</pre>
    <button type="button" data-fly-action="retry-preview" onclick="window.location.reload()">Retry Preview</button>
  </div>
  <script>
    window.__FLY_PENDING_ERRORS__ = window.__FLY_PENDING_ERRORS__ || [];
    var __flyCompileErr = ${pendingPayload};
    window.__FLY_PENDING_ERRORS__.push(__flyCompileErr);
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[Fly-UI compile error]', __flyCompileErr.message, __flyCompileErr);
    }
  </script>
</body>
</html>`
  return pureCdpMode ? rawHtml : injectPreviewBridge(rawHtml, artboardId)
}

function injectPreviewErrorBoundaryIntoEntry(code: string): string {
  if (code.includes('componentDidCatch') || code.includes('__FlyPreviewErrorBoundary')) {
    return code
  }
  if (!/<App(?:\s+[^>]*)?\/>/.test(code)) {
    return code
  }
  const boundaryDecl = `import { Component as __FlyErrComp, createElement as __FlyCreateElement } from 'react';
class __FlyPreviewErrorBoundary extends __FlyErrComp {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) {
    var msg = error && error.message ? error.message : String(error);
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[Fly-UI React ErrorBoundary]', msg, error, info && info.componentStack ? info.componentStack : '');
    }
    window.dispatchEvent(new CustomEvent('app:render-error', {
      detail: {
        message: msg,
        stack: error && error.stack ? error.stack : undefined,
        componentStack: info && info.componentStack ? info.componentStack : undefined,
      },
    }));
  }
  render() {
    if (this.state.error) {
      var errMsg = this.state.error && this.state.error.message ? this.state.error.message : String(this.state.error);
      return __FlyCreateElement(
        'div',
        {
          role: 'alert',
          'data-fly-runtime-error': 'true',
          'data-fly-error-kind': 'react',
          style: {
            padding: '16px',
            color: '#fca5a5',
            background: '#111827',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: '12px',
          },
        },
        errMsg,
      );
    }
    return this.props.children;
  }
}
`
  const wrapped = code.replace(
    /<App(?:\s+[^>]*)?\/>/,
    (match) => `<__FlyPreviewErrorBoundary>${match}</__FlyPreviewErrorBoundary>`,
  )
  return `${boundaryDecl}${wrapped}`
}

function isDirectCssStylesheetRequest(req: IncomingMessage | undefined, rawPath: string): boolean {
  const query = rawPath.includes('?') ? rawPath.slice(rawPath.indexOf('?') + 1) : ''
  if (/(?:^|&)direct(?:=|&|$)/.test(query)) {
    return true
  }
  if (!req) return false
  const secFetchDest = String(req.headers['sec-fetch-dest'] ?? '').toLowerCase()
  if (secFetchDest === 'style') return true
  const accept = String(req.headers.accept ?? '').toLowerCase()
  return accept.startsWith('text/css')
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
  private readonly repoProxies = new Map<string, URL>()

  private viteLoaded = false
  private viteProjectId: string | null = null
  private viteServer: ViteServerLike | null = null
  private viteOpQueue: Promise<void> = Promise.resolve()

  private enqueueViteOp<T>(op: () => Promise<T>): Promise<T> {
    const next = this.viteOpQueue.then(op, op)
    this.viteOpQueue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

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

    if (projectChanged) {
      const nextProxy = this.repoProxies.get(projectId)
      this.repoProxies.clear()
      if (nextProxy) {
        this.repoProxies.set(projectId, nextProxy)
      }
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
        this.dirToRecord.set(resolveRealOrNormalizedPath(entry.artboardDir), record)
      }
    }

    if (projectChanged || !hasAppRuntime) {
      void this.closeViteServer()
    } else if (this.viteServer && this.viteProjectId === projectId) {
      this.syncViteFsAllowList()
    }
  }

  setProjectAssetsDir(projectId: string, assetsDir: string): void {
    this.projectAssetsDirs.set(projectId, assetsDir)
  }

  updateProjectTokens(projectId: string, tokens: PlaceholderTokensInput): void {
    for (const record of this.pages.values()) {
      if (record.projectId !== projectId) continue
      record.tokens = tokens
      if (
        record.artifactTier === 'app-runtime' &&
        record.artboardDir &&
        this.viteServer &&
        this.viteProjectId === projectId
      ) {
        const clientGraph = this.viteServer.environments?.client?.moduleGraph
        const rootGraph = this.viteServer.moduleGraph
        const realAbDir = resolveRealOrNormalizedPath(record.artboardDir)
        for (const relCss of ['src/index.css', 'index.css', 'src/styles.css', 'src/app.css']) {
          const fullCss = resolveRealOrNormalizedPath(join(realAbDir, relCss))
          const mods = clientGraph?.getModulesByFile(fullCss) ?? rootGraph?.getModulesByFile(fullCss)
          if (mods) {
            for (const mod of mods) {
              clientGraph?.invalidateModule(mod)
              rootGraph?.invalidateModule(mod)
            }
          }
        }
      }
    }
  }

  registerRepoProxy(projectId: string, upstreamUrl: string): string {
    const parsed = assertLoopbackUpstreamUrl(upstreamUrl)
    const upstreamPort = Number(parsed.port || (parsed.protocol === 'ws:' ? 80 : 80))
    if (this.port > 0 && upstreamPort === this.port) {
      throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Upstream proxy port cannot target PreviewEngine itself`)
    }
    if (parsed.protocol === 'ws:') {
      parsed.protocol = 'http:'
    }
    this.repoProxies.set(projectId, parsed)
    return `/repo-preview/${projectId}/`
  }

  unregisterRepoProxy(projectId: string): void {
    this.repoProxies.delete(projectId)
  }

  getRepoProxyUrl(projectId: string): string | null {
    return this.repoProxies.get(projectId)?.origin ?? null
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
      this.dirToRecord.set(resolveRealOrNormalizedPath(record.artboardDir), record)
      if (this.viteServer) {
        this.syncViteFsAllowList()
      }
    }
  }

  getRawHtml(projectId: string, artboardId: string): string | null {
    return this.pages.get(this.key(projectId, artboardId))?.html ?? null
  }

  invalidateArtboardFiles(
    projectId: string,
    artboardId: string,
    relPaths?: string[],
    options?: { sendReload?: boolean },
  ): void {
    if (!this.viteServer || this.viteProjectId !== projectId) return
    const record = this.pages.get(this.key(projectId, artboardId))
    if (!record || record.artifactTier !== 'app-runtime' || !record.artboardDir) return
    const mg =
      this.viteServer.environments?.client?.moduleGraph ?? this.viteServer.moduleGraph
    if (!mg?.getModulesByFile || !mg.invalidateModule) return

    const realBase = resolveRealOrNormalizedPath(record.artboardDir)
    const fallbackRelPaths = collectArtboardRelativeFiles(realBase)
    const targetRelPaths =
      relPaths && relPaths.length > 0
        ? relPaths
        : fallbackRelPaths.length > 0
          ? fallbackRelPaths
          : ['index.html', 'src/App.tsx', 'src/main.tsx', 'src/index.css']
    const targets = targetRelPaths.map((rel) => resolve(realBase, rel))

    let invalidated = false
    for (const targetFile of targets) {
      const realTarget = resolveRealOrNormalizedPath(targetFile)
      if (!isPathWithin(realTarget, realBase)) continue
      const mods = mg.getModulesByFile(realTarget.replace(/\\/g, '/'))
      if (!mods) continue
      for (const mod of mods) {
        mg.invalidateModule(mod)
        invalidated = true
      }
    }
    if (invalidated && options?.sendReload !== false) {
      this.viteServer.ws?.send({ type: 'full-reload' })
    }
  }

  updateStaticArtboardHtml(projectId: string, artboardId: string, html: string): boolean {
    const record = this.pages.get(this.key(projectId, artboardId))
    if (!record) return false
    record.html = html
    return true
  }

  async notifyAppRuntimeFileUpdated(
    projectId: string,
    artboardId: string,
    relPath: string,
  ): Promise<boolean> {
    const record = this.pages.get(this.key(projectId, artboardId))
    if (!record || record.artifactTier !== 'app-runtime' || !record.artboardDir) {
      return false
    }
    if (!this.viteServer || this.viteProjectId !== projectId) {
      return false
    }
    const realArtboardDir = resolveRealOrNormalizedPath(record.artboardDir)
    const fullPath = resolveRealOrNormalizedPath(join(realArtboardDir, relPath))
    if (!isPathWithin(fullPath, realArtboardDir)) {
      return false
    }
    const viteFilePath = fullPath.replace(/\\/g, '/')
    const clientGraph = this.viteServer.environments?.client?.moduleGraph
    const rootGraph = this.viteServer.moduleGraph
    const mods = clientGraph?.getModulesByFile(viteFilePath) ?? rootGraph?.getModulesByFile(viteFilePath)
    if (mods) {
      for (const mod of mods) {
        clientGraph?.invalidateModule(mod)
        rootGraph?.invalidateModule(mod)
      }
    }
    if (relPath === 'index.html') {
      this.viteServer.ws?.send({ type: 'full-reload' })
      return true
    }
    this.viteServer.watcher?.emit('change', viteFilePath)
    return true
  }

  patchElementHtml(
    projectId: string,
    artboardId: string,
    loc: string,
    patch: ElementPatchValues,
  ): boolean {
    const k = this.key(projectId, artboardId)
    const record = this.pages.get(k)
    if (!record || !record.html) return false

    const res = patchHtmlSourceString({
      html: record.html,
      relPath: 'index.html',
      loc,
      patch,
    })
    if (!res.ok || res.afterContent === undefined) {
      return false
    }
    record.html = res.afterContent
    return true
  }

  async start(): Promise<string> {
    if (this.server) {
      return this.getBaseUrl()
    }

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    this.server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head)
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
    this.repoProxies.clear()
    await this.closeViteServer()
    if (!this.server) return
    await new Promise<void>((resolveClose, rejectClose) => {
      this.server?.close((err) => {
        if (err) rejectClose(err)
        else resolveClose()
      })
      this.server?.closeAllConnections?.()
    })
    this.server = null
    this.port = 0
  }

  private closeViteServer(): Promise<void> {
    return this.enqueueViteOp(async () => {
      const activeVite = this.viteServer
      this.viteServer = null
      this.viteProjectId = null
      if (activeVite) {
        try {
          await activeVite.close()
        } catch {
          // ignore close error on teardown
        }
      }
    })
  }

  private syncViteFsAllowList(): void {
    const allowList = this.viteServer?.config?.server?.fs?.allow
    if (!allowList) return
    for (const record of this.pages.values()) {
      if (record.artboardDir) {
        const resolvedDir = resolveRealOrNormalizedPath(record.artboardDir)
        const posixAllowDir = resolvedDir.replace(/\\/g, '/')
        if (!allowList.includes(posixAllowDir)) {
          allowList.push(posixAllowDir)
        }
        this.viteServer?.watcher?.add(resolvedDir)
      }
    }
  }

  private ensureViteServer(projectId: string): Promise<ViteServerLike> {
    if (this.viteServer && this.viteProjectId === projectId) {
      return Promise.resolve(this.viteServer)
    }

    return this.enqueueViteOp(async () => {
      if (this.viteServer && this.viteProjectId === projectId) {
        return this.viteServer
      }

      if (this.viteServer) {
        const prevVite = this.viteServer
        this.viteServer = null
        this.viteProjectId = null
        try {
          await prevVite.close()
        } catch {
          // ignore close error before switching Vite project
        }
      }

      if (this.activeProjectId !== projectId) {
        throw new Error('Preview project switched before Vite server initialization')
      }

      this.viteProjectId = projectId
      try {
        const server = await this.createViteServerForProject(projectId)
        if (this.activeProjectId !== projectId) {
          await server.close()
          this.viteProjectId = null
          throw new Error('Preview project switched while Vite server was initializing')
        }
        this.viteServer = server
        return server
      } catch (err) {
        if (this.viteProjectId === projectId && !this.viteServer) {
          this.viteProjectId = null
        }
        throw err
      }
    })
  }

  private findRecordForFile(filePath: string): InternalArtboardRecord | null {
    const cleanPath = resolveRealOrNormalizedPath(filePath.split('?')[0] ?? filePath)
    for (const [dirPath, record] of this.dirToRecord.entries()) {
      if (isPathWithin(cleanPath, dirPath)) {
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

    const artboardAllowDirs = new Set<string>(
      allowDirs.map((dir) => resolveRealOrNormalizedPath(dir).replace(/\\/g, '/')),
    )
    for (const record of this.pages.values()) {
      if (record.projectId === projectId && record.artboardDir) {
        artboardAllowDirs.add(resolveRealOrNormalizedPath(record.artboardDir).replace(/\\/g, '/'))
      }
    }

    const reactPluginFactory = reactPluginMod.default as unknown as () => unknown
    const tailwindPluginFactory = tailwindPluginMod.default as unknown as () => unknown

    const flyMpaPlugin = {
      name: 'fly-ui-artboard-mpa',
      enforce: 'pre' as const,
      resolveId: (id: string) => {
        if (!id.startsWith('/@fs/')) return null
        const rawTarget = id.slice('/@fs/'.length)
        const qIdx = rawTarget.indexOf('?')
        const rawFilePart = qIdx === -1 ? rawTarget : rawTarget.slice(0, qIdx)
        const queryPart = qIdx === -1 ? '' : rawTarget.slice(qIdx)
        let filePart = rawFilePart
        try {
          filePart = decodeURI(rawFilePart)
        } catch {
          // keep raw filePart if malformed
        }
        const normalizedFsPath = /^[A-Za-z]:\//.test(filePart) ? filePart : `/${filePart}`
        if (this.findRecordForFile(normalizedFsPath)) {
          return `${normalizedFsPath}${queryPart}`
        }
        return null
      },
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
            this.sendCompileErrorResponse(req, res, req.url ?? '', msg)
          })
        }
      },
      transform: (code: string, id: string) => {
        const cleanId = id.split('?')[0] ?? id
        if (!/\.(?:tsx|ts|jsx|js|css)$/i.test(cleanId)) return null
        const record = this.findRecordForFile(cleanId)
        if (!record) return null

        let nextCode = code
        if (
          record.artifactTier === 'app-runtime' &&
          record.artboardDir &&
          /\.(?:tsx|jsx)$/i.test(cleanId)
        ) {
          const realArtboardDir = resolveRealOrNormalizedPath(record.artboardDir)
          const realCleanId = resolveRealOrNormalizedPath(cleanId)
          const relPosixPath = relative(realArtboardDir, realCleanId).split(sep).join('/')
          if (relPosixPath && !relPosixPath.startsWith('..') && !posix.isAbsolute(relPosixPath)) {
            if (/^(?:src\/)?main\.[jt]sx$/i.test(relPosixPath)) {
              nextCode = injectPreviewErrorBoundaryIntoEntry(nextCode)
            } else {
              nextCode = instrumentJsxSource(nextCode, relPosixPath)
            }
          }
        }

        const sanitized = sanitizeSourceAssetReferences(nextCode, record.tokens)
        if (sanitized !== code) {
          return { code: sanitized, map: null }
        }
        return null
      },
      transformIndexHtml: (html: string, ctx: { originalUrl?: string }) => {
        const rawUrl = ctx.originalUrl ?? ''
        const pureCdpMode = isPureCdpObservationQuery(rawUrl)
        const m = /^\/artboard\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)/.exec(rawUrl)
        const artboardId = m?.[2] ?? 'artboard'
        const record = m ? this.pages.get(this.key(m[1], m[2])) : undefined

        let out = inlineLucideIconsInHtml(html)
        if (record) {
          out = injectProjectTokenStyleIntoHtml(out, record.tokens)
        }
        return pureCdpMode ? out : injectPreviewBridge(out, artboardId)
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

    const typedVite = viteServer as unknown as ViteServerLike
    if (artboardAllowDirs.size > 0) {
      typedVite.watcher?.add([...artboardAllowDirs])
    }
    return typedVite
  }

  private resolveArtboardSubpath(artboardDir: string, subpath: string): string | null {
    const cleanSub = subpath.replace(/^\/+/, '')
    if (!cleanSub || cleanSub.includes('..') || cleanSub.includes('\\')) {
      return null
    }
    let realBase: string
    try {
      realBase = realpathNativeSync(artboardDir)
    } catch {
      return null
    }
    const baseDir = resolve(artboardDir)
    const direct = resolve(baseDir, cleanSub)
    if (!isPathWithin(direct, realBase)) {
      return null
    }
    const resolveConfinedFile = (candidate: string): string | null => {
      try {
        const realCandidate = realpathNativeSync(candidate)
        if (!isPathWithin(realCandidate, realBase)) {
          return null
        }
        return statSync(realCandidate).isFile() ? realCandidate : null
      } catch {
        return null
      }
    }
    const directReal = resolveConfinedFile(direct)
    if (directReal) {
      return directReal
    }
    for (const ext of SCRIPT_EXTS) {
      const candidateReal = resolveConfinedFile(`${direct}${ext}`)
      if (candidateReal) {
        return candidateReal
      }
    }
    return null
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase()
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

    const proxyMatch = /^\/repo-preview\/([a-zA-Z0-9_-]+)(?:\/(.*))?$/.exec(pathname)
    if (proxyMatch) {
      const [, proxyProjectId, restRaw = ''] = proxyMatch
      if (!ALLOWED_PROXY_METHODS.has(method)) {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Method Not Allowed')
        return
      }
      if (this.activeProjectId !== null && proxyProjectId !== this.activeProjectId) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Repo Preview Not Found')
        return
      }
      const upstream = this.repoProxies.get(proxyProjectId)
      if (!upstream) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Repo Preview Not Found')
        return
      }
      const upstreamPath = `/${restRaw}${rawQuery}`
      await this.proxyHttpRequest(req, res, upstream, upstreamPath, proxyProjectId)
      return
    }

    const hasActiveAppVite = Boolean(
      this.viteServer && this.viteProjectId === this.activeProjectId,
    )

    const isKnownLocalRoute =
      pathname.startsWith('/assets/') ||
      pathname.startsWith('/__fly_assets/') ||
      pathname.startsWith('/artboard/')
    if (!isKnownLocalRoute && this.activeProjectId) {
      const activeProxy = this.repoProxies.get(this.activeProjectId)
      const referer = typeof req.headers.referer === 'string' ? req.headers.referer : ''
      const fromRepoProxy = referer.includes(`/repo-preview/${this.activeProjectId}`)
      if (activeProxy && (fromRepoProxy || !hasActiveAppVite)) {
        if (!ALLOWED_PROXY_METHODS.has(method)) {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Method Not Allowed')
          return
        }
        await this.proxyHttpRequest(req, res, activeProxy, rawUrl, this.activeProjectId)
        return
      }
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Method Not Allowed')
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
        const pureCdpMode = isPureCdpObservationQuery(rawQuery)
        if (record.artifactTier === 'app-runtime') {
          await this.serveAppRuntimeHtml(req, res, method, record, rawUrl, pureCdpMode)
          return
        }
        if (record.artifactTier === 'source-tree') {
          this.serveSourceTreeHtml(res, method, record)
          return
        }
        this.serveStaticHtml(res, method, record, pureCdpMode)
        return
      }

      if (restRaw === 'assets' || restRaw.startsWith('assets/')) {
        const assetFileName = restRaw.slice('assets/'.length)
        const fallbackPublicAssetsDir = record.artboardDir
          ? join(record.artboardDir, 'public', 'assets')
          : undefined
        this.serveConfinedProjectAsset(projectId, assetFileName, method, res, fallbackPublicAssetsDir)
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
    if (hasActiveAppVite && this.activeProjectId) {
      await this.delegateToViteMiddleware(req, res, this.activeProjectId, pathname)
      return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Artboard Not Found')
  }

  private serveConfinedProjectAsset(
    projectId: string,
    fileName: string,
    method: string,
    res: ServerResponse,
    fallbackAssetsDir?: string,
  ): void {
    if (this.activeProjectId !== null && projectId !== this.activeProjectId) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Asset Not Found')
      return
    }
    const assetsDir = this.projectAssetsDirs.get(projectId)
    let resolved: ReturnType<typeof resolveConfinedAssetFile> = assetsDir
      ? resolveConfinedAssetFile(assetsDir, fileName)
      : { ok: false, reason: 'not_found' }
    if (!resolved.ok && resolved.reason === 'not_found' && fallbackAssetsDir) {
      resolved = resolveConfinedAssetFile(fallbackAssetsDir, fileName)
    }
    if (!resolved.ok) {
      const status = resolved.reason === 'forbidden' ? 403 : 404
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(status === 403 ? 'Forbidden' : 'Asset Not Found')
      return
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
      return
    }
    res.end(readFileSync(resolved.realPath))
  }

  private tryServeProjectAsset(pathname: string, method: string, res: ServerResponse): boolean {
    const assetMatch = /^\/assets\/([a-zA-Z0-9_-]+)\/([^/]+)$/.exec(pathname)
    if (!assetMatch) return false

    const [, assetProjectId, fileName] = assetMatch
    this.serveConfinedProjectAsset(assetProjectId, fileName, method, res)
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

  private serveStaticHtml(
    res: ServerResponse,
    method: string,
    record: InternalArtboardRecord,
    pureCdpMode = false,
  ): void {
    const withLocators = instrumentHtmlSource(record.html, 'index.html')
    const withOfflineIcons = inlineLucideIconsInHtml(withLocators)
    const withTokens = injectProjectTokenStyleIntoHtml(withOfflineIcons, record.tokens)
    const finalHtml = pureCdpMode ? withTokens : injectPreviewBridge(withTokens, record.artboardId)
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
    res.end(finalHtml)
  }

  private async serveAppRuntimeHtml(
    _req: IncomingMessage,
    res: ServerResponse,
    method: string,
    record: InternalArtboardRecord,
    originalUrl: string,
    pureCdpMode = false,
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
      const pathnameOnly = originalUrl.split('?')[0] ?? ''
      const normalizedHtmlUrl = pathnameOnly.endsWith('.html')
        ? pathnameOnly
        : `${baseRoute}index.html`

      const normalizedHtml = normalizeAppRuntimeEntryPaths(rawHtml)
      const transformOriginalUrl = pureCdpMode ? `${baseRoute}?fly_cdp=1` : baseRoute
      const transformed = await vite.transformIndexHtml(
        normalizedHtmlUrl,
        normalizedHtml,
        transformOriginalUrl,
      )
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
      const errHtml = buildCompileErrorHtml(record.artboardId, message, 'index.html', pureCdpMode)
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

  private sendCompileErrorResponse(
    req: IncomingMessage | undefined,
    res: ServerResponse,
    rawPath: string,
    message: string,
  ): void {
    if (res.headersSent) return
    const reqPath = rawPath.split('?')[0] ?? ''
    const ext = extname(reqPath).toLowerCase()
    const normalizedSource = reqPath
      .replace(/^\/@fs\/.*?(?:artboards\/[^/]+\/|\/)(src\/.+|index\.html|index\.css)$/i, '$1')
      .replace(/^\/+/, '')
    if (ext === '.css') {
      if (isDirectCssStylesheetRequest(req, rawPath)) {
        res.writeHead(200, {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Fly-Compile-Error': '1',
        })
        res.end(
          `/* Fly-UI CSS compile error: ${message.replace(/\*\//g, () => '* /')} */\n:root { --fly-css-compile-error: ${JSON.stringify(message)}; --fly-css-compile-source: ${JSON.stringify(normalizedSource || 'src/index.css')}; }\n`,
        )
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Fly-Compile-Error': '1',
      })
      res.end(
        buildCompileErrorOverlayModule(message, {
          kind: 'css',
          sourceFile: normalizedSource || 'src/index.css',
        }),
      )
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Fly-Compile-Error': '1',
    })
    res.end(
      buildCompileErrorOverlayModule(message, {
        kind: 'compile',
        sourceFile: normalizedSource || undefined,
      }),
    )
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
            this.sendCompileErrorResponse(req, res, req.url ?? subpath, msg)
          } else if (!res.headersSent) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('Not Found')
          }
          resolveMiddleware()
        })
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.sendCompileErrorResponse(req, res, req.url ?? subpath, msg)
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

  private async proxyHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    upstream: URL,
    upstreamPath: string,
    projectId: string,
  ): Promise<void> {
    const cleanHostname = upstream.hostname.replace(/^\[|\]$/g, '')
    const targetPort = Number(upstream.port || 80)
    const method = (req.method ?? 'GET').toUpperCase()
    const proxyBasePath = `/repo-preview/${projectId}`

    const reqHeaders: http.OutgoingHttpHeaders = {}
    for (const [key, val] of Object.entries(req.headers)) {
      if (val === undefined) continue
      const lower = key.toLowerCase()
      if (lower === 'host' || lower === 'connection' || lower === 'accept-encoding') {
        continue
      }
      reqHeaders[key] = val
    }
    reqHeaders.host = upstream.host
    reqHeaders['accept-encoding'] = 'identity'
    reqHeaders.connection = 'close'

    await new Promise<void>((resolveProxy) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolveProxy()
      }

      const proxyReq = http.request(
        {
          hostname: cleanHostname,
          port: targetPort,
          path: upstreamPath.startsWith('/') ? upstreamPath : `/${upstreamPath}`,
          method,
          headers: reqHeaders,
          lookup: loopbackOnlyLookup,
        },
        (proxyRes) => {
          const contentType = String(proxyRes.headers['content-type'] ?? '').toLowerCase()
          const isHtml = contentType.includes('text/html') && method !== 'HEAD'
          const headers = sanitizeProxyResponseHeaders(
            proxyRes.headers,
            upstream.origin,
            proxyBasePath,
            isHtml,
          )

          if (!isHtml) {
            res.writeHead(proxyRes.statusCode ?? 200, headers)
            if (method === 'HEAD') {
              proxyRes.resume()
              res.end()
              done()
              return
            }
            proxyRes.pipe(res)
            proxyRes.on('end', done)
            proxyRes.on('error', done)
            return
          }

          const chunks: Buffer[] = []
          proxyRes.on('data', (chunk: Buffer) => chunks.push(chunk))
          proxyRes.on('end', () => {
            try {
              const rawBuf = Buffer.concat(chunks)
              const decompressed = decompressBodyIfNeeded(
                rawBuf,
                typeof proxyRes.headers['content-encoding'] === 'string'
                  ? proxyRes.headers['content-encoding']
                  : undefined,
              )
              const htmlWithBridge = injectPreviewBridge(
                decompressed.toString('utf8'),
                `repo-baseline-${projectId}`,
              )
              res.writeHead(proxyRes.statusCode ?? 200, {
                ...headers,
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
              })
              res.end(htmlWithBridge)
            } catch (err) {
              if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
                res.end(err instanceof Error ? err.message : 'Bad Gateway')
              }
            }
            done()
          })
          proxyRes.on('error', (err) => {
            if (!res.headersSent) {
              res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
              res.end(err.message)
            }
            done()
          })
        },
      )

      proxyReq.on('error', (err) => {
        const isSec = err.message.includes(ERROR_CODES.SECURITY_VIOLATION)
        if (!res.headersSent) {
          res.writeHead(isSec ? 403 : 502, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end(err.message)
        }
        done()
      })

      req.on('aborted', () => {
        proxyReq.destroy()
        done()
      })

      if (method === 'GET' || method === 'HEAD') {
        proxyReq.end()
      } else {
        req.pipe(proxyReq)
      }
    })
  }

  private handleUpgrade(req: IncomingMessage, clientSocket: Duplex, head: Buffer): void {
    const rawUrl = req.url ?? '/'
    const qIdx = rawUrl.indexOf('?')
    const rawPathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
    const rawQuery = qIdx === -1 ? '' : rawUrl.slice(qIdx)
    const proxyMatch = /^\/repo-preview\/([a-zA-Z0-9_-]+)(?:\/(.*))?$/.exec(rawPathname)

    let targetProjectId: string | null = null
    let upstreamPath = rawUrl

    if (proxyMatch) {
      targetProjectId = proxyMatch[1]
      upstreamPath = `/${proxyMatch[2] ?? ''}${rawQuery}`
    } else if (this.activeProjectId && this.repoProxies.has(this.activeProjectId)) {
      const referer = typeof req.headers.referer === 'string' ? req.headers.referer : ''
      const fromRepoProxy = referer.includes(`/repo-preview/${this.activeProjectId}`)
      const hasActiveAppVite = Boolean(
        this.viteServer && this.viteProjectId === this.activeProjectId,
      )
      const protocol = String(req.headers['sec-websocket-protocol'] ?? '')
      const isViteHmrPath =
        hasActiveAppVite &&
        rawPathname === '/' &&
        (protocol === 'vite-hmr' || protocol === 'vite-ping')
      const reqToken = new URLSearchParams(rawQuery.replace(/^\?/, '')).get('token')
      const appViteToken = this.viteServer?.config?.webSocketToken
      const matchesAppVite =
        isViteHmrPath && (!appViteToken || !reqToken || reqToken === appViteToken)

      if (fromRepoProxy || !hasActiveAppVite || !matchesAppVite) {
        targetProjectId = this.activeProjectId
        upstreamPath = rawUrl
      }
    }

    if (!targetProjectId) {
      return
    }

    if (this.activeProjectId !== null && targetProjectId !== this.activeProjectId) {
      clientSocket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      clientSocket.destroy()
      return
    }

    const upstream = this.repoProxies.get(targetProjectId)
    if (!upstream) {
      clientSocket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      clientSocket.destroy()
      return
    }

    const cleanHostname = upstream.hostname.replace(/^\[|\]$/g, '')
    const targetPort = Number(upstream.port || 80)
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: upstream.host }

    const proxyReq = http.request({
      hostname: cleanHostname,
      port: targetPort,
      path: upstreamPath.startsWith('/') ? upstreamPath : `/${upstreamPath}`,
      method: 'GET',
      headers,
      lookup: loopbackOnlyLookup,
    })

    proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
      const statusCode = proxyRes.statusCode ?? 101
      const statusMessage = proxyRes.statusMessage || 'Switching Protocols'
      let rawResponse = `HTTP/1.1 ${statusCode} ${statusMessage}\r\n`
      for (const [k, v] of Object.entries(proxyRes.headers)) {
        if (v === undefined) continue
        if (Array.isArray(v)) {
          for (const item of v) {
            rawResponse += `${k}: ${item}\r\n`
          }
        } else {
          rawResponse += `${k}: ${v}\r\n`
        }
      }
      rawResponse += '\r\n'
      clientSocket.write(rawResponse)
      if (proxyHead.length > 0) {
        clientSocket.write(proxyHead)
      }
      if (head.length > 0) {
        proxySocket.write(head)
      }
      proxySocket.pipe(clientSocket)
      clientSocket.pipe(proxySocket)

      const teardown = () => {
        proxySocket.destroy()
        clientSocket.destroy()
      }
      proxySocket.on('error', teardown)
      clientSocket.on('error', teardown)
      proxySocket.on('end', () => clientSocket.destroy())
      clientSocket.on('end', () => proxySocket.destroy())
      proxySocket.on('close', () => clientSocket.destroy())
      clientSocket.on('close', () => proxySocket.destroy())
    })

    proxyReq.on('response', (proxyRes) => {
      proxyRes.resume()
      clientSocket.write(`HTTP/1.1 ${proxyRes.statusCode ?? 502} Bad Gateway\r\n\r\n`)
      clientSocket.destroy()
    })

    proxyReq.on('error', () => {
      clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n')
      clientSocket.destroy()
    })

    proxyReq.end()
  }
}

export { posix }
