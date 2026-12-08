import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDemoArtboards, DEMO_PROJECT_ID } from '@main/demo/demoProject'
import { StaticPreviewServer } from '@main/preview/staticPreviewServer'

describe('StaticPreviewServer (127.0.0.1 Isolated Artboard Preview)', () => {
  let server: StaticPreviewServer
  let baseUrl: string

  beforeEach(async () => {
    server = new StaticPreviewServer()
    for (const bundle of createDemoArtboards(DEMO_PROJECT_ID)) {
      server.registerArtboard({
        projectId: DEMO_PROJECT_ID,
        artboardId: bundle.artboard.id,
        html: bundle.html,
      })
    }
    baseUrl = await server.start()
  })

  afterEach(async () => {
    await server.stop()
  })

  it('binds exclusively to 127.0.0.1 and injects secure fly-preview-bridge on HTTP serve only', async () => {
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    const res = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const csp = res.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("img-src 'self' data: blob:")
    expect(csp).toContain("script-src 'self' 'unsafe-inline'")

    const servedHtml = await res.text()
    expect(servedHtml).toContain('data-fly-bridge="true"')
    expect(servedHtml).toContain('e.source !== window.parent')
    expect(servedHtml).toContain('Kino Studio')

    const rawHtml = server.getRawHtml(DEMO_PROJECT_ID, 'ab-v1')
    expect(rawHtml).not.toBeNull()
    expect(rawHtml).not.toContain('data-fly-bridge="true"')
  })

  it('enforces method allowlist, rejects traversal and unknown artboards', async () => {
    const postRes = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`, {
      method: 'POST',
    })
    expect(postRes.status).toBe(405)

    const traversalRes = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/../secret`)
    expect([403, 404]).toContain(traversalRes.status)

    const missingRes = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/nonexistent/`)
    expect(missingRes.status).toBe(404)
  })

  it('escapes &, <, > and $-patterns safely in patchElementHtml and returns false for unknown loc', async () => {
    const initialRes = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
    const initialHtml = await initialRes.text()
    const h1LocMatch = /<h1[^>]*data-fly-loc="(index\.html:\d+:\d+)"/.exec(initialHtml)
    expect(h1LocMatch).not.toBeNull()
    const h1Loc = h1LocMatch![1]

    const payload = `Price $1 & $' $$ <script>alert(1)</script>`
    const ok = server.patchElementHtml(DEMO_PROJECT_ID, 'ab-v1', h1Loc, {
      text: payload,
    })
    expect(ok).toBe(true)

    const res = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
    const html = await res.text()
    expect(html).toContain(
      `Price $1 &amp; $' $$ &lt;script&gt;alert(1)&lt;/script&gt;`,
    )
    expect(html).not.toContain('<script>alert(1)</script>')

    const missing = server.patchElementHtml(DEMO_PROJECT_ID, 'ab-v1', 'Nonexistent.tsx:99:1', {
      text: 'should fail',
    })
    expect(missing).toBe(false)
  })

  it('never patches dynamic elements or across element boundaries when legacy data-fly-loc lacks .editable-text', async () => {
    const initialRes = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
    const initialHtml = await initialRes.text()
    const dynLocMatch = /data-el-kind="dynamic"[^>]*data-fly-loc="(index\.html:\d+:\d+)"|data-fly-loc="(index\.html:\d+:\d+)"[^>]*data-el-kind="dynamic"/.exec(
      initialHtml,
    )
    expect(dynLocMatch).not.toBeNull()
    const dynLoc = (dynLocMatch![1] ?? dynLocMatch![2])!

    const patchedDynamic = server.patchElementHtml(DEMO_PROJECT_ID, 'ab-v1', dynLoc, {
      text: 'HIJACKED_NEXT_ELEMENT',
    })
    expect(patchedDynamic).toBe(false)

    server.registerArtboard({
      projectId: DEMO_PROJECT_ID,
      artboardId: 'ab-legacy-compat',
      html: '<!DOCTYPE html><html><body><div data-fly-loc="Hero.tsx:52:6" data-el-kind="dynamic">Dynamic</div><div><span class="editable-text">0.8 ms</span></div></body></html>',
    })
    expect(
      server.patchElementHtml(DEMO_PROJECT_ID, 'ab-legacy-compat', 'Hero.tsx:52:6', {
        text: 'HIJACKED_NEXT_ELEMENT',
      }),
    ).toBe(false)

    const res = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-legacy-compat/`)
    const html = await res.text()
    expect(html).not.toContain('HIJACKED_NEXT_ELEMENT')
    expect(html).toContain('0.8 ms')
  })

  it('isolates served artboards to the active project when activateProject switches projects', async () => {
    server.activateProject('proj-a', [
      { artboardId: 'ab-v1', html: '<html><body><h1>Proj A</h1></body></html>' },
    ])
    const resA1 = await fetch(`${baseUrl}/artboard/proj-a/ab-v1/`)
    expect(resA1.status).toBe(200)
    expect(await resA1.text()).toContain('Proj A')

    const resDemo = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
    expect(resDemo.status).toBe(404)

    server.activateProject('proj-b', [
      { artboardId: 'ab-v1', html: '<html><body><h1>Proj B</h1></body></html>' },
    ])
    const resB = await fetch(`${baseUrl}/artboard/proj-b/ab-v1/`)
    expect(resB.status).toBe(200)
    expect(await resB.text()).toContain('Proj B')

    const resA2 = await fetch(`${baseUrl}/artboard/proj-a/ab-v1/`)
    expect(resA2.status).toBe(404)
  })

  it('serves bundled Lucide icons at /__fly_assets/lucide/<name>.svg with graceful vector fallback', async () => {
    const res = await fetch(`${baseUrl}/__fly_assets/lucide/sparkles.svg`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/svg+xml')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const svg = await res.text()
    expect(svg).toContain('<svg')
    expect(svg).toContain('M11.017 2.814')

    const fallbackRes = await fetch(`${baseUrl}/__fly_assets/lucide/nonexistent-icon-name.svg`)
    expect(fallbackRes.status).toBe(200)
    expect(fallbackRes.headers.get('content-type')).toContain('image/svg+xml')
    const fallbackSvg = await fallbackRes.text()
    expect(fallbackSvg).toContain('<svg')
    expect(fallbackSvg).toContain('data-lucide-fallback="true"')

    const traversalRes = await fetch(`${baseUrl}/__fly_assets/lucide/../../secret.svg`)
    expect([403, 404]).toContain(traversalRes.status)
  })

  it('serves project-isolated local assets at /assets/<projectId>/<file> and blocks symlink escapes & traversal', async () => {
    const tempAssetsRoot = mkdtempSync(join(tmpdir(), 'fly-ui-preview-assets-'))
    const projAAssets = join(tempAssetsRoot, 'proj-a-assets')
    const outsideDir = join(tempAssetsRoot, 'outside')
    mkdirSync(projAAssets, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    writeFileSync(join(projAAssets, 'banner.png'), pngBytes)
    writeFileSync(join(projAAssets, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    writeFileSync(join(outsideDir, 'secret.png'), pngBytes)
    symlinkSync(join(outsideDir, 'secret.png'), join(projAAssets, 'escaped.png'))

    server.activateProject(
      'proj-a',
      [{ artboardId: 'ab-v1', html: '<html><body><h1>Assets</h1></body></html>' }],
      { assetsDir: projAAssets },
    )

    const pngRes = await fetch(`${baseUrl}/assets/proj-a/banner.png`)
    expect(pngRes.status).toBe(200)
    expect(pngRes.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await pngRes.arrayBuffer()).equals(pngBytes)).toBe(true)

    const svgRes = await fetch(`${baseUrl}/assets/proj-a/logo.svg`)
    expect(svgRes.status).toBe(200)
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml')

    // Symlink escaping assetsDir must be blocked with 403
    const symlinkRes = await fetch(`${baseUrl}/assets/proj-a/escaped.png`)
    expect(symlinkRes.status).toBe(403)

    // Path traversal blocked
    const travRes = await fetch(`${baseUrl}/assets/proj-a/%2e%2e%2fsecret.png`)
    expect(travRes.status).toBe(403)

    // Wrong project isolated with 404
    const otherProjRes = await fetch(`${baseUrl}/assets/proj-other/banner.png`)
    expect(otherProjRes.status).toBe(404)

    rmSync(tempAssetsRoot, { recursive: true, force: true })
  })
})
