import { readFileSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolveConfinedAssetFile } from '../assets/assetValidation'
import { inlineLucideIconsInHtml, resolveLucideIconSvg } from '../assets/lucideIconResolver'
import { injectPreviewBridge } from './flyPreviewBridge'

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

export interface RegisteredArtboardHtml {
  projectId: string
  artboardId: string
  html: string
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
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

/**
 * Local loopback-only HTTP server (127.0.0.1:<port>) serving isolated static
 * Artboard previews with lightweight fly-preview-bridge injection.
 */
export class StaticPreviewServer {
  private server: http.Server | null = null
  private port = 0
  private activeProjectId: string | null = null
  private readonly pages = new Map<string, string>()
  private readonly projectAssetsDirs = new Map<string, string>()

  private key(projectId: string, artboardId: string): string {
    return `${projectId}/${artboardId}`
  }

  activateProject(
    projectId: string,
    entries: Array<{ artboardId: string; html: string }>,
    options?: { assetsDir?: string },
  ): void {
    this.activeProjectId = projectId
    this.pages.clear()
    const preservedAssetsDir = this.projectAssetsDirs.get(projectId)
    this.projectAssetsDirs.clear()
    if (options?.assetsDir) {
      this.projectAssetsDirs.set(projectId, options.assetsDir)
    } else if (preservedAssetsDir) {
      this.projectAssetsDirs.set(projectId, preservedAssetsDir)
    }
    for (const entry of entries) {
      this.pages.set(this.key(projectId, entry.artboardId), entry.html)
    }
  }

  setProjectAssetsDir(projectId: string, assetsDir: string): void {
    this.projectAssetsDirs.set(projectId, assetsDir)
  }

  registerArtboard(entry: RegisteredArtboardHtml): void {
    this.pages.set(this.key(entry.projectId, entry.artboardId), entry.html)
  }

  getRawHtml(projectId: string, artboardId: string): string | null {
    return this.pages.get(this.key(projectId, artboardId)) ?? null
  }

  patchElementHtml(
    projectId: string,
    artboardId: string,
    loc: string,
    patch: { text?: string },
  ): boolean {
    const k = this.key(projectId, artboardId)
    const html = this.pages.get(k)
    if (!html) return false

    const span = findElementInnerSpan(html, loc)
    if (!span) return false
    if (typeof patch.text !== 'string') {
      return true
    }

    const innerHtml = html.slice(span.innerStart, span.innerEnd)
    const editableRegex = /(<span class="editable-text">)([\s\S]*?)(<\/span>)/
    if (!editableRegex.test(innerHtml)) {
      return false
    }

    const sanitized = escapeHtmlText(patch.text)
    // Function replacer prevents $-pattern injection ($1, $', $&, $$)
    const patchedInner = innerHtml.replace(
      editableRegex,
      (_match, open: string, _old: string, close: string) => `${open}${sanitized}${close}`,
    )
    const updated = `${html.slice(0, span.innerStart)}${patchedInner}${html.slice(span.innerEnd)}`
    this.pages.set(k, updated)
    return true
  }

  async start(): Promise<string> {
    if (this.server) {
      return this.getBaseUrl()
    }

    this.server = http.createServer((req, res) => this.handleRequest(req, res))

    await new Promise<void>((resolve, reject) => {
      if (!this.server) return reject(new Error('Server not created'))
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server?.address() as AddressInfo | null
        if (!addr) {
          reject(new Error('Failed to bind preview server address'))
          return
        }
        this.port = addr.port
        resolve()
      })
    })

    return this.getBaseUrl()
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async stop(): Promise<void> {
    if (!this.server) return
    await new Promise<void>((resolve, reject) => {
      this.server?.close((err) => {
        if (err) reject(err)
        else resolve()
      })
    })
    this.server = null
    this.port = 0
  }

  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const method = (req.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Method Not Allowed')
      return
    }

    const rawUrl = req.url ?? '/'
    const rawPathname = rawUrl.split('?')[0] ?? '/'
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

    const assetMatch = /^\/assets\/([a-zA-Z0-9_-]+)\/([^/]+)$/.exec(pathname)
    if (assetMatch) {
      const [, assetProjectId, fileName] = assetMatch
      if (this.activeProjectId !== null && assetProjectId !== this.activeProjectId) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Asset Not Found')
        return
      }
      const assetsDir = this.projectAssetsDirs.get(assetProjectId)
      if (!assetsDir) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Asset Not Found')
        return
      }
      const resolved = resolveConfinedAssetFile(assetsDir, fileName)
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
      return
    }

    const lucideMatch = /^\/__fly_assets\/lucide\/([a-zA-Z0-9_-]+)\.svg$/.exec(pathname)
    if (lucideMatch) {
      const resolved = resolveLucideIconSvg(lucideMatch[1])
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      })
      if (method === 'HEAD') {
        res.end()
        return
      }
      res.end(resolved.svg)
      return
    }

    const match = /^\/artboard\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)(?:\/(?:index\.html)?)?$/.exec(
      pathname,
    )
    if (!match) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Artboard Not Found')
      return
    }

    const [, projectId, artboardId] = match
    if (this.activeProjectId !== null && projectId !== this.activeProjectId) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Artboard Not Found')
      return
    }
    const rawHtml = this.pages.get(this.key(projectId, artboardId))
    if (!rawHtml) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Artboard Not Found')
      return
    }

    const withOfflineIcons = inlineLucideIconsInHtml(rawHtml)
    const instrumented = injectPreviewBridge(withOfflineIcons, artboardId)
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
}
