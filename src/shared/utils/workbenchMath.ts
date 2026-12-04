import { DEFAULT_PROJECT_TOKENS } from '../constants/workbench'
import type { McpServerSummary, ProjectTokens, ProjectTokensPatch } from '../types/domain'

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
