import { DEFAULT_PROJECT_TOKENS, VIEWPORT_SPECS } from '../constants/workbench'
import type {
  Artboard,
  ArtifactEngineChoice,
  FlyApplyTokensPayload,
  McpServerSummary,
  ProjectTokens,
  ProjectTokensPatch,
  RepoFrameworkId,
} from '../types/domain'

const APP_RUNTIME_REPO_FRAMEWORKS = new Set<RepoFrameworkId>([
  'vite-react',
  'react',
  'nextjs',
])

/**
 * Resolve default artifact engine for Design Brief.
 * Mounted React/Next/Vite repositories default to `app-runtime` to match repo stack;
 * standalone projects default to `auto`.
 */
export function resolveDefaultArtifactEngine(
  projectMode: 'standalone' | 'repo' | undefined,
  repoFramework?: RepoFrameworkId,
): ArtifactEngineChoice {
  if (projectMode === 'repo' && repoFramework && APP_RUNTIME_REPO_FRAMEWORKS.has(repoFramework)) {
    return 'app-runtime'
  }
  return 'auto'
}

export interface McpQuotaStats {
  server: McpServerSummary | undefined
  used: number
  limit: number
  remaining: number
  remainingPct: number
  nearLimit: boolean
}

export function computeMcpQuotaStats(
  servers: readonly McpServerSummary[],
  serverId: string,
  defaultLimit = 20,
): McpQuotaStats {
  const server = servers.find((s) => s.id === serverId)
  const used = server?.quotaUsed ?? 0
  const limit = server?.quotaLimit ?? defaultLimit
  const remaining = Math.max(0, limit - used)
  const remainingPct = limit > 0 ? Math.min(100, Math.round((remaining / limit) * 100)) : 0
  const nearLimit = limit > 0 ? used / limit >= 0.7 : false
  return { server, used, limit, remaining, remainingPct, nearLimit }
}

/**
 * Normalize a 6-digit hex color string (with optional leading `#`).
 * Returns uppercase `#RRGGBB` or `null` when incomplete/invalid.
 */
export function normalizeCompleteHexColor(raw: string): string | null {
  const trimmed = raw.trim()
  const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`
  if (/^#[0-9A-Fa-f]{6}$/.test(withHash)) {
    return withHash.toUpperCase()
  }
  return null
}

/**
 * Normalize & merge Phase 1 flat tokens or structured Phase 2 ProjectTokens patches
 * while keeping top-level (`accent`, `radius`, `fontFamily`, `paletteName`) and nested
 * (`colors.accent`, `radiusTokens.mdPx`, `typography.fontFamily`) fields synchronized.
 */
export function mergeProjectTokens(
  current: ProjectTokensPatch | undefined,
  patch?: ProjectTokensPatch,
  fallbackSkillSlug?: string,
): ProjectTokens {
  const baseAccent =
    current?.colors?.accent ?? current?.accent ?? DEFAULT_PROJECT_TOKENS.accent
  const baseRadius =
    current?.radiusTokens?.mdPx ?? current?.radius ?? DEFAULT_PROJECT_TOKENS.radius
  const baseFont =
    current?.typography?.fontFamily ?? current?.fontFamily ?? DEFAULT_PROJECT_TOKENS.fontFamily

  const nextAccent =
    patch?.colors?.accent ?? patch?.accent ?? baseAccent
  const nextRadius =
    patch?.radiusTokens?.mdPx ?? patch?.radius ?? baseRadius
  const nextFont =
    patch?.typography?.fontFamily ?? patch?.fontFamily ?? baseFont
  const nextSkillSlug =
    patch?.sourceSkillSlug ??
    current?.sourceSkillSlug ??
    fallbackSkillSlug ??
    DEFAULT_PROJECT_TOKENS.sourceSkillSlug

  const nextColors = {
    ...DEFAULT_PROJECT_TOKENS.colors,
    ...current?.colors,
    ...patch?.colors,
    accent: nextAccent,
  }

  const nextTypography = {
    ...DEFAULT_PROJECT_TOKENS.typography,
    ...current?.typography,
    fontFamily: nextFont,
    headingFamily:
      patch?.typography?.headingFamily ??
      current?.typography?.headingFamily ??
      (patch?.fontFamily ? nextFont : DEFAULT_PROJECT_TOKENS.typography.headingFamily),
    ...(patch?.typography?.baseSizePx !== undefined
      ? { baseSizePx: patch.typography.baseSizePx }
      : {}),
    ...(patch?.typography?.scaleRatio !== undefined
      ? { scaleRatio: patch.typography.scaleRatio }
      : {}),
  }

  const nextSpacing = {
    ...DEFAULT_PROJECT_TOKENS.spacing,
    ...current?.spacing,
    ...patch?.spacing,
  }

  const radiusChanged =
    patch?.radius !== undefined || patch?.radiusTokens?.mdPx !== undefined
  const nextRadiusTokens = {
    ...DEFAULT_PROJECT_TOKENS.radiusTokens,
    ...current?.radiusTokens,
    ...(radiusChanged
      ? {
          smPx: Math.max(0, Math.round(nextRadius * 0.6)),
          mdPx: nextRadius,
          lgPx: Math.min(48, Math.round(nextRadius * 1.6)),
        }
      : {}),
    ...patch?.radiusTokens,
    mdPx: nextRadius,
  }

  const nextShadows = {
    ...DEFAULT_PROJECT_TOKENS.shadows,
    ...current?.shadows,
    ...patch?.shadows,
  }

  return {
    schemaVersion: 1,
    sourceSkillSlug: nextSkillSlug,
    accent: nextAccent,
    radius: nextRadius,
    fontFamily: nextFont,
    paletteName: patch?.paletteName ?? current?.paletteName ?? DEFAULT_PROJECT_TOKENS.paletteName,
    colors: nextColors,
    typography: nextTypography,
    spacing: nextSpacing,
    radiusTokens: nextRadiusTokens,
    shadows: nextShadows,
  }
}

/**
 * Build the structured `FLY_APPLY_TOKENS` payload for live iframe CSS variable sync.
 */
export function buildApplyTokensPayload(tokens: ProjectTokens): FlyApplyTokensPayload {
  return {
    accent: tokens.colors?.accent ?? tokens.accent,
    radius: tokens.radiusTokens?.mdPx ?? tokens.radius,
    fontFamily: tokens.typography?.fontFamily ?? tokens.fontFamily,
    colors: { ...tokens.colors },
    typography: { ...tokens.typography },
    radiusTokens: { ...tokens.radiusTokens },
    shadows: { ...tokens.shadows },
  }
}

/**
 * Compute a non-overlapping Canvas Stage coordinate `(x, y)` for a newly forked Variant,
 * preferring one row below its parent Artboard and stepping horizontally/vertically on collision.
 */
export function computeNonOverlappingVariantPosition(
  existingArtboards: readonly Pick<Artboard, 'id' | 'parentId' | 'x' | 'y' | 'width' | 'height'>[],
  parent: Pick<Artboard, 'id' | 'x' | 'y' | 'width' | 'height'>,
): { x: number; y: number } {
  const defaultWidth = VIEWPORT_SPECS.desktop.width
  const defaultHeight = VIEWPORT_SPECS.desktop.height
  const chromeHeight = 40
  const width = parent.width || defaultWidth
  const height = parent.height || defaultHeight
  const pitchX = width + 82
  const pitchY = height + 96
  const gapX = 36
  const gapY = 48

  const overlapsAny = (cx: number, cy: number): boolean => {
    const ch = height + chromeHeight
    return existingArtboards.some((a) => {
      const aw = a.width || defaultWidth
      const ah = (a.height || defaultHeight) + chromeHeight
      return cx < a.x + aw + gapX && cx + width + gapX > a.x && cy < a.y + ah + gapY && cy + ch + gapY > a.y
    })
  }

  const siblingCount = existingArtboards.filter((a) => a.parentId === parent.id).length
  const baseRowY = parent.y + pitchY
  const baseColX = Math.max(64, parent.x)

  for (let row = 0; row < 20; row += 1) {
    const y = baseRowY + row * pitchY
    const startCol = row === 0 ? siblingCount : 0
    for (let col = startCol; col < startCol + 4; col += 1) {
      const x = baseColX + col * pitchX
      if (!overlapsAny(x, y)) {
        return { x, y }
      }
    }
  }

  const maxY =
    existingArtboards.length === 0
      ? baseRowY
      : Math.max(...existingArtboards.map((a) => a.y + (a.height || defaultHeight) + 96))
  return { x: baseColX, y: maxY }
}

/**
 * Single source of truth determining whether an Artboard is eligible for
 * offscreen CDP Visual Audit / Visual Self-Heal:
 * - Excludes Mounted Repo read-only baselines (`repo-baseline` / `repo-baseline-*`);
 * - Allows only `static` and `app-runtime` tiers (excludes `source-tree`);
 * - When `previewPath` is provided, requires `/artboard/` managed preview routing.
 */
export function isVisualAuditEligibleArtboard(
  artboard: Pick<Artboard, 'id' | 'artifactTier'> & { previewPath?: string },
): boolean {
  if (artboard.id === 'repo-baseline' || artboard.id.startsWith('repo-baseline-')) {
    return false
  }
  const tier = artboard.artifactTier ?? 'static'
  if (tier !== 'static' && tier !== 'app-runtime') {
    return false
  }
  if (typeof artboard.previewPath === 'string' && !artboard.previewPath.startsWith('/artboard/')) {
    return false
  }
  return true
}
