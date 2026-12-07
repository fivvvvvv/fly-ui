import { inlineLucideIconsInHtml } from '../assets/lucideIconResolver'
import {
  buildTokenVectorPlaceholderDataUri,
  type PlaceholderTokensInput,
} from '../assets/vectorPlaceholder'

function extractImgTagContext(tagText: string): {
  width?: number
  height?: number
  label?: string
} {
  const widthMatch = /\bwidth\s*=\s*(?:\{\s*(\d+)\s*\}|["'](\d+)(?:px)?["'])/i.exec(tagText)
  const heightMatch = /\bheight\s*=\s*(?:\{\s*(\d+)\s*\}|["'](\d+)(?:px)?["'])/i.exec(tagText)
  const altMatch = /\b(?:alt|title)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tagText)

  const widthRaw = widthMatch ? Number(widthMatch[1] ?? widthMatch[2]) : undefined
  const heightRaw = heightMatch ? Number(heightMatch[1] ?? heightMatch[2]) : undefined
  const label = (altMatch?.[1] ?? altMatch?.[2] ?? '').trim() || undefined

  return {
    width: widthRaw && Number.isFinite(widthRaw) ? widthRaw : undefined,
    height: heightRaw && Number.isFinite(heightRaw) ? heightRaw : undefined,
    label,
  }
}

function replaceCssExternalUrls(input: string, tokens: PlaceholderTokensInput): string {
  // Strip external @import url(http(s)://...)
  let out = input.replace(/@import\s+(?:url\()?["']?https?:\/\/[^"')\s]+["']?\)?[^;]*;/gi, '')

  // Replace CSS url(http(s)://...) with quote-safe Token vector placeholder data URI
  out = out.replace(
    /url\(\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*'|https?:\/\/[^)\s]+)\s*\)/gi,
    () => {
      const uri = buildTokenVectorPlaceholderDataUri(tokens)
      return `url("${uri}")`
    },
  )

  return out
}

function replaceHtmlExternalImages(html: string, tokens: PlaceholderTokensInput): string {
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const hasExternalSrc = /\bsrc\s*=\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')/i.test(tag)
    if (!hasExternalSrc) return tag
    const ctx = extractImgTagContext(tag)
    const placeholderUri = buildTokenVectorPlaceholderDataUri(tokens, ctx)
    return tag.replace(
      /(\bsrc\s*=\s*)(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')/i,
      (_m, prefix: string) => `${prefix}"${placeholderUri}"`,
    )
  })
}

/**
 * Sanitize external image references across JSX/TSX/CSS source files (`app-runtime`),
 * replacing external `http(s)://` image URLs and CSS `url(...)` with Project-Tokens-linked
 * offline vector placeholders while preserving local `assets/`, `data:`, and non-image links.
 */
export function sanitizeSourceAssetReferences(
  sourceCode: string,
  tokens: PlaceholderTokensInput,
): string {
  let out = sourceCode

  // Replace external src in JSX/HTML <img ...> tags (string literals or {"..."} / {'...'} / {`...`})
  out = out.replace(/<img\b[^>]*>/gi, (tag) => {
    const extSrcPattern =
      /(\bsrc\s*=\s*)(?:(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')|\{\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*'|`https?:\/\/[^`]*`)\s*\})/i
    if (!extSrcPattern.test(tag)) return tag
    const ctx = extractImgTagContext(tag)
    const placeholderUri = buildTokenVectorPlaceholderDataUri(tokens, ctx)
    return tag.replace(extSrcPattern, (_m, prefix: string) => `${prefix}"${placeholderUri}"`)
  })

  // Replace CSS @import and url(http(s)://...) including JSX inline style={{ backgroundImage: "url('https://...')" }}
  out = out.replace(/@import\s+(?:url\()?["']?https?:\/\/[^"')\s]+["']?\)?[^;]*;/gi, '')
  out = out.replace(
    /url\(\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*'|https?:\/\/[^)\s]+)\s*\)/gi,
    () => {
      const uri = buildTokenVectorPlaceholderDataUri(tokens)
      return `url(${uri})`
    },
  )

  return out
}

/**
 * Sanitize an `app-runtime` index.html shell: strip external http(s) scripts/links,
 * neutralize external images/CSS urls, and inject `:root` Project Tokens CSS custom properties
 * while preserving relative module entry scripts (e.g. `./src/main.tsx`).
 */
export function sanitizeAppRuntimeHtml(
  rawHtml: string,
  tokens: PlaceholderTokensInput,
): string {
  let html = rawHtml.trim()
  html = html.replace(
    /<script\b[^>]*\bsrc\s*=\s*["']https?:\/\/[^"']*["'][^>]*>[\s\S]*?<\/script>/gi,
    '',
  )
  html = html.replace(
    /<link\b[^>]*\bhref\s*=\s*["']https?:\/\/[^"']*["'][^>]*\/?>/gi,
    '',
  )
  html = inlineLucideIconsInHtml(html)
  html = replaceCssExternalUrls(html, tokens)
  html = replaceHtmlExternalImages(html, tokens)

  if (!html.includes('--proj-accent')) {
    const tokenStyle = `<style id="fly-proj-tokens">:root{--proj-accent:${tokens.accent};--proj-radius:${tokens.radius}px;--proj-font:${tokens.fontFamily};}</style>`
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${tokenStyle}</head>`)
    } else {
      html = `${tokenStyle}\n${html}`
    }
  }
  return html
}

/**
 * Strip external network dependencies (http/https scripts, stylesheets, images, CSS url()),
 * inline offline Lucide icons, and ensure generated HTML binds Project Tokens CSS custom properties.
 */
export function sanitizeSelfContainedHtml(
  rawHtml: string,
  tokens: PlaceholderTokensInput,
): string {
  let html = rawHtml.trim()

  // Strip external <script src="http(s)://...">...</script>
  html = html.replace(
    /<script\b[^>]*\bsrc\s*=\s*["']https?:\/\/[^"']*["'][^>]*>[\s\S]*?<\/script>/gi,
    '',
  )
  // Strip external <link ... href="http(s)://...">
  html = html.replace(
    /<link\b[^>]*\bhref\s*=\s*["']https?:\/\/[^"']*["'][^>]*\/?>/gi,
    '',
  )

  // Inline <i data-lucide="..."> and <fly-icon name="..."> to offline SVG
  html = inlineLucideIconsInHtml(html)

  // Replace external CSS @import & url(http(s)://...)
  html = replaceCssExternalUrls(html, tokens)

  // Neutralize external <img src="http(s)://..."> with Token-linked vector placeholder SVG
  html = replaceHtmlExternalImages(html, tokens)

  if (!html.toLowerCase().includes('<html')) {
    html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /></head><body>${html}</body></html>`
  }

  // Ensure :root Project Token CSS custom properties are declared
  if (!html.includes('--proj-accent')) {
    const tokenStyle = `<style id="fly-proj-tokens">:root{--proj-accent:${tokens.accent};--proj-radius:${tokens.radius}px;--proj-font:${tokens.fontFamily};}</style>`
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${tokenStyle}</head>`)
    } else {
      html = html.replace(/<body\b/i, `<head>${tokenStyle}</head><body`)
    }
  }

  // Ensure at least one data-fly-loc marker exists for inspector/editability
  if (!html.includes('data-fly-loc=')) {
    html = html.replace(
      /<(h1|h2|p|main|section)\b/i,
      '<$1 data-fly-loc="Generated.tsx:1:2" data-el-kind="text"',
    )
  }

  return html
}
