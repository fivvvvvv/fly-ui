import { isHttpOrHttpsUrl, type ModelProviderId } from '@shared/constants/workbench'
import type { ModelRouteConfig } from '@shared/types/domain'
import type {
  LlmContentPart,
  LlmImagePart,
  LlmRequest,
  LlmResponse,
  LlmToolCall,
  ModelErrorKind,
} from './types'

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 60_000
export const DEFAULT_STREAM_TOTAL_TIMEOUT_MS = 300_000

export class ModelAdapterError extends Error {
  public readonly kind: ModelErrorKind
  public readonly statusCode?: number
  public readonly retryable: boolean
  public readonly tripsCircuitBreaker: boolean
  public readonly timeoutReason?: 'idle' | 'total'
  public readonly finishReason?: LlmResponse['finishReason']
  public readonly rawExcerpt?: string
  public routeMeta?: {
    routeId?: string
    label?: string
    provider?: ModelProviderId
    modelName?: string
  }

  constructor(
    message: string,
    opts: {
      kind: ModelErrorKind
      statusCode?: number
      retryable: boolean
      tripsCircuitBreaker?: boolean
      timeoutReason?: 'idle' | 'total'
      finishReason?: LlmResponse['finishReason']
      rawExcerpt?: string
      routeMeta?: {
        routeId?: string
        label?: string
        provider?: ModelProviderId
        modelName?: string
      }
      cause?: unknown
    },
  ) {
    super(message, opts.cause ? { cause: opts.cause } : undefined)
    this.name = 'ModelAdapterError'
    this.kind = opts.kind
    this.statusCode = opts.statusCode
    this.retryable = opts.retryable
    this.tripsCircuitBreaker = opts.tripsCircuitBreaker ?? opts.retryable
    this.timeoutReason = opts.timeoutReason
    this.finishReason = opts.finishReason
    this.rawExcerpt = opts.rawExcerpt
    this.routeMeta = opts.routeMeta
  }
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '')
}

export function buildProviderEndpoint(
  provider: ModelProviderId,
  rawBaseUrl: string,
  modelName: string,
  stream: boolean,
): string {
  if (!isHttpOrHttpsUrl(rawBaseUrl)) {
    throw new ModelAdapterError('Base URL must use http: or https: protocol', {
      kind: 'invalid_url',
      retryable: false,
      tripsCircuitBreaker: false,
    })
  }

  const parsed = new URL(rawBaseUrl.trim())
  const base = stripTrailingSlashes(parsed.toString())
  const path = stripTrailingSlashes(parsed.pathname)

  switch (provider) {
    case 'openai': {
      if (path.endsWith('/chat/completions')) return base
      if (!path) return `${base}/v1/chat/completions`
      return `${base}/chat/completions`
    }
    case 'anthropic': {
      if (path.endsWith('/v1/messages') || path.endsWith('/messages')) return base
      if (path.endsWith('/v1')) return `${base}/messages`
      return `${base}/v1/messages`
    }
    case 'gemini': {
      const encodedModel = encodeURIComponent(modelName)
      const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent'
      if (path.endsWith('/v1beta') || path.endsWith('/v1')) {
        return `${base}/models/${encodedModel}:${action}`
      }
      return `${base}/v1beta/models/${encodedModel}:${action}`
    }
    case 'ollama': {
      if (path.endsWith('/api/chat')) return base
      if (path.endsWith('/api')) return `${base}/chat`
      return `${base}/api/chat`
    }
  }
}

export function buildOllamaTagsEndpoint(rawBaseUrl: string): string {
  if (!isHttpOrHttpsUrl(rawBaseUrl)) {
    throw new ModelAdapterError('Base URL must use http: or https: protocol', {
      kind: 'invalid_url',
      retryable: false,
      tripsCircuitBreaker: false,
    })
  }
  const base = stripTrailingSlashes(new URL(rawBaseUrl.trim()).toString())
  const path = stripTrailingSlashes(new URL(rawBaseUrl.trim()).pathname)
  if (path.endsWith('/api/tags')) return base
  if (path.endsWith('/api/chat')) return `${base.slice(0, -'/chat'.length)}/tags`
  if (path.endsWith('/api')) return `${base}/tags`
  return `${base}/api/tags`
}

function normalizeParts(content: string | LlmContentPart[]): LlmContentPart[] {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : []
  }
  return content
}

function flattenText(content: string | LlmContentPart[]): string {
  if (typeof content === 'string') return content
  return content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

function toImageDataUrl(part: LlmImagePart): string {
  if (part.url) return part.url
  return `data:${part.mimeType};base64,${part.dataBase64 ?? ''}`
}

function parseToolArguments(raw: string): {
  arguments: Record<string, unknown>
  parseError?: string
} {
  if (!raw.trim()) return { arguments: {} }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { arguments: parsed as Record<string, unknown> }
    }
    return { arguments: { value: parsed } }
  } catch (err) {
    return {
      arguments: { _raw: raw },
      parseError: err instanceof Error ? err.message : String(err),
    }
  }
}

function classifyBodyErrorObject(
  rawError: unknown,
  fallbackMessage = 'Upstream model returned error payload',
): ModelAdapterError {
  let message = fallbackMessage
  let statusCode: number | undefined
  let codeStr = ''
  let typeStr = ''

  if (typeof rawError === 'string' && rawError.trim()) {
    message = rawError.trim()
  } else if (rawError && typeof rawError === 'object') {
    const errObj = rawError as Record<string, unknown>
    if (typeof errObj.message === 'string' && errObj.message.trim()) {
      message = errObj.message.trim()
    } else if (typeof errObj.msg === 'string' && errObj.msg.trim()) {
      message = errObj.msg.trim()
    } else if (typeof errObj.error === 'string' && errObj.error.trim()) {
      message = errObj.error.trim()
    }
    if (typeof errObj.code === 'number') {
      statusCode = errObj.code
    } else if (typeof errObj.status === 'number') {
      statusCode = errObj.status
    } else if (typeof errObj.code === 'string') {
      codeStr = errObj.code.toLowerCase()
      const parsedNum = Number.parseInt(errObj.code, 10)
      if (Number.isFinite(parsedNum) && parsedNum >= 400 && parsedNum < 600) {
        statusCode = parsedNum
      }
    }
    if (typeof errObj.type === 'string') {
      typeStr = errObj.type.toLowerCase()
    }
    if (typeof errObj.status === 'string') {
      codeStr = `${codeStr} ${errObj.status.toLowerCase()}`.trim()
    }
  }

  const combined = `${message} ${codeStr} ${typeStr}`.toLowerCase()
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /unauth|auth|invalid.?api.?key|permission_denied|forbidden/.test(combined)
  ) {
    return new ModelAdapterError(message, {
      kind: 'auth',
      statusCode: statusCode ?? 401,
      retryable: false,
      tripsCircuitBreaker: true,
    })
  }
  if (
    statusCode === 429 ||
    /rate.?limit|quota|too many requests|resource_exhausted|insufficient_quota/.test(combined)
  ) {
    return new ModelAdapterError(message, {
      kind: 'rate_limit',
      statusCode: statusCode ?? 429,
      retryable: true,
      tripsCircuitBreaker: true,
    })
  }
  if (statusCode === 404 || /not_found|model.*not found/.test(combined)) {
    return new ModelAdapterError(message, {
      kind: 'bad_request',
      statusCode: 404,
      retryable: false,
      tripsCircuitBreaker: true,
    })
  }
  if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
    return new ModelAdapterError(message, {
      kind: 'bad_request',
      statusCode,
      retryable: false,
      tripsCircuitBreaker: false,
    })
  }
  return new ModelAdapterError(message, {
    kind: 'server_error',
    statusCode,
    retryable: true,
    tripsCircuitBreaker: true,
  })
}

function extractJsonPayloadError(data: Record<string, unknown>): ModelAdapterError | null {
  if (data.error !== undefined && data.error !== null && data.error !== false && data.error !== '') {
    return classifyBodyErrorObject(data.error)
  }
  if (data.type === 'error') {
    return classifyBodyErrorObject(data.error ?? data)
  }
  const promptFeedback = data.promptFeedback as { blockReason?: string } | undefined
  if (promptFeedback?.blockReason) {
    return new ModelAdapterError(
      `Gemini request blocked by safety filter (${promptFeedback.blockReason})`,
      {
        kind: 'content_filter',
        finishReason: 'safety',
        retryable: false,
        tripsCircuitBreaker: false,
      },
    )
  }
  if (data.ok === false && typeof data.message === 'string' && data.message.trim()) {
    return classifyBodyErrorObject({ message: data.message, code: data.code })
  }
  return null
}

function resolveSafeAnthropicMaxTokens(modelName: string): number {
  const lower = modelName.toLowerCase()
  if (
    lower.includes('claude-3-5') ||
    lower.includes('claude-3.5') ||
    lower.includes('claude-3-7') ||
    lower.includes('claude-3.7') ||
    lower.includes('claude-4') ||
    lower.includes('sonnet-4') ||
    lower.includes('opus-4') ||
    lower.includes('haiku-4')
  ) {
    return 8192
  }
  return 4096
}

const OPEN_THINK_TAG = '<think>'
const CLOSE_THINK_TAG = '</think>'

function findTrailingTagPrefixLength(chunk: string, tagLower: string): number {
  const maxPrefix = Math.min(chunk.length, tagLower.length - 1)
  const chunkLower = chunk.toLowerCase()
  for (let len = maxPrefix; len >= 1; len -= 1) {
    if (chunkLower.endsWith(tagLower.slice(0, len))) {
      return len
    }
  }
  return 0
}

export class InlineThinkStripper {
  private inThink = false
  private pending = ''

  constructor(
    private readonly onText: (text: string) => void,
    private readonly onReasoning: (reasoning: string) => void,
  ) {}

  feed(chunk: string): void {
    if (!chunk) return
    let data = this.pending + chunk
    this.pending = ''

    while (data.length > 0) {
      const lower = data.toLowerCase()
      if (!this.inThink) {
        const idx = lower.indexOf(OPEN_THINK_TAG)
        if (idx !== -1) {
          if (idx > 0) this.onText(data.slice(0, idx))
          data = data.slice(idx + OPEN_THINK_TAG.length)
          this.inThink = true
          continue
        }
        const holdLen = findTrailingTagPrefixLength(data, OPEN_THINK_TAG)
        const emitLen = data.length - holdLen
        if (emitLen > 0) this.onText(data.slice(0, emitLen))
        this.pending = holdLen > 0 ? data.slice(emitLen) : ''
        return
      }
      const idx = lower.indexOf(CLOSE_THINK_TAG)
      if (idx !== -1) {
        if (idx > 0) this.onReasoning(data.slice(0, idx))
        data = data.slice(idx + CLOSE_THINK_TAG.length)
        this.inThink = false
        continue
      }
      const holdLen = findTrailingTagPrefixLength(data, CLOSE_THINK_TAG)
      const emitLen = data.length - holdLen
      if (emitLen > 0) this.onReasoning(data.slice(0, emitLen))
      this.pending = holdLen > 0 ? data.slice(emitLen) : ''
      return
    }
  }

  flush(): void {
    if (!this.pending) return
    const tail = this.pending
    this.pending = ''
    if (this.inThink) {
      this.onReasoning(tail)
    } else {
      this.onText(tail)
    }
  }
}

function classifyHttpError(status: number, bodyText: string): ModelAdapterError {
  const snippet = bodyText.trim().slice(0, 240)
  if (status === 401 || status === 403) {
    return new ModelAdapterError(`HTTP ${status} authentication error: ${snippet || 'Unauthorized'}`, {
      kind: 'auth',
      statusCode: status,
      retryable: false,
      tripsCircuitBreaker: true,
    })
  }
  if (status === 429) {
    return new ModelAdapterError(`HTTP 429 rate limited: ${snippet || 'Too Many Requests'}`, {
      kind: 'rate_limit',
      statusCode: status,
      retryable: true,
      tripsCircuitBreaker: true,
    })
  }
  if (status === 502 || status === 503 || status === 504) {
    return new ModelAdapterError(`HTTP ${status} upstream error: ${snippet || 'Service Unavailable'}`, {
      kind: 'server_error',
      statusCode: status,
      retryable: true,
      tripsCircuitBreaker: true,
    })
  }
  if (status >= 500) {
    return new ModelAdapterError(`HTTP ${status} server error: ${snippet || 'Internal Error'}`, {
      kind: 'server_error',
      statusCode: status,
      retryable: false,
      tripsCircuitBreaker: true,
    })
  }
  return new ModelAdapterError(`HTTP ${status} request failed: ${snippet || 'Bad Request'}`, {
    kind: 'bad_request',
    statusCode: status,
    retryable: false,
    tripsCircuitBreaker: status === 404,
  })
}

interface StreamTimeoutHandle {
  cleanup: () => void
  resetIdle: () => void
  getTimeoutReason: () => 'idle' | 'total' | null
  idleTimeoutMs: number
  totalTimeoutMs: number
}

async function fetchWithIdleAndTotalTimeout(
  url: string,
  init: RequestInit,
  idleTimeoutMs: number,
  totalTimeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<{ response: Response } & StreamTimeoutHandle> {
  if (callerSignal?.aborted) {
    throw new ModelAdapterError('Request aborted by caller', {
      kind: 'aborted',
      retryable: false,
      tripsCircuitBreaker: false,
    })
  }

  const controller = new AbortController()
  let timeoutReason: 'idle' | 'total' | null = null
  let cleaned = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let totalTimer: ReturnType<typeof setTimeout> | null = null

  const onCallerAbort = () => controller.abort()
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })

  const armIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    if (!cleaned && !controller.signal.aborted && idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        timeoutReason = 'idle'
        controller.abort()
      }, idleTimeoutMs)
    }
  }

  armIdleTimer()

  if (totalTimeoutMs > 0) {
    totalTimer = setTimeout(() => {
      timeoutReason = 'total'
      controller.abort()
    }, totalTimeoutMs)
  }

  const cleanup = () => {
    cleaned = true
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    if (totalTimer) {
      clearTimeout(totalTimer)
      totalTimer = null
    }
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }

  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    armIdleTimer()
    return {
      response,
      cleanup,
      resetIdle: armIdleTimer,
      getTimeoutReason: () => timeoutReason,
      idleTimeoutMs,
      totalTimeoutMs,
    }
  } catch (err) {
    cleanup()
    if (callerSignal?.aborted) {
      throw new ModelAdapterError('Request aborted by caller', {
        kind: 'aborted',
        retryable: false,
        tripsCircuitBreaker: false,
        cause: err,
      })
    }
    if (timeoutReason === 'idle') {
      throw new ModelAdapterError(`Request idle timeout after ${idleTimeoutMs}ms`, {
        kind: 'timeout',
        timeoutReason: 'idle',
        retryable: true,
        tripsCircuitBreaker: true,
        cause: err,
      })
    }
    if (timeoutReason === 'total') {
      throw new ModelAdapterError(`Request exceeded total timeout ceiling (${totalTimeoutMs}ms)`, {
        kind: 'timeout',
        timeoutReason: 'total',
        retryable: false,
        tripsCircuitBreaker: true,
        cause: err,
      })
    }
    throw new ModelAdapterError(
      err instanceof Error ? err.message : 'Network request failed',
      {
        kind: 'network',
        retryable: true,
        tripsCircuitBreaker: true,
        cause: err,
      },
    )
  }
}

async function* iterateBodyChunks(
  body: ReadableStream<Uint8Array>,
  callerSignal?: AbortSignal,
  timeoutHandle?: Pick<StreamTimeoutHandle, 'getTimeoutReason' | 'idleTimeoutMs' | 'totalTimeoutMs'>,
): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        yield decoder.decode(value, { stream: true })
      }
    }
    const tail = decoder.decode()
    if (tail) yield tail
  } catch (err) {
    if (callerSignal?.aborted) {
      throw new ModelAdapterError('Stream aborted by caller', {
        kind: 'aborted',
        retryable: false,
        tripsCircuitBreaker: false,
        cause: err,
      })
    }
    const reason = timeoutHandle?.getTimeoutReason()
    if (reason === 'idle') {
      throw new ModelAdapterError(
        `Stream idle timeout after ${timeoutHandle?.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS}ms without new chunks`,
        {
          kind: 'timeout',
          timeoutReason: 'idle',
          retryable: true,
          tripsCircuitBreaker: true,
          cause: err,
        },
      )
    }
    if (reason === 'total') {
      throw new ModelAdapterError(
        `Stream exceeded maximum total duration (${timeoutHandle?.totalTimeoutMs ?? DEFAULT_STREAM_TOTAL_TIMEOUT_MS}ms)`,
        {
          kind: 'timeout',
          timeoutReason: 'total',
          retryable: false,
          tripsCircuitBreaker: true,
          cause: err,
        },
      )
    }
    throw new ModelAdapterError(
      err instanceof Error ? `Stream interrupted: ${err.message}` : 'Stream interrupted',
      {
        kind: 'stream_dropped',
        retryable: true,
        tripsCircuitBreaker: true,
        cause: err,
      },
    )
  } finally {
    reader.releaseLock()
  }
}

async function* iterateSseEvents(
  body: ReadableStream<Uint8Array>,
  callerSignal?: AbortSignal,
  timeoutHandle?: Pick<StreamTimeoutHandle, 'getTimeoutReason' | 'idleTimeoutMs' | 'totalTimeoutMs'>,
): AsyncGenerator<{ event?: string; data: string }> {
  let buffer = ''
  let currentEvent: string | undefined
  let dataLines: string[] = []

  const flushEvent = () => {
    if (dataLines.length === 0) {
      currentEvent = undefined
      return null
    }
    const ev = { event: currentEvent, data: dataLines.join('\n') }
    currentEvent = undefined
    dataLines = []
    return ev
  }

  for await (const chunk of iterateBodyChunks(body, callerSignal, timeoutHandle)) {
    buffer += chunk
    let nlIndex = buffer.indexOf('\n')
    while (nlIndex !== -1) {
      const rawLine = buffer.slice(0, nlIndex).replace(/\r$/, '')
      buffer = buffer.slice(nlIndex + 1)

      if (rawLine === '') {
        const ev = flushEvent()
        if (ev) yield ev
      } else if (rawLine.startsWith(':')) {
        // SSE comment/heartbeat
      } else if (rawLine.startsWith('event:')) {
        currentEvent = rawLine.slice('event:'.length).trim()
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice('data:'.length).trimStart())
      }
      nlIndex = buffer.indexOf('\n')
    }
  }

  if (buffer.trim()) {
    const rawLine = buffer.replace(/\r$/, '')
    if (rawLine.startsWith('data:')) {
      dataLines.push(rawLine.slice('data:'.length).trimStart())
    }
  }
  const tail = flushEvent()
  if (tail) yield tail
}

async function* iterateNdjsonLines(
  body: ReadableStream<Uint8Array>,
  callerSignal?: AbortSignal,
  timeoutHandle?: Pick<StreamTimeoutHandle, 'getTimeoutReason' | 'idleTimeoutMs' | 'totalTimeoutMs'>,
): AsyncGenerator<string> {
  let buffer = ''
  for await (const chunk of iterateBodyChunks(body, callerSignal, timeoutHandle)) {
    buffer += chunk
    let nlIndex = buffer.indexOf('\n')
    while (nlIndex !== -1) {
      const line = buffer.slice(0, nlIndex).trim()
      buffer = buffer.slice(nlIndex + 1)
      if (line) yield line
      nlIndex = buffer.indexOf('\n')
    }
  }
  const rest = buffer.trim()
  if (rest) yield rest
}

// ============================================================================
// Wire Format Builders
// ============================================================================

function collectSystemPrompt(request: LlmRequest): string | undefined {
  const parts: string[] = []
  if (request.systemPrompt?.trim()) parts.push(request.systemPrompt.trim())
  for (const msg of request.messages) {
    if (msg.role === 'system') {
      const txt = flattenText(msg.content).trim()
      if (txt) parts.push(txt)
    }
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined
}

function buildOpenAiPayload(modelName: string, request: LlmRequest, stream: boolean) {
  const messages: Array<Record<string, unknown>> = []
  const systemText = collectSystemPrompt(request)
  if (systemText) {
    messages.push({ role: 'system', content: systemText })
  }

  for (const msg of request.messages) {
    if (msg.role === 'system') continue
    if (msg.role === 'tool') {
      messages.push({
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        content: flattenText(msg.content),
      })
      continue
    }
    if (msg.role === 'assistant') {
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: flattenText(msg.content) || null,
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        entry.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.rawArguments ?? JSON.stringify(tc.arguments),
          },
        }))
      }
      messages.push(entry)
      continue
    }

    const parts = normalizeParts(msg.content)
    const hasImage = parts.some((p) => p.type === 'image')
    if (!hasImage) {
      messages.push({ role: 'user', content: flattenText(msg.content) })
    } else {
      messages.push({
        role: 'user',
        content: parts.map((part) =>
          part.type === 'text'
            ? { type: 'text', text: part.text }
            : { type: 'image_url', image_url: { url: toImageDataUrl(part) } },
        ),
      })
    }
  }

  return {
    model: modelName,
    stream,
    messages,
    ...(request.tools && request.tools.length > 0
      ? {
          tools: request.tools.map((t) => ({
            type: 'function',
            function: {
              name: t.name,
              description: t.description,
              parameters: t.inputSchema,
            },
          })),
        }
      : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
  }
}

function buildAnthropicPayload(modelName: string, request: LlmRequest, stream: boolean) {
  const systemText = collectSystemPrompt(request)
  const messages: Array<Record<string, unknown>> = []

  for (const msg of request.messages) {
    if (msg.role === 'system') continue
    if (msg.role === 'tool') {
      messages.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: msg.toolCallId ?? '',
            content: flattenText(msg.content),
          },
        ],
      })
      continue
    }
    if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = []
      const text = flattenText(msg.content)
      if (text) blocks.push({ type: 'text', text })
      for (const tc of msg.toolCalls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: tc.arguments,
        })
      }
      messages.push({ role: 'assistant', content: blocks })
      continue
    }

    const parts = normalizeParts(msg.content)
    const blocks = parts.map((part) => {
      if (part.type === 'text') return { type: 'text', text: part.text }
      if (part.dataBase64) {
        return {
          type: 'image',
          source: {
            type: 'base64',
            media_type: part.mimeType,
            data: part.dataBase64,
          },
        }
      }
      return {
        type: 'image',
        source: {
          type: 'url',
          url: part.url ?? '',
        },
      }
    })
    messages.push({ role: 'user', content: blocks })
  }

  return {
    model: modelName,
    stream,
    max_tokens: request.maxTokens ?? resolveSafeAnthropicMaxTokens(modelName),
    ...(systemText ? { system: systemText } : {}),
    messages,
    ...(request.tools && request.tools.length > 0
      ? {
          tools: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.inputSchema,
          })),
        }
      : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
  }
}

function buildGeminiPayload(request: LlmRequest) {
  const systemText = collectSystemPrompt(request)
  const contents: Array<Record<string, unknown>> = []

  for (const msg of request.messages) {
    if (msg.role === 'system') continue
    if (msg.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: msg.toolName ?? 'tool',
              response: { result: flattenText(msg.content) },
            },
          },
        ],
      })
      continue
    }
    if (msg.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = []
      const text = flattenText(msg.content)
      if (text) parts.push({ text })
      for (const tc of msg.toolCalls ?? []) {
        parts.push({ functionCall: { name: tc.name, args: tc.arguments } })
      }
      contents.push({ role: 'model', parts })
      continue
    }

    const parts = normalizeParts(msg.content).map((part) => {
      if (part.type === 'text') return { text: part.text }
      if (part.dataBase64) {
        return { inlineData: { mimeType: part.mimeType, data: part.dataBase64 } }
      }
      return { fileData: { mimeType: part.mimeType, fileUri: part.url ?? '' } }
    })
    contents.push({ role: 'user', parts })
  }

  const generationConfig: Record<string, unknown> = {}
  if (request.temperature !== undefined) generationConfig.temperature = request.temperature
  if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens

  return {
    ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
    contents,
    ...(request.tools && request.tools.length > 0
      ? {
          tools: [
            {
              functionDeclarations: request.tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: t.inputSchema,
              })),
            },
          ],
        }
      : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
  }
}

function buildOllamaPayload(modelName: string, request: LlmRequest, stream: boolean) {
  const messages: Array<Record<string, unknown>> = []
  const systemText = collectSystemPrompt(request)
  if (systemText) {
    messages.push({ role: 'system', content: systemText })
  }

  for (const msg of request.messages) {
    if (msg.role === 'system') continue
    if (msg.role === 'tool') {
      messages.push({ role: 'tool', content: flattenText(msg.content) })
      continue
    }
    if (msg.role === 'assistant') {
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: flattenText(msg.content),
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        entry.tool_calls = msg.toolCalls.map((tc) => ({
          function: { name: tc.name, arguments: tc.arguments },
        }))
      }
      messages.push(entry)
      continue
    }

    const parts = normalizeParts(msg.content)
    const images = parts
      .filter((p): p is LlmImagePart => p.type === 'image' && Boolean(p.dataBase64))
      .map((p) => p.dataBase64!)
    messages.push({
      role: 'user',
      content: flattenText(msg.content),
      ...(images.length > 0 ? { images } : {}),
    })
  }

  const options: Record<string, unknown> = {}
  if (request.temperature !== undefined) options.temperature = request.temperature
  if (request.maxTokens !== undefined) options.num_predict = request.maxTokens

  return {
    model: modelName,
    stream,
    messages,
    ...(request.tools && request.tools.length > 0
      ? {
          tools: request.tools.map((t) => ({
            type: 'function',
            function: {
              name: t.name,
              description: t.description,
              parameters: t.inputSchema,
            },
          })),
        }
      : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
  }
}

// ============================================================================
// Response & Stream Parsers
// ============================================================================

async function parseOpenAiStream(
  route: ModelRouteConfig,
  body: ReadableStream<Uint8Array>,
  request: LlmRequest,
  timeoutHandle: StreamTimeoutHandle,
): Promise<LlmResponse> {
  let text = ''
  let reasoning = ''
  let hasNativeReasoning = false
  let finishReason: LlmResponse['finishReason'] = 'unknown'
  let sawTerminalMarker = false
  let usage: LlmResponse['usage']
  const toolAcc = new Map<number, { id: string; name: string; args: string }>()

  const emitReasoning = (chunk: string, native: boolean) => {
    if (!chunk) return
    timeoutHandle.resetIdle()
    reasoning += chunk
    hasNativeReasoning = true
    request.onDelta?.({ type: 'reasoning', text: chunk, native })
  }
  const emitText = (chunk: string) => {
    if (!chunk) return
    timeoutHandle.resetIdle()
    text += chunk
    request.onDelta?.({ type: 'text', text: chunk })
  }
  const thinkStripper = new InlineThinkStripper(emitText, (r) => emitReasoning(r, false))

  for await (const ev of iterateSseEvents(body, request.signal, timeoutHandle)) {
    if (ev.data === '[DONE]') {
      sawTerminalMarker = true
      break
    }
    let chunk: {
      choices?: Array<{
        delta?: {
          content?: string | null
          reasoning_content?: string | null
          reasoning?: string | null
          tool_calls?: Array<{
            index?: number
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
        finish_reason?: string | null
      }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
      error?: { message?: string }
    }
    try {
      chunk = JSON.parse(ev.data)
    } catch {
      continue
    }

    if (chunk.error) {
      throw classifyBodyErrorObject(chunk.error)
    }

    if (chunk.usage) {
      usage = {
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
      }
    }

    const choice = chunk.choices?.[0]
    if (!choice) continue

    const nativeReasoning = choice.delta?.reasoning_content ?? choice.delta?.reasoning
    if (typeof nativeReasoning === 'string' && nativeReasoning.length > 0) {
      emitReasoning(nativeReasoning, true)
    }

    if (choice.delta?.content) {
      thinkStripper.feed(choice.delta.content)
    }

    for (const tc of choice.delta?.tool_calls ?? []) {
      timeoutHandle.resetIdle()
      const idx = tc.index ?? 0
      const current = toolAcc.get(idx) ?? { id: tc.id ?? `call_${idx}`, name: '', args: '' }
      if (tc.id) current.id = tc.id
      if (tc.function?.name) current.name += tc.function.name
      if (tc.function?.arguments) current.args += tc.function.arguments
      toolAcc.set(idx, current)
      request.onDelta?.({
        type: 'tool_call_delta',
        index: idx,
        id: tc.id,
        name: tc.function?.name,
        argumentsDelta: tc.function?.arguments,
      })
    }

    if (choice.finish_reason) {
      sawTerminalMarker = true
      finishReason =
        choice.finish_reason === 'tool_calls'
          ? 'tool_calls'
          : choice.finish_reason === 'length'
            ? 'length'
            : choice.finish_reason === 'content_filter'
              ? 'content_filter'
              : 'stop'
    }
  }

  thinkStripper.flush()

  if (!sawTerminalMarker) {
    throw new ModelAdapterError('OpenAI SSE stream ended prematurely before terminal marker', {
      kind: 'stream_dropped',
      retryable: true,
    })
  }

  const toolCalls: LlmToolCall[] = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => {
      const parsed = parseToolArguments(tc.args)
      return {
        id: tc.id,
        name: tc.name,
        arguments: parsed.arguments,
        rawArguments: tc.args,
        ...(parsed.parseError ? { argumentsParseError: parsed.parseError } : {}),
      }
    })

  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    hasNativeReasoning,
    toolCalls,
    finishReason: finishReason === 'unknown' ? (toolCalls.length > 0 ? 'tool_calls' : 'stop') : finishReason,
    usage,
    routeId: route.id,
    provider: route.provider,
    modelName: route.modelName,
  }
}

async function parseAnthropicStream(
  route: ModelRouteConfig,
  body: ReadableStream<Uint8Array>,
  request: LlmRequest,
  timeoutHandle: StreamTimeoutHandle,
): Promise<LlmResponse> {
  let text = ''
  let reasoning = ''
  let hasNativeReasoning = false
  let finishReason: LlmResponse['finishReason'] = 'unknown'
  let sawStop = false
  let inputTokens: number | undefined
  let outputTokens: number | undefined
  const toolAcc = new Map<number, { id: string; name: string; args: string }>()

  const emitReasoning = (chunk: string, native: boolean) => {
    if (!chunk) return
    timeoutHandle.resetIdle()
    reasoning += chunk
    hasNativeReasoning = true
    request.onDelta?.({ type: 'reasoning', text: chunk, native })
  }
  const emitText = (chunk: string) => {
    if (!chunk) return
    timeoutHandle.resetIdle()
    text += chunk
    request.onDelta?.({ type: 'text', text: chunk })
  }
  const thinkStripper = new InlineThinkStripper(emitText, (r) => emitReasoning(r, false))

  for await (const ev of iterateSseEvents(body, request.signal, timeoutHandle)) {
    let payload: {
      type?: string
      index?: number
      message?: { usage?: { input_tokens?: number } }
      content_block?: {
        type?: string
        id?: string
        name?: string
        text?: string
        thinking?: string
      }
      delta?: {
        type?: string
        text?: string
        thinking?: string
        signature?: string
        partial_json?: string
        stop_reason?: string
      }
      usage?: { output_tokens?: number }
      error?: { message?: string }
    }
    try {
      payload = JSON.parse(ev.data)
    } catch {
      continue
    }

    const kind = payload.type ?? ev.event
    if (kind === 'error') {
      throw new ModelAdapterError(payload.error?.message ?? 'Anthropic stream error', {
        kind: 'server_error',
        retryable: true,
      })
    }
    if (kind === 'message_start') {
      inputTokens = payload.message?.usage?.input_tokens
    } else if (kind === 'content_block_start' && payload.content_block) {
      const idx = payload.index ?? 0
      if (payload.content_block.type === 'tool_use') {
        toolAcc.set(idx, {
          id: payload.content_block.id ?? `tool_${idx}`,
          name: payload.content_block.name ?? '',
          args: '',
        })
      } else if (payload.content_block.type === 'thinking' && payload.content_block.thinking) {
        emitReasoning(payload.content_block.thinking, true)
      } else if (payload.content_block.type === 'text' && payload.content_block.text) {
        thinkStripper.feed(payload.content_block.text)
      }
    } else if (kind === 'content_block_delta' && payload.delta) {
      const idx = payload.index ?? 0
      if (payload.delta.type === 'thinking_delta' && payload.delta.thinking) {
        emitReasoning(payload.delta.thinking, true)
      } else if (payload.delta.type === 'signature_delta') {
        // Explicitly skip cryptographic thinking signature noise
      } else if (payload.delta.type === 'text_delta' && payload.delta.text) {
        thinkStripper.feed(payload.delta.text)
      } else if (payload.delta.type === 'input_json_delta' && payload.delta.partial_json) {
        timeoutHandle.resetIdle()
        const current = toolAcc.get(idx) ?? { id: `tool_${idx}`, name: '', args: '' }
        current.args += payload.delta.partial_json
        toolAcc.set(idx, current)
        request.onDelta?.({
          type: 'tool_call_delta',
          index: idx,
          id: current.id,
          name: current.name,
          argumentsDelta: payload.delta.partial_json,
        })
      }
    } else if (kind === 'message_delta') {
      if (payload.usage?.output_tokens !== undefined) {
        outputTokens = payload.usage.output_tokens
      }
      if (payload.delta?.stop_reason) {
        finishReason =
          payload.delta.stop_reason === 'tool_use'
            ? 'tool_calls'
            : payload.delta.stop_reason === 'max_tokens'
              ? 'length'
              : 'stop'
      }
    } else if (kind === 'message_stop') {
      sawStop = true
      break
    }
  }

  thinkStripper.flush()

  if (!sawStop) {
    throw new ModelAdapterError('Anthropic SSE stream ended prematurely before message_stop', {
      kind: 'stream_dropped',
      retryable: true,
    })
  }

  const toolCalls: LlmToolCall[] = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => {
      const parsed = parseToolArguments(tc.args)
      return {
        id: tc.id,
        name: tc.name,
        arguments: parsed.arguments,
        rawArguments: tc.args,
        ...(parsed.parseError ? { argumentsParseError: parsed.parseError } : {}),
      }
    })

  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    hasNativeReasoning,
    toolCalls,
    finishReason: finishReason === 'unknown' ? (toolCalls.length > 0 ? 'tool_calls' : 'stop') : finishReason,
    ...(inputTokens !== undefined || outputTokens !== undefined
      ? { usage: { inputTokens, outputTokens } }
      : {}),
    routeId: route.id,
    provider: route.provider,
    modelName: route.modelName,
  }
}

async function parseGeminiStream(
  route: ModelRouteConfig,
  body: ReadableStream<Uint8Array>,
  request: LlmRequest,
  timeoutHandle: StreamTimeoutHandle,
): Promise<LlmResponse> {
  let text = ''
  let reasoning = ''
  let hasNativeReasoning = false
  let finishReason: LlmResponse['finishReason'] = 'unknown'
  let sawTerminal = false
  let usage: LlmResponse['usage']
  const toolCalls: LlmToolCall[] = []

  const emitReasoning = (chunk: string, native: boolean) => {
    if (!chunk) return
    timeoutHandle.resetIdle()
    reasoning += chunk
    hasNativeReasoning = true
    request.onDelta?.({ type: 'reasoning', text: chunk, native })
  }
  const emitText = (chunk: string) => {
    if (!chunk) return
    timeoutHandle.resetIdle()
    text += chunk
    request.onDelta?.({ type: 'text', text: chunk })
  }
  const thinkStripper = new InlineThinkStripper(emitText, (r) => emitReasoning(r, false))

  for await (const ev of iterateSseEvents(body, request.signal, timeoutHandle)) {
    let chunk: {
      error?: { code?: number; message?: string; status?: string }
      promptFeedback?: { blockReason?: string }
      candidates?: Array<{
        content?: {
          parts?: Array<{
            thought?: boolean
            text?: string
            functionCall?: { name: string; args?: Record<string, unknown> }
          }>
        }
        finishReason?: string
      }>
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
    }
    try {
      chunk = JSON.parse(ev.data)
    } catch {
      continue
    }

    if (chunk.error) {
      const isAuth = chunk.error.code === 401 || chunk.error.code === 403
      const isRate = chunk.error.code === 429
      const isServer = chunk.error.code !== undefined && chunk.error.code >= 500
      throw new ModelAdapterError(
        chunk.error.message ?? `Gemini stream error (${chunk.error.status ?? chunk.error.code ?? 'unknown'})`,
        {
          kind: isAuth ? 'auth' : isRate ? 'rate_limit' : 'server_error',
          statusCode: chunk.error.code,
          retryable: isRate || isServer,
          tripsCircuitBreaker: isAuth || isRate || isServer,
        },
      )
    }

    if (chunk.promptFeedback?.blockReason) {
      throw new ModelAdapterError(
        `Gemini request blocked by safety filter (${chunk.promptFeedback.blockReason})`,
        {
          kind: 'content_filter',
          retryable: false,
          tripsCircuitBreaker: false,
        },
      )
    }

    if (chunk.usageMetadata) {
      usage = {
        inputTokens: chunk.usageMetadata.promptTokenCount,
        outputTokens: chunk.usageMetadata.candidatesTokenCount,
      }
    }

    const cand = chunk.candidates?.[0]
    if (!cand) continue

    for (const part of cand.content?.parts ?? []) {
      if (part.thought === true) {
        if (part.text) {
          emitReasoning(part.text, true)
        }
        continue
      }
      if (part.text) {
        thinkStripper.feed(part.text)
      }
      if (part.functionCall) {
        timeoutHandle.resetIdle()
        const tc: LlmToolCall = {
          id: `gemini_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
        }
        toolCalls.push(tc)
        request.onDelta?.({
          type: 'tool_call_delta',
          index: toolCalls.length - 1,
          id: tc.id,
          name: tc.name,
          argumentsDelta: JSON.stringify(tc.arguments),
        })
      }
    }

    if (cand.finishReason) {
      sawTerminal = true
      const rawReason = cand.finishReason.toUpperCase()
      if (rawReason === 'MAX_TOKENS') {
        finishReason = 'length'
      } else if (
        rawReason === 'SAFETY' ||
        rawReason === 'RECITATION' ||
        rawReason === 'PROHIBITED_CONTENT' ||
        rawReason === 'BLOCKLIST' ||
        rawReason === 'SPII'
      ) {
        finishReason = 'safety'
      } else {
        finishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop'
      }
    }
  }

  thinkStripper.flush()

  if (!sawTerminal) {
    throw new ModelAdapterError('Gemini SSE stream ended prematurely before finishReason', {
      kind: 'stream_dropped',
      retryable: true,
    })
  }

  if (finishReason === 'safety' && !text.trim() && toolCalls.length === 0) {
    throw new ModelAdapterError('Gemini stream terminated due to SAFETY / content policy filter', {
      kind: 'content_filter',
      finishReason: 'safety',
      retryable: false,
      tripsCircuitBreaker: false,
    })
  }

  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    hasNativeReasoning,
    toolCalls,
    finishReason: finishReason === 'unknown' ? (toolCalls.length > 0 ? 'tool_calls' : 'stop') : finishReason,
    usage,
    routeId: route.id,
    provider: route.provider,
    modelName: route.modelName,
  }
}

async function parseOllamaStream(
  route: ModelRouteConfig,
  body: ReadableStream<Uint8Array>,
  request: LlmRequest,
  timeoutHandle: StreamTimeoutHandle,
): Promise<LlmResponse> {
  let text = ''
  let reasoning = ''
  let hasNativeReasoning = false
  let sawDone = false
  let finishReason: LlmResponse['finishReason'] = 'unknown'
  let usage: LlmResponse['usage']
  const toolCalls: LlmToolCall[] = []

  const emitReasoning = (chunk: string, native: boolean) => {
    if (!chunk) return
    timeoutHandle.resetIdle()
    reasoning += chunk
    hasNativeReasoning = true
    request.onDelta?.({ type: 'reasoning', text: chunk, native })
  }
  const emitText = (chunk: string) => {
    if (!chunk) return
    timeoutHandle.resetIdle()
    text += chunk
    request.onDelta?.({ type: 'text', text: chunk })
  }
  const thinkStripper = new InlineThinkStripper(emitText, (r) => emitReasoning(r, false))

  for await (const line of iterateNdjsonLines(body, request.signal, timeoutHandle)) {
    let chunk: {
      message?: {
        content?: string
        thinking?: string
        tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>
      }
      done?: boolean
      done_reason?: string
      prompt_eval_count?: number
      eval_count?: number
      error?: string
    }
    try {
      chunk = JSON.parse(line)
    } catch {
      continue
    }

    if (chunk.error) {
      throw new ModelAdapterError(chunk.error, { kind: 'server_error', retryable: true })
    }

    if (chunk.message?.thinking) {
      emitReasoning(chunk.message.thinking, true)
    }

    if (chunk.message?.content) {
      thinkStripper.feed(chunk.message.content)
    }

    for (const tc of chunk.message?.tool_calls ?? []) {
      if (!tc.function?.name) continue
      timeoutHandle.resetIdle()
      const call: LlmToolCall = {
        id: `ollama_${toolCalls.length}`,
        name: tc.function.name,
        arguments: tc.function.arguments ?? {},
      }
      toolCalls.push(call)
      request.onDelta?.({
        type: 'tool_call_delta',
        index: toolCalls.length - 1,
        id: call.id,
        name: call.name,
        argumentsDelta: JSON.stringify(call.arguments),
      })
    }

    if (chunk.done) {
      sawDone = true
      finishReason =
        chunk.done_reason === 'length' ? 'length' : toolCalls.length > 0 ? 'tool_calls' : 'stop'
      if (chunk.prompt_eval_count !== undefined || chunk.eval_count !== undefined) {
        usage = {
          inputTokens: chunk.prompt_eval_count,
          outputTokens: chunk.eval_count,
        }
      }
      break
    }
  }

  thinkStripper.flush()

  if (!sawDone) {
    throw new ModelAdapterError('Ollama NDJSON stream ended prematurely before done:true', {
      kind: 'stream_dropped',
      retryable: true,
    })
  }

  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    hasNativeReasoning,
    toolCalls,
    finishReason: finishReason === 'unknown' ? (toolCalls.length > 0 ? 'tool_calls' : 'stop') : finishReason,
    usage,
    routeId: route.id,
    provider: route.provider,
    modelName: route.modelName,
  }
}

function parseOpenAiNonStreamingJson(
  route: ModelRouteConfig,
  data: Record<string, unknown>,
  request?: LlmRequest,
): LlmResponse {
  const choices = data.choices as
    | Array<{
        message?: {
          content?: string | null
          reasoning_content?: string | null
          reasoning?: string | null
          tool_calls?: Array<{
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
        finish_reason?: string | null
      }>
    | undefined
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ModelAdapterError('OpenAI response missing choices array', {
      kind: 'parse_error',
      retryable: false,
      tripsCircuitBreaker: false,
      rawExcerpt: JSON.stringify(data).slice(0, 300),
    })
  }
  const choice = choices[0]
  const msg = choice?.message
  let text = ''
  let reasoning = ''
  let hasNativeReasoning = false

  const emitReasoning = (chunk: string, native: boolean) => {
    if (!chunk) return
    reasoning += chunk
    hasNativeReasoning = true
    request?.onDelta?.({ type: 'reasoning', text: chunk, native })
  }
  const emitText = (chunk: string) => {
    if (!chunk) return
    text += chunk
    request?.onDelta?.({ type: 'text', text: chunk })
  }

  const nativeReasoning = msg?.reasoning_content ?? msg?.reasoning
  if (typeof nativeReasoning === 'string' && nativeReasoning.length > 0) {
    emitReasoning(nativeReasoning, true)
  }
  if (typeof msg?.content === 'string' && msg.content.length > 0) {
    const stripper = new InlineThinkStripper(emitText, (r) => emitReasoning(r, false))
    stripper.feed(msg.content)
    stripper.flush()
  }

  const toolCalls: LlmToolCall[] = (msg?.tool_calls ?? []).map((tc, i) => {
    const rawArgs = tc.function?.arguments ?? '{}'
    const parsed = parseToolArguments(rawArgs)
    const call: LlmToolCall = {
      id: tc.id ?? `call_${i}`,
      name: tc.function?.name ?? '',
      arguments: parsed.arguments,
      rawArguments: tc.function?.arguments,
      ...(parsed.parseError ? { argumentsParseError: parsed.parseError } : {}),
    }
    request?.onDelta?.({
      type: 'tool_call_delta',
      index: i,
      id: call.id,
      name: call.name,
      argumentsDelta: rawArgs,
    })
    return call
  })

  const rawFinish = choice?.finish_reason
  const finishReason: LlmResponse['finishReason'] =
    rawFinish === 'length'
      ? 'length'
      : rawFinish === 'content_filter'
        ? 'content_filter'
        : rawFinish === 'tool_calls' || toolCalls.length > 0
          ? 'tool_calls'
          : 'stop'
  const usageRaw = data.usage as
    | { prompt_tokens?: number; completion_tokens?: number }
    | undefined
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    hasNativeReasoning,
    toolCalls,
    finishReason,
    ...(usageRaw
      ? { usage: { inputTokens: usageRaw.prompt_tokens, outputTokens: usageRaw.completion_tokens } }
      : {}),
    routeId: route.id,
    provider: route.provider,
    modelName: route.modelName,
  }
}

function parseNonStreamingJson(
  route: ModelRouteConfig,
  data: Record<string, unknown>,
  request?: LlmRequest,
): LlmResponse {
  const payloadErr = extractJsonPayloadError(data)
  if (payloadErr) {
    throw payloadErr
  }

  switch (route.provider) {
    case 'openai':
      return parseOpenAiNonStreamingJson(route, data, request)
    case 'anthropic': {
      if (!Array.isArray(data.content) && Array.isArray(data.choices)) {
        return parseOpenAiNonStreamingJson(route, data, request)
      }
      if (!Array.isArray(data.content)) {
        throw new ModelAdapterError('Anthropic response missing content array', {
          kind: 'parse_error',
          retryable: false,
          tripsCircuitBreaker: false,
          rawExcerpt: JSON.stringify(data).slice(0, 300),
        })
      }
      const blocks = data.content as Array<{
        type?: string
        text?: string
        thinking?: string
        id?: string
        name?: string
        input?: Record<string, unknown>
      }>
      let text = ''
      let reasoning = ''
      let hasNativeReasoning = false
      const emitReasoning = (chunk: string, native: boolean) => {
        if (!chunk) return
        reasoning += chunk
        hasNativeReasoning = true
        request?.onDelta?.({ type: 'reasoning', text: chunk, native })
      }
      const emitText = (chunk: string) => {
        if (!chunk) return
        text += chunk
        request?.onDelta?.({ type: 'text', text: chunk })
      }
      const stripper = new InlineThinkStripper(emitText, (r) => emitReasoning(r, false))
      for (const b of blocks) {
        if (b.type === 'thinking' && b.thinking) {
          emitReasoning(b.thinking, true)
        } else if (b.type === 'text' && b.text) {
          stripper.feed(b.text)
        }
      }
      stripper.flush()

      const toolCalls: LlmToolCall[] = blocks
        .filter((b) => b.type === 'tool_use')
        .map((b, i) => {
          const call: LlmToolCall = {
            id: b.id ?? `tool_${i}`,
            name: b.name ?? '',
            arguments: b.input ?? {},
          }
          request?.onDelta?.({
            type: 'tool_call_delta',
            index: i,
            id: call.id,
            name: call.name,
            argumentsDelta: JSON.stringify(call.arguments),
          })
          return call
        })
      const stopReason = typeof data.stop_reason === 'string' ? data.stop_reason : undefined
      const finishReason: LlmResponse['finishReason'] =
        stopReason === 'max_tokens'
          ? 'length'
          : stopReason === 'tool_use' || toolCalls.length > 0
            ? 'tool_calls'
            : 'stop'
      const usageRaw = data.usage as { input_tokens?: number; output_tokens?: number } | undefined
      return {
        text,
        ...(reasoning ? { reasoning } : {}),
        hasNativeReasoning,
        toolCalls,
        finishReason,
        ...(usageRaw
          ? { usage: { inputTokens: usageRaw.input_tokens, outputTokens: usageRaw.output_tokens } }
          : {}),
        routeId: route.id,
        provider: route.provider,
        modelName: route.modelName,
      }
    }
    case 'gemini': {
      if (!Array.isArray(data.candidates) || data.candidates.length === 0) {
        throw new ModelAdapterError('Gemini response missing candidates array', {
          kind: 'parse_error',
          retryable: false,
          tripsCircuitBreaker: false,
          rawExcerpt: JSON.stringify(data).slice(0, 300),
        })
      }
      const cands = data.candidates as Array<{
        content?: {
          parts?: Array<{
            thought?: boolean
            text?: string
            functionCall?: { name: string; args?: Record<string, unknown> }
          }>
        }
        finishReason?: string
      }>
      const parts = cands[0]?.content?.parts ?? []
      let text = ''
      let reasoning = ''
      let hasNativeReasoning = false
      const emitReasoning = (chunk: string, native: boolean) => {
        if (!chunk) return
        reasoning += chunk
        hasNativeReasoning = true
        request?.onDelta?.({ type: 'reasoning', text: chunk, native })
      }
      const emitText = (chunk: string) => {
        if (!chunk) return
        text += chunk
        request?.onDelta?.({ type: 'text', text: chunk })
      }
      const stripper = new InlineThinkStripper(emitText, (r) => emitReasoning(r, false))
      for (const p of parts) {
        if (p.thought === true) {
          if (p.text) emitReasoning(p.text, true)
          continue
        }
        if (p.text) stripper.feed(p.text)
      }
      stripper.flush()

      const toolCalls: LlmToolCall[] = parts
        .filter((p) => p.functionCall)
        .map((p, i) => {
          const call: LlmToolCall = {
            id: `gemini_${i}`,
            name: p.functionCall!.name,
            arguments: p.functionCall!.args ?? {},
          }
          request?.onDelta?.({
            type: 'tool_call_delta',
            index: i,
            id: call.id,
            name: call.name,
            argumentsDelta: JSON.stringify(call.arguments),
          })
          return call
        })
      const rawFinish = (cands[0]?.finishReason ?? '').toUpperCase()
      const finishReason: LlmResponse['finishReason'] =
        rawFinish === 'MAX_TOKENS'
          ? 'length'
          : rawFinish === 'SAFETY' ||
              rawFinish === 'RECITATION' ||
              rawFinish === 'PROHIBITED_CONTENT' ||
              rawFinish === 'BLOCKLIST' ||
              rawFinish === 'SPII'
            ? 'safety'
            : toolCalls.length > 0
              ? 'tool_calls'
              : 'stop'
      if (finishReason === 'safety' && !text.trim() && toolCalls.length === 0) {
        throw new ModelAdapterError('Gemini response blocked by SAFETY / content policy filter', {
          kind: 'content_filter',
          finishReason: 'safety',
          retryable: false,
          tripsCircuitBreaker: false,
        })
      }
      const usageRaw = data.usageMetadata as
        | { promptTokenCount?: number; candidatesTokenCount?: number }
        | undefined
      return {
        text,
        ...(reasoning ? { reasoning } : {}),
        hasNativeReasoning,
        toolCalls,
        finishReason,
        ...(usageRaw
          ? {
              usage: {
                inputTokens: usageRaw.promptTokenCount,
                outputTokens: usageRaw.candidatesTokenCount,
              },
            }
          : {}),
        routeId: route.id,
        provider: route.provider,
        modelName: route.modelName,
      }
    }
    case 'ollama': {
      const msg = data.message as
        | {
            content?: string
            thinking?: string
            tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>
          }
        | undefined
      if (!msg) {
        throw new ModelAdapterError('Ollama response missing message object', {
          kind: 'parse_error',
          retryable: false,
          tripsCircuitBreaker: false,
          rawExcerpt: JSON.stringify(data).slice(0, 300),
        })
      }
      let text = ''
      let reasoning = ''
      let hasNativeReasoning = false
      const emitReasoning = (chunk: string, native: boolean) => {
        if (!chunk) return
        reasoning += chunk
        hasNativeReasoning = true
        request?.onDelta?.({ type: 'reasoning', text: chunk, native })
      }
      const emitText = (chunk: string) => {
        if (!chunk) return
        text += chunk
        request?.onDelta?.({ type: 'text', text: chunk })
      }
      if (msg.thinking) {
        emitReasoning(msg.thinking, true)
      }
      if (msg.content) {
        const stripper = new InlineThinkStripper(emitText, (r) => emitReasoning(r, false))
        stripper.feed(msg.content)
        stripper.flush()
      }
      const toolCalls: LlmToolCall[] = (msg.tool_calls ?? []).map((tc, i) => {
        const call: LlmToolCall = {
          id: `ollama_${i}`,
          name: tc.function?.name ?? '',
          arguments: tc.function?.arguments ?? {},
        }
        request?.onDelta?.({
          type: 'tool_call_delta',
          index: i,
          id: call.id,
          name: call.name,
          argumentsDelta: JSON.stringify(call.arguments),
        })
        return call
      })
      const doneReason = typeof data.done_reason === 'string' ? data.done_reason : undefined
      return {
        text,
        ...(reasoning ? { reasoning } : {}),
        hasNativeReasoning,
        toolCalls,
        finishReason:
          doneReason === 'length' ? 'length' : toolCalls.length > 0 ? 'tool_calls' : 'stop',
        routeId: route.id,
        provider: route.provider,
        modelName: route.modelName,
      }
    }
  }
}

async function readJsonResponseSafe(
  response: Response,
  timeoutHandle: StreamTimeoutHandle,
  callerSignal?: AbortSignal,
): Promise<Record<string, unknown>> {
  let rawText: string
  try {
    rawText = await response.text()
  } catch (err) {
    if (callerSignal?.aborted) {
      throw new ModelAdapterError('Request aborted by caller', {
        kind: 'aborted',
        retryable: false,
        tripsCircuitBreaker: false,
        cause: err,
      })
    }
    const reason = timeoutHandle.getTimeoutReason()
    if (reason) {
      throw new ModelAdapterError(
        reason === 'idle'
          ? `Response body idle timeout after ${timeoutHandle.idleTimeoutMs}ms`
          : `Response body exceeded total timeout (${timeoutHandle.totalTimeoutMs}ms)`,
        {
          kind: 'timeout',
          timeoutReason: reason,
          retryable: reason === 'idle',
          tripsCircuitBreaker: true,
          cause: err,
        },
      )
    }
    throw new ModelAdapterError(
      err instanceof Error ? `Failed to read response body: ${err.message}` : 'Failed to read response body',
      {
        kind: 'network',
        retryable: true,
        tripsCircuitBreaker: true,
        cause: err,
      },
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new ModelAdapterError('Upstream returned non-JSON response body', {
      kind: 'parse_error',
      retryable: false,
      tripsCircuitBreaker: false,
      rawExcerpt: rawText.slice(0, 300),
    })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ModelAdapterError('Upstream returned non-object JSON payload', {
      kind: 'parse_error',
      retryable: false,
      tripsCircuitBreaker: false,
      rawExcerpt: rawText.slice(0, 300),
    })
  }
  return parsed as Record<string, unknown>
}

export async function invokeModelAdapter(
  route: ModelRouteConfig,
  apiKey: string | null,
  request: LlmRequest,
): Promise<LlmResponse> {
  const stream = request.stream ?? true
  const idleTimeoutMs = request.idleTimeoutMs ?? request.timeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
  const totalTimeoutMs =
    request.totalTimeoutMs ??
    (stream ? Math.max(DEFAULT_STREAM_TOTAL_TIMEOUT_MS, idleTimeoutMs) : idleTimeoutMs)
  const endpoint = buildProviderEndpoint(route.provider, route.baseUrl, route.modelName, stream)

  const headers: Record<string, string> = {
    'content-type': 'application/json',
  }
  let bodyPayload: unknown

  switch (route.provider) {
    case 'openai':
      if (apiKey) headers.authorization = `Bearer ${apiKey}`
      bodyPayload = buildOpenAiPayload(route.modelName, request, stream)
      break
    case 'anthropic':
      if (apiKey) headers['x-api-key'] = apiKey
      headers['anthropic-version'] = '2023-06-01'
      bodyPayload = buildAnthropicPayload(route.modelName, request, stream)
      break
    case 'gemini':
      if (apiKey) headers['x-goog-api-key'] = apiKey
      bodyPayload = buildGeminiPayload(request)
      break
    case 'ollama':
      if (apiKey) headers.authorization = `Bearer ${apiKey}`
      bodyPayload = buildOllamaPayload(route.modelName, request, stream)
      break
  }

  const routeMeta = {
    routeId: route.id,
    label: route.label,
    provider: route.provider,
    modelName: route.modelName,
  }

  let timeoutHandle: ({ response: Response } & StreamTimeoutHandle) | undefined
  try {
    timeoutHandle = await fetchWithIdleAndTotalTimeout(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
      },
      idleTimeoutMs,
      totalTimeoutMs,
      request.signal,
    )
  } catch (err) {
    if (err instanceof ModelAdapterError && !err.routeMeta) {
      err.routeMeta = routeMeta
    }
    throw err
  }
  const { response, cleanup } = timeoutHandle

  try {
    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      const httpErr = classifyHttpError(response.status, errText)
      httpErr.routeMeta = routeMeta
      throw httpErr
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    const isPlainJsonFallback =
      stream &&
      route.provider !== 'ollama' &&
      contentType.includes('application/json') &&
      !contentType.includes('text/event-stream')

    if (!stream || !response.body || isPlainJsonFallback) {
      const json = await readJsonResponseSafe(response, timeoutHandle, request.signal)
      return parseNonStreamingJson(route, json, request)
    }

    if (
      route.provider === 'ollama' &&
      contentType.includes('application/json') &&
      !contentType.includes('ndjson')
    ) {
      const rawBody = await response.text()
      try {
        const single = JSON.parse(rawBody) as unknown
        if (single && typeof single === 'object' && !Array.isArray(single)) {
          return parseNonStreamingJson(route, single as Record<string, unknown>, request)
        }
      } catch {
        // Fall through to NDJSON parsing below
      }
      const replayStream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(rawBody))
          ctrl.close()
        },
      })
      return await parseOllamaStream(route, replayStream, request, timeoutHandle)
    }

    switch (route.provider) {
      case 'openai':
        return await parseOpenAiStream(route, response.body, request, timeoutHandle)
      case 'anthropic':
        return await parseAnthropicStream(route, response.body, request, timeoutHandle)
      case 'gemini':
        return await parseGeminiStream(route, response.body, request, timeoutHandle)
      case 'ollama':
        return await parseOllamaStream(route, response.body, request, timeoutHandle)
    }
  } catch (err) {
    if (err instanceof ModelAdapterError && !err.routeMeta) {
      err.routeMeta = routeMeta
    }
    throw err
  } finally {
    cleanup()
  }
}
