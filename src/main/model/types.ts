import type { ModelProviderId, ModelRoleSlot } from '@shared/constants/workbench'

export type LlmMessageRole = 'system' | 'user' | 'assistant' | 'tool'

export interface LlmTextPart {
  type: 'text'
  text: string
}

export interface LlmImagePart {
  type: 'image'
  mimeType: string
  dataBase64?: string
  url?: string
}

export type LlmContentPart = LlmTextPart | LlmImagePart

export interface LlmToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  rawArguments?: string
}

export interface LlmToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface LlmMessage {
  role: LlmMessageRole
  content: string | LlmContentPart[]
  toolCalls?: LlmToolCall[]
  toolCallId?: string
  toolName?: string
}

export type LlmStreamDelta =
  | { type: 'text'; text: string }
  | {
      type: 'tool_call_delta'
      index: number
      id?: string
      name?: string
      argumentsDelta?: string
    }

export interface LlmRequest {
  systemPrompt?: string
  messages: LlmMessage[]
  tools?: LlmToolDefinition[]
  temperature?: number
  maxTokens?: number
  stream?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  onDelta?: (delta: LlmStreamDelta) => void
}

export interface LlmResponse {
  text: string
  toolCalls: LlmToolCall[]
  finishReason: 'stop' | 'tool_calls' | 'length' | 'unknown'
  usage?: {
    inputTokens?: number
    outputTokens?: number
  }
  routeId?: string
  provider: ModelProviderId
  modelName: string
}

export type ModelErrorKind =
  | 'invalid_url'
  | 'aborted'
  | 'auth'
  | 'rate_limit'
  | 'server_error'
  | 'timeout'
  | 'network'
  | 'stream_dropped'
  | 'bad_request'
  | 'parse_error'

export interface ModelFailoverEvent {
  roleSlot: ModelRoleSlot
  resolvedFromSlot: ModelRoleSlot
  fromRouteId: string
  fromLabel: string
  fromProvider: ModelProviderId
  toRouteId: string
  toLabel: string
  toProvider: ModelProviderId
  reason: string
  statusCode?: number
  cooldownMs: number
}
