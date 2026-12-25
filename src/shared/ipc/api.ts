import type { z } from 'zod'
import type {
  AddMcpServerInputSchema,
  AgentRunVisualAuditInputSchema,
  AgentRunVisualSelfHealInputSchema,
  CallMcpToolInputSchema,
  CancelRunInputSchema,
  CdpCapturePngInputSchema,
  CdpInspectComputedStylesInputSchema,
  CdpRunVisualAuditInputSchema,
  ConfirmBriefInputSchema,
  CreateProjectInputSchema,
  CreateSnapshotInputSchema,
  DeleteModelRouteInputSchema,
  EnsureGitignoreInputSchema,
  ExportTargetInputSchema,
  ForkVariantInputSchema,
  GetRepoDevStatusInputSchema,
  GetSessionInputSchema,
  HasSecretInputSchema,
  ImportLocalSkillInputSchema,
  ImportProjectAssetInputSchema,
  InspectRepoInputSchema,
  InstallSkillInputSchema,
  ListArtboardsInputSchema,
  ListProjectAssetsInputSchema,
  MountRepoInputSchema,
  OpenProjectInputSchema,
  PatchElementInputSchema,
  PickDirectoryInputSchema,
  PickImageInputSchema,
  PickSkillImportSourceInputSchema,
  ReadSourceContextInputSchema,
  ResolvePermissionInputSchema,
  RestoreSourceInputSchema,
  RetryRunInputSchema,
  RollbackSnapshotInputSchema,
  SaveModelRouteInputSchema,
  SearchSkillHubInputSchema,
  SelectAreaForAiInputSchema,
  SendPromptInputSchema,
  SetLocaleInputSchema,
  SetPreferencesInputSchema,
  SetSecretInputSchema,
  SetThemeInputSchema,
  SkillSlugInputSchema,
  StartBriefInputSchema,
  StartRepoDevInputSchema,
  StopRepoDevInputSchema,
  SwitchSkillInputSchema,
  TestConnectionInputSchema,
  UpdateArtboardPositionInputSchema,
  UpdateTokensInputSchema,
} from './schemas'
import type {
  AgentSessionSnapshot,
  AgentStreamEvent,
  AppPreferences,
  AppSettingsSnapshot,
  Artboard,
  CdpAuditSummary,
  CdpCapturePngResult,
  CdpComputedStylesResult,
  CdpDiagnosticsCounters,
  DesignBriefDraft,
  DesignSkillSummary,
  EnsureGitignoreResult,
  McpServerSummary,
  ModelConnectionTestResult,
  ModelRouteConfig,
  PatchElementResult,
  PermissionDecision,
  ProjectAssetItem,
  ProjectMeta,
  RepoDevServerStatus,
  RepoInspectionResult,
  RestoreSourceResult,
  SkillHubSearchResult,
  SkillOperationResult,
  Snapshot,
  SourceContextResult,
} from '../types/domain'

export interface SecretStatusResult {
  keyId: string
  exists: boolean
  masked: string | null
  encryptionBackend: 'safeStorage' | 'unavailable'
}

export interface PhasePlaceholderResult {
  ok: boolean
  phaseTarget: number
  implemented: boolean
  message: string
  messageEn?: string
}

export interface FlyApi {
  project: {
    create(input: z.infer<typeof CreateProjectInputSchema>): Promise<ProjectMeta>
    open(input: z.infer<typeof OpenProjectInputSchema>): Promise<ProjectMeta>
    mountRepo(input: z.infer<typeof MountRepoInputSchema>): Promise<ProjectMeta>
    inspectRepo(input: z.infer<typeof InspectRepoInputSchema>): Promise<RepoInspectionResult>
    ensureGitignore(input: z.infer<typeof EnsureGitignoreInputSchema>): Promise<EnsureGitignoreResult>
    startRepoDev(input: z.infer<typeof StartRepoDevInputSchema>): Promise<RepoDevServerStatus>
    stopRepoDev(input: z.infer<typeof StopRepoDevInputSchema>): Promise<RepoDevServerStatus>
    getRepoDevStatus(input: z.infer<typeof GetRepoDevStatusInputSchema>): Promise<RepoDevServerStatus>
    listRecent(): Promise<ProjectMeta[]>
    getMeta(input: z.infer<typeof OpenProjectInputSchema>): Promise<ProjectMeta>
    updateTokens(input: z.infer<typeof UpdateTokensInputSchema>): Promise<ProjectMeta>
    pickDirectory(
      input?: z.infer<typeof PickDirectoryInputSchema>,
    ): Promise<{ canceled: boolean; path: string | null }>
    pickImage(
      input?: z.infer<typeof PickImageInputSchema>,
    ): Promise<{ canceled: boolean; path: string | null }>
    importAsset(input: z.infer<typeof ImportProjectAssetInputSchema>): Promise<ProjectAssetItem>
    listAssets(input: z.infer<typeof ListProjectAssetsInputSchema>): Promise<ProjectAssetItem[]>
  }
  skill: {
    listInstalled(): Promise<DesignSkillSummary[]>
    switchActive(input: z.infer<typeof SwitchSkillInputSchema>): Promise<ProjectMeta>
    searchHub(input: z.infer<typeof SearchSkillHubInputSchema>): Promise<SkillHubSearchResult>
    install(input: z.infer<typeof InstallSkillInputSchema>): Promise<SkillOperationResult>
    importLocal(input: z.infer<typeof ImportLocalSkillInputSchema>): Promise<SkillOperationResult>
    update(input: z.infer<typeof SkillSlugInputSchema>): Promise<SkillOperationResult>
    uninstall(input: z.infer<typeof SkillSlugInputSchema>): Promise<SkillOperationResult>
    pickImportSource(
      input?: z.infer<typeof PickSkillImportSourceInputSchema>,
    ): Promise<{ canceled: boolean; path: string | null }>
  }
  agent: {
    startBrief(input: z.infer<typeof StartBriefInputSchema>): Promise<DesignBriefDraft>
    confirmBrief(input: z.infer<typeof ConfirmBriefInputSchema>): Promise<{ runId: string; code?: string }>
    sendPrompt(input: z.infer<typeof SendPromptInputSchema>): Promise<{ runId: string; code?: string }>
    retryRun(
      input: z.infer<typeof RetryRunInputSchema>,
    ): Promise<{ runId: string; code?: string; cooldownCleared?: boolean }>
    cancelRun(input: z.infer<typeof CancelRunInputSchema>): Promise<{ cancelled: boolean }>
    resolvePermission(
      input: z.infer<typeof ResolvePermissionInputSchema>,
    ): Promise<{ resolved: boolean; decision: PermissionDecision }>
    getSession(input: z.infer<typeof GetSessionInputSchema>): Promise<AgentSessionSnapshot | null>
    runVisualAudit(
      input: z.infer<typeof AgentRunVisualAuditInputSchema>,
    ): Promise<{ runId: string; code?: string }>
    runVisualSelfHeal(
      input: z.infer<typeof AgentRunVisualSelfHealInputSchema>,
    ): Promise<{ runId: string; code?: string }>
    onStreamEvent(listener: (event: AgentStreamEvent) => void): () => void
  }
  canvas: {
    listArtboards(input: z.infer<typeof ListArtboardsInputSchema>): Promise<Artboard[]>
    forkVariant(input: z.infer<typeof ForkVariantInputSchema>): Promise<Artboard>
    rollbackSnapshot(input: z.infer<typeof RollbackSnapshotInputSchema>): Promise<Artboard>
    createSnapshot(input: z.infer<typeof CreateSnapshotInputSchema>): Promise<Snapshot>
    patchElement(input: z.infer<typeof PatchElementInputSchema>): Promise<PatchElementResult>
    restoreSource(input: z.infer<typeof RestoreSourceInputSchema>): Promise<RestoreSourceResult>
    readSourceContext(input: z.infer<typeof ReadSourceContextInputSchema>): Promise<SourceContextResult>
    selectAreaForAI(input: z.infer<typeof SelectAreaForAiInputSchema>): Promise<{ runId: string; code?: string }>
    updatePosition(input: z.infer<typeof UpdateArtboardPositionInputSchema>): Promise<{ ok: boolean }>
  }
  cdp: {
    capturePng(input: z.infer<typeof CdpCapturePngInputSchema>): Promise<CdpCapturePngResult>
    runVisualAudit(input: z.infer<typeof CdpRunVisualAuditInputSchema>): Promise<CdpAuditSummary>
    inspectComputedStyles(
      input: z.infer<typeof CdpInspectComputedStylesInputSchema>,
    ): Promise<CdpComputedStylesResult>
    getDiagnostics(): Promise<CdpDiagnosticsCounters>
  }
  mcp: {
    listServers(): Promise<McpServerSummary[]>
    addServer(input: z.infer<typeof AddMcpServerInputSchema>): Promise<McpServerSummary>
    connectFigmaOAuth(): Promise<PhasePlaceholderResult>
    callTool(input: z.infer<typeof CallMcpToolInputSchema>): Promise<PhasePlaceholderResult>
    getFigmaQuotaHint(): Promise<{ used: number; limit: number; plan: string }>
  }
  export: {
    toPng(input: z.infer<typeof ExportTargetInputSchema>): Promise<PhasePlaceholderResult>
    toSvg(input: z.infer<typeof ExportTargetInputSchema>): Promise<PhasePlaceholderResult>
    toFigmaMcp(input: z.infer<typeof ExportTargetInputSchema>): Promise<PhasePlaceholderResult>
    toProjectZip(input: z.infer<typeof ExportTargetInputSchema>): Promise<PhasePlaceholderResult>
    writeBackToRepo(input: z.infer<typeof ExportTargetInputSchema>): Promise<PhasePlaceholderResult>
  }
  settings: {
    getConfig(): Promise<AppSettingsSnapshot>
    saveModelRoute(input: z.infer<typeof SaveModelRouteInputSchema>): Promise<ModelRouteConfig>
    deleteModelRoute(input: z.infer<typeof DeleteModelRouteInputSchema>): Promise<{ deleted: boolean }>
    setSecret(input: z.infer<typeof SetSecretInputSchema>): Promise<SecretStatusResult>
    hasSecret(input: z.infer<typeof HasSecretInputSchema>): Promise<SecretStatusResult>
    testConnection(input: z.infer<typeof TestConnectionInputSchema>): Promise<ModelConnectionTestResult>
    setLocale(input: z.infer<typeof SetLocaleInputSchema>): Promise<AppPreferences>
    setTheme(input: z.infer<typeof SetThemeInputSchema>): Promise<AppPreferences>
    setPreferences(input: z.infer<typeof SetPreferencesInputSchema>): Promise<AppPreferences>
    onThemeSync(listener: (preferences: AppPreferences) => void): () => void
  }
}
