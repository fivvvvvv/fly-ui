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
    const payload = `Price $1 & $' $$ <script>alert(1)</script>`
    const ok = server.patchElementHtml(DEMO_PROJECT_ID, 'ab-v1', 'Hero.tsx:26:6', {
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

  it('never patches across element boundaries when target data-fly-loc lacks .editable-text', async () => {
    const patchedDynamic = server.patchElementHtml(DEMO_PROJECT_ID, 'ab-v1', 'Hero.tsx:52:6', {
      text: 'HIJACKED_NEXT_ELEMENT',
    })
    expect(patchedDynamic).toBe(false)

    const res = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
    const html = await res.text()
    expect(html).not.toContain('HIJACKED_NEXT_ELEMENT')
    expect(html).toContain('0.8 ms')
  })
})
