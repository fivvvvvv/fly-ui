import type { ProjectTokens } from '@shared/types/domain'

/**
 * Strip external network dependencies (http/https scripts, stylesheets, images)
 * and ensure generated HTML binds Project Tokens CSS custom properties.
 */
export function sanitizeSelfContainedHtml(
  rawHtml: string,
  tokens: Pick<ProjectTokens, 'accent' | 'radius' | 'fontFamily'>,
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
  // Strip external @import url(http(s)://...) inside <style>
  html = html.replace(/@import\s+(?:url\()?["']?https?:\/\/[^"')\s]+["']?\)?[^;]*;/gi, '')
  // Neutralize external <img src="http(s)://...">
  html = html.replace(
    /(<img\b[^>]*\bsrc\s*=\s*)["']https?:\/\/[^"']*["']/gi,
    '$1"data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'120\' height=\'80\'%3E%3Crect width=\'100%25\' height=\'100%25\' fill=\'%23e2e8f0\'/%3E%3C/svg%3E"',
  )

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
