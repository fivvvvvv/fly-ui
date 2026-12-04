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

export class ModelAdapterError extends Error {
  public readonly kind: ModelErrorKind
  public readonly statusCode?: number
  public readonly retryable: boolean
  public readonly tripsCircuitBreaker: boolean

  constructor(
    message: string,
    opts: {
      kind: ModelErrorKind
      statusCode?: number
      retryable: boolean
      tripsCircuitBreaker?: boolean
      cause?: unknown
    },
  ) {
    super(message, opts.cause ? { cause: opts.cause } : undefined)
    this.name = 'ModelAdapterError'
    this.kind = opts.kind
    this.statusCode = opts.statusCode
    this.retryable = opts.retryable
    this.tripsCircuitBreaker = opts.tripsCircuitBreaker ?? opts.retryable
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

function safeJsonParseObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return { value: parsed }
  } catch {
    return { _raw: raw }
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

async function fetchWithTimeoutAndAbort(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<{ response: Response; cleanup: () => void; didTimeout: () => boolean }> {
  if (callerSignal?.aborted) {
    throw new ModelAdapterError('Request aborted by caller', {
      kind: 'aborted',
      retryable: false,
      tripsCircuitBreaker: false,
    })
  }

  const controller = new AbortController()
  let timedOut = false

  const onCallerAbort = () => controller.abort()
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true
          controller.abort()
        }, timeoutMs)
      : null

  const cleanup = () => {
    if (timer) clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }

  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    return { response, cleanup, didTimeout: () => timedOut }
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
    if (timedOut) {
      throw new ModelAdapterError(`Request timed out after ${timeoutMs}ms`, {
        kind: 'timeout',
        retryable: true,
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
  didTimeout?: () => boolean,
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
    if (didTimeout?.()) {
      throw new ModelAdapterError('Stream timed out', {
        kind: 'timeout',
        retryable: true,
        tripsCircuitBreaker: true,
        cause: err,
      })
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
  didTimeout?: () => boolean,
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

  for await (const chunk of iterateBodyChunks(body, callerSignal, didTimeout)) {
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
  didTimeout?: () => boolean,
): AsyncGenerator<string> {
  let buffer = ''
  for await (const chunk of iterateBodyChunks(body, callerSignal, didTimeout)) {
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
    max_tokens: request.maxTokens ?? 4096,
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
  didTimeout: () => boolean,
): Promise<LlmResponse> {
  let text = ''
  let finishReason: LlmResponse['finishReason'] = 'unknown'
  let sawTerminalMarker = false
  let usage: LlmResponse['usage']
  const toolAcc = new Map<number, { id: string; name: string; args: string }>()

  for await (const ev of iterateSseEvents(body, request.signal, didTimeout)) {
    if (ev.data === '[DONE]') {
      sawTerminalMarker = true
      break
    }
    let chunk: {
      choices?: Array<{
        delta?: {
          content?: string | null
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

    if (chunk.error?.message) {
      throw new ModelAdapterError(chunk.error.message, {
        kind: 'server_error',
        retryable: true,
      })
    }

    if (chunk.usage) {
      usage = {
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
      }
    }

    const choice = chunk.choices?.[0]
    if (!choice) continue

    if (choice.delta?.content) {
      text += choice.delta.content
      request.onDelta?.({ type: 'text', text: choice.delta.content })
    }

    for (const tc of choice.delta?.tool_calls ?? []) {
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
            : 'stop'
    }
  }

  if (!sawTerminalMarker) {
    throw new ModelAdapterError('OpenAI SSE stream ended prematurely before terminal marker', {
      kind: 'stream_dropped',
      retryable: true,
    })
  }

  const toolCalls: LlmToolCall[] = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => ({
      id: tc.id,
      name: tc.name,
      arguments: safeJsonParseObject(tc.args),
      rawArguments: tc.args,
    }))

  return {
    text,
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
  didTimeout: () => boolean,
): Promise<LlmResponse> {
  let text = ''
  let finishReason: LlmResponse['finishReason'] = 'unknown'
  let sawStop = false
  let inputTokens: number | undefined
  let outputTokens: number | undefined
  const toolAcc = new Map<number, { id: string; name: string; args: string }>()

  for await (const ev of iterateSseEvents(body, request.signal, didTimeout)) {
    let payload: {
      type?: string
      index?: number
      message?: { usage?: { input_tokens?: number } }
      content_block?: { type?: string; id?: string; name?: string; text?: string }
      delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string }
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
      } else if (payload.content_block.type === 'text' && payload.content_block.text) {
        text += payload.content_block.text
        request.onDelta?.({ type: 'text', text: payload.content_block.text })
      }
    } else if (kind === 'content_block_delta' && payload.delta) {
      const idx = payload.index ?? 0
      if (payload.delta.type === 'text_delta' && payload.delta.text) {
        text += payload.delta.text
        request.onDelta?.({ type: 'text', text: payload.delta.text })
      } else if (payload.delta.type === 'input_json_delta' && payload.delta.partial_json) {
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

  if (!sawStop) {
    throw new ModelAdapterError('Anthropic SSE stream ended prematurely before message_stop', {
      kind: 'stream_dropped',
      retryable: true,
    })
  }

  const toolCalls: LlmToolCall[] = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => ({
      id: tc.id,
      name: tc.name,
      arguments: safeJsonParseObject(tc.args),
      rawArguments: tc.args,
    }))

  return {
    text,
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
  didTimeout: () => boolean,
): Promise<LlmResponse> {
  let text = ''
  let finishReason: LlmResponse['finishReason'] = 'unknown'
  let sawTerminal = false
  let usage: LlmResponse['usage']
  const toolCalls: LlmToolCall[] = []

  for await (const ev of iterateSseEvents(body, request.signal, didTimeout)) {
    let chunk: {
      candidates?: Array<{
        content?: {
          parts?: Array<{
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

    if (chunk.usageMetadata) {
      usage = {
        inputTokens: chunk.usageMetadata.promptTokenCount,
        outputTokens: chunk.usageMetadata.candidatesTokenCount,
      }
    }

    const cand = chunk.candidates?.[0]
    if (!cand) continue

    for (const part of cand.content?.parts ?? []) {
      if (part.text) {
        text += part.text
        request.onDelta?.({ type: 'text', text: part.text })
      }
      if (part.functionCall) {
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
      finishReason =
        cand.finishReason === 'MAX_TOKENS'
          ? 'length'
          : toolCalls.length > 0
            ? 'tool_calls'
            : 'stop'
    }
  }

  if (!sawTerminal) {
    throw new ModelAdapterError('Gemini SSE stream ended prematurely before finishReason', {
      kind: 'stream_dropped',
      retryable: true,
    })
  }

  return {
    text,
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
  didTimeout: () => boolean,
): Promise<LlmResponse> {
  let text = ''
  let sawDone = false
  let finishReason: LlmResponse['finishReason'] = 'unknown'
  let usage: LlmResponse['usage']
  const toolCalls: LlmToolCall[] = []

  for await (const line of iterateNdjsonLines(body, request.signal, didTimeout)) {
    let chunk: {
      message?: {
        content?: string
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

    if (chunk.message?.content) {
      text += chunk.message.content
      request.onDelta?.({ type: 'text', text: chunk.message.content })
    }

    for (const tc of chunk.message?.tool_calls ?? []) {
      if (!tc.function?.name) continue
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

  if (!sawDone) {
    throw new ModelAdapterError('Ollama NDJSON stream ended prematurely before done:true', {
      kind: 'stream_dropped',
      retryable: true,
    })
  }

  return {
    text,
    toolCalls,
    finishReason: finishReason === 'unknown' ? (toolCalls.length > 0 ? 'tool_calls' : 'stop') : finishReason,
    usage,
    routeId: route.id,
    provider: route.provider,
    modelName: route.modelName,
  }
}

function parseNonStreamingJson(
  route: ModelRouteConfig,
  data: Record<string, unknown>,
): LlmResponse {
  switch (route.provider) {
    case 'openai': {
      const choices = data.choices as
        | Array<{
            message?: {
              content?: string | null
              tool_calls?: Array<{
                id?: string
                function?: { name?: string; arguments?: string }
              }>
            }
            finish_reason?: string
          }>
        | undefined
      const msg = choices?.[0]?.message
      const toolCalls: LlmToolCall[] = (msg?.tool_calls ?? []).map((tc, i) => ({
        id: tc.id ?? `call_${i}`,
        name: tc.function?.name ?? '',
        arguments: safeJsonParseObject(tc.function?.arguments ?? '{}'),
        rawArguments: tc.function?.arguments,
      }))
      const usageRaw = data.usage as
        | { prompt_tokens?: number; completion_tokens?: number }
        | undefined
      return {
        text: msg?.content ?? '',
        toolCalls,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
        ...(usageRaw
          ? { usage: { inputTokens: usageRaw.prompt_tokens, outputTokens: usageRaw.completion_tokens } }
          : {}),
        routeId: route.id,
        provider: route.provider,
        modelName: route.modelName,
      }
    }
    case 'anthropic': {
      const blocks = (data.content ?? []) as Array<{
        type?: string
        text?: string
        id?: string
        name?: string
        input?: Record<string, unknown>
      }>
      const text = blocks
        .filter((b) => b.type === 'text' && b.text)
        .map((b) => b.text!)
        .join('')
      const toolCalls: LlmToolCall[] = blocks
        .filter((b) => b.type === 'tool_use')
        .map((b, i) => ({
          id: b.id ?? `tool_${i}`,
          name: b.name ?? '',
          arguments: b.input ?? {},
        }))
      const usageRaw = data.usage as { input_tokens?: number; output_tokens?: number } | undefined
      return {
        text,
        toolCalls,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
        ...(usageRaw
          ? { usage: { inputTokens: usageRaw.input_tokens, outputTokens: usageRaw.output_tokens } }
          : {}),
        routeId: route.id,
        provider: route.provider,
        modelName: route.modelName,
      }
    }
    case 'gemini': {
      const cands = (data.candidates ?? []) as Array<{
        content?: {
          parts?: Array<{
            text?: string
            functionCall?: { name: string; args?: Record<string, unknown> }
          }>
        }
      }>
      const parts = cands[0]?.content?.parts ?? []
      const text = parts
        .filter((p) => p.text)
        .map((p) => p.text!)
        .join('')
      const toolCalls: LlmToolCall[] = parts
        .filter((p) => p.functionCall)
        .map((p, i) => ({
          id: `gemini_${i}`,
          name: p.functionCall!.name,
          arguments: p.functionCall!.args ?? {},
        }))
      const usageRaw = data.usageMetadata as
        | { promptTokenCount?: number; candidatesTokenCount?: number }
        | undefined
      return {
        text,
        toolCalls,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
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
            tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>
          }
        | undefined
      const toolCalls: LlmToolCall[] = (msg?.tool_calls ?? []).map((tc, i) => ({
        id: `ollama_${i}`,
        name: tc.function?.name ?? '',
        arguments: tc.function?.arguments ?? {},
      }))
      return {
        text: msg?.content ?? '',
        toolCalls,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
        routeId: route.id,
        provider: route.provider,
        modelName: route.modelName,
      }
    }
  }
}

export async function invokeModelAdapter(
  route: ModelRouteConfig,
  apiKey: string | null,
  request: LlmRequest,
): Promise<LlmResponse> {
  const stream = request.stream ?? true
  const timeoutMs = request.timeoutMs ?? 60_000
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

  const { response, cleanup, didTimeout } = await fetchWithTimeoutAndAbort(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
    },
    timeoutMs,
    request.signal,
  )

  try {
    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw classifyHttpError(response.status, errText)
    }

    if (!stream || !response.body) {
      const json = (await response.json()) as Record<string, unknown>
      return parseNonStreamingJson(route, json)
    }

    switch (route.provider) {
      case 'openai':
        return await parseOpenAiStream(route, response.body, request, didTimeout)
      case 'anthropic':
        return await parseAnthropicStream(route, response.body, request, didTimeout)
      case 'gemini':
        return await parseGeminiStream(route, response.body, request, didTimeout)
      case 'ollama':
        return await parseOllamaStream(route, response.body, request, didTimeout)
    }
  } finally {
    cleanup()
  }
}
