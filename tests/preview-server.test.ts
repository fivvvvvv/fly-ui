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

  it('binds exclusively to 127.0.0.1 and injects fly-preview-bridge on HTTP serve only', async () => {
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    const res = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')

    const servedHtml = await res.text()
    expect(servedHtml).toContain('data-fly-bridge="true"')
    expect(servedHtml).toContain('Kino Studio')

    // Raw HTML remains clean without preview bridge residue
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
    // URL normalization or explicit traversal check blocks non-matching paths
    expect([403, 404]).toContain(traversalRes.status)

    const missingRes = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/nonexistent/`)
    expect(missingRes.status).toBe(404)
  })

  it('updates in-memory element text via patchElementHtml safely', async () => {
    const ok = server.patchElementHtml(DEMO_PROJECT_ID, 'ab-v1', 'Hero.tsx:26:6', {
      text: '精密音频制作 <script>alert(1)</script>',
    })
    expect(ok).toBe(true)

    const res = await fetch(`${baseUrl}/artboard/${DEMO_PROJECT_ID}/ab-v1/`)
    const html = await res.text()
    expect(html).toContain('精密音频制作 &lt;script&gt;alert(1)&lt;/script&gt;')
  })
})
