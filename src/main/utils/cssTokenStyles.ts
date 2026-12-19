import { DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import { normalizeCompleteHexColor } from '@shared/utils/workbenchMath'
import type { PlaceholderTokensInput } from '../assets/vectorPlaceholder'

export const PROJ_CSS_VAR_KEYS = {
  accent: '--proj-accent',
  radius: '--proj-radius',
  radiusSm: '--proj-radius-sm',
  radiusMd: '--proj-radius-md',
  radiusLg: '--proj-radius-lg',
  font: '--proj-font',
  fontHeading: '--proj-font-heading',
  fontSizeBase: '--proj-font-size-base',
  bg: '--proj-bg',
  surface: '--proj-surface',
  text: '--proj-text',
  muted: '--proj-muted',
  border: '--proj-border',
  shadowCard: '--proj-shadow-card',
  shadowElevated: '--proj-shadow-elevated',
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

export function sanitizeCssRadiusPx(
  raw: number | undefined,
  fallback = DEFAULT_PROJECT_TOKENS.radius,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(0, Math.min(64, Math.round(raw)))
}

export function sanitizeCssFontSizePx(
  raw: number | undefined,
  fallback = DEFAULT_PROJECT_TOKENS.typography.baseSizePx,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(10, Math.min(28, Math.round(raw)))
}

/**
 * Strip CSS breakout vectors (`</style>`, HTML tags, comments, `url()`,
 * `expression()`, semicolons, braces, backslashes, and control characters)
 * from untrusted CSS declaration values.
 */
function sanitizeCssDeclarationValue(
  raw: string | undefined,
  fallback: string,
  maxLen = 200,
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
    .slice(0, maxLen)
  return cleaned || fallback
}

/**
 * Sanitize CSS font-family values so untrusted strings cannot break out of
 * CSS declarations or inject `</style>` / `<script>` tags.
 */
export function sanitizeCssFontFamily(
  raw: string | undefined,
  fallback = DEFAULT_PROJECT_TOKENS.fontFamily,
): string {
  return sanitizeCssDeclarationValue(raw, fallback, 200)
}

export function sanitizeCssShadow(
  raw: string | undefined,
  fallback: string,
): string {
  return sanitizeCssDeclarationValue(raw, fallback, 200)
}

export function getProjectTokenCssEntries(
  tokens: PlaceholderTokensInput,
): Array<[string, string]> {
  const accent = sanitizeCssHex(tokens.colors?.accent ?? tokens.accent, DEFAULT_PROJECT_TOKENS.accent)
  const mdRadius = sanitizeCssRadiusPx(
    tokens.radiusTokens?.mdPx ?? tokens.radius,
    DEFAULT_PROJECT_TOKENS.radius,
  )
  const smRadius = sanitizeCssRadiusPx(
    tokens.radiusTokens?.smPx,
    Math.max(0, Math.round(mdRadius * 0.6)),
  )
  const lgRadius = sanitizeCssRadiusPx(
    tokens.radiusTokens?.lgPx,
    Math.min(48, Math.round(mdRadius * 1.6)),
  )
  const font = sanitizeCssFontFamily(tokens.typography?.fontFamily ?? tokens.fontFamily)
  const headingFont = sanitizeCssFontFamily(
    tokens.typography?.headingFamily ?? tokens.typography?.fontFamily ?? tokens.fontFamily,
    DEFAULT_PROJECT_TOKENS.typography.headingFamily,
  )
  const baseSizePx = `${sanitizeCssFontSizePx(tokens.typography?.baseSizePx)}px`
  const bg = sanitizeCssHex(tokens.colors?.background, DEFAULT_PROJECT_TOKENS.colors.background)
  const surface = sanitizeCssHex(tokens.colors?.surface, DEFAULT_PROJECT_TOKENS.colors.surface)
  const text = sanitizeCssHex(tokens.colors?.text, DEFAULT_PROJECT_TOKENS.colors.text)
  const muted = sanitizeCssHex(tokens.colors?.muted, DEFAULT_PROJECT_TOKENS.colors.muted)
  const border = sanitizeCssHex(tokens.colors?.border, DEFAULT_PROJECT_TOKENS.colors.border)
  const shadowCard = sanitizeCssShadow(tokens.shadows?.card, DEFAULT_PROJECT_TOKENS.shadows.card)
  const shadowElevated = sanitizeCssShadow(
    tokens.shadows?.elevated,
    DEFAULT_PROJECT_TOKENS.shadows.elevated,
  )

  return [
    [PROJ_CSS_VAR_KEYS.accent, accent],
    [PROJ_CSS_VAR_KEYS.bg, bg],
    [PROJ_CSS_VAR_KEYS.surface, surface],
    [PROJ_CSS_VAR_KEYS.text, text],
    [PROJ_CSS_VAR_KEYS.muted, muted],
    [PROJ_CSS_VAR_KEYS.border, border],
    [PROJ_CSS_VAR_KEYS.font, font],
    [PROJ_CSS_VAR_KEYS.fontHeading, headingFont],
    [PROJ_CSS_VAR_KEYS.fontSizeBase, baseSizePx],
    [PROJ_CSS_VAR_KEYS.radius, `${mdRadius}px`],
    [PROJ_CSS_VAR_KEYS.radiusSm, `${smRadius}px`],
    [PROJ_CSS_VAR_KEYS.radiusMd, `${mdRadius}px`],
    [PROJ_CSS_VAR_KEYS.radiusLg, `${lgRadius}px`],
    [PROJ_CSS_VAR_KEYS.shadowCard, shadowCard],
    [PROJ_CSS_VAR_KEYS.shadowElevated, shadowElevated],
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
  let replacedInStyle = false
  const withUpdatedStyle = html.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (full, openTag: string, cssBody: string, closeTag: string) => {
      if (!cssBody.includes(PROJ_CSS_VAR_KEYS.accent)) {
        return full
      }
      replacedInStyle = true
      const compact = !cssBody.includes('\n')
      const nextCss = replaceProjectTokenCssDeclarations(cssBody, tokens, { compact })
      return `${openTag}${nextCss}${closeTag}`
    },
  )
  if (replacedInStyle) {
    return withUpdatedStyle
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

function findRootBlockRange(
  css: string,
): { openBraceIdx: number; closeBraceIdx: number } | null {
  const rootRegex = /:root\s*\{/g
  let fallbackRange: { openBraceIdx: number; closeBraceIdx: number } | null = null

  for (let m = rootRegex.exec(css); m !== null; m = rootRegex.exec(css)) {
    const openBraceIdx = m.index + m[0].length - 1
    let depth = 1
    let inSingle = false
    let inDouble = false
    let inComment = false

    for (let i = openBraceIdx + 1; i < css.length; i += 1) {
      const ch = css[i]
      const next = css[i + 1]
      if (inComment) {
        if (ch === '*' && next === '/') {
          inComment = false
          i += 1
        }
        continue
      }
      if (inSingle) {
        if (ch === '\\') i += 1
        else if (ch === "'") inSingle = false
        continue
      }
      if (inDouble) {
        if (ch === '\\') i += 1
        else if (ch === '"') inDouble = false
        continue
      }
      if (ch === '/' && next === '*') {
        inComment = true
        i += 1
        continue
      }
      if (ch === "'") {
        inSingle = true
        continue
      }
      if (ch === '"') {
        inDouble = true
        continue
      }
      if (ch === '{') {
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          const candidate = { openBraceIdx, closeBraceIdx: i }
          const blockBody = css.slice(openBraceIdx + 1, i)
          if (blockBody.includes('--proj-')) {
            return candidate
          }
          if (!fallbackRange) {
            fallbackRange = candidate
          }
          break
        }
      }
    }
  }

  return fallbackRange
}

export function replaceProjectTokenCssDeclarations(
  css: string,
  tokens: PlaceholderTokensInput,
  options?: { compact?: boolean },
): string {
  const entries = getProjectTokenCssEntries(tokens)
  let out = css

  for (const [varName, safeVal] of entries) {
    const escapedVar = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`(${escapedVar}\\s*:\\s*)[^;{}]+;`, 'g')
    out = out.replace(pattern, (_match, prefix: string) => `${prefix}${safeVal};`)
  }

  const missing = entries.filter(([varName]) => {
    const escapedVar = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return !new RegExp(`(?:^|[\\s;{])${escapedVar}\\s*:`).test(out)
  })
  if (missing.length === 0) {
    return out
  }

  const rootRange = findRootBlockRange(out)
  if (!rootRange) {
    const block = buildProjectTokenRootCssBlock(tokens, options?.compact ?? false)
    const trimmed = out.trimEnd()
    return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`
  }

  const beforeClose = out.slice(0, rootRange.closeBraceIdx)
  const afterClose = out.slice(rootRange.closeBraceIdx)
  const blockContent = out.slice(rootRange.openBraceIdx + 1, rootRange.closeBraceIdx)
  const isCompact = options?.compact ?? !blockContent.includes('\n')

  if (isCompact) {
    const trimmedBefore = beforeClose.trimEnd()
    const needsSemi =
      blockContent.trim().length > 0 && !trimmedBefore.endsWith(';') && !trimmedBefore.endsWith('{')
    const insertion = missing.map(([k, v]) => `${k}:${v};`).join('')
    return `${trimmedBefore}${needsSemi ? ';' : ''}${insertion}${afterClose}`
  }

  const trimmedBefore = beforeClose.replace(/[ \t]+$/, '')
  const leadingNewline = trimmedBefore.endsWith('\n') ? '' : '\n'
  const insertion = missing.map(([k, v]) => `  ${k}: ${v};`).join('\n')
  return `${trimmedBefore}${leadingNewline}${insertion}\n${afterClose}`
}
