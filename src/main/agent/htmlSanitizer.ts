import { inlineLucideIconsInHtml } from '../assets/lucideIconResolver'
import {
  buildTokenVectorPlaceholderDataUri,
  type PlaceholderTokensInput,
} from '../assets/vectorPlaceholder'
import { injectProjectTokenStyleIntoHtml } from '../utils/cssTokenStyles'

const EXEMPT_XML_NAMESPACES = new Set([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace',
])

const IMAGE_PROP_NAMES =
  'avatar|avatarUrl|image|imageUrl|img|imgUrl|poster|cover|coverUrl|thumbnail|thumbnailUrl|thumb|thumbUrl|banner|bannerUrl|photo|photoUrl|logo|logoUrl|iconUrl|backgroundImage|bgImage|fallbackSrc|mediaUrl|src'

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

function replaceCssExternalUrls(
  input: string,
  tokens: PlaceholderTokensInput,
  quoteUri: boolean,
): string {
  // Strip external @import url(http(s)://...)
  let out = input.replace(/@import\s+(?:url\()?["']?https?:\/\/[^"')\s]+["']?\)?[^;]*;/gi, () => '')

  // Replace CSS url(http(s)://...) with quote-safe Token vector placeholder data URI
  out = out.replace(
    /url\(\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*'|https?:\/\/[^)\s]+)\s*\)/gi,
    () => {
      const uri = buildTokenVectorPlaceholderDataUri(tokens)
      return quoteUri ? `url("${uri}")` : `url(${uri})`
    },
  )

  return out
}

function replaceImgTagExternalSrc(
  input: string,
  tokens: PlaceholderTokensInput,
  supportJsxExpressions: boolean,
): string {
  const extSrcPattern = supportJsxExpressions
    ? /(\bsrc\s*=\s*)(?:(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')|\{\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*'|`https?:\/\/[^`]*`)\s*\})/i
    : /(\bsrc\s*=\s*)(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')/i

  return input.replace(/<img\b[^>]*>/gi, (tag) => {
    if (!extSrcPattern.test(tag)) return tag
    const ctx = extractImgTagContext(tag)
    const placeholderUri = buildTokenVectorPlaceholderDataUri(tokens, ctx)
    return tag.replace(extSrcPattern, (_m, prefix: string) => `${prefix}"${placeholderUri}"`)
  })
}

function stripExternalHeadDependencies(rawHtml: string): string {
  return rawHtml
    .trim()
    .replace(
      /<script\b[^>]*\bsrc\s*=\s*["']https?:\/\/[^"']*["'][^>]*>[\s\S]*?<\/script>/gi,
      () => '',
    )
    .replace(/<link\b[^>]*\bhref\s*=\s*["']https?:\/\/[^"']*["'][^>]*\/?>/gi, () => '')
}

function sanitizeHtmlCore(
  rawHtml: string,
  tokens: PlaceholderTokensInput,
  options: { selfContained: boolean },
): string {
  let html = stripExternalHeadDependencies(rawHtml)
  html = inlineLucideIconsInHtml(html)
  html = replaceCssExternalUrls(html, tokens, true)
  html = replaceImgTagExternalSrc(html, tokens, false)

  if (options.selfContained && !html.toLowerCase().includes('<html')) {
    html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /></head><body>${html}</body></html>`
  }

  html = injectProjectTokenStyleIntoHtml(html, tokens)

  return html
}

/**
 * Sanitize external image references across JSX/TSX/CSS source files (`app-runtime`),
 * replacing external `http(s)://` image URLs, image-named JSX props, and CSS `url(...)`
 * with Project-Tokens-linked offline vector placeholders while preserving local `assets/`,
 * `data:`, XML namespaces (`xmlns`), and non-image `href` links.
 */
export function sanitizeSourceAssetReferences(
  sourceCode: string,
  tokens: PlaceholderTokensInput,
): string {
  let out = replaceImgTagExternalSrc(sourceCode, tokens, true)
  out = replaceCssExternalUrls(out, tokens, false)

  // Replace external URLs in image-named JSX props or object properties (e.g. avatar="https://...", imageUrl={"https://..."}, poster={'https://...'})
  const imagePropPattern = new RegExp(
    `(\\b(?:${IMAGE_PROP_NAMES})\\b\\s*(?:=\\s*\\{\\s*|=\\s*|:\\s*))(["'\`])(https?:\\/\\/[^"'\`\\s<>]+)\\2`,
    'g',
  )
  out = out.replace(
    imagePropPattern,
    (fullMatch, prefix: string, quote: string, url: string) => {
      if (EXEMPT_XML_NAMESPACES.has(url)) return fullMatch
      const uri = buildTokenVectorPlaceholderDataUri(tokens)
      return `${prefix}${quote}${uri}${quote}`
    },
  )

  // Replace standalone quoted external URLs ending with image extensions, skipping href= and xmlns=
  const imageExtLiteralPattern =
    /(["'`])(https?:\/\/[^"'`\s<>]+\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)(?:[?#][^"'`\s<>]*)?)\1/gi
  out = out.replace(
    imageExtLiteralPattern,
    (fullMatch, quote: string, url: string, offset: number, fullStr: string) => {
      if (EXEMPT_XML_NAMESPACES.has(url)) return fullMatch
      const preceding = fullStr.slice(Math.max(0, offset - 32), offset)
      if (/\b(?:href|xmlns(?::[a-zA-Z0-9_-]+)?)\s*=\s*\{?\s*$/i.test(preceding)) {
        return fullMatch
      }
      const uri = buildTokenVectorPlaceholderDataUri(tokens)
      return `${quote}${uri}${quote}`
    },
  )

  return out
}

/**
 * Rewrite root-absolute local app-runtime script/style/asset paths (`src="/src/main.tsx"`,
 * `href="/src/index.css"`, `src="/assets/foo.png"`) to relative `./...` paths so they resolve
 * cleanly under `/artboard/<projectId>/<artboardId>/` on the single-origin Preview Engine.
 */
export function normalizeAppRuntimeEntryPaths(html: string): string {
  return html.replace(
    /(\b(?:src|href)\s*=\s*)(["'])\/((?:src|assets)\/[^"']+|main\.[jt]sx?|index\.css)\2/gi,
    (_m, prefix: string, quote: string, relTarget: string) => `${prefix}${quote}./${relTarget}${quote}`,
  )
}

/**
 * Sanitize an `app-runtime` index.html shell: strip external http(s) scripts/links,
 * neutralize external images/CSS urls, normalize root-absolute local entry paths,
 * and inject `:root` Project Tokens CSS custom properties while preserving relative
 * module entry scripts (e.g. `./src/main.tsx`).
 */
export function sanitizeAppRuntimeHtml(
  rawHtml: string,
  tokens: PlaceholderTokensInput,
): string {
  return normalizeAppRuntimeEntryPaths(sanitizeHtmlCore(rawHtml, tokens, { selfContained: false }))
}

/**
 * Strip external network dependencies (http/https scripts, stylesheets, images, CSS url()),
 * inline offline Lucide icons, and ensure generated HTML binds Project Tokens CSS custom properties.
 */
export function sanitizeSelfContainedHtml(
  rawHtml: string,
  tokens: PlaceholderTokensInput,
): string {
  return sanitizeHtmlCore(rawHtml, tokens, { selfContained: true })
}
