import { PROVIDER_PRESETS, type ModelRoleSlot } from '@shared/constants/workbench'
import type { AgentRunRouteMeta, AgentStreamEvent, ModelRouteConfig } from '@shared/types/domain'
import type { AppDatabase } from '../storage/database'
import type { SafeStorageSecretStore } from '../storage/secretStore'
import { sanitizeDiagnosticText } from '../utils/diagnosticSanitizer'
import { invokeModelAdapter, ModelAdapterError } from './llmAdapter'
import type { LlmRequest, LlmResponse, ModelFailoverEvent } from './types'

export class ModelRouterError extends Error {
  public readonly routeMeta?: AgentRunRouteMeta

  constructor(
    public readonly code: 'NO_ROUTES' | 'ALL_IN_COOLDOWN' | 'MISSING_SECRET',
    message: string,
    routeMeta?: AgentRunRouteMeta,
  ) {
    super(message)
    this.name = 'ModelRouterError'
    this.routeMeta = routeMeta
  }
}

export interface ModelRouterDeps {
  database: Pick<AppDatabase, 'listModelRoutes' | 'logAudit'>
  secretStore: Pick<SafeStorageSecretStore, 'getSecretPlaintext'>
  cooldownMs?: number
  retryDelayMs?: number
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  onFailover?: (event: ModelFailoverEvent) => void
  emitAgentEvent?: (event: AgentStreamEvent) => void
  activeRunIdProvider?: () => string | undefined
}

function isRouteConfigured(route: ModelRouteConfig): boolean {
  const preset = PROVIDER_PRESETS.find((p) => p.id === route.provider)
  return !preset?.requiresKey || route.hasSecret
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new ModelAdapterError('Sleep aborted by caller', {
          kind: 'aborted',
          retryable: false,
          tripsCircuitBreaker: false,
        }),
      )
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(
        new ModelAdapterError('Sleep aborted by caller', {
          kind: 'aborted',
          retryable: false,
          tripsCircuitBreaker: false,
        }),
      )
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export class ModelRouter {
  private readonly cooldownUntil = new Map<string, number>()
  private readonly cooldownMs: number
  private readonly retryDelayMs: number
  private readonly now: () => number
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>

  constructor(private readonly deps: ModelRouterDeps) {
    this.cooldownMs = deps.cooldownMs ?? 60_000
    this.retryDelayMs = deps.retryDelayMs ?? 800
    this.now = deps.now ?? (() => Date.now())
    this.sleep = deps.sleep ?? defaultSleep
  }

  isRouteHealthy(routeId: string): boolean {
    const until = this.cooldownUntil.get(routeId)
    if (until === undefined) return true
    if (this.now() >= until) {
      this.cooldownUntil.delete(routeId)
      return true
    }
    return false
  }

  getCooldownRemainingMs(routeId: string): number {
    const until = this.cooldownUntil.get(routeId)
    if (until === undefined) return 0
    const remaining = until - this.now()
    if (remaining <= 0) {
      this.cooldownUntil.delete(routeId)
      return 0
    }
    return remaining
  }

  resetCooldown(routeId?: string): void {
    if (routeId) {
      this.cooldownUntil.delete(routeId)
    } else {
      this.cooldownUntil.clear()
    }
  }

  resetCooldownBySecretRef(secretRef: string): void {
    const routes = this.deps.database.listModelRoutes()
    for (const route of routes) {
      if (route.secretRef === secretRef) {
        this.cooldownUntil.delete(route.id)
      }
    }
  }

  resolveSlotChain(roleSlot: ModelRoleSlot): {
    resolvedFromSlot: ModelRoleSlot
    allEnabled: ModelRouteConfig[]
    healthy: ModelRouteConfig[]
  } {
    const allRoutes = this.deps.database.listModelRoutes()
    const direct = allRoutes
      .filter((r) => r.roleSlot === roleSlot && r.enabled)
      .sort((a, b) => a.priority - b.priority)
    const healthyDirect = direct.filter((r) => this.isRouteHealthy(r.id))

    if (roleSlot === 'architect') {
      return {
        resolvedFromSlot: 'architect',
        allEnabled: direct,
        healthy: healthyDirect,
      }
    }

    const architectRoutes = allRoutes
      .filter((r) => r.roleSlot === 'architect' && r.enabled)
      .sort((a, b) => a.priority - b.priority)
    const healthyArchitect = architectRoutes.filter((r) => this.isRouteHealthy(r.id))

    if (direct.length === 0) {
      return {
        resolvedFromSlot: 'architect',
        allEnabled: architectRoutes,
        healthy: healthyArchitect,
      }
    }

    const configuredHealthyDirect = healthyDirect.filter(isRouteConfigured)
    const configuredHealthyArchitect = healthyArchitect.filter(isRouteConfigured)

    // When all direct routes are in cooldown or missing secrets, fall back to healthy architect routes.
    if (configuredHealthyDirect.length === 0 && configuredHealthyArchitect.length > 0) {
      return {
        resolvedFromSlot: 'architect',
        allEnabled: [...direct, ...architectRoutes],
        healthy: configuredHealthyArchitect,
      }
    }

    return {
      resolvedFromSlot: roleSlot,
      allEnabled: configuredHealthyArchitect.length > 0 ? [...direct, ...architectRoutes] : direct,
      healthy:
        configuredHealthyArchitect.length > 0
          ? [...healthyDirect, ...configuredHealthyArchitect]
          : healthyDirect,
    }
  }

  async generate(roleSlot: ModelRoleSlot, request: LlmRequest): Promise<LlmResponse> {
    const { resolvedFromSlot, allEnabled, healthy } = this.resolveSlotChain(roleSlot)
    if (allEnabled.length === 0) {
      throw new ModelRouterError(
        'NO_ROUTES',
        `No enabled Model Route configured for slot "${roleSlot}"`,
        { roleSlot },
      )
    }
    if (healthy.length === 0) {
      const firstRoute = allEnabled[0]
      throw new ModelRouterError(
        'ALL_IN_COOLDOWN',
        `All Model Routes for slot "${roleSlot}" are currently in cooldown`,
        firstRoute
          ? {
              routeId: firstRoute.id,
              roleSlot: resolvedFromSlot,
              provider: firstRoute.provider,
              label: firstRoute.label,
              modelName: firstRoute.modelName,
            }
          : { roleSlot },
      )
    }

    let lastError: unknown = null

    for (let i = 0; i < healthy.length; i++) {
      const route = healthy[i]
      const nextRoute = healthy[i + 1]
      const routeMeta: AgentRunRouteMeta = {
        routeId: route.id,
        roleSlot: resolvedFromSlot,
        provider: route.provider,
        label: route.label,
        modelName: route.modelName,
      }
      request.onRouteSelected?.({
        routeId: route.id,
        roleSlot: resolvedFromSlot,
        provider: route.provider,
        label: route.label,
        modelName: route.modelName,
      })

      const preset = PROVIDER_PRESETS.find((p) => p.id === route.provider)
      const apiKey = await this.deps.secretStore.getSecretPlaintext(route.secretRef)
      if (preset?.requiresKey && !apiKey) {
        const err = new ModelRouterError(
          'MISSING_SECRET',
          `Missing encrypted API key for route ${route.id}`,
          routeMeta,
        )
        lastError = err
        this.tripCooldown(route, err.message)
        if (nextRoute) {
          this.emitFailover(roleSlot, resolvedFromSlot, route, nextRoute, err.message)
        }
        continue
      }

      try {
        return await this.executeRouteWithSingleRetry(route, apiKey, request)
      } catch (err) {
        if (err instanceof ModelAdapterError && err.kind === 'aborted') {
          throw err
        }
        if (err instanceof ModelAdapterError && !err.routeMeta) {
          err.routeMeta = routeMeta
        }
        lastError = err
        const rawReason = err instanceof Error ? err.message : String(err)
        const safeReason = sanitizeDiagnosticText(rawReason, [apiKey], 280)
        const statusCode = err instanceof ModelAdapterError ? err.statusCode : undefined
        const shouldTrip =
          err instanceof ModelAdapterError ? err.tripsCircuitBreaker : true

        if (shouldTrip) {
          this.tripCooldown(route, safeReason)
        }
        if (nextRoute) {
          this.emitFailover(roleSlot, resolvedFromSlot, route, nextRoute, safeReason, statusCode)
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('All model routes failed')
  }

  private async executeRouteWithSingleRetry(
    route: ModelRouteConfig,
    apiKey: string | null,
    request: LlmRequest,
  ): Promise<LlmResponse> {
    try {
      return await invokeModelAdapter(route, apiKey, request)
    } catch (firstErr) {
      if (!(firstErr instanceof ModelAdapterError) || !firstErr.retryable) {
        throw firstErr
      }
      await this.sleep(this.retryDelayMs, request.signal)
      return await invokeModelAdapter(route, apiKey, request)
    }
  }

  private tripCooldown(route: ModelRouteConfig, reason: string): void {
    const safeReason = sanitizeDiagnosticText(reason, undefined, 240)
    this.cooldownUntil.set(route.id, this.now() + this.cooldownMs)
    this.deps.database.logAudit(
      'model-router',
      `Route ${route.id} (${route.provider}/${route.modelName}) entered ${Math.round(this.cooldownMs / 1000)}s cooldown: ${safeReason}`,
    )
  }

  private emitFailover(
    roleSlot: ModelRoleSlot,
    resolvedFromSlot: ModelRoleSlot,
    fromRoute: ModelRouteConfig,
    toRoute: ModelRouteConfig,
    reason: string,
    statusCode?: number,
  ): void {
    const event: ModelFailoverEvent = {
      roleSlot,
      resolvedFromSlot,
      fromRouteId: fromRoute.id,
      fromLabel: fromRoute.label,
      fromProvider: fromRoute.provider,
      toRouteId: toRoute.id,
      toLabel: toRoute.label,
      toProvider: toRoute.provider,
      reason,
      statusCode,
      cooldownMs: this.cooldownMs,
    }
    this.deps.onFailover?.(event)

    const runId = this.deps.activeRunIdProvider?.() ?? 'router-failover'
    this.deps.emitAgentEvent?.({
      runId,
      type: 'failover',
      message: `主通道「${fromRoute.label}」异常，已无缝切换至备用通道「${toRoute.label}」`,
      messageEn: `Route "${fromRoute.label}" failed; seamlessly switched to backup "${toRoute.label}"`,
      failover: {
        roleSlot,
        fromRouteId: fromRoute.id,
        fromLabel: fromRoute.label,
        toRouteId: toRoute.id,
        toLabel: toRoute.label,
        reason,
        cooldownMs: this.cooldownMs,
      },
    })
  }
}
