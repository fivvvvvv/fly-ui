import type { ModelRoleSlot } from '@shared/constants/workbench'
import type { AgentRunRouteMeta } from '@shared/types/domain'
import {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_STREAM_TOTAL_TIMEOUT_MS,
  ModelAdapterError,
} from '../model/llmAdapter'
import type { ModelRouter } from '../model/modelRouter'
import type { LlmMessage, LlmResponse, LlmToolCall, LlmToolDefinition } from '../model/types'
import { sanitizeDiagnosticText } from '../utils/diagnosticSanitizer'

export interface ReActToolHandler {
  definition: LlmToolDefinition
  execute: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>
}

export interface ReActToolArgsParseErrorInfo {
  toolName: string
  parseError: string
  finishReason: LlmResponse['finishReason']
  rawExcerpt: string
}

export interface BoundedReActOptions {
  modelRouter: ModelRouter
  roleSlot: ModelRoleSlot
  systemPrompt: string
  initialMessages: LlmMessage[]
  tools: ReActToolHandler[]
  maxSteps?: number
  /** Legacy step timeout fallback; mapped to idleTimeoutMs when idleTimeoutMs is not set. */
  stepTimeoutMs?: number
  idleTimeoutMs?: number
  totalTimeoutMs?: number
  maxTokens?: number
  signal: AbortSignal
  onRouteSelected?: (meta: AgentRunRouteMeta) => void
  onStep?: (stepIndex: number, toolCalls: LlmToolCall[]) => void
  onToolResult?: (info: {
    step: number
    toolCall: LlmToolCall
    ok: boolean
    output: string
    error?: string
    durationMs: number
  }) => void
  onTextDelta?: (delta: string) => void
  onThinkingDelta?: (delta: string, native: boolean) => void
  onProgress?: (info: {
    step: number
    textBytes: number
    toolBytes: number
    thinkingBytes: number
    activeFiles: string[]
  }) => void
  shouldFinalize?: () => boolean
  emptyResponseNudge?: string
}

export interface BoundedReActResult {
  text: string
  reasoning: string
  hasNativeReasoning: boolean
  finishReason: LlmResponse['finishReason']
  routeMeta?: AgentRunRouteMeta
  stepsExecuted: number
  toolNamesCalled: string[]
  lastToolCalls: LlmToolCall[]
  toolArgsParseError?: ReActToolArgsParseErrorInfo
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ModelAdapterError('Agent ReAct loop aborted by caller', {
      kind: 'aborted',
      retryable: false,
      tripsCircuitBreaker: false,
    })
  }
}

const STREAM_FILE_PATH_RE =
  /"(?:filePath|path|relativePath)"\s*:\s*"([^"\\]{1,120}\.[a-zA-Z0-9]{1,8})"|"((?:src\/)?[a-zA-Z0-9._/-]{1,100}\.(?:tsx|ts|jsx|js|css|html|svg|json|swift|dart|kt|md))"\s*:/g

function collectActiveFilePathsFromChunk(buffer: string, seen: Set<string>): boolean {
  let added = false
  STREAM_FILE_PATH_RE.lastIndex = 0
  let match = STREAM_FILE_PATH_RE.exec(buffer)
  while (match !== null) {
    const candidate = (match[1] ?? match[2] ?? '').trim()
    if (candidate && !candidate.includes('..') && !seen.has(candidate)) {
      seen.add(candidate)
      added = true
    }
    match = STREAM_FILE_PATH_RE.exec(buffer)
  }
  return added
}

function parseToolResultOk(output: string): { ok: boolean; error?: string } {
  try {
    const parsed = JSON.parse(output) as { ok?: boolean; error?: unknown }
    if (parsed && typeof parsed === 'object') {
      if (parsed.ok === false || typeof parsed.error === 'string') {
        return {
          ok: false,
          error: typeof parsed.error === 'string' ? parsed.error : 'Tool returned ok=false',
        }
      }
    }
  } catch {
    // Non-JSON tool output (e.g. SKILL.md / tokens.json raw text) is considered successful
  }
  return { ok: true }
}

export async function runBoundedReActLoop(
  options: BoundedReActOptions,
): Promise<BoundedReActResult> {
  const maxSteps = Math.max(1, options.maxSteps ?? 6)
  const idleTimeoutMs =
    options.idleTimeoutMs ?? options.stepTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
  const totalTimeoutMs =
    options.totalTimeoutMs ?? Math.max(DEFAULT_STREAM_TOTAL_TIMEOUT_MS, idleTimeoutMs)
  const messages: LlmMessage[] = [...options.initialMessages]
  const toolMap = new Map(options.tools.map((t) => [t.definition.name, t]))
  const toolDefinitions = options.tools.map((t) => t.definition)
  const toolNamesCalled: string[] = []
  let lastToolCalls: LlmToolCall[] = []
  let lastFinishReason: LlmResponse['finishReason'] = 'unknown'
  let lastRouteMeta: AgentRunRouteMeta | undefined
  let reasoningAcc = ''
  let hasNativeReasoning = false
  let lastToolArgsParseError: ReActToolArgsParseErrorInfo | undefined

  let textBytes = 0
  let toolBytes = 0
  let thinkingBytes = 0
  let emptyRetries = 0
  const activeFileSet = new Set<string>()

  const handleRouteSelected = (meta: AgentRunRouteMeta) => {
    lastRouteMeta = meta
    options.onRouteSelected?.(meta)
  }

  for (let step = 0; step < maxSteps; step += 1) {
    throwIfAborted(options.signal)
    let stepToolArgsBuffer = ''

    const response = await options.modelRouter.generate(options.roleSlot, {
      systemPrompt: options.systemPrompt,
      messages,
      tools: toolDefinitions.length > 0 ? toolDefinitions : undefined,
      stream: true,
      idleTimeoutMs,
      totalTimeoutMs,
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      signal: options.signal,
      onRouteSelected: handleRouteSelected,
      onDelta: (delta) => {
        if (delta.type === 'reasoning') {
          reasoningAcc += delta.text
          hasNativeReasoning = true
          thinkingBytes += Buffer.byteLength(delta.text, 'utf8')
          options.onThinkingDelta?.(delta.text, delta.native !== false)
          options.onProgress?.({
            step: step + 1,
            textBytes,
            toolBytes,
            thinkingBytes,
            activeFiles: [...activeFileSet],
          })
        } else if (delta.type === 'text') {
          textBytes += Buffer.byteLength(delta.text, 'utf8')
          options.onTextDelta?.(delta.text)
          options.onProgress?.({
            step: step + 1,
            textBytes,
            toolBytes,
            thinkingBytes,
            activeFiles: [...activeFileSet],
          })
        } else if (delta.type === 'tool_call_delta' && delta.argumentsDelta) {
          toolBytes += Buffer.byteLength(delta.argumentsDelta, 'utf8')
          stepToolArgsBuffer = (stepToolArgsBuffer + delta.argumentsDelta).slice(-4096)
          collectActiveFilePathsFromChunk(stepToolArgsBuffer, activeFileSet)
          options.onProgress?.({
            step: step + 1,
            textBytes,
            toolBytes,
            thinkingBytes,
            activeFiles: [...activeFileSet],
          })
        }
      },
    })

    lastFinishReason = response.finishReason
    lastRouteMeta = lastRouteMeta ?? {
      routeId: response.routeId,
      roleSlot: options.roleSlot,
      provider: response.provider,
      modelName: response.modelName,
    }

    if (response.toolCalls.length === 0) {
      if (
        !response.text.trim() &&
        options.emptyResponseNudge &&
        step < maxSteps - 1 &&
        emptyRetries < 2
      ) {
        emptyRetries += 1
        messages.push({ role: 'user', content: options.emptyResponseNudge })
        continue
      }
      return {
        text: response.text,
        reasoning: reasoningAcc,
        hasNativeReasoning,
        finishReason: lastFinishReason,
        routeMeta: lastRouteMeta,
        stepsExecuted: step + 1,
        toolNamesCalled,
        lastToolCalls,
        ...(lastToolArgsParseError ? { toolArgsParseError: lastToolArgsParseError } : {}),
      }
    }

    lastToolCalls = response.toolCalls
    options.onStep?.(step + 1, response.toolCalls)

    messages.push({
      role: 'assistant',
      content: response.text,
      toolCalls: response.toolCalls,
    })

    for (const tc of response.toolCalls) {
      throwIfAborted(options.signal)
      toolNamesCalled.push(tc.name)
      const toolStartMs = Date.now()
      const handler = toolMap.get(tc.name)
      let toolOutput: string

      if (tc.argumentsParseError) {
        const rawExcerpt = sanitizeDiagnosticText(tc.rawArguments ?? '', undefined, 400)
        const truncated = response.finishReason === 'length'
        lastToolArgsParseError = {
          toolName: tc.name,
          parseError: tc.argumentsParseError,
          finishReason: response.finishReason,
          rawExcerpt,
        }
        const errMsg = truncated
          ? `Tool "${tc.name}" arguments JSON was truncated (finishReason=length): ${tc.argumentsParseError}`
          : `Tool "${tc.name}" arguments JSON parse failed (finishReason=${response.finishReason}): ${tc.argumentsParseError}`
        toolOutput = JSON.stringify({
          ok: false,
          error: errMsg,
          code: truncated ? 'TOOL_ARGS_TRUNCATED' : 'TOOL_ARGS_INVALID',
          finishReason: response.finishReason,
          truncated,
          hint: truncated
            ? 'Your previous tool call was cut off by output length limit. Output a more concise, strictly valid JSON tool call.'
            : 'Tool arguments JSON was malformed. Retry with strictly valid JSON.',
        })
        options.onToolResult?.({
          step: step + 1,
          toolCall: tc,
          ok: false,
          output: toolOutput,
          error: errMsg,
          durationMs: Date.now() - toolStartMs,
        })
      } else if (!handler) {
        const errMsg = `Unknown tool: ${tc.name}`
        toolOutput = JSON.stringify({ ok: false, error: errMsg })
        options.onToolResult?.({
          step: step + 1,
          toolCall: tc,
          ok: false,
          output: toolOutput,
          error: errMsg,
          durationMs: Date.now() - toolStartMs,
        })
      } else {
        try {
          toolOutput = await handler.execute(tc.arguments, options.signal)
          const parsedStatus = parseToolResultOk(toolOutput)
          if (parsedStatus.ok) {
            lastToolArgsParseError = undefined
          }
          options.onToolResult?.({
            step: step + 1,
            toolCall: tc,
            ok: parsedStatus.ok,
            output: toolOutput,
            error: parsedStatus.error,
            durationMs: Date.now() - toolStartMs,
          })
        } catch (err) {
          if (err instanceof ModelAdapterError && err.kind === 'aborted') {
            throw err
          }
          if (options.signal.aborted) {
            throwIfAborted(options.signal)
          }
          const errMsg = err instanceof Error ? err.message : String(err)
          toolOutput = JSON.stringify({ ok: false, error: errMsg })
          options.onToolResult?.({
            step: step + 1,
            toolCall: tc,
            ok: false,
            output: toolOutput,
            error: errMsg,
            durationMs: Date.now() - toolStartMs,
          })
        }
      }

      messages.push({
        role: 'tool',
        toolCallId: tc.id,
        toolName: tc.name,
        content: toolOutput,
      })
    }

    if (options.shouldFinalize?.()) {
      throwIfAborted(options.signal)
      try {
        const summaryRes = await options.modelRouter.generate(options.roleSlot, {
          systemPrompt: options.systemPrompt,
          messages,
          stream: true,
          idleTimeoutMs: Math.min(15_000, idleTimeoutMs),
          totalTimeoutMs: Math.min(30_000, totalTimeoutMs),
          maxTokens: 512,
          signal: options.signal,
          onRouteSelected: handleRouteSelected,
          onDelta: (delta) => {
            if (delta.type === 'reasoning') {
              reasoningAcc += delta.text
              hasNativeReasoning = true
              thinkingBytes += Buffer.byteLength(delta.text, 'utf8')
              options.onThinkingDelta?.(delta.text, delta.native !== false)
            } else if (delta.type === 'text') {
              options.onTextDelta?.(delta.text)
            }
          },
        })
        lastFinishReason = summaryRes.finishReason
        return {
          text: summaryRes.text,
          reasoning: reasoningAcc,
          hasNativeReasoning,
          finishReason: lastFinishReason,
          routeMeta: lastRouteMeta,
          stepsExecuted: step + 2,
          toolNamesCalled,
          lastToolCalls,
        }
      } catch (err) {
        if ((err instanceof ModelAdapterError && err.kind === 'aborted') || options.signal.aborted) {
          throw err
        }
        return {
          text: response.text,
          reasoning: reasoningAcc,
          hasNativeReasoning,
          finishReason: lastFinishReason,
          routeMeta: lastRouteMeta,
          stepsExecuted: step + 1,
          toolNamesCalled,
          lastToolCalls,
        }
      }
    }
  }

  throwIfAborted(options.signal)
  const finalRes = await options.modelRouter.generate(options.roleSlot, {
    systemPrompt: options.systemPrompt,
    messages: [
      ...messages,
      {
        role: 'user',
        content:
          'Tool call budget reached. Output the final structured JSON response immediately without calling any further tools.',
      },
    ],
    stream: true,
    idleTimeoutMs,
    totalTimeoutMs,
    ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
    signal: options.signal,
    onRouteSelected: handleRouteSelected,
    onDelta: (delta) => {
      if (delta.type === 'reasoning') {
        reasoningAcc += delta.text
        hasNativeReasoning = true
        thinkingBytes += Buffer.byteLength(delta.text, 'utf8')
        options.onThinkingDelta?.(delta.text, delta.native !== false)
      } else if (delta.type === 'text') {
        options.onTextDelta?.(delta.text)
      }
    },
  })

  return {
    text: finalRes.text,
    reasoning: reasoningAcc,
    hasNativeReasoning,
    finishReason: finalRes.finishReason,
    routeMeta: lastRouteMeta,
    stepsExecuted: maxSteps + 1,
    toolNamesCalled,
    lastToolCalls,
    ...(lastToolArgsParseError ? { toolArgsParseError: lastToolArgsParseError } : {}),
  }
}
