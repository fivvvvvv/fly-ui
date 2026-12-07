import { DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import { normalizeCompleteHexColor } from '@shared/utils/workbenchMath'
import type { PlaceholderTokensInput } from '../assets/vectorPlaceholder'

export const PROJ_CSS_VAR_KEYS = {
  accent: '--proj-accent',
  radius: '--proj-radius',
  font: '--proj-font',
  bg: '--proj-bg',
  surface: '--proj-surface',
  text: '--proj-text',
  muted: '--proj-muted',
  border: '--proj-border',
} as const

export function escapeHtmlText(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escapeHtml(raw: string): string {
  return escapeHtmlText(raw).replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function sanitizeCssHex(raw: string | undefined, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  const normalized6 = normalizeCompleteHexColor(trimmed)
  if (normalized6) return normalized6
  const hex3 = /^#([0-9A-Fa-f]{3})$/.exec(trimmed)
  if (hex3) {
    const [a, b, c] = hex3[1].split('')
    return `#${a}${a}${b}${b}${c}${c}`.toUpperCase()
  }
  return fallback
}

export function sanitizeCssRadiusPx(raw: number | undefined, fallback = DEFAULT_PROJECT_TOKENS.radius): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(0, Math.min(64, Math.round(raw)))
}

/**
 * Sanitize CSS font-family values so untrusted strings cannot break out of
 * CSS declarations or inject `</style>` / `<script>` tags.
 */
export function sanitizeCssFontFamily(
  raw: string | undefined,
  fallback = DEFAULT_PROJECT_TOKENS.fontFamily,
): string {
  if (typeof raw !== 'string') return fallback
  const cleaned = raw
    .replace(/<\/?style\b[^>]*>/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\b(?:url|expression)\s*\(/gi, '')
    .replace(/[<>;{}\\\r\n\0]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
  return cleaned || fallback
}

export function getProjectTokenCssEntries(
  tokens: PlaceholderTokensInput,
): Array<[string, string]> {
  const accent = sanitizeCssHex(tokens.colors?.accent ?? tokens.accent, DEFAULT_PROJECT_TOKENS.accent)
  const radiusPx = `${sanitizeCssRadiusPx(tokens.radius)}px`
  const font = sanitizeCssFontFamily(tokens.fontFamily)
  const bg = sanitizeCssHex(tokens.colors?.background, DEFAULT_PROJECT_TOKENS.colors.background)
  const surface = sanitizeCssHex(tokens.colors?.surface, DEFAULT_PROJECT_TOKENS.colors.surface)
  const text = sanitizeCssHex(tokens.colors?.text, DEFAULT_PROJECT_TOKENS.colors.text)
  const muted = sanitizeCssHex(tokens.colors?.muted, DEFAULT_PROJECT_TOKENS.colors.muted)
  const border = sanitizeCssHex(tokens.colors?.border, DEFAULT_PROJECT_TOKENS.colors.border)

  return [
    [PROJ_CSS_VAR_KEYS.accent, accent],
    [PROJ_CSS_VAR_KEYS.radius, radiusPx],
    [PROJ_CSS_VAR_KEYS.font, font],
    [PROJ_CSS_VAR_KEYS.bg, bg],
    [PROJ_CSS_VAR_KEYS.surface, surface],
    [PROJ_CSS_VAR_KEYS.text, text],
    [PROJ_CSS_VAR_KEYS.muted, muted],
    [PROJ_CSS_VAR_KEYS.border, border],
  ]
}

export function buildProjectTokenDeclarations(
  tokens: PlaceholderTokensInput,
  indent = '  ',
): string {
  return getProjectTokenCssEntries(tokens)
    .map(([key, val]) => `${indent}${key}: ${val};`)
    .join('\n')
}

export function buildProjectTokenRootCssBlock(
  tokens: PlaceholderTokensInput,
  compact = false,
): string {
  const entries = getProjectTokenCssEntries(tokens)
  if (compact) {
    return `:root{${entries.map(([k, v]) => `${k}:${v};`).join('')}}`
  }
  return [':root {', ...entries.map(([k, v]) => `  ${k}: ${v};`), '}'].join('\n')
}

export function buildProjectTokenStyleTag(tokens: PlaceholderTokensInput): string {
  return `<style id="fly-proj-tokens">${buildProjectTokenRootCssBlock(tokens, true)}</style>`
}

export function injectProjectTokenStyleIntoHtml(
  html: string,
  tokens: PlaceholderTokensInput,
): string {
  if (html.includes(PROJ_CSS_VAR_KEYS.accent)) {
    return html
  }
  const tokenStyle = buildProjectTokenStyleTag(tokens)
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, (closeHead) => `${tokenStyle}${closeHead}`)
  }
  if (/<body\b/i.test(html)) {
    return html.replace(/<body\b/i, (openBody) => `<head>${tokenStyle}</head>${openBody}`)
  }
  return `${tokenStyle}\n${html}`
}

export function replaceProjectTokenCssDeclarations(
  css: string,
  tokens: PlaceholderTokensInput,
): string {
  let out = css
  for (const [varName, safeVal] of getProjectTokenCssEntries(tokens)) {
    const escapedVar = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`(${escapedVar}\\s*:\\s*)[^;]+;`, 'g')
    out = out.replace(pattern, (_match, prefix: string) => `${prefix}${safeVal};`)
  }
  return out
}
