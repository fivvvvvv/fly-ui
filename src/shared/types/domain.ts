import type {
  AppLocale,
  AppTheme,
  CanvasMode,
  CompanionSpecies,
  ModelProviderId,
  ModelRoleSlot,
  ViewportPreset,
  WorkbenchLayout,
} from '../constants/workbench'

export interface ProjectTokenColors {
  accent: string
  background: string
  surface: string
  text: string
  muted: string
  border: string
}

export interface ProjectTokenTypography {
  fontFamily: string
  headingFamily: string
  baseSizePx: number
  scaleRatio: number
}

export interface ProjectTokenSpacing {
  unitPx: number
  sectionPyPx: number
  cardPaddingPx: number
}

export interface ProjectTokenRadius {
  smPx: number
  mdPx: number
  lgPx: number
}

export interface ProjectTokenShadows {
  card: string
  elevated: string
}

export interface ProjectTokens {
  schemaVersion: 1
  sourceSkillSlug: string
  accent: string
  radius: number
  fontFamily: string
  paletteName: string
  colors: ProjectTokenColors
  typography: ProjectTokenTypography
  spacing: ProjectTokenSpacing
  radiusTokens: ProjectTokenRadius
  shadows: ProjectTokenShadows
}

export interface ProjectTokensPatch {
  schemaVersion?: 1
  sourceSkillSlug?: string
  accent?: string
  radius?: number
  fontFamily?: string
  paletteName?: string
  colors?: Partial<ProjectTokenColors>
  typography?: Partial<ProjectTokenTypography>
  spacing?: Partial<ProjectTokenSpacing>
  radiusTokens?: Partial<ProjectTokenRadius>
  shadows?: Partial<ProjectTokenShadows>
}

export interface ProjectMeta {
  id: string
  name: string
  mode: 'standalone' | 'repo'
  rootPath: string
  activeSkillSlug: string
  pendingTokenReset?: boolean
  tokens: ProjectTokens
  createdAt: string
  updatedAt: string
}

export interface ProjectAssetItem {
  fileName: string
  relativePath: string
  previewUrl: string
  mimeType: string
  sizeBytes: number
  createdAt: string
}

export type RepoFrameworkId =
  | 'nextjs'
  | 'vite-react'
  | 'react'
  | 'vue'
  | 'svelte'
  | 'astro'
  | 'nuxt'
  | 'angular'
  | 'vite'
  | 'unknown'

export type RepoPackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm'

export interface RepoDevScriptCandidate {
  name: string
  script: string
  command: string
  args: string[]
}

export interface RepoInspectionResult {
  repoPath: string
  repoName: string
  framework: RepoFrameworkId
  packageManager: RepoPackageManager
  candidateScripts: RepoDevScriptCandidate[]
  recommendedScript: string | null
  extractedTokens: ProjectTokensPatch
  previewTokens: ProjectTokens
  tokenSources: string[]
  gitignoreExists: boolean
  hasFlyUiIgnore: boolean
}

export interface EnsureGitignoreResult {
  gitignorePath: string
  updated: boolean
  created: boolean
  alreadyIgnored: boolean
}

export type RepoDevServerStatusKind =
  | 'idle'
  | 'awaiting-approval'
  | 'starting'
  | 'running'
  | 'stopped'
  | 'denied'
  | 'error'

export interface RepoDevServerStatus {
  projectId: string
  status: RepoDevServerStatusKind
  scriptName?: string
  command?: string
  targetUrl?: string
  proxyPath?: string
  pid?: number
  error?: string
  errorCode?: string
}

export interface Snapshot {
  id: string
  artboardId: string
  label: string
  labelEn?: string
  reason: string
  timestamp: string
  accentHex: string
  radiusPx: number
}

export type ArtifactTier = 'static' | 'app-runtime' | 'source-tree'

export type ArtifactEngineChoice = 'auto' | 'static' | 'app-runtime'

export interface Artboard {
  id: string
  projectId: string
  title: string
  titleEn: string
  parentId: string | null
  variantLabel?: string
  originLabel?: string
  originLabelEn?: string
  forkedFromSnapshotId?: string
  artifactTier?: ArtifactTier
  sourceFile: string
  previewPath: string
  x: number
  y: number
  width: number
  height: number
  snapshots: Snapshot[]
  activeSnapshotId: string
  themeMode: 'light' | 'dark'
}

export interface SelectedElementRect {
  left: number
  top: number
  width: number
  height: number
}

export interface ElementComputedSummary {
  text: string
  color: string
  backgroundColor: string
  fontSize: number
  fontFamily?: string
  fontWeight?: string
  borderRadius: number
  paddingTop: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
  marginTop?: number
  marginRight?: number
  marginBottom?: number
  marginLeft?: number
  boxShadow?: string
  borderWidth?: number
  borderColor?: string
  imageSrc?: string
  className?: string
  tagName: string
}

export type CanvasToolMode = 'select' | 'marquee'

export interface RegionSelectionSummary {
  count: number
  relPath?: string
  startLine?: number
  endLine?: number
  label?: string
}

export interface MarqueeRegionSelection {
  artboardId: string
  locs: string[]
  rect: SelectedElementRect
  regionSummary: RegionSelectionSummary
}

export interface SelectedElementInfo {
  artboardId: string
  loc: string
  endLine?: number
  kind: 'text' | 'button' | 'dynamic' | 'container'
  expr?: string
  textDynamic?: boolean
  classDynamic?: boolean
  srcDynamic?: boolean
  inLoop?: boolean
  textExpr?: string
  classExpr?: string
  computed: ElementComputedSummary
  rect: SelectedElementRect
}

export interface BoxSideSpacing {
  top?: number
  right?: number
  bottom?: number
  left?: number
}

export type BoxShadowPreset = 'none' | 'sm' | 'md' | 'lg'

export interface ElementPatchValues {
  text?: string
  color?: string
  backgroundColor?: string
  fontFamily?: string
  fontWeight?: string | number
  fontSize?: number
  padding?: number | BoxSideSpacing
  margin?: number | BoxSideSpacing
  borderRadius?: number
  boxShadow?: BoxShadowPreset | string
  borderWidth?: number
  borderColor?: string
  imageSrc?: string
}

export interface PatchElementResult {
  ok: boolean
  nextLoc?: string
  relPath?: string
  beforeContent?: string
  afterContent?: string
  blockedReason?: string
  code?: string
}

export interface RestoreSourceResult {
  ok: boolean
  relPath: string
  focusLoc?: string
  error?: string
}

export interface SourceContextLine {
  lineNumber: number
  text: string
  highlighted: boolean
}

export interface SourceContextResult {
  ok: boolean
  relPath: string
  startLine: number
  startCol: number
  endLine: number
  endCol: number
  lines: SourceContextLine[]
  snippet: string
  textDynamic: boolean
  classDynamic: boolean
  srcDynamic: boolean
  inLoop: boolean
  textExpr?: string
  classExpr?: string
  error?: string
}

export type SkillSource = 'bundled' | 'skillhub.cn' | 'clawhub' | 'github' | 'local'

export interface SkillPresetQuickControl {
  key: string
  label: { zh: string; en: string }
  type: 'select' | 'chips' | 'color-palette' | 'variant-count'
  options?: Array<{ value: string; label: { zh: string; en: string } }>
  defaultValue: unknown
}

export interface SkillPresetManifest {
  id: string
  skillSlug: string
  displayName: { zh: string; en: string }
  summary: { zh: string; en: string }
  quickControls?: SkillPresetQuickControl[]
  designSystemBridge?: {
    sourceFileGlob: string
    parser: 'markdown-tokens' | 'css-vars' | 'json'
  }
  fallbackCapabilities?: Array<'ts-bm25-csv-search'>
  attribution: {
    upstreamRepo: string
    license: string
    bundledVersion: string
  }
}

export interface SkillFrontmatter {
  name: string
  description: string
  triggers: string[]
  version?: string
  license?: string
  metadata?: Record<string, unknown>
}

export interface ParsedSkillDocument {
  frontmatter: SkillFrontmatter
  body: string
}

export interface DesignSkillSummary {
  slug: string
  name: string
  summary: { zh: string; en: string }
  bundled: boolean
  installed: boolean
  hasPreset: boolean
  tags: string[]
  source: SkillSource
  version?: string
  license?: string
  downloadUrl?: string
  preset?: SkillPresetManifest
}

export interface SkillOperationResult {
  ok: boolean
  code?: string
  slug?: string
  skill?: DesignSkillSummary
  message: string
  messageEn: string
}

export interface SkillHubSearchResult {
  ok: boolean
  items: DesignSkillSummary[]
  error?: {
    code: string
    message: string
    messageEn: string
  }
}

export interface PromptAttachmentInput {
  id?: string
  kind: 'prd' | 'file' | 'image'
  label: string
  content: string
  mimeType?: string
  dataBase64?: string
}

export interface DesignBriefTokenPlan {
  mode: 'inherit' | 'reset'
  sourceSkillSlug: string
  accent: string
  paletteName: string
  fontFamily?: string
  headingFamily?: string
  radius?: number
  colors?: Partial<ProjectTokenColors>
}

export interface DesignBriefDraft {
  id: string
  skillSlug: string
  prompt: string
  title?: string
  titleEn?: string
  summary?: string
  summaryEn?: string
  accent: string
  direction: 'editorial' | 'hardware' | 'minimal' | string
  variantCount: 1 | 2 | 3
  fastSkip: boolean
  confirmed: boolean
  artifactEngine?: ArtifactEngineChoice
  quickControls?: SkillPresetQuickControl[]
  controlValues?: Record<string, unknown>
  tokenPlan?: DesignBriefTokenPlan
  visionSummary?: string
  knowledgeNotes?: string[]
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string | null
  targetLoc?: string | null
}

export type AgentPhaseStepStatus = 'pending' | 'running' | 'done' | 'warn' | 'error'

export type AgentPhaseStepKind = 'phase' | 'tool' | 'preflight' | 'retry' | 'system'

export interface AgentPhaseStep {
  id: string
  title: string
  titleEn?: string
  durationLabel: string
  status: AgentPhaseStepStatus
  kind?: AgentPhaseStepKind
  detail?: string
  detailEn?: string
  startedAt?: string
  finishedAt?: string
}

export type AgentRunStage =
  | 'idle'
  | 'stage1_brief'
  | 'stage2_generate'
  | 'scoped_iteration'
  | 'vision_analysis'
  | 'preflight'
  | 'visual_audit'
  | 'committing'

export type VisualAuditIssueSeverity = 'critical' | 'high' | 'medium' | 'low'

export type VisualAuditIssueCategory =
  | 'runtime_error'
  | 'compile_error'
  | 'broken_image'
  | 'failed_resource'
  | 'horizontal_overflow'
  | 'text_truncation'
  | 'overlap'
  | 'zero_size'
  | 'blank_screen'
  | 'contrast'
  | 'visual_defect'

export interface VisualAuditIssue {
  id: string
  category: VisualAuditIssueCategory
  severity: VisualAuditIssueSeverity
  source: 'deterministic' | 'vision'
  message: string
  messageEn: string
  loc?: string
  selector?: string
  suggestion?: string
  suggestionEn?: string
  fixed?: boolean
  detail?: string
}

export interface VisualAuditDeterministicMetrics {
  runtimeErrors: number
  compileErrors: number
  consoleErrors: number
  brokenImages: number
  failedResources: number
  overflowIssues: number
  truncationIssues: number
  overlapIssues: number
  zeroSizeElements: number
  blankScreen: boolean
  readyTimedOut: boolean
  hardFaultCount: number
}

export interface VisualAuditRoundSummary {
  round: number
  phase: 'initial' | 'self_heal' | 'recheck'
  passed: boolean
  hardFaultCount: number
  issueCount: number
  snapshotIdBeforeHeal?: string
  healedFiles?: string[]
  rolledBack?: boolean
  rollbackReason?: string
  rollbackReasonEn?: string
  completedAt: string
}

export type VisualAuditVisionStatus =
  | 'used'
  | 'skipped_not_needed'
  | 'degraded_no_vision'
  | 'degraded_error'

/**
 * 紧凑结构化 Visual Audit / Visual Self-Heal 摘要（严格不含大体积 PNG dataBase64）
 */
export interface VisualAuditSummary {
  artboardId: string
  artboardTitle?: string
  artboardTitleEn?: string
  viewportPreset: ViewportPreset
  passed: boolean
  status: 'passed' | 'healed' | 'warn' | 'failed' | 'skipped'
  mode: 'auto' | 'manual_audit' | 'manual_self_heal'
  visionStatus: VisualAuditVisionStatus
  visionNotice?: string
  visionNoticeEn?: string
  maxRounds: number
  roundsExecuted: number
  rolledBack: boolean
  rollbackSnapshotId?: string
  rollbackReason?: string
  rollbackReasonEn?: string
  metrics: VisualAuditDeterministicMetrics
  issues: VisualAuditIssue[]
  rounds: VisualAuditRoundSummary[]
  summary: string
  summaryEn: string
  auditedAt: string
}

export interface AgentRunRouteMeta {
  routeId?: string
  roleSlot?: ModelRoleSlot
  provider?: ModelProviderId
  label?: string
  modelName?: string
}

export interface AgentRunProgressMetrics {
  step?: number
  textBytes: number
  toolBytes: number
  thinkingBytes: number
  activeFiles?: string[]
  preflightRetries?: number
  stagedCount?: number
  requestedCount?: number
}

export type AgentRunFinishReason =
  | 'stop'
  | 'tool_calls'
  | 'length'
  | 'safety'
  | 'content_filter'
  | 'unknown'

export interface AgentRunDiagnostics {
  provider?: ModelProviderId
  modelName?: string
  routeId?: string
  routeLabel?: string
  roleSlot?: ModelRoleSlot
  stage: AgentRunStage
  errorCode?: string
  errorKind?: string
  httpStatus?: number
  finishReason?: AgentRunFinishReason
  stepsExecuted?: number
  toolCalls?: string[]
  rawExcerpt?: string
  summary: string
  summaryEn: string
  retryable?: boolean
  cooldownCleared?: boolean
  occurredAt: string
}

export interface AgentRunRetryPayload {
  kind: 'send_prompt' | 'confirm_brief' | 'scoped_edit'
  projectId: string
  prompt?: string
  attachmentLabels?: string[]
  attachments?: PromptAttachmentInput[]
  cdpAudit?: boolean
  fastSkip?: boolean
  artifactEngine?: ArtifactEngineChoice
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string
  targetLoc?: string
  briefId?: string
  accent?: string
  direction?: string
  variantCount?: 1 | 2 | 3
  controlValues?: Record<string, unknown>
  artboardId?: string
  loc?: string
  locs?: string[]
  regionSummary?: RegionSelectionSummary
  instruction?: string
}

export type AgentRunTraceStatus =
  | 'running'
  | 'awaiting_brief'
  | 'awaiting_permission'
  | 'complete'
  | 'warn'
  | 'error'
  | 'cancelled'

export interface AgentRunTrace {
  runId: string
  status: AgentRunTraceStatus
  stage: AgentRunStage
  routeMeta?: AgentRunRouteMeta
  thinking: string
  thinkingTruncated?: boolean
  thinkingBytes: number
  thinkingStartedAt?: string
  thinkingFinishedAt?: string
  hasNativeThinking?: boolean
  steps: AgentPhaseStep[]
  progress?: AgentRunProgressMetrics
  startedAt: string
  finishedAt?: string
  durationMs?: number
  diagnostics?: AgentRunDiagnostics
  brief?: DesignBriefDraft
  retryPayload?: AgentRunRetryPayload
  visualAudit?: VisualAuditSummary
  visualAudits?: VisualAuditSummary[]
}

export interface AgentStreamFailoverMeta {
  roleSlot: ModelRoleSlot
  fromRouteId: string
  fromLabel: string
  toRouteId: string
  toLabel: string
  reason: string
  cooldownMs: number
}

export type SandboxTier = 'L0' | 'L1' | 'L2'

export type PermissionDecision = 'allow-once' | 'allow-session' | 'deny'

export type PermissionOperationKind =
  | 'path_access'
  | 'shell_command'
  | 'package_install'
  | 'network_request'
  | 'script_exec'

export interface PermissionPromptRequest {
  requestId: string
  runId: string
  tier: 'L2'
  operationKind: PermissionOperationKind
  target: string
  command?: string
  reason: string
  reasonEn: string
  sessionScopeKey: string
  createdAt: string
}

export interface PythonRuntimeProgress {
  stage: 'checking' | 'downloading' | 'verifying' | 'extracting' | 'ready' | 'fallback' | 'error'
  percent: number
  downloadedBytes?: number
  totalBytes?: number
  message: string
  messageEn: string
}

export interface AgentSessionMessage {
  id: string
  runId?: string
  role: 'user' | 'phase' | 'system' | 'failover' | 'permission' | 'missing_key'
  text: string
  textEn?: string
  i18nKey?: string
  steps?: AgentPhaseStep[]
  badge?: string
  attachmentLabels?: string[]
  failover?: AgentStreamFailoverMeta
  permission?: {
    requestId: string
    operationKind: PermissionOperationKind
    target: string
    decision?: PermissionDecision
  }
  errorCode?: string
  diagnostics?: AgentRunDiagnostics
  runTrace?: AgentRunTrace
  brief?: DesignBriefDraft
  visualAudit?: VisualAuditSummary
  visualAudits?: VisualAuditSummary[]
  createdAt: string
}

export interface AgentSessionSnapshot {
  schemaVersion: 1
  projectId: string
  activeSkillSlug: string
  messages: AgentSessionMessage[]
  briefDraft: DesignBriefDraft | null
  updatedAt: string
}

export interface AgentStreamEvent {
  runId: string
  type:
    | 'phase'
    | 'thinking_delta'
    | 'trace_update'
    | 'brief'
    | 'complete'
    | 'error'
    | 'cancelled'
    | 'failover'
    | 'permission_request'
    | 'runtime_progress'
    | 'missing_key'
  stage?: AgentRunStage
  routeMeta?: AgentRunRouteMeta
  thinkingDelta?: string
  thinkingBytes?: number
  progress?: AgentRunProgressMetrics
  trace?: AgentRunTrace
  diagnostics?: AgentRunDiagnostics
  message: string
  messageEn?: string
  errorCode?: string
  badge?: string
  steps?: AgentPhaseStep[]
  brief?: DesignBriefDraft
  failover?: AgentStreamFailoverMeta
  permissionRequest?: PermissionPromptRequest
  runtimeProgress?: PythonRuntimeProgress
  artboards?: Artboard[]
  activeArtboardId?: string
  iteratedArtboardId?: string
  tokens?: ProjectTokens
  pendingTokenReset?: boolean
  visualAudit?: VisualAuditSummary
  visualAudits?: VisualAuditSummary[]
  notice?: {
    kind: string
    message: string
    messageEn: string
  }
}

export interface ModelRouteConfig {
  id: string
  roleSlot: ModelRoleSlot
  provider: ModelProviderId
  label: string
  baseUrl: string
  modelName: string
  priority: number
  enabled: boolean
  secretRef: string
  hasSecret: boolean
  maskedSecret: string | null
  updatedAt: string
}

export interface ModelConnectionTestResult {
  ok: boolean
  provider: ModelProviderId
  latencyMs: number
  message: string
  messageEn?: string
  mode: 'live'
}

export interface AppPreferences {
  theme: AppTheme
  themeExplicit: boolean
  locale: AppLocale
  layout: WorkbenchLayout
  splitLeftWidth: number
  companionVisible: boolean
  companionSpecies: CompanionSpecies
  cdpAuditEnabled: boolean
  cdpAuditMaxRounds: number
  trustMode: boolean
  fastSkip?: boolean
  pythonMirrorUrl?: string
}

export interface McpServerSummary {
  id: string
  name: string
  transport: 'streamable-http' | 'stdio'
  endpoint: string
  connected: boolean
  quotaUsed?: number
  quotaLimit?: number
}

export interface AppSettingsSnapshot {
  preferences: AppPreferences
  modelRoutes: ModelRouteConfig[]
  mcpServers: McpServerSummary[]
  runtime: {
    platform: string
    encryptionAvailable: boolean
    encryptionBackend: 'safeStorage' | 'unavailable'
    previewBaseUrl: string
    userDataPath: string
    phase: 1 | 2
  }
}

export interface CdpCapturePngResult {
  ok: boolean
  artboardId: string
  viewportPreset: ViewportPreset
  width: number
  height: number
  scale: 1 | 2 | 3
  fullPage: boolean
  transparent: boolean
  truncatedHeight?: boolean
  clipped?: boolean
  targetLoc?: string
  targetSelector?: string
  dataBase64?: string
  byteLength?: number
  errorCode?: string
  message?: string
  messageEn?: string
}

export interface CdpAuditSummary {
  artboardId: string
  passed: boolean
  consoleErrors: number
  overflowIssues: number
  brokenImages: number
  summary: string
  summaryEn: string
  viewportPreset: ViewportPreset
  metrics: VisualAuditDeterministicMetrics
  issues: VisualAuditIssue[]
  hardFaultCount: number
  matchedLocs?: string[]
  pageWidth?: number
  pageHeight?: number
  readyTimedOut?: boolean
  auditedAt?: string
}

export interface CdpComputedStyleNode {
  tagName: string
  id?: string
  className?: string
  loc?: string
  textPreview?: string
  rect: {
    x: number
    y: number
    width: number
    height: number
  }
  styles: Record<string, string>
  childrenCount: number
  depth: number
}

export interface CdpComputedStylesResult {
  ok: boolean
  artboardId: string
  viewportPreset: ViewportPreset
  targetLoc?: string
  targetSelector?: string
  nodes: CdpComputedStyleNode[]
  truncated?: boolean
  errorCode?: string
  message?: string
  messageEn?: string
}

export interface CdpDiagnosticsCounters {
  activeHosts: number
  attachedDebuggers: number
  totalSessionsCreated: number
  totalSessionsDisposed: number
}

export type FlyApplyTokensPayload = Pick<ProjectTokens, 'accent' | 'radius' | 'fontFamily'> &
  Partial<Pick<ProjectTokens, 'colors' | 'typography' | 'radiusTokens' | 'shadows'>>

/** Messages exchanged between Parent Workbench and isolated Artboard iframe */
export type ParentToIframeMessage =
  | { type: 'FLY_SET_MODE'; mode: CanvasMode }
  | { type: 'FLY_SET_TOOL_MODE'; toolMode: CanvasToolMode }
  | { type: 'FLY_APPLY_TOKENS'; tokens: FlyApplyTokensPayload }
  | {
      type: 'FLY_PATCH_ELEMENT'
      loc: string
      patch: ElementPatchValues
    }
  | {
      type: 'FLY_PATCH_COMMITTED'
      prevLoc: string
      nextLoc?: string
      artifactTier?: ArtifactTier
      hmrExpected?: boolean
      reverted?: boolean
    }
  | { type: 'FLY_CLEAR_SELECTION' }
  | { type: 'FLY_SELECT_LOC'; loc: string }

export type PreviewRuntimeErrorKind =
  | 'compile'
  | 'css'
  | 'react'
  | 'runtime'
  | 'unhandledrejection'

export interface PreviewRuntimeErrorPayload {
  artboardId: string
  kind: PreviewRuntimeErrorKind
  message: string
  stack?: string
  componentStack?: string
  sourceFile?: string
  line?: number
  column?: number
  timestamp: number
}

export type IframeToParentMessage =
  | { type: 'FLY_IFRAME_READY'; artboardId: string; loadedAt: number }
  | { type: 'FLY_ELEMENT_SELECTED'; element: SelectedElementInfo }
  | {
      type: 'FLY_REGION_SELECTED'
      artboardId: string
      locs: string[]
      rect: SelectedElementRect
      regionSummary: RegionSelectionSummary
    }
  | { type: 'FLY_DESELECT'; artboardId: string }
  | { type: 'FLY_EXIT_INTERACT'; artboardId: string }
  | { type: 'FLY_IFRAME_POINTER_ENTER'; artboardId: string }
  | {
      type: 'FLY_WHEEL'
      artboardId: string
      deltaX: number
      deltaY: number
      ctrlKey: boolean
      metaKey: boolean
      clientX: number
      clientY: number
    }
  | {
      type: 'FLY_SHORTCUT'
      key: string
      code: string
      metaKey: boolean
      ctrlKey: boolean
      shiftKey: boolean
    }
  | { type: 'FLY_SPACE_KEY'; pressed: boolean }
  | { type: 'FLY_RUNTIME_ERROR'; error: PreviewRuntimeErrorPayload }
  | { type: 'FLY_FIX_RUNTIME_ERROR'; error: PreviewRuntimeErrorPayload }
  | { type: 'FLY_RETRY_PREVIEW'; artboardId: string }
