import type { BoxSideSpacing, ElementPatchValues } from '@shared/types/domain'
import { twMerge } from 'tailwind-merge'

const TAILWIND_UTILITY_RE =
  /^(?:[a-z0-9-]+:)*(?:bg-|text-|font-|p-|px-|py-|pt-|pr-|pb-|pl-|m-|mx-|my-|mt-|mr-|mb-|ml-|rounded(?:$|-)|shadow(?:$|-)|border(?:$|-)|flex(?:$|-)|grid(?:$|-)|inline-flex|inline-block|block|hidden|w-|h-|min-w-|max-w-|min-h-|max-h-|gap-|space-[xy]-|items-|justify-|tracking-|leading-|opacity-|z-|relative|absolute|fixed|sticky|overflow-|transition|duration-)/

const FONT_WEIGHT_CLASS_MAP: Record<string, string> = {
  '100': 'font-thin',
  '200': 'font-extralight',
  '300': 'font-light',
  '400': 'font-normal',
  '500': 'font-medium',
  '600': 'font-semibold',
  '700': 'font-bold',
  '800': 'font-extrabold',
  '900': 'font-black',
  thin: 'font-thin',
  extralight: 'font-extralight',
  light: 'font-light',
  normal: 'font-normal',
  regular: 'font-normal',
  medium: 'font-medium',
  semibold: 'font-semibold',
  bold: 'font-bold',
  extrabold: 'font-extrabold',
  black: 'font-black',
}

const BORDER_WIDTH_CLASS_MAP: Record<number, string> = {
  0: 'border-0',
  1: 'border',
  2: 'border-2',
  4: 'border-4',
  8: 'border-8',
}

export const SHADOW_PRESET_CSS: Record<'none' | 'sm' | 'md' | 'lg', string> = {
  none: 'none',
  sm: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
  md: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1)',
  lg: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)',
}

const SHADOW_PRESET_CLASSES: Record<'none' | 'sm' | 'md' | 'lg', string> = {
  none: 'shadow-none',
  sm: 'shadow-sm',
  md: 'shadow-md',
  lg: 'shadow-lg',
}

/**
 * Detect whether an HTML element's `class` attribute uses Tailwind utility classes
 * (as opposed to purely custom semantic class names like `hero-card`).
 */
export function hasTailwindUtilityClasses(className: string | undefined): boolean {
  if (!className) return false
  return className
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .some((token) => TAILWIND_UTILITY_RE.test(token))
}

function normalizeCssColorToken(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.toLowerCase() === 'transparent') return 'transparent'
  if (/^#[0-9A-Fa-f]{3,8}$/.test(trimmed)) return trimmed.toUpperCase()
  const compact = trimmed.replace(/\s+/g, '_')
  if (/^[a-zA-Z0-9(),.%_-]+$/.test(compact)) return compact
  return null
}

function toColorClass(prefix: 'text' | 'bg' | 'border', raw: string): string | null {
  const token = normalizeCssColorToken(raw)
  if (!token) return null
  if (token === 'transparent') return `${prefix}-transparent`
  return `${prefix}-[${token}]`
}

function toFontFamilyClass(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  if (lower === 'sans' || lower === 'font-sans') return 'font-sans'
  if (lower === 'serif' || lower === 'font-serif') return 'font-serif'
  if (lower === 'mono' || lower === 'font-mono') return 'font-mono'

  const safeFamily = trimmed
    .replace(/["'`]/g, '')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9,._-]/g, '')
  if (!safeFamily) return null
  return `font-[family-name:${safeFamily}]`
}

function toFontWeightClass(raw: string | number): string | null {
  const key = String(raw).trim().toLowerCase()
  if (!key) return null
  if (FONT_WEIGHT_CLASS_MAP[key]) return FONT_WEIGHT_CLASS_MAP[key]
  const num = Number(key)
  if (Number.isFinite(num) && num >= 100 && num <= 950) {
    return `font-[${Math.round(num)}]`
  }
  return null
}

function toSpacingClasses(prefix: 'p' | 'm', value: number | BoxSideSpacing): string[] {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const px = Math.max(0, Math.round(value))
    return [`${prefix}-[${px}px]`]
  }
  if (typeof value === 'object' && value !== null) {
    const sides: Array<[keyof BoxSideSpacing, string]> = [
      ['top', `${prefix}t`],
      ['right', `${prefix}r`],
      ['bottom', `${prefix}b`],
      ['left', `${prefix}l`],
    ]
    const out: string[] = []
    for (const [sideKey, sidePrefix] of sides) {
      const sideVal = value[sideKey]
      if (typeof sideVal === 'number' && Number.isFinite(sideVal)) {
        out.push(`${sidePrefix}-[${Math.max(0, Math.round(sideVal))}px]`)
      }
    }
    return out
  }
  return []
}

function toBoxShadowClass(raw: string): string | null {
  const lower = raw.trim().toLowerCase()
  if (lower === 'none' || lower === 'sm' || lower === 'md' || lower === 'lg') {
    return SHADOW_PRESET_CLASSES[lower]
  }
  const compact = raw.trim().replace(/\s+/g, '_').replace(/["']/g, '')
  if (!compact || /[{}<>\\]/.test(compact)) return null
  return `shadow-[${compact}]`
}

function toBorderWidthClass(raw: number): string | null {
  if (!Number.isFinite(raw)) return null
  const px = Math.max(0, Math.round(raw))
  return BORDER_WIDTH_CLASS_MAP[px] ?? `border-[${px}px]`
}

/**
 * Convert a visual patch into deterministic Tailwind v4 utility classes and merge
 * against existing `className` using `tailwind-merge` so conflicting utilities
 * are replaced cleanly while unrelated classes, `md:*`, and `hover:*` survive.
 */
export function mergeTailwindClasses(existingClassName: string, patch: ElementPatchValues): string {
  const nextTokens: string[] = []

  if (patch.color !== undefined) {
    const cls = toColorClass('text', patch.color)
    if (cls) nextTokens.push(cls)
  }
  if (patch.backgroundColor !== undefined) {
    const cls = toColorClass('bg', patch.backgroundColor)
    if (cls) nextTokens.push(cls)
  }
  if (patch.fontFamily !== undefined) {
    const cls = toFontFamilyClass(patch.fontFamily)
    if (cls) nextTokens.push(cls)
  }
  if (patch.fontWeight !== undefined) {
    const cls = toFontWeightClass(patch.fontWeight)
    if (cls) nextTokens.push(cls)
  }
  if (typeof patch.fontSize === 'number' && Number.isFinite(patch.fontSize)) {
    nextTokens.push(`text-[${Math.max(8, Math.round(patch.fontSize))}px]`)
  }
  if (patch.padding !== undefined) {
    nextTokens.push(...toSpacingClasses('p', patch.padding))
  }
  if (patch.margin !== undefined) {
    nextTokens.push(...toSpacingClasses('m', patch.margin))
  }
  if (typeof patch.borderRadius === 'number' && Number.isFinite(patch.borderRadius)) {
    const px = Math.max(0, Math.round(patch.borderRadius))
    nextTokens.push(px === 0 ? 'rounded-none' : `rounded-[${px}px]`)
  }
  if (patch.boxShadow !== undefined) {
    const cls = toBoxShadowClass(patch.boxShadow)
    if (cls) nextTokens.push(cls)
  }
  if (typeof patch.borderWidth === 'number') {
    const cls = toBorderWidthClass(patch.borderWidth)
    if (cls) nextTokens.push(cls)
  }
  if (patch.borderColor !== undefined) {
    const cls = toColorClass('border', patch.borderColor)
    if (cls) nextTokens.push(cls)
  }

  if (nextTokens.length === 0) {
    return existingClassName
  }
  return twMerge(existingClassName, ...nextTokens)
}
