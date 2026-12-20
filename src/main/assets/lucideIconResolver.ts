import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

export type LucideSvgNode = [tag: string, attrs: Record<string, string | number>]

export interface ResolvedLucideIcon {
  name: string
  svg: string
  isFallback: boolean
}

export interface LucideSvgOverrides {
  className?: string
  width?: string
  height?: string
  strokeWidth?: string
  extraAttrs?: Record<string, string>
}

const DEFAULT_SVG_ATTRS: Record<string, string> = {
  xmlns: 'http://www.w3.org/2000/svg',
  width: '24',
  height: '24',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '2',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
}

const FALLBACK_ICON_NODES: LucideSvgNode[] = [
  ['rect', { x: 3, y: 3, width: 18, height: 18, rx: 4 }],
  ['circle', { cx: 12, cy: 12, r: 3 }],
]

const iconNodesCache = new Map<string, LucideSvgNode[] | null>()
let cachedLucideIconsDir: string | null | undefined
let cachedLucideReactExports: ReadonlySet<string> | null | undefined

function getLucideIconsDir(): string | null {
  if (cachedLucideIconsDir !== undefined) {
    return cachedLucideIconsDir
  }
  try {
    const req = createRequire(import.meta.url)
    const pkgPath = req.resolve('lucide-react/package.json')
    const candidate = join(dirname(pkgPath), 'dist', 'esm', 'icons')
    cachedLucideIconsDir = existsSync(candidate) ? candidate : null
  } catch {
    cachedLucideIconsDir = null
  }
  return cachedLucideIconsDir
}

/**
 * Return the set of valid runtime named exports provided by the bundled `lucide-react` package.
 * Returns `null` if the package entry cannot be inspected (graceful skip).
 */
export function getAvailableLucideReactExports(): ReadonlySet<string> | null {
  if (cachedLucideReactExports !== undefined) {
    return cachedLucideReactExports
  }
  try {
    const req = createRequire(import.meta.url)
    const pkgPath = req.resolve('lucide-react/package.json')
    const esmEntry = join(dirname(pkgPath), 'dist', 'esm', 'lucide-react.mjs')
    if (!existsSync(esmEntry)) {
      cachedLucideReactExports = null
      return null
    }
    const src = readFileSync(esmEntry, 'utf8')
    const exportsSet = new Set<string>()
    const exportBlockRe = /export\s*\{([^}]+)\}/g
    for (let m = exportBlockRe.exec(src); m !== null; m = exportBlockRe.exec(src)) {
      const items = m[1].split(',')
      for (const rawItem of items) {
        const cleaned = rawItem.trim()
        if (!cleaned) continue
        const asMatch = /\bas\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(cleaned)
        if (asMatch) {
          exportsSet.add(asMatch[1])
        } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cleaned)) {
          exportsSet.add(cleaned)
        }
      }
    }
    if (exportsSet.size < 100) {
      cachedLucideReactExports = null
      return null
    }
    cachedLucideReactExports = exportsSet
    return exportsSet
  } catch {
    cachedLucideReactExports = null
    return null
  }
}

/**
 * Normalize icon names from PascalCase/camelCase/snake_case/kebab-case or `.svg` suffix
 * into canonical kebab-case compatible with `lucide-react/dist/esm/icons/*.mjs`.
 */
export function normalizeLucideIconName(rawName: string): string {
  const trimmed = rawName.trim().replace(/\.svg$/i, '')
  if (!trimmed) return ''
  return trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-zA-Z])(\d)/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .toLowerCase()
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function loadLucideNodesFromDisk(kebabName: string, hops = 0): LucideSvgNode[] | null {
  if (hops > 3) return null
  if (!/^[a-z0-9-]+$/.test(kebabName)) return null

  const cached = iconNodesCache.get(kebabName)
  if (cached !== undefined) return cached

  const iconsDir = getLucideIconsDir()
  if (!iconsDir) {
    iconNodesCache.set(kebabName, null)
    return null
  }

  const filePath = join(iconsDir, `${kebabName}.mjs`)
  if (!existsSync(filePath)) {
    iconNodesCache.set(kebabName, null)
    return null
  }

  try {
    const src = readFileSync(filePath, 'utf8')
    const aliasMatch = /^export\s*\{\s*default\s*\}\s*from\s*['"]\.\/([a-z0-9-]+)\.mjs['"]/.exec(
      src.trim(),
    )
    if (aliasMatch) {
      const targetNodes = loadLucideNodesFromDisk(aliasMatch[1], hops + 1)
      iconNodesCache.set(kebabName, targetNodes)
      return targetNodes
    }

    const dataMatch = /const __iconData = (\{[\s\S]*?\});\s*\n__iconData\.node;/.exec(src)
    if (!dataMatch) {
      iconNodesCache.set(kebabName, null)
      return null
    }

    const jsonText = dataMatch[1].replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":')
    const parsed = JSON.parse(jsonText) as { node?: unknown }
    if (!Array.isArray(parsed.node)) {
      iconNodesCache.set(kebabName, null)
      return null
    }

    const nodes: LucideSvgNode[] = []
    for (const item of parsed.node) {
      if (!Array.isArray(item) || item.length < 2) continue
      const [tag, rawAttrs] = item
      if (typeof tag !== 'string' || !/^[a-z]+$/i.test(tag)) continue
      if (!rawAttrs || typeof rawAttrs !== 'object') continue
      const cleanAttrs: Record<string, string | number> = {}
      for (const [k, v] of Object.entries(rawAttrs as Record<string, unknown>)) {
        if (k === 'key') continue
        if (typeof v === 'string' || typeof v === 'number') {
          cleanAttrs[k] = v
        }
      }
      nodes.push([tag, cleanAttrs])
    }

    iconNodesCache.set(kebabName, nodes)
    return nodes
  } catch {
    iconNodesCache.set(kebabName, null)
    return null
  }
}

function renderSvgMarkup(
  nodes: LucideSvgNode[],
  iconName: string,
  isFallback: boolean,
  overrides?: LucideSvgOverrides,
): string {
  const rootAttrs: Record<string, string> = {
    ...DEFAULT_SVG_ATTRS,
    'data-lucide-icon': iconName || 'fallback',
  }
  if (isFallback) {
    rootAttrs['data-lucide-fallback'] = 'true'
  }
  if (overrides?.width) rootAttrs.width = overrides.width
  if (overrides?.height) rootAttrs.height = overrides.height
  if (overrides?.strokeWidth) rootAttrs['stroke-width'] = overrides.strokeWidth
  if (overrides?.className) rootAttrs.class = overrides.className
  if (overrides?.extraAttrs) {
    for (const [k, v] of Object.entries(overrides.extraAttrs)) {
      if (/^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/.test(k)) {
        rootAttrs[k] = v
      }
    }
  }

  const rootAttrStr = Object.entries(rootAttrs)
    .map(([k, v]) => `${k}="${escapeXmlAttr(String(v))}"`)
    .join(' ')

  const children = nodes
    .map(([tag, attrs]) => {
      const attrStr = Object.entries(attrs)
        .map(([k, v]) => `${k}="${escapeXmlAttr(String(v))}"`)
        .join(' ')
      return `<${tag}${attrStr ? ` ${attrStr}` : ''} />`
    })
    .join('')

  return `<svg ${rootAttrStr}>${children}</svg>`
}

/**
 * Resolve an icon from bundled `lucide-react` node metadata with in-memory caching,
 * falling back gracefully to a built-in neutral vector icon if missing.
 */
export function resolveLucideIconSvg(
  rawName: string,
  overrides?: LucideSvgOverrides,
): ResolvedLucideIcon {
  const normalized = normalizeLucideIconName(rawName)
  const nodes = normalized ? loadLucideNodesFromDisk(normalized) : null
  if (nodes && nodes.length > 0) {
    return {
      name: normalized,
      svg: renderSvgMarkup(nodes, normalized, false, overrides),
      isFallback: false,
    }
  }
  return {
    name: normalized || 'fallback',
    svg: renderSvgMarkup(FALLBACK_ICON_NODES, normalized || 'fallback', true, overrides),
    isFallback: true,
  }
}

function parseHtmlAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const attrPattern = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  for (let m = attrPattern.exec(attrString); m !== null; m = attrPattern.exec(attrString)) {
    const key = m[1].toLowerCase()
    const val = m[2] ?? m[3] ?? m[4] ?? ''
    attrs[key] = val
  }
  return attrs
}

function buildOverridesFromTagAttrs(
  attrs: Record<string, string>,
  stripKeys: string[],
): LucideSvgOverrides {
  const extraAttrs: Record<string, string> = {}
  const stripSet = new Set(stripKeys)
  for (const [k, v] of Object.entries(attrs)) {
    if (stripSet.has(k)) continue
    if (k === 'class' || k === 'width' || k === 'height' || k === 'stroke-width') continue
    if (k.startsWith('on')) continue
    extraAttrs[k] = v
  }
  return {
    className: attrs.class,
    width: attrs.width,
    height: attrs.height,
    strokeWidth: attrs['stroke-width'],
    extraAttrs,
  }
}

/**
 * Replace `<i data-lucide="..."></i>` and `<fly-icon name="..." />` markers in static HTML
 * with offline inline `<svg>` elements resolved from `lucide-react`.
 */
export function inlineLucideIconsInHtml(html: string): string {
  let out = html.replace(
    /<i\b([^>]*\bdata-lucide\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*)(?:\/>|>[\s\S]*?<\/i>)/gi,
    (_full, attrRaw: string, dblName?: string, sglName?: string) => {
      const iconName = (dblName ?? sglName ?? '').trim()
      const attrs = parseHtmlAttributes(attrRaw)
      const overrides = buildOverridesFromTagAttrs(attrs, ['data-lucide'])
      return resolveLucideIconSvg(iconName, overrides).svg
    },
  )

  out = out.replace(
    /<fly-icon\b([^>]*\bname\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*)(?:\/>|>[\s\S]*?<\/fly-icon>)/gi,
    (_full, attrRaw: string, dblName?: string, sglName?: string) => {
      const iconName = (dblName ?? sglName ?? '').trim()
      const attrs = parseHtmlAttributes(attrRaw)
      const overrides = buildOverridesFromTagAttrs(attrs, ['name'])
      return resolveLucideIconSvg(iconName, overrides).svg
    },
  )

  return out
}
