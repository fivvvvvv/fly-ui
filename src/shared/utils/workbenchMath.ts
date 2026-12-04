import type { McpServerSummary } from '../types/domain'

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
