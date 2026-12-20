import type { ModelRoleSlot } from '@shared/constants/workbench'
import { ModelAdapterError } from '../model/llmAdapter'
import type { ModelRouter } from '../model/modelRouter'
import type { LlmMessage, LlmToolCall, LlmToolDefinition } from '../model/types'

export interface ReActToolHandler {
  definition: LlmToolDefinition
  execute: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>
}

export interface BoundedReActOptions {
  modelRouter: ModelRouter
  roleSlot: ModelRoleSlot
  systemPrompt: string
  initialMessages: LlmMessage[]
  tools: ReActToolHandler[]
  maxSteps?: number
  stepTimeoutMs?: number
  maxTokens?: number
  signal: AbortSignal
  onStep?: (stepIndex: number, toolCalls: LlmToolCall[]) => void
  onTextDelta?: (delta: string) => void
  onProgress?: (info: { step: number; textBytes: number; toolBytes: number }) => void
  shouldFinalize?: () => boolean
  emptyResponseNudge?: string
}

export interface BoundedReActResult {
  text: string
  stepsExecuted: number
  toolNamesCalled: string[]
  lastToolCalls: LlmToolCall[]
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

export async function runBoundedReActLoop(
  options: BoundedReActOptions,
): Promise<BoundedReActResult> {
  const maxSteps = Math.max(1, options.maxSteps ?? 6)
  const stepTimeoutMs = options.stepTimeoutMs ?? 30_000
  const messages: LlmMessage[] = [...options.initialMessages]
  const toolMap = new Map(options.tools.map((t) => [t.definition.name, t]))
  const toolDefinitions = options.tools.map((t) => t.definition)
  const toolNamesCalled: string[] = []
  let lastToolCalls: LlmToolCall[] = []

  let textBytes = 0
  let toolBytes = 0
  let emptyRetries = 0

  for (let step = 0; step < maxSteps; step += 1) {
    throwIfAborted(options.signal)

    const response = await options.modelRouter.generate(options.roleSlot, {
      systemPrompt: options.systemPrompt,
      messages,
      tools: toolDefinitions.length > 0 ? toolDefinitions : undefined,
      stream: true,
      timeoutMs: stepTimeoutMs,
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      signal: options.signal,
      onDelta: (delta) => {
        if (delta.type === 'text') {
          textBytes += delta.text.length
          options.onTextDelta?.(delta.text)
          options.onProgress?.({ step: step + 1, textBytes, toolBytes })
        } else if (delta.type === 'tool_call_delta' && delta.argumentsDelta) {
          toolBytes += delta.argumentsDelta.length
          options.onProgress?.({ step: step + 1, textBytes, toolBytes })
        }
      },
    })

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
        stepsExecuted: step + 1,
        toolNamesCalled,
        lastToolCalls,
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
      const handler = toolMap.get(tc.name)
      let toolOutput: string
      if (!handler) {
        toolOutput = JSON.stringify({ error: `Unknown tool: ${tc.name}` })
      } else {
        try {
          toolOutput = await handler.execute(tc.arguments, options.signal)
        } catch (err) {
          if (err instanceof ModelAdapterError && err.kind === 'aborted') {
            throw err
          }
          if (options.signal.aborted) {
            throwIfAborted(options.signal)
          }
          toolOutput = JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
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
          timeoutMs: Math.min(15_000, stepTimeoutMs),
          maxTokens: 512,
          signal: options.signal,
          onDelta: (delta) => {
            if (delta.type === 'text') {
              options.onTextDelta?.(delta.text)
            }
          },
        })
        return {
          text: summaryRes.text,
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
    timeoutMs: stepTimeoutMs,
    ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
    signal: options.signal,
    onDelta: (delta) => {
      if (delta.type === 'text') {
        options.onTextDelta?.(delta.text)
      }
    },
  })

  return {
    text: finalRes.text,
    stepsExecuted: maxSteps + 1,
    toolNamesCalled,
    lastToolCalls,
  }
}
