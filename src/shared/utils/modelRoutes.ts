import type { ModelProviderId, ModelRoleSlot } from '../constants/workbench'
import type { ModelRouteConfig } from '../types/domain'

export interface ModelRouteSavePayload {
  id: string
  roleSlot: ModelRoleSlot
  provider: ModelProviderId
  label: string
  baseUrl: string
  modelName: string
  priority: number
  enabled: boolean
  secretRef: string
}

export interface SaveModelConnectionInput {
  id?: string
  secretRef?: string
  provider: ModelProviderId
  roleSlot: ModelRoleSlot
  label: string
  baseUrl: string
  modelName: string
  priority?: number
  enabled?: boolean
  apiKey?: string
}

export function buildModelRouteSavePayload(
  existingRoutes: ModelRouteConfig[],
  input: SaveModelConnectionInput,
  generateId: () => string = () => crypto.randomUUID(),
): { payload: ModelRouteSavePayload; secretPlaintext?: string } {
  const existing = input.id ? existingRoutes.find((r) => r.id === input.id) : undefined
  const routeId = existing?.id ?? input.id ?? `route-${generateId()}`
  const secretRef = existing?.secretRef ?? input.secretRef ?? `route:${routeId}`

  const slotRoutes = existingRoutes.filter((r) => r.roleSlot === input.roleSlot)
  const maxPriority = slotRoutes.reduce((max, r) => Math.max(max, r.priority), 0)
  const priority = Math.min(20, Math.max(1, input.priority ?? existing?.priority ?? maxPriority + 1))

  const trimmedKey = input.apiKey?.trim()
  return {
    payload: {
      id: routeId,
      roleSlot: input.roleSlot,
      provider: input.provider,
      label: input.label,
      baseUrl: input.baseUrl,
      modelName: input.modelName,
      priority,
      enabled: input.enabled ?? existing?.enabled ?? true,
      secretRef,
    },
    secretPlaintext: trimmedKey && trimmedKey.length > 0 ? trimmedKey : undefined,
  }
}

export function buildReorderedSlotPayloads(
  allRoutes: ModelRouteConfig[],
  routeId: string,
  direction: 'up' | 'down',
): ModelRouteSavePayload[] {
  const target = allRoutes.find((r) => r.id === routeId)
  if (!target) return []

  const slotRoutes = allRoutes
    .filter((r) => r.roleSlot === target.roleSlot)
    .sort((a, b) => a.priority - b.priority)
  const idx = slotRoutes.findIndex((r) => r.id === routeId)
  const swapIdx = direction === 'up' ? idx - 1 : idx + 1
  if (idx < 0 || swapIdx < 0 || swapIdx >= slotRoutes.length) return []

  const reordered = [...slotRoutes]
  const [moved] = reordered.splice(idx, 1)
  reordered.splice(swapIdx, 0, moved)

  return reordered.map((r, i) => ({
    id: r.id,
    roleSlot: r.roleSlot,
    provider: r.provider,
    label: r.label,
    baseUrl: r.baseUrl,
    modelName: r.modelName,
    priority: Math.min(20, i + 1),
    enabled: r.enabled,
    secretRef: r.secretRef,
  }))
}

export function buildToggleRoutePayload(route: ModelRouteConfig): ModelRouteSavePayload {
  return {
    id: route.id,
    roleSlot: route.roleSlot,
    provider: route.provider,
    label: route.label,
    baseUrl: route.baseUrl,
    modelName: route.modelName,
    priority: route.priority,
    enabled: !route.enabled,
    secretRef: route.secretRef,
  }
}
