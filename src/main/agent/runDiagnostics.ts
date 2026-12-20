import { ERROR_CODES } from '@shared/constants/workbench'
import type {
  AgentRunDiagnostics,
  AgentRunFinishReason,
  AgentRunRouteMeta,
  AgentRunStage,
  AgentRunTrace,
} from '@shared/types/domain'
import { ModelAdapterError } from '../model/llmAdapter'
import { ModelRouterError } from '../model/modelRouter'
import type { AppDatabase } from '../storage/database'
import { sanitizeDiagnosticText } from '../utils/diagnosticSanitizer'

export { sanitizeDiagnosticText }

export class AgentStageError extends Error {
  public readonly diagnostics: AgentRunDiagnostics
  public readonly trace?: AgentRunTrace

  constructor(
    message: string,
    opts: {
      diagnostics: AgentRunDiagnostics
      trace?: AgentRunTrace
      cause?: unknown
    },
  ) {
    super(message, opts.cause ? { cause: opts.cause } : undefined)
    this.name = 'AgentStageError'
    this.diagnostics = opts.diagnostics
    this.trace = opts.trace
  }
}

export interface BuildDiagnosticsInput {
  error: unknown
  stage: AgentRunStage
  routeMeta?: AgentRunRouteMeta
  finishReason?: AgentRunFinishReason
  stepsExecuted?: number
  toolCalls?: string[]
  rawExcerpt?: string
  errorCodeOverride?: string
  secrets?: Array<string | null | undefined>
}

export function buildStructuredDiagnostics(input: BuildDiagnosticsInput): AgentRunDiagnostics {
  const { error, secrets } = input

  if (error instanceof AgentStageError) {
    return {
      ...error.diagnostics,
      provider: error.diagnostics.provider ?? input.routeMeta?.provider,
      modelName: error.diagnostics.modelName ?? input.routeMeta?.modelName,
      routeId: error.diagnostics.routeId ?? input.routeMeta?.routeId,
      routeLabel: error.diagnostics.routeLabel ?? input.routeMeta?.label,
      roleSlot: error.diagnostics.roleSlot ?? input.routeMeta?.roleSlot,
      summary: sanitizeDiagnosticText(error.diagnostics.summary, secrets, 360),
      summaryEn: sanitizeDiagnosticText(error.diagnostics.summaryEn, secrets, 360),
      ...(error.diagnostics.rawExcerpt
        ? { rawExcerpt: sanitizeDiagnosticText(error.diagnostics.rawExcerpt, secrets, 600) }
        : {}),
    }
  }

  const now = new Date().toISOString()
  const rawMessage = error instanceof Error ? error.message : String(error)
  const cleanMessage = sanitizeDiagnosticText(rawMessage, secrets, 360)

  let provider = input.routeMeta?.provider
  let modelName = input.routeMeta?.modelName
  let routeId = input.routeMeta?.routeId
  let routeLabel = input.routeMeta?.label
  let roleSlot = input.routeMeta?.roleSlot
  let errorCode = input.errorCodeOverride
  let errorKind: string | undefined
  let httpStatus: number | undefined
  let finishReason: AgentRunFinishReason = input.finishReason ?? 'unknown'
  let retryable = true
  let summary = cleanMessage
  let summaryEn = cleanMessage
  let rawExcerpt = sanitizeDiagnosticText(input.rawExcerpt, secrets, 600)

  if (error instanceof ModelRouterError) {
    errorKind = error.code.toLowerCase()
    provider = provider ?? error.routeMeta?.provider
    modelName = modelName ?? error.routeMeta?.modelName
    routeId = routeId ?? error.routeMeta?.routeId
    routeLabel = routeLabel ?? error.routeMeta?.label
    roleSlot = roleSlot ?? error.routeMeta?.roleSlot

    if (error.code === 'ALL_IN_COOLDOWN') {
      errorCode = errorCode ?? ERROR_CODES.MODEL_ALL_IN_COOLDOWN
      summary = '所有可用 Model Route 正处于失败冷却期，点击重试或保存路由配置可立即清零冷却'
      summaryEn =
        'All Model Routes are currently in failure cooldown; click Retry or save route settings to clear cooldown immediately'
      retryable = true
    } else if (error.code === 'NO_ROUTES') {
      errorCode = errorCode ?? ERROR_CODES.MODEL_NO_ROUTES
      summary = '未找到已启用的 Model Route，请先在模型设置中启用或配置通道'
      summaryEn = 'No enabled Model Route configured; enable or add a route in Model Settings'
      retryable = false
    } else {
      errorCode = errorCode ?? ERROR_CODES.MODEL_MISSING_SECRET
      summary = '所选 Model Route 缺少已加密的 API Key，请重新输入并保存密钥'
      summaryEn = 'Selected Model Route is missing its encrypted API Key; re-enter and save key'
      retryable = false
    }
  } else if (error instanceof ModelAdapterError) {
    errorKind = error.kind
    httpStatus = error.statusCode
    provider = provider ?? error.routeMeta?.provider
    modelName = modelName ?? error.routeMeta?.modelName
    routeId = routeId ?? error.routeMeta?.routeId
    routeLabel = routeLabel ?? error.routeMeta?.label
    if (error.finishReason) {
      finishReason = error.finishReason
    }
    if (!rawExcerpt && error.rawExcerpt) {
      rawExcerpt = sanitizeDiagnosticText(error.rawExcerpt, secrets, 600)
    }
    retryable = error.retryable || error.kind === 'timeout' || error.kind === 'rate_limit'

    switch (error.kind) {
      case 'auth':
        errorCode = errorCode ?? ERROR_CODES.MODEL_AUTH_ERROR
        summary = `模型鉴权失败 (HTTP ${error.statusCode ?? 401})：${cleanMessage}`
        summaryEn = `Model authentication failed (HTTP ${error.statusCode ?? 401}): ${cleanMessage}`
        retryable = true
        break
      case 'rate_limit':
        errorCode = errorCode ?? ERROR_CODES.MODEL_RATE_LIMITED
        summary = `模型请求触发限流或配额不足 (HTTP ${error.statusCode ?? 429})：${cleanMessage}`
        summaryEn = `Model rate limited or quota exceeded (HTTP ${error.statusCode ?? 429}): ${cleanMessage}`
        break
      case 'timeout':
        errorCode =
          errorCode ??
          (error.timeoutReason === 'total'
            ? ERROR_CODES.STREAM_TOTAL_TIMEOUT
            : ERROR_CODES.STREAM_IDLE_TIMEOUT)
        summary =
          error.timeoutReason === 'total'
            ? `流式生成超过最大总耗时上限：${cleanMessage}`
            : `模型流长时间静默无新输出（空闲超时）：${cleanMessage}`
        summaryEn =
          error.timeoutReason === 'total'
            ? `Streaming exceeded total timeout ceiling: ${cleanMessage}`
            : `Model stream went silent past idle timeout: ${cleanMessage}`
        break
      case 'stream_dropped':
        errorCode = errorCode ?? ERROR_CODES.STREAM_DROPPED
        summary = `模型响应流中途断开：${cleanMessage}`
        summaryEn = `Model stream disconnected prematurely: ${cleanMessage}`
        break
      case 'content_filter':
        errorCode = errorCode ?? ERROR_CODES.CONTENT_FILTERED
        finishReason = finishReason === 'unknown' ? 'safety' : finishReason
        summary = `请求被上游安全策略拦截：${cleanMessage}`
        summaryEn = `Response blocked by upstream safety policy: ${cleanMessage}`
        retryable = false
        break
      case 'network':
        errorCode = errorCode ?? ERROR_CODES.MODEL_NETWORK_ERROR
        summary = `无法连接模型服务端点：${cleanMessage}`
        summaryEn = `Network error reaching model endpoint: ${cleanMessage}`
        break
      case 'parse_error':
        errorCode = errorCode ?? ERROR_CODES.INVALID_FORMAT
        summary = `上游返回非预期格式载荷：${cleanMessage}`
        summaryEn = `Upstream returned unexpected response format: ${cleanMessage}`
        break
      default:
        errorCode = errorCode ?? ERROR_CODES.MODEL_UPSTREAM_ERROR
        summary = `模型调用失败 (${error.statusCode ?? error.kind})：${cleanMessage}`
        summaryEn = `Model request failed (${error.statusCode ?? error.kind}): ${cleanMessage}`
        break
    }
  } else {
    if (cleanMessage.includes(ERROR_CODES.SECURITY_VIOLATION)) {
      errorCode = errorCode ?? ERROR_CODES.SECURITY_VIOLATION
      errorKind = 'security_violation'
      retryable = false
    } else if (cleanMessage.includes(ERROR_CODES.INVALID_PAYLOAD)) {
      errorCode = errorCode ?? ERROR_CODES.INVALID_PAYLOAD
      errorKind = 'invalid_payload'
    } else if (/empty llm response|zero artboards/i.test(cleanMessage)) {
      errorCode = errorCode ?? ERROR_CODES.EMPTY_RESPONSE
      errorKind = 'empty_response'
    } else if (/unable to parse json|unexpected token|json/i.test(cleanMessage)) {
      errorCode = errorCode ?? ERROR_CODES.INVALID_FORMAT
      errorKind = 'invalid_format'
    } else {
      errorCode = errorCode ?? ERROR_CODES.MODEL_UPSTREAM_ERROR
      errorKind = 'runtime_error'
    }
  }

  if (!rawExcerpt) {
    rawExcerpt = cleanMessage
  }

  return {
    ...(provider ? { provider } : {}),
    ...(modelName ? { modelName } : {}),
    ...(routeId ? { routeId } : {}),
    ...(routeLabel ? { routeLabel } : {}),
    ...(roleSlot ? { roleSlot } : {}),
    stage: input.stage,
    ...(errorCode ? { errorCode } : {}),
    ...(errorKind ? { errorKind } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    finishReason,
    ...(input.stepsExecuted !== undefined ? { stepsExecuted: input.stepsExecuted } : {}),
    ...(input.toolCalls && input.toolCalls.length > 0 ? { toolCalls: [...input.toolCalls] } : {}),
    ...(rawExcerpt ? { rawExcerpt } : {}),
    summary,
    summaryEn,
    retryable,
    occurredAt: now,
  }
}

export function logSanitizedBoundaryError(
  scope: string,
  diagnostics: AgentRunDiagnostics,
  database?: Pick<AppDatabase, 'logAudit'>,
): void {
  const safePayload = {
    scope,
    stage: diagnostics.stage,
    provider: diagnostics.provider ?? 'unknown',
    modelName: diagnostics.modelName ?? 'unknown',
    routeId: diagnostics.routeId,
    errorCode: diagnostics.errorCode ?? 'UNKNOWN',
    httpStatus: diagnostics.httpStatus,
    finishReason: diagnostics.finishReason ?? 'unknown',
    stepsExecuted: diagnostics.stepsExecuted,
    toolCalls: diagnostics.toolCalls,
    summaryEn: sanitizeDiagnosticText(diagnostics.summaryEn, undefined, 240),
  }
  database?.logAudit(scope, JSON.stringify(safePayload))
  console.warn(`[Fly-UI][${scope}]`, JSON.stringify(safePayload))
}
