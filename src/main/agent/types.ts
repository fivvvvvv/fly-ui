import type {
  DesignBriefDraft,
  PromptAttachmentInput,
  RegionSelectionSummary,
} from '@shared/types/domain'

export interface AgentProviderCapabilities {
  id: 'builtin' | 'external-cli'
  name: string
  supportsTwoStageBrief: boolean
  supportsMultimodalVision: boolean
  supportsToolLoop: boolean
}

export interface AgentStartBriefParams {
  projectId: string
  skillSlug: string
  prompt: string
  attachments?: PromptAttachmentInput[]
  artifactEngine?: 'auto' | 'static' | 'app-runtime'
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string
  targetLoc?: string
}

export interface AgentSendPromptParams {
  projectId: string
  prompt: string
  attachmentLabels: string[]
  attachments?: PromptAttachmentInput[]
  cdpAudit: boolean
  fastSkip?: boolean
  artifactEngine?: 'auto' | 'static' | 'app-runtime'
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string
  targetLoc?: string
}

export interface AgentConfirmBriefParams {
  briefId: string
  projectId: string
  accent: string
  direction: string
  variantCount: 1 | 2 | 3
  fastSkip: boolean
  artifactEngine?: 'auto' | 'static' | 'app-runtime'
  controlValues?: Record<string, unknown>
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string
  targetLoc?: string
}

export interface AgentScopedEditParams {
  projectId: string
  artboardId: string
  loc: string
  locs?: string[]
  regionSummary?: RegionSelectionSummary
  instruction: string
}

export interface AgentRunResult {
  runId: string
  code?: string
}

/**
 * ADR-0004 execution abstraction decoupling IPC/Workbench from the runtime
 * implementation (V1 BuiltInAgentProvider; V2 ExternalCliAgentProvider).
 */
export interface IAgentExecutionProvider {
  readonly capabilities: AgentProviderCapabilities
  startBrief(params: AgentStartBriefParams): Promise<DesignBriefDraft>
  sendPrompt(params: AgentSendPromptParams): Promise<AgentRunResult>
  confirmBrief(params: AgentConfirmBriefParams): Promise<AgentRunResult>
  selectAreaForAI(params: AgentScopedEditParams): Promise<AgentRunResult>
  cancelRun(runId: string): boolean
}
