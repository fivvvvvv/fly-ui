import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { injectPreviewBridge } from './flyPreviewBridge'

export interface RegisteredArtboardHtml {
  projectId: string
  artboardId: string
  html: string
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Local loopback-only HTTP server (127.0.0.1:<port>) serving isolated static
 * Artboard previews with lightweight fly-preview-bridge injection.
 */
export class StaticPreviewServer {
  private server: http.Server | null = null
  private port = 0
  private readonly pages = new Map<string, string>()

  private key(projectId: string, artboardId: string): string {
    return `${projectId}/${artboardId}`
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
    if (typeof patch.text !== 'string') {
      return html.includes(`data-fly-loc="${loc}"`)
    }

    const escapedLoc = loc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const regex = new RegExp(
      `(data-fly-loc="${escapedLoc}"[^>]*>[\\s\\S]*?<span class="editable-text">)([\\s\\S]*?)(<\\/span>)`,
    )
    if (!regex.test(html)) {
      return false
    }

    const sanitized = escapeHtmlText(patch.text)
    // Function replacer prevents $-pattern injection ($1, $', $&, $$)
    const updated = html.replace(
      regex,
      (_match, open: string, _old: string, close: string) => `${open}${sanitized}${close}`,
    )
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
    const pathname = rawUrl.split('?')[0] ?? '/'
    if (pathname.includes('..')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden')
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
    const rawHtml = this.pages.get(this.key(projectId, artboardId))
    if (!rawHtml) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Artboard Not Found')
      return
    }

    const instrumented = injectPreviewBridge(rawHtml, artboardId)
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })

    if (method === 'HEAD') {
      res.end()
      return
    }
    res.end(instrumented)
  }
}
