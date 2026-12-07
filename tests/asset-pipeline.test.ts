import { describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import { mergeProjectTokens } from '@shared/utils/workbenchMath'
import { assembleArtboardItem } from '@main/agent/artifactAssembler'
import {
  sanitizeAppRuntimeHtml,
  sanitizeSelfContainedHtml,
  sanitizeSourceAssetReferences,
} from '@main/agent/htmlSanitizer'
import { renderSourceTreeHtml } from '@main/preview/sourceTreeRenderer'
import {
  inlineLucideIconsInHtml,
  resolveLucideIconSvg,
} from '@main/assets/lucideIconResolver'
import {
  buildTokenVectorPlaceholderDataUri,
  buildTokenVectorPlaceholderSvg,
} from '@main/assets/vectorPlaceholder'

describe('Asset Pipeline — Offline Lucide Icon Resolver & Sanitization', () => {
  it('resolves bundled lucide-react icons (direct, PascalCase, alias) and falls back cleanly for unknown names', () => {
    const sparkles = resolveLucideIconSvg('sparkles')
    expect(sparkles.isFallback).toBe(false)
    expect(sparkles.svg).toContain('<svg')
    expect(sparkles.svg).toContain('viewBox="0 0 24 24"')
    expect(sparkles.svg).toContain('<path')
    expect(sparkles.svg).toContain('M11.017 2.814')

    const arrowRight = resolveLucideIconSvg('ArrowRight')
    expect(arrowRight.isFallback).toBe(false)
    expect(arrowRight.svg).toContain('M5 12h14')

    const aliased = resolveLucideIconSvg('alarm-check')
    expect(aliased.isFallback).toBe(false)
    expect(aliased.svg).toContain('<svg')

    const fallback = resolveLucideIconSvg('nonexistent-made-up-icon')
    expect(fallback.isFallback).toBe(true)
    expect(fallback.svg).toContain('<svg')
    expect(fallback.svg).toContain('data-lucide-fallback="true"')
    expect(fallback.svg).toContain('<rect')
  })

  it('inlines <i data-lucide="..."> and <fly-icon name="..."> tags in HTML while preserving class and size attributes', () => {
    const input = [
      '<button class="cta">',
      '  <i data-lucide="sparkles" class="icon-sm"></i>',
      '  <fly-icon name="arrow-right" width="18" height="18" />',
      '  <i data-lucide="missing-icon-xyz"></i>',
      '</button>',
    ].join('\n')

    const output = inlineLucideIconsInHtml(input)
    expect(output).not.toContain('data-lucide="sparkles"')
    expect(output).not.toContain('<fly-icon')
    expect(output).not.toContain('<i ')
    expect(output).toContain('class="icon-sm"')
    expect(output).toContain('width="18"')
    expect(output).toContain('height="18"')
    expect(output).toContain('M11.017 2.814')
    expect(output).toContain('M5 12h14')
    expect(output).toContain('data-lucide-fallback="true"')
  })

  it('builds Project-Tokens-linked geometric vector placeholder SVGs & safe CSS/HTML data URIs', () => {
    const tokens = mergeProjectTokens(DEFAULT_PROJECT_TOKENS, {
      accent: '#EA580C',
      radius: 16,
      colors: {
        accent: '#EA580C',
        background: '#111216',
        surface: '#1A1C24',
        border: '#2D303E',
      },
    })

    const svg = buildTokenVectorPlaceholderSvg(tokens, {
      width: 720,
      height: 420,
      label: 'Audio Rig <Preview>',
    })
    expect(svg).toContain('width="720"')
    expect(svg).toContain('height="420"')
    expect(svg).toContain('#EA580C')
    expect(svg).toContain('#1A1C24')
    expect(svg).toContain('rx="16"')
    expect(svg).toContain('<linearGradient')
    expect(svg).toContain('Audio Rig &lt;Preview&gt;')

    const dataUri = buildTokenVectorPlaceholderDataUri(tokens, { width: 400, height: 300 })
    expect(dataUri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
    expect(dataUri).not.toContain('(')
    expect(dataUri).not.toContain(')')
    expect(dataUri).not.toContain("'")
    expect(dataUri).not.toContain('"')
    const decoded = decodeURIComponent(dataUri.replace('data:image/svg+xml;charset=utf-8,', ''))
    expect(decoded).toContain('#EA580C')
    expect(decoded).toContain('width="400"')
  })

  it('sanitizes HTML external images, CSS url(http://...), and inline Lucide icons while preserving local/data images', () => {
    const tokens = mergeProjectTokens(DEFAULT_PROJECT_TOKENS, {
      accent: '#0D9488',
      radius: 12,
    })

    const rawHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <script src="https://cdn.example.com/tracker.js"></script>
          <link rel="stylesheet" href="https://fonts.example.com/css2" />
          <style>
            @import url("https://cdn.example.com/base.css");
            .hero { background-image: url("https://images.example.com/hero.jpg"); }
            .local-bg { background-image: url("/assets/proj-1/bg.png"); }
          </style>
        </head>
        <body>
          <main style="background-image: url('http://cdn.example.com/texture.png')">
            <i data-lucide="sparkles"></i>
            <img src="https://cdn.example.com/cover.webp" width="640" height="360" alt="Studio Cover" />
            <img src="data:image/png;base64,AAAA" alt="Inline" />
            <img src="/assets/proj-1/photo.png" alt="Local Asset" />
            <img src="./thumb.jpg" alt="Relative Asset" />
          </main>
        </body>
      </html>
    `

    const sanitized = sanitizeSelfContainedHtml(rawHtml, tokens)
    expect(sanitized).not.toContain('https://cdn.example.com')
    expect(sanitized).not.toContain('https://fonts.example.com')
    expect(sanitized).not.toContain('https://images.example.com')
    expect(sanitized).not.toContain('http://cdn.example.com')
    expect(sanitized).not.toContain('120\' height=\'80\'')
    expect(sanitized).not.toContain('%23e2e8f0')
    // Preserves data:, /assets/, and relative paths
    expect(sanitized).toContain('src="data:image/png;base64,AAAA"')
    expect(sanitized).toContain('src="/assets/proj-1/photo.png"')
    expect(sanitized).toContain('src="./thumb.jpg"')
    expect(sanitized).toContain('url("/assets/proj-1/bg.png")')
    // Inlines Lucide SVG
    expect(sanitized).toContain('M11.017 2.814')
    // Replaced external images carry Token accent
    expect(sanitized).toContain(encodeURIComponent('#0D9488'))
    expect(sanitized).toContain('width%3D%22640%22')
  })

  it('sanitizes JSX and CSS external image URLs with Token vector placeholders while keeping links and local assets intact', () => {
    const tokens = mergeProjectTokens(DEFAULT_PROJECT_TOKENS, {
      accent: '#2563EB',
      radius: 10,
    })

    const jsxInput = `
      export function HeroCard() {
        return (
          <section style={{ backgroundImage: "url('https://cdn.example.com/bg.png')" }}>
            <img src="https://cdn.example.com/hero.png" width={720} height={400} alt="Main Visual" />
            <img src={'https://cdn.example.com/avatar.jpg'} alt="Avatar" />
            <img src="/assets/proj-1/real.png" alt="Local" />
            <a href="https://docs.example.com">Read Docs</a>
          </section>
        )
      }
    `
    const cleanJsx = sanitizeSourceAssetReferences(jsxInput, tokens)
    expect(cleanJsx).not.toContain('https://cdn.example.com')
    expect(cleanJsx).toContain('src="/assets/proj-1/real.png"')
    expect(cleanJsx).toContain('href="https://docs.example.com"')
    expect(cleanJsx).toContain('data:image/svg+xml;charset=utf-8,')
    expect(cleanJsx).toContain(encodeURIComponent('#2563EB'))

    const cssInput = `
      @import url('https://cdn.example.com/reset.css');
      .banner { background: url(https://cdn.example.com/banner.webp) no-repeat center; }
      .local { background: url(/assets/proj-1/pattern.svg); }
    `
    const cleanCss = sanitizeSourceAssetReferences(cssInput, tokens)
    expect(cleanCss).not.toContain('https://cdn.example.com')
    expect(cleanCss).toContain('url(/assets/proj-1/pattern.svg)')
    expect(cleanCss).toContain('data:image/svg+xml;charset=utf-8,')
  })

  it('sanitizes JSX image prop attributes and image-extension URL literals while preserving xmlns and href links', () => {
    const tokens = mergeProjectTokens(DEFAULT_PROJECT_TOKENS, {
      accent: '#0D9488',
      radius: 12,
    })

    const jsxInput = `
      const gallery = [
        { title: 'Cover', url: 'https://cdn.example.com/cover.webp?size=lg' },
        { title: 'Photo', path: "https://cdn.example.com/shot.JPG" },
        { title: 'Icon', icon: \`https://cdn.example.com/badge.svg#main\` },
      ]
      export function ProfileCard() {
        return (
          <div data-api="https://api.example.com/v1/users">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /></svg>
            <Avatar avatar="https://cdn.example.com/u/42" />
            <Media imageUrl={"https://cdn.example.com/media/item?id=9"} />
            <video poster={'https://cdn.example.com/poster-frame'} />
            <Card coverUrl={\`https://cdn.example.com/banner-image\`} />
            <img src="/assets/proj-1/local.png" alt="Local" />
            <a href="https://docs.example.com/guide">Docs</a>
          </div>
        )
      }
    `

    const clean = sanitizeSourceAssetReferences(jsxInput, tokens)
    expect(clean).not.toContain('https://cdn.example.com')
    expect(clean).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(clean).toContain('href="https://docs.example.com/guide"')
    expect(clean).toContain('data-api="https://api.example.com/v1/users"')
    expect(clean).toContain('src="/assets/proj-1/local.png"')
    expect(clean).toContain('avatar="data:image/svg+xml;charset=utf-8,')
    expect(clean).toContain('imageUrl={"data:image/svg+xml;charset=utf-8,')
    expect(clean).toContain("poster={'data:image/svg+xml;charset=utf-8,")
    expect(clean).toContain('coverUrl={`data:image/svg+xml;charset=utf-8,')
    expect(clean).toContain(encodeURIComponent('#0D9488'))
  })

  it('prevents </style> breakout and $ replacement-pattern injection across HTML/CSS token injection and source-tree rendering', () => {
    const evilTokens = mergeProjectTokens(DEFAULT_PROJECT_TOKENS, {
      accent: '#2563EB',
      radius: 10,
      fontFamily: "Inter$' $1; } </style><script>window.__pwn=1</script><style>",
    })

    const staticHtml = sanitizeSelfContainedHtml(
      '<html><head><title>Test</title></head><body><h1>Hi</h1></body></html>',
      evilTokens,
    )
    expect(staticHtml).not.toContain('<script>window.__pwn=1</script>')
    expect(staticHtml).not.toContain('</style><script>')
    expect(staticHtml).not.toContain('<title>Test</title></head><body><h1>Hi</h1></body></html></head>')

    const runtimeHtml = sanitizeAppRuntimeHtml(
      '<html><head><title>App</title></head><body><div id="root"></div></body></html>',
      evilTokens,
    )
    expect(runtimeHtml).not.toContain('<script>window.__pwn=1</script>')
    expect(runtimeHtml).not.toContain('</style><script>')

    const assembled = assembleArtboardItem(
      {
        title: 'Runtime',
        artifactTier: 'app-runtime',
        files: {
          'index.html': '<html><head><title>App</title></head><body><div id="root"></div></body></html>',
          'src/index.css':
            ':root { --proj-accent: #000000; --proj-font: sans-serif; }\nbody { color: #111; }',
          'src/App.tsx': 'export default function App() { return <div>Safe</div> }',
        },
      },
      0,
      evilTokens,
    )
    expect(assembled.files?.['src/index.css']).not.toContain('body { color: #111; }body { color: #111; }')
    expect(assembled.files?.['src/index.css']).not.toContain('</style>')
    expect(assembled.files?.['src/index.css']).not.toContain('<script>')

    const sourceTreeHtml = renderSourceTreeHtml({
      artboardId: 'ab-src',
      tokens: evilTokens,
    })
    expect(sourceTreeHtml).not.toContain('<script>window.__pwn=1</script>')
    expect(sourceTreeHtml).not.toContain('</style><script>')
  })
})
