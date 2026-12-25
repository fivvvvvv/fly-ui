import { z } from 'zod'
import {
  APP_THEMES,
  CDP_AUDIT_MAX_ROUNDS_LIMIT,
  CDP_CAPTURE_MAX_HEIGHT,
  COMPANION_SPECIES,
  isHttpOrHttpsUrl,
  LOCALES,
  MODEL_PROVIDERS,
  MODEL_ROLE_SLOTS,
  SKILL_REGISTRIES,
  VIEWPORT_PRESETS,
  WORKBENCH_LAYOUTS,
} from '../constants/workbench'

const HexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/)

export const HttpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(isHttpOrHttpsUrl, { message: 'Base URL must use http: or https: protocol' })

export const ProjectTokensSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  sourceSkillSlug: z.string().trim().min(1).max(120).optional(),
  accent: HexColorSchema,
  radius: z.number().min(0).max(32),
  fontFamily: z.string().min(1).max(200),
  paletteName: z.string().min(1).max(80),
  colors: z
    .object({
      accent: HexColorSchema,
      background: HexColorSchema,
      surface: HexColorSchema,
      text: HexColorSchema,
      muted: HexColorSchema,
      border: HexColorSchema,
    })
    .partial()
    .optional(),
  typography: z
    .object({
      fontFamily: z.string().min(1).max(200),
      headingFamily: z.string().min(1).max(200),
      baseSizePx: z.number().min(10).max(28),
      scaleRatio: z.number().min(1.05).max(2),
    })
    .partial()
    .optional(),
  spacing: z
    .object({
      unitPx: z.number().min(2).max(32),
      sectionPyPx: z.number().min(8).max(160),
      cardPaddingPx: z.number().min(4).max(80),
    })
    .partial()
    .optional(),
  radiusTokens: z
    .object({
      smPx: z.number().min(0).max(32),
      mdPx: z.number().min(0).max(32),
      lgPx: z.number().min(0).max(48),
    })
    .partial()
    .optional(),
  shadows: z
    .object({
      card: z.string().min(1).max(200),
      elevated: z.string().min(1).max(200),
    })
    .partial()
    .optional(),
})

export const CreateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  mode: z.enum(['standalone', 'repo']).default('standalone'),
  rootPath: z.string().trim().min(1).optional(),
  activeSkillSlug: z.string().trim().min(1).default('superdesign'),
})

export const OpenProjectInputSchema = z.object({
  projectId: z.string().trim().min(1),
})

export const MountRepoInputSchema = z.object({
  repoPath: z.string().trim().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  activeSkillSlug: z.string().trim().min(1).default('superdesign'),
  addToGitignore: z.boolean().default(false),
})

export const InspectRepoInputSchema = z.object({
  repoPath: z.string().trim().min(1),
})

export const EnsureGitignoreInputSchema = z.object({
  repoPath: z.string().trim().min(1),
})

export const StartRepoDevInputSchema = z.object({
  projectId: z.string().trim().min(1),
  scriptName: z.string().trim().min(1).max(120).optional(),
})

export const StopRepoDevInputSchema = z.object({
  projectId: z.string().trim().min(1),
})

export const GetRepoDevStatusInputSchema = z.object({
  projectId: z.string().trim().min(1),
})

export const UpdateTokensInputSchema = z.object({
  projectId: z.string().trim().min(1),
  tokens: ProjectTokensSchema.partial(),
})

export const PickDirectoryInputSchema = z
  .object({
    defaultPath: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).max(120).optional(),
  })
  .optional()

export const PickImageInputSchema = z
  .object({
    defaultPath: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).max(120).optional(),
  })
  .optional()

export const ImportProjectAssetInputSchema = z.object({
  projectId: z.string().trim().min(1),
  sourcePath: z.string().trim().min(1).max(2000),
  targetName: z.string().trim().min(1).max(120).optional(),
})

export const ListProjectAssetsInputSchema = z.object({
  projectId: z.string().trim().min(1),
})

export const SwitchSkillInputSchema = z.object({
  projectId: z.string().trim().min(1),
  skillSlug: z.string().trim().min(1),
  inheritTokens: z.boolean().default(true),
})

export const SearchSkillHubInputSchema = z.object({
  query: z.string().trim().max(300),
  registry: z.enum(SKILL_REGISTRIES).default('skillhub.cn'),
  baseUrl: HttpUrlSchema.optional(),
})

export const InstallSkillInputSchema = z.object({
  slug: z.string().trim().min(1).max(300),
  registry: z.enum(SKILL_REGISTRIES).optional(),
  baseUrl: HttpUrlSchema.optional(),
  downloadUrl: HttpUrlSchema.optional(),
})

export const SkillSlugInputSchema = z.object({
  slug: z.string().trim().min(1).max(160),
  registry: z.enum(SKILL_REGISTRIES).optional(),
  baseUrl: HttpUrlSchema.optional(),
})

export const ImportLocalSkillInputSchema = z.object({
  sourcePath: z.string().trim().min(1),
})

export const PickSkillImportSourceInputSchema = z
  .object({
    mode: z.enum(['auto', 'file', 'directory']).default('auto'),
    title: z.string().trim().min(1).max(120).optional(),
  })
  .optional()

export const PromptAttachmentInputSchema = z.object({
  id: z.string().optional(),
  kind: z.enum(['prd', 'file', 'image']),
  label: z.string().trim().min(1).max(300),
  content: z.string().max(100000).default(''),
  mimeType: z.string().max(100).optional(),
  dataBase64: z.string().max(10_000_000).optional(),
})

export const StartBriefInputSchema = z.object({
  projectId: z.string().trim().min(1),
  skillSlug: z.string().trim().min(1),
  prompt: z.string().trim().min(1).max(50000),
  attachments: z.array(PromptAttachmentInputSchema).default([]),
  artifactEngine: z.enum(['auto', 'static', 'app-runtime']).optional(),
  targetMode: z.enum(['new', 'iterate']).default('new'),
  targetArtboardId: z.string().trim().min(1).optional(),
  targetLoc: z.string().trim().min(1).optional(),
  resetCooldown: z.boolean().optional(),
})

export const ConfirmBriefInputSchema = z.object({
  briefId: z.string().trim().min(1),
  projectId: z.string().trim().min(1),
  accent: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  direction: z.string().trim().min(1).max(500).default('editorial'),
  variantCount: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  fastSkip: z.boolean(),
  artifactEngine: z.enum(['auto', 'static', 'app-runtime']).optional(),
  controlValues: z.record(z.string(), z.unknown()).optional(),
  targetMode: z.enum(['new', 'iterate']).optional(),
  targetArtboardId: z.string().trim().min(1).optional(),
  targetLoc: z.string().trim().min(1).optional(),
  resetCooldown: z.boolean().optional(),
})

export const SendPromptInputSchema = z.object({
  projectId: z.string().trim().min(1),
  prompt: z.string().trim().min(1).max(50000),
  attachmentLabels: z.array(z.string()).default([]),
  attachments: z.array(PromptAttachmentInputSchema).default([]),
  cdpAudit: z.boolean().default(true),
  fastSkip: z.boolean().default(false),
  artifactEngine: z.enum(['auto', 'static', 'app-runtime']).optional(),
  targetMode: z.enum(['new', 'iterate']).default('new'),
  targetArtboardId: z.string().trim().min(1).optional(),
  targetLoc: z.string().trim().min(1).optional(),
  resetCooldown: z.boolean().optional(),
})

export const RetryRunInputSchema = z.object({
  projectId: z.string().trim().min(1),
  runId: z.string().trim().min(1).optional(),
  routeId: z.string().trim().min(1).optional(),
})

export const GetSessionInputSchema = z.object({
  projectId: z.string().trim().min(1),
})

export const ViewportPresetSchema = z.enum(VIEWPORT_PRESETS)

export const AgentRunVisualAuditInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  viewportPreset: ViewportPresetSchema.optional(),
})

export const AgentRunVisualSelfHealInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  sourceRunId: z.string().trim().min(1).optional(),
  viewportPreset: ViewportPresetSchema.optional(),
  maxRounds: z.number().int().min(1).max(CDP_AUDIT_MAX_ROUNDS_LIMIT).optional(),
})

export const CancelRunInputSchema = z.object({
  runId: z.string().trim().min(1),
})

export const ResolvePermissionInputSchema = z.object({
  runId: z.string().trim().min(1),
  requestId: z.string().trim().min(1),
  decision: z.enum(['allow-once', 'allow-session', 'deny']),
})

export const ListArtboardsInputSchema = z.object({
  projectId: z.string().trim().min(1),
})

export const ArtifactTierSchema = z.enum(['static', 'app-runtime', 'source-tree'])

export const ArtifactEngineSchema = z.enum(['auto', 'static', 'app-runtime'])

export const ForkVariantInputSchema = z.object({
  projectId: z.string().trim().min(1),
  sourceArtboardId: z.string().trim().min(1),
  snapshotId: z.string().trim().min(1).optional(),
  label: z.string().trim().min(1).max(80).optional(),
})

export const RollbackSnapshotInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  snapshotId: z.string().trim().min(1),
})

const SpacingSideValueSchema = z.number().min(0).max(240)
const BoxSpacingPatchSchema = z.union([
  SpacingSideValueSchema,
  z.object({
    top: SpacingSideValueSchema.optional(),
    right: SpacingSideValueSchema.optional(),
    bottom: SpacingSideValueSchema.optional(),
    left: SpacingSideValueSchema.optional(),
  }),
])

export const CreateSnapshotInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  label: z.string().trim().min(1).max(120).optional(),
  labelEn: z.string().trim().min(1).max(120).optional(),
  reason: z.string().trim().min(1).max(120).optional(),
})

export const PatchElementInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  loc: z.string().trim().min(1),
  patch: z.object({
    text: z.string().max(20000).optional(),
    color: z.string().trim().min(1).max(64).optional(),
    backgroundColor: z.string().trim().min(1).max(64).optional(),
    fontFamily: z.string().trim().min(1).max(200).optional(),
    fontWeight: z.union([z.string().trim().min(1).max(32), z.number().int().min(100).max(950)]).optional(),
    fontSize: z.number().min(8).max(160).optional(),
    padding: BoxSpacingPatchSchema.optional(),
    margin: BoxSpacingPatchSchema.optional(),
    borderRadius: z.number().min(0).max(160).optional(),
    boxShadow: z.string().trim().min(1).max(200).optional(),
    borderWidth: z.number().min(0).max(48).optional(),
    borderColor: z.string().trim().min(1).max(64).optional(),
    imageSrc: z.string().trim().min(1).max(500).optional(),
  }),
})

export const RestoreSourceInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  relPath: z.string().trim().min(1).max(500),
  content: z.string().max(2_000_000),
  focusLoc: z.string().trim().min(1).max(500).optional(),
})

export const ReadSourceContextInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  loc: z.string().trim().min(1).max(500),
  contextLines: z.number().int().min(0).max(100).default(12),
})

export const RegionSummarySchema = z.object({
  count: z.number().int().min(1).max(500),
  relPath: z.string().trim().min(1).max(300).optional(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
  label: z.string().trim().min(1).max(300).optional(),
})

export const SelectAreaForAiInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  loc: z.string().trim().min(1),
  locs: z.array(z.string().trim().min(1)).max(100).optional(),
  regionSummary: RegionSummarySchema.optional(),
  instruction: z.string().trim().min(1).max(2000),
  resetCooldown: z.boolean().optional(),
})

export const UpdateArtboardPositionInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
})

export const CdpArtboardInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  scale: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  loc: z.string().optional(),
})

export const CdpCapturePngInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  viewportPreset: ViewportPresetSchema.optional(),
  width: z.number().int().min(160).max(4096).optional(),
  height: z.number().int().min(160).max(4096).optional(),
  scale: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  fullPage: z.boolean().optional(),
  transparent: z.boolean().optional(),
  loc: z.string().trim().min(1).max(500).optional(),
  selector: z.string().trim().min(1).max(500).optional(),
  maxHeight: z.number().int().min(160).max(CDP_CAPTURE_MAX_HEIGHT).optional(),
})

export const CdpRunVisualAuditInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  viewportPreset: ViewportPresetSchema.optional(),
  width: z.number().int().min(160).max(4096).optional(),
  height: z.number().int().min(160).max(4096).optional(),
  timeoutMs: z.number().int().min(500).max(30_000).optional(),
})

export const CdpInspectComputedStylesInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  viewportPreset: ViewportPresetSchema.optional(),
  width: z.number().int().min(160).max(4096).optional(),
  height: z.number().int().min(160).max(4096).optional(),
  loc: z.string().trim().min(1).max(500).optional(),
  selector: z.string().trim().min(1).max(500).optional(),
  maxNodes: z.number().int().min(1).max(300).optional(),
  properties: z.array(z.string().trim().min(1).max(80)).max(120).optional(),
})

export const AddMcpServerInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  transport: z.enum(['streamable-http', 'stdio']),
  endpoint: z.string().trim().min(1).max(500),
})

export const CallMcpToolInputSchema = z.object({
  serverId: z.string().trim().min(1),
  toolName: z.string().trim().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
})

export const ExportTargetInputSchema = z.object({
  projectId: z.string().trim().min(1),
  artboardId: z.string().trim().min(1),
  scale: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
})

export const SaveModelRouteInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  roleSlot: z.enum(MODEL_ROLE_SLOTS),
  provider: z.enum(MODEL_PROVIDERS),
  label: z.string().trim().min(1).max(100),
  baseUrl: HttpUrlSchema,
  modelName: z.string().trim().min(1).max(120),
  priority: z.number().int().min(1).max(20).default(1),
  enabled: z.boolean().default(true),
  secretRef: z.string().trim().min(1).optional(),
})

export const DeleteModelRouteInputSchema = z.object({
  id: z.string().trim().min(1),
})

export const SetSecretInputSchema = z.object({
  keyId: z.string().trim().min(1).max(120),
  plaintext: z.string().trim().min(1).max(4096),
})

export const HasSecretInputSchema = z.object({
  keyId: z.string().trim().min(1).max(120),
})

export const TestConnectionInputSchema = z.object({
  provider: z.enum(MODEL_PROVIDERS),
  baseUrl: HttpUrlSchema,
  modelName: z.string().trim().min(1).max(120),
  secretRef: z.string().trim().min(1).optional(),
  candidateApiKey: z.string().max(4096).optional(),
})

export const SetLocaleInputSchema = z.object({
  locale: z.enum(LOCALES),
})

export const SetThemeInputSchema = z.object({
  theme: z.enum(APP_THEMES),
})

export const SetPreferencesInputSchema = z.object({
  theme: z.enum(APP_THEMES).optional(),
  themeExplicit: z.boolean().optional(),
  locale: z.enum(LOCALES).optional(),
  layout: z.enum(WORKBENCH_LAYOUTS).optional(),
  splitLeftWidth: z.number().min(280).max(600).optional(),
  companionVisible: z.boolean().optional(),
  companionSpecies: z.enum(COMPANION_SPECIES).optional(),
  cdpAuditEnabled: z.boolean().optional(),
  cdpAuditMaxRounds: z.number().int().min(0).max(CDP_AUDIT_MAX_ROUNDS_LIMIT).optional(),
  trustMode: z.boolean().optional(),
  fastSkip: z.boolean().optional(),
  pythonMirrorUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === '' || isHttpOrHttpsUrl(v), {
      message: 'Python mirror URL must use http: or https: protocol',
    })
    .optional(),
})
