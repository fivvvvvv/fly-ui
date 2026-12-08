import type {
  ProjectTokenColors,
  ProjectTokenRadius,
  ProjectTokenShadows,
  ProjectTokenTypography,
  ProjectTokens,
} from '@shared/types/domain'

export type PlaceholderTokensInput = Pick<ProjectTokens, 'accent' | 'radius' | 'fontFamily'> & {
  colors?: Partial<ProjectTokenColors>
  typography?: Partial<ProjectTokenTypography>
  radiusTokens?: Partial<ProjectTokenRadius>
  shadows?: Partial<ProjectTokenShadows>
}

export interface VectorPlaceholderContext {
  width?: number
  height?: number
  label?: string
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function clampDim(val: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  return Math.max(min, Math.min(max, Math.round(val)))
}

function safeHex(val: string | undefined, fallback: string): string {
  if (typeof val === 'string' && /^#[0-9A-Fa-f]{6}$/.test(val.trim())) {
    return val.trim()
  }
  return fallback
}

/**
 * Build a high-craft offline SVG geometric placeholder bound to current Project Tokens.
 */
export function buildTokenVectorPlaceholderSvg(
  tokens: PlaceholderTokensInput,
  context: VectorPlaceholderContext = {},
): string {
  const width = clampDim(context.width, 640, 64, 2400)
  const height = clampDim(context.height, 400, 48, 2400)
  const radius = clampDim(tokens.radius, 10, 0, 32)
  const accent = safeHex(tokens.accent, '#2563EB')
  const bg = safeHex(tokens.colors?.background, '#F8FAFC')
  const surface = safeHex(tokens.colors?.surface, '#EEF2F7')
  const border = safeHex(tokens.colors?.border, '#CBD5E1')
  const muted = safeHex(tokens.colors?.muted, '#64748B')
  const font = escapeXml((tokens.fontFamily || 'Inter, sans-serif').slice(0, 120))
  const rawLabel = (context.label ?? '').trim().slice(0, 48)
  const label = rawLabel ? escapeXml(rawLabel) : ''

  const cx = Math.round(width * 0.5)
  const cy = Math.round(height * 0.46)
  const orbR = Math.max(24, Math.round(Math.min(width, height) * 0.16))
  const labelY = Math.min(height - 18, cy + orbR + 28)

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none">`,
    '<defs>',
    `<linearGradient id="fly-ph-bg" x1="0" y1="0" x2="${width}" y2="${height}" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${surface}"/>`,
    `<stop offset="100%" stop-color="${bg}"/>`,
    '</linearGradient>',
    `<linearGradient id="fly-ph-accent" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `<stop offset="0%" stop-color="${accent}" stop-opacity="0.34"/>`,
    `<stop offset="100%" stop-color="${accent}" stop-opacity="0.06"/>`,
    '</linearGradient>',
    '</defs>',
    `<rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="${radius}" fill="url(#fly-ph-bg)" stroke="${border}" stroke-width="1.5"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${Math.round(orbR * 1.6)}" fill="url(#fly-ph-accent)"/>`,
    `<rect x="${cx - orbR}" y="${cy - Math.round(orbR * 0.72)}" width="${orbR * 2}" height="${Math.round(orbR * 1.44)}" rx="${Math.max(4, Math.round(radius * 0.7))}" fill="${surface}" stroke="${accent}" stroke-opacity="0.45" stroke-width="1.5"/>`,
    `<path d="M${cx - Math.round(orbR * 0.72)} ${cy + Math.round(orbR * 0.4)} L${cx - Math.round(orbR * 0.2)} ${cy - Math.round(orbR * 0.15)} L${cx + Math.round(orbR * 0.12)} ${cy + Math.round(orbR * 0.18)} L${cx + Math.round(orbR * 0.42)} ${cy - Math.round(orbR * 0.08)} L${cx + Math.round(orbR * 0.72)} ${cy + Math.round(orbR * 0.4)} Z" fill="${accent}" fill-opacity="0.32"/>`,
    `<circle cx="${cx + Math.round(orbR * 0.42)}" cy="${cy - Math.round(orbR * 0.34)}" r="${Math.max(3, Math.round(orbR * 0.16))}" fill="${accent}" fill-opacity="0.72"/>`,
    label
      ? `<text x="${cx}" y="${labelY}" text-anchor="middle" font-family="${font}" font-size="12" font-weight="500" fill="${muted}">${label}</text>`
      : '',
    '</svg>',
  ]
    .filter(Boolean)
    .join('')
}

/**
 * Encode a Project-Tokens-linked placeholder SVG as a quote-safe `data:image/svg+xml` URI
 * usable inside HTML attributes, JSX strings, and CSS `url(...)`.
 */
export function buildTokenVectorPlaceholderDataUri(
  tokens: PlaceholderTokensInput,
  context: VectorPlaceholderContext = {},
): string {
  const svg = buildTokenVectorPlaceholderSvg(tokens, context)
  const encoded = encodeURIComponent(svg)
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
  return `data:image/svg+xml;charset=utf-8,${encoded}`
}
