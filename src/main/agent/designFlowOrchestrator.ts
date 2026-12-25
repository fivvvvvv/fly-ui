import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  CDP_AUDIT_MAX_ROUNDS_LIMIT,
  DEFAULT_PROJECT_TOKENS,
  ERROR_CODES,
  type ModelRoleSlot,
} from '@shared/constants/workbench'
import type {
  AgentRunStage,
  AgentStreamEvent,
  Artboard,
  ArtifactEngineChoice,
  ArtifactTier,
  DesignBriefDraft,
  ProjectMeta,
  PromptAttachmentInput,
  RegionSelectionSummary,
  VisualAuditSummary,
} from '@shared/types/domain'
import {
  isVisualAuditEligibleArtboard,
  mergeProjectTokens,
  resolveDefaultArtifactEngine,
} from '@shared/utils/workbenchMath'
import {
  applyScopedSourcePatches,
  extractScopedIterationContext,
  type ScopedIterationContext,
  type ScopedSourcePatchItem,
  validateArtboardSourceSyntax,
} from '../ast/scopedSourcePatcher'
import { resolveConfinedArtboardSourceFile } from '../ast/sourceContextReader'
import type { CdpEngine } from '../cdp/cdpEngine'
import {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_STREAM_TOTAL_TIMEOUT_MS,
  ModelAdapterError,
} from '../model/llmAdapter'
import type { ModelRouter } from '../model/modelRouter'
import type { LlmContentPart } from '../model/types'
import { syncPreviewForProject } from '../preview/previewSync'
import type { StaticPreviewServer } from '../preview/staticPreviewServer'
import { inspectLocalRepo } from '../project/repoInspector'
import type { SandboxApprovalManager } from '../sandbox/sandboxApprovalManager'
import { SandboxExecutor } from '../sandbox/sandboxExecutor'
import { isPathWithin, SandboxPolicyEngine } from '../sandbox/sandboxPolicy'
import { runBuiltinBm25Search, runSkillScriptWithFallback } from '../sandbox/skillScriptRunner'
import type { Bm25SearchHit } from '../skill/bm25Search'
import { loadInstalledSkillPackages, type LoadedSkillPackage } from '../skill/skillLoader'
import { normalizeSafeRelativePath } from '../storage/casSnapshotStore'
import type { AppDatabase } from '../storage/database'
import type { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import {
  assembleArtboardItem,
  extractRawFilesFromWriteToolArgs,
  parseWriteArtboardFilesToolArgs,
  type StagedArtboardItem,
  tryParseToolJson,
  validateArtboardPreflight,
} from './artifactAssembler'
import { sanitizeSelfContainedHtml, sanitizeSourceAssetReferences } from './htmlSanitizer'
import { type ReActToolHandler, runBoundedReActLoop } from './reactLoop'
import {
  AgentStageError,
  buildStructuredDiagnostics,
  sanitizeDiagnosticText,
} from './runDiagnostics'
import { RunTraceRecorder } from './runTraceRecorder'
import {
  DesignBriefDraftSchema,
  extractJsonFromLlmText,
  GENERIC_FALLBACK_QUICK_CONTROLS,
  getSkillDefaultTokensPatch,
  Stage1BriefPayloadSchema,
  Stage2OutputSchema,
} from './schemas'
import { VisualAuditService } from './visualAuditService'

export interface DesignFlowOrchestratorDeps {
  database: AppDatabase
  workspaceStore: ProjectWorkspaceStore
  previewServer: StaticPreviewServer
  modelRouter: ModelRouter
  approvalManager: SandboxApprovalManager
  cdpEngine?: CdpEngine
  userDataPath: string
  bundledSkillsDir?: string
  env?: NodeJS.ProcessEnv
  streamIdleTimeoutMs?: number
  streamTotalTimeoutMs?: number
  emitEvent: (event: AgentStreamEvent) => void
}

export interface Stage1RunParams {
  runId: string
  projectId: string
  prompt: string
  skillSlug?: string
  attachmentLabels?: string[]
  attachments?: PromptAttachmentInput[]
  cdpAudit?: boolean
  fastSkip?: boolean
  artifactEngine?: ArtifactEngineChoice
  emitBriefEvent?: boolean
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string
  targetLoc?: string
  recorder?: RunTraceRecorder
  signal: AbortSignal
}

export interface Stage2RunParams {
  runId: string
  projectId: string
  brief?: DesignBriefDraft
  prompt?: string
  accent?: string
  direction?: string
  variantCount?: 1 | 2 | 3
  cdpAudit?: boolean
  artifactEngine?: ArtifactEngineChoice
  controlValues?: Record<string, unknown>
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string
  targetLoc?: string
  targetLocs?: string[]
  regionSummary?: RegionSelectionSummary
  recorder?: RunTraceRecorder
  signal: AbortSignal
}

const SKILL_BODY_PROMPT_MAX_CHARS = 8000
const SKILL_REFERENCES_PROMPT_MAX_CHARS = 3000

const STANDARD_BM25_CATEGORIES: ReadonlyArray<{
  category: string
  heading: string
  limit: number
}> = [
  { category: 'palettes', heading: 'Palettes', limit: 2 },
  { category: 'styles', heading: 'Layout Styles', limit: 2 },
  { category: 'typography', heading: 'Typography', limit: 2 },
  { category: 'ux-guidelines', heading: 'UX & Visualization Guidelines', limit: 3 },
]

function loadSkillReferencesDigest(skill: LoadedSkillPackage | null): string {
  if (!skill) return ''
  const refsDir = join(skill.skillDir, 'references')
  if (!existsSync(refsDir) || !isPathWithin(refsDir, skill.skillDir)) return ''
  try {
    const dirStat = lstatSync(refsDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return ''
  } catch {
    return ''
  }

  let entries: string[]
  try {
    entries = readdirSync(refsDir)
      .filter((name) => name.toLowerCase().endsWith('.md'))
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return ''
  }

  const sections: string[] = []
  let remaining = SKILL_REFERENCES_PROMPT_MAX_CHARS
  for (const name of entries) {
    if (remaining <= 0) break
    const filePath = resolve(refsDir, name)
    if (!isPathWithin(filePath, skill.skillDir)) continue
    try {
      const st = lstatSync(filePath)
      if (st.isSymbolicLink() || !st.isFile()) continue
      const content = readFileSync(filePath, 'utf8').trim()
      if (!content) continue
      const section = `### Reference: references/${name}\n${content}`
      if (section.length <= remaining) {
        sections.push(section)
        remaining -= section.length + 2
      } else {
        sections.push(section.slice(0, remaining))
        remaining = 0
      }
    } catch {
      // skip unreadable reference docs gracefully
    }
  }

  return sections.join('\n\n')
}

function listCsvCategoriesInSkill(skill: LoadedSkillPackage | null): string[] {
  if (!skill) return []
  const dataDir = join(skill.skillDir, 'data')
  if (!existsSync(dataDir) || !isPathWithin(dataDir, skill.skillDir)) return []
  try {
    const st = lstatSync(dataDir)
    if (st.isSymbolicLink() || !st.isDirectory()) return []
    return readdirSync(dataDir)
      .filter((name) => name.toLowerCase().endsWith('.csv'))
      .map((name) => name.replace(/\.csv$/i, ''))
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function formatBm25HitForPrompt(hit: Bm25SearchHit): string {
  const rec = hit.record
  if (hit.category === 'palettes') {
    return `- [${hit.id}] ${rec.name || hit.id} (${rec.industry || 'General'} | ${rec.mood || 'balanced'}): accent=${rec.accent}, bg=${rec.background}, surface=${rec.surface}, text=${rec.text}, muted=${rec.muted}, border=${rec.border}`
  }
  if (hit.category === 'styles') {
    return `- [${hit.id}] ${rec.style_name || hit.id}: layout="${rec.layout_pattern || ''}" | surface="${rec.surface_rules || ''}" | avoid="${rec.anti_patterns || ''}"`
  }
  if (hit.category === 'typography') {
    return `- [${hit.id}] ${rec.pairing || hit.id} (scale ${rec.scale_ratio || '1.25'}, best for ${rec.best_for || 'web'}): heading=${rec.heading_font || ''}, body=${rec.body_font || ''}, mono=${rec.mono_font || ''}`
  }
  if (hit.category === 'ux-guidelines') {
    return `- [${hit.id}] (${rec.severity || 'high'}) ${rec.rule_title || hit.id}: ${rec.guidance || ''}`
  }
  const summary = Object.entries(rec)
    .filter(([k, v]) => k !== 'id' && k !== 'keywords' && v.trim().length > 0)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
  return `- [${hit.id}] ${summary}`
}

export class DesignFlowOrchestrator {
  private readonly visualAuditService: VisualAuditService | null

  constructor(private readonly deps: DesignFlowOrchestratorDeps) {
    this.visualAuditService = deps.cdpEngine
      ? new VisualAuditService({
          cdpEngine: deps.cdpEngine,
          modelRouter: deps.modelRouter,
          workspaceStore: deps.workspaceStore,
          previewServer: deps.previewServer,
          streamIdleTimeoutMs: deps.streamIdleTimeoutMs,
          streamTotalTimeoutMs: deps.streamTotalTimeoutMs,
        })
      : null
  }

  resolveActiveSkillPackage(skillSlug: string): LoadedSkillPackage | null {
    const packages = loadInstalledSkillPackages({
      bundledSkillsDir: this.deps.bundledSkillsDir,
      userSkillsDir: join(this.deps.userDataPath, 'skills'),
    })
    return packages.find((p) => p.summary.slug === skillSlug) ?? packages[0] ?? null
  }

  private loadSkillGuidanceBlocks(
    skill: LoadedSkillPackage | null,
    headerLabel: string,
  ): string[] {
    if (!skill) return []
    const blocks: string[] = []
    if (skill.document.body) {
      blocks.push(
        `${headerLabel}:\n${skill.document.body.slice(0, SKILL_BODY_PROMPT_MAX_CHARS)}`,
      )
    }
    const referencesDigest = loadSkillReferencesDigest(skill)
    if (referencesDigest) {
      blocks.push(
        `Active Skill Reference Guides (auto-loaded from references/*.md):\n${referencesDigest}`,
      )
    }
    return blocks
  }

  private buildAutoBm25KnowledgeContext(params: {
    skill: LoadedSkillPackage | null
    prompt: string
  }): { promptBlock: string; hitCount: number; sourceSkillSlug: string | null } {
    const query = params.prompt.trim()
    if (!query) {
      return { promptBlock: '', hitCount: 0, sourceSkillSlug: null }
    }

    let sourceSkill: LoadedSkillPackage | null = null
    let categories = listCsvCategoriesInSkill(params.skill)
    if (categories.length > 0 && params.skill) {
      sourceSkill = params.skill
    } else {
      const fallbackSkill = this.resolveActiveSkillPackage('ui-ux-pro-max')
      const fallbackCategories = listCsvCategoriesInSkill(fallbackSkill)
      if (fallbackSkill && fallbackCategories.length > 0) {
        sourceSkill = fallbackSkill
        categories = fallbackCategories
      }
    }

    if (!sourceSkill || categories.length === 0) {
      return { promptBlock: '', hitCount: 0, sourceSkillSlug: null }
    }

    const sectionBlocks: string[] = []
    const seenIds = new Set<string>()
    let totalHits = 0
    const handledCategories = new Set<string>()

    for (const spec of STANDARD_BM25_CATEGORIES) {
      if (!categories.includes(spec.category)) continue
      handledCategories.add(spec.category)
      const searchRes = runBuiltinBm25Search({
        skillDir: sourceSkill.skillDir,
        query,
        category: spec.category,
        limit: spec.limit,
      })
      const uniqueHits = (searchRes.hits ?? []).filter((hit) => {
        if (seenIds.has(hit.id)) return false
        seenIds.add(hit.id)
        return true
      })
      if (uniqueHits.length > 0) {
        totalHits += uniqueHits.length
        sectionBlocks.push(
          `[${spec.heading}]\n${uniqueHits.map((hit) => formatBm25HitForPrompt(hit)).join('\n')}`,
        )
      }
    }

    for (const extraCategory of categories) {
      if (handledCategories.has(extraCategory)) continue
      const searchRes = runBuiltinBm25Search({
        skillDir: sourceSkill.skillDir,
        query,
        category: extraCategory,
        limit: 2,
      })
      const uniqueHits = (searchRes.hits ?? []).filter((hit) => {
        if (seenIds.has(hit.id)) return false
        seenIds.add(hit.id)
        return true
      })
      if (uniqueHits.length > 0) {
        totalHits += uniqueHits.length
        sectionBlocks.push(
          `[${extraCategory}]\n${uniqueHits.map((hit) => formatBm25HitForPrompt(hit)).join('\n')}`,
        )
      }
    }

    if (totalHits === 0) {
      return { promptBlock: '', hitCount: 0, sourceSkillSlug: sourceSkill.summary.slug }
    }

    const promptBlock = [
      `Retrieved Design Knowledge (Auto BM25 Pre-Retrieval from "${sourceSkill.summary.slug}"):`,
      ...sectionBlocks,
    ].join('\n')

    return {
      promptBlock,
      hitCount: totalHits,
      sourceSkillSlug: sourceSkill.summary.slug,
    }
  }

  private getTrustMode(): boolean {
    return this.deps.database.getPreferences().trustMode
  }

  private createReadAndSearchTools(params: {
    runId: string
    project: ProjectMeta
    skill: LoadedSkillPackage | null
    signal: AbortSignal
    includeShellCommand?: boolean
  }): ReActToolHandler[] {
    const { project, skill, runId } = params
    const policy = new SandboxPolicyEngine({
      projectDir: project.rootPath,
      skillDir: skill?.skillDir ?? null,
      userDataPath: this.deps.userDataPath,
      trustMode: this.getTrustMode(),
      hostEnv: this.deps.env,
    })

    const tools: ReActToolHandler[] = [
      {
        definition: {
          name: 'read_project_tokens',
          description: 'Read current Project Tokens (.fly-ui/tokens.json) for this project.',
          inputSchema: {
            type: 'object',
            properties: {},
          },
        },
        execute: async () => {
          const tokensPath = join(project.rootPath, '.fly-ui', 'tokens.json')
          const evalRes = policy.evaluatePathAccess({ targetPath: tokensPath, mode: 'read' })
          if (evalRes.decision !== 'allow') {
            throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: ${evalRes.reasonEn}`)
          }
          return existsSync(tokensPath)
            ? readFileSync(tokensPath, 'utf8')
            : JSON.stringify(project.tokens, null, 2)
        },
      },
    ]

    if (skill) {
      tools.push({
        definition: {
          name: 'read_skill_doc',
          description:
            'Read a documentation or manifest file (e.g., SKILL.md, preset.flyui.json, references/*.md) inside the active Design Skill directory.',
          inputSchema: {
            type: 'object',
            properties: {
              relativePath: {
                type: 'string',
                description: 'Relative path inside active Design Skill directory (default: SKILL.md)',
              },
            },
          },
        },
        execute: async (args) => {
          const rel =
            typeof args.relativePath === 'string' && args.relativePath.trim()
              ? args.relativePath.trim()
              : 'SKILL.md'
          const targetPath = resolve(skill.skillDir, rel)
          if (!isPathWithin(targetPath, skill.skillDir)) {
            throw new Error(
              `${ERROR_CODES.SECURITY_VIOLATION}: Path escapes active Design Skill directory: ${rel}`,
            )
          }
          const evalRes = policy.evaluatePathAccess({ targetPath, mode: 'read' })
          if (evalRes.decision !== 'allow') {
            throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: ${evalRes.reasonEn}`)
          }
          if (!existsSync(targetPath)) {
            return JSON.stringify({ error: `File not found in skill: ${rel}` })
          }
          const raw = readFileSync(targetPath, 'utf8')
          return raw.slice(0, 12000)
        },
      })

      const prefsForTools = this.deps.database.getPreferences()
      const configuredMirrorForTools =
        prefsForTools.pythonMirrorUrl?.trim() ||
        this.deps.env?.FLY_UI_PYTHON_MIRROR_URL?.trim() ||
        undefined
      const hasLocalKnowledgeIndex =
        existsSync(join(skill.skillDir, 'scripts', 'search.py')) ||
        existsSync(join(skill.skillDir, 'data')) ||
        Boolean(skill.preset?.fallbackCapabilities?.includes('ts-bm25-csv-search')) ||
        Boolean(configuredMirrorForTools)

      if (hasLocalKnowledgeIndex) {
        tools.push({
          definition: {
            name: 'search_skill_knowledge',
            description:
              'Search active Design Skill knowledge base / CSV palettes & typography via L1 sandbox or built-in TS BM25.',
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'Search query keywords' },
                category: { type: 'string', description: 'Optional category filter' },
                limit: { type: 'number', description: 'Max hits (default 5)' },
              },
              required: ['query'],
            },
          },
          execute: async (args, signal) => {
            const query = typeof args.query === 'string' ? args.query : 'design'
            const category = typeof args.category === 'string' ? args.category : undefined
            const limit = typeof args.limit === 'number' ? Math.min(10, Math.max(1, args.limit)) : 5
            const searchScriptAbs = join(skill.skillDir, 'scripts', 'search.py')
            const supportsCsvBm25 =
              Boolean(skill.preset?.fallbackCapabilities?.includes('ts-bm25-csv-search')) ||
              existsSync(join(skill.skillDir, 'data'))
            if (!existsSync(searchScriptAbs) && supportsCsvBm25) {
              return JSON.stringify(
                runBuiltinBm25Search({
                  skillDir: skill.skillDir,
                  query,
                  category,
                  limit,
                }),
              )
            }
            const prefs = this.deps.database.getPreferences()
            const configuredMirrorUrl =
              prefs.pythonMirrorUrl?.trim() ||
              this.deps.env?.FLY_UI_PYTHON_MIRROR_URL?.trim() ||
              undefined
            const result = await runSkillScriptWithFallback({
              skill,
              scriptRelPath: 'scripts/search.py',
              query,
              category,
              limit,
              projectDir: project.rootPath,
              userDataPath: this.deps.userDataPath,
              runId,
              trustMode: this.getTrustMode(),
              autoInstallPython: Boolean(configuredMirrorUrl),
              allowSystemPython: !configuredMirrorUrl,
              pythonMirrorUrl: configuredMirrorUrl,
              approvalManager: this.deps.approvalManager,
              emitEvent: this.deps.emitEvent,
              signal,
              hostEnv: this.deps.env,
            })
            return JSON.stringify(result)
          },
        })
      }
    }

    if (params.includeShellCommand !== false) {
      tools.push({
      definition: {
        name: 'run_sandbox_command',
        description:
          'Run an external inspection/build command inside the L2 permission-gated SandboxExecutor.',
        inputSchema: {
          type: 'object',
          properties: {
            command: { type: 'string' },
            args: { type: 'array', items: { type: 'string' } },
          },
          required: ['command'],
        },
      },
      execute: async (args, signal) => {
        const command = typeof args.command === 'string' ? args.command : ''
        const cmdArgs = Array.isArray(args.args)
          ? args.args.map((a) => String(a))
          : []
        const executor = new SandboxExecutor({
          projectDir: project.rootPath,
          skillDir: skill?.skillDir ?? null,
          userDataPath: this.deps.userDataPath,
          trustMode: this.getTrustMode(),
          hostEnv: this.deps.env,
          requestPermission: (req, sig) => this.deps.approvalManager.requestPermission(req, sig),
        })
        const res = await executor.executeCommand({
          command,
          args: cmdArgs,
          runId,
          signal,
        })
        return JSON.stringify(res)
      },
      })
    }

    return tools
  }

  private async analyzeReferenceImages(params: {
    runId: string
    prompt: string
    attachments?: PromptAttachmentInput[]
    signal: AbortSignal
  }): Promise<string | undefined> {
    const images = (params.attachments ?? []).filter(
      (a) => a.kind === 'image' && Boolean(a.dataBase64),
    )
    if (images.length === 0) return undefined

    const parts: LlmContentPart[] = [
      {
        type: 'text',
        text: `Analyze these reference UI images for palette, typography, spacing, and layout hierarchy. User prompt: ${params.prompt}. Keep summary concise under 120 words.`,
      },
      ...images.map((img) => ({
        type: 'image' as const,
        mimeType: img.mimeType || 'image/png',
        dataBase64: img.dataBase64,
      })),
    ]

    try {
      const visionRes = await this.deps.modelRouter.generate('vision', {
        systemPrompt:
          'You are a concise visual design analyst extracting palette, typography, hierarchy, and surface cues from reference images.',
        messages: [{ role: 'user', content: parts }],
        maxTokens: 400,
        timeoutMs: 25_000,
        signal: params.signal,
      })
      return visionRes.text.trim() || undefined
    } catch (err) {
      if (err instanceof ModelAdapterError && err.kind === 'aborted') {
        throw err
      }
      if (params.signal.aborted) {
        throw err
      }

      const detail = err instanceof Error ? err.message : String(err)
      const isImageUnsupported =
        (err instanceof ModelAdapterError && err.kind === 'bad_request') ||
        /image|vision|multimodal|unsupported|media/i.test(detail)

      const notice = isImageUnsupported
        ? {
            kind: 'vision_unsupported',
            message:
              '当前配置的模型不支持解析参考图片，已跳过图片特征提取并仅基于文本继续规划 Design Brief。',
            messageEn:
              'Selected model does not support image inputs; skipped visual extraction and continuing Design Brief with text only.',
          }
        : {
            kind: 'vision_fallback',
            message: `参考图解析失败（${detail}），已继续基于文本需求规划。`,
            messageEn: `Reference image analysis failed (${detail}); continuing with text prompt only.`,
          }

      this.deps.emitEvent({
        runId: params.runId,
        type: 'phase',
        message: notice.message,
        messageEn: notice.messageEn,
        notice,
        steps: [
          {
            id: 'vision-step',
            title: notice.message,
            titleEn: notice.messageEn,
            durationLabel: 'WARN',
            status: 'warn',
          },
        ],
      })
      return undefined
    }
  }

  async runStage1Brief(params: Stage1RunParams): Promise<DesignBriefDraft> {
    const recorder =
      params.recorder ??
      new RunTraceRecorder({
        runId: params.runId,
        stage: 'stage1_brief',
        emit: this.deps.emitEvent,
      })
    recorder.setStage('stage1_brief')

    const project = this.deps.workspaceStore.getProjectMeta(params.projectId)
    if (!project) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${params.projectId} not found`)
    }
    const skillSlug = params.skillSlug ?? project.activeSkillSlug
    const skill = this.resolveActiveSkillPackage(skillSlug)
    const existingArtboardCount = this.deps.workspaceStore.listArtboards(params.projectId).length
    const hasUntouchedDefaultTokens =
      project.tokens.accent.toUpperCase() === DEFAULT_PROJECT_TOKENS.accent.toUpperCase() &&
      project.tokens.paletteName === DEFAULT_PROJECT_TOKENS.paletteName &&
      project.tokens.colors.background.toUpperCase() ===
        DEFAULT_PROJECT_TOKENS.colors.background.toUpperCase()
    const isFreshBlankProject =
      project.mode === 'standalone' &&
      !project.pendingTokenReset &&
      (params.targetMode ?? 'new') === 'new' &&
      existingArtboardCount === 0 &&
      hasUntouchedDefaultTokens
    const tokenMode: 'inherit' | 'reset' = project.pendingTokenReset ? 'reset' : 'inherit'
    const skillDefaults = getSkillDefaultTokensPatch(skill, skillSlug)
    const effectiveAccent =
      tokenMode === 'reset'
        ? (skillDefaults.accent ?? project.tokens.accent)
        : project.tokens.accent
    const effectivePaletteName =
      tokenMode === 'reset'
        ? (skillDefaults.paletteName ?? project.tokens.paletteName)
        : project.tokens.paletteName

    const skillGuidanceBlocks = this.loadSkillGuidanceBlocks(
      skill,
      'Active SKILL.md Guidance (already loaded — no need to re-read SKILL.md)',
    )
    const autoBm25 = this.buildAutoBm25KnowledgeContext({
      skill,
      prompt: params.prompt,
    })
    const refLoadedCount = skillGuidanceBlocks.length > 1 ? 1 : 0
    const skillContextDetailZh = `${skillGuidanceBlocks.length > 0 ? 'SKILL.md' : '默认规则'}${refLoadedCount > 0 ? ' + references' : ''}${autoBm25.hitCount > 0 ? ` + BM25 命中 ${autoBm25.hitCount} 条` : ''}`
    const skillContextDetailEn = `${skillGuidanceBlocks.length > 0 ? 'SKILL.md' : 'default rules'}${refLoadedCount > 0 ? ' + references' : ''}${autoBm25.hitCount > 0 ? ` + ${autoBm25.hitCount} BM25 hit(s)` : ''}`

    recorder.upsertStep({
      id: 'stage1-context',
      title: `已注入 Design Skill「${skill?.summary.name ?? skillSlug}」（${skillContextDetailZh} · ${isFreshBlankProject ? '自由定制新风格令牌' : tokenMode === 'reset' ? '待重置新基底' : '继承当前风格'}）`,
      titleEn: `Injected Design Skill "${skill?.summary.name ?? skillSlug}" (${skillContextDetailEn} · ${isFreshBlankProject ? 'fresh bespoke tokens' : tokenMode === 'reset' ? 'pending skill reset' : 'inherited'})`,
      durationLabel: '0.1s',
      status: 'done',
      kind: 'phase',
    })
    recorder.upsertStep({
      id: 'stage1-plan',
      title: '正在执行有界 ReAct 工具检索并规划 Design Brief...',
      titleEn: 'Running bounded ReAct tool lookup & drafting Design Brief...',
      durationLabel: '...',
      status: 'running',
      kind: 'phase',
    })

    recorder.emitPhase(
      '阶段一：正在结合 Design Skill 知识库规划 Design Brief...',
      'Stage 1: Planning Design Brief with active Design Skill knowledge...',
    )

    let stage1StepsExecuted: number | undefined
    let stage1ToolCalls: string[] = []
    let stage1FinishReason: 'stop' | 'tool_calls' | 'length' | 'safety' | 'content_filter' | 'unknown' =
      'unknown'
    let stage1RawExcerpt: string | undefined

    try {
      const visionSummary = await this.analyzeReferenceImages({
        runId: params.runId,
        prompt: params.prompt,
        attachments: params.attachments,
        signal: params.signal,
      })

      const tools = this.createReadAndSearchTools({
        runId: params.runId,
        project,
        skill,
        signal: params.signal,
      })

      const tokenContextBlock = isFreshBlankProject
        ? `Token Mode: FRESH BLANK PROJECT — DO NOT blindly reuse the initial placeholder Cobalt Paper (#2563EB / #FAF9F6 / #FFFFFF). Design a distinctive, unmistakable full 6-color palette (background, surface, text, muted, border, accent), expressive headingFamily & fontFamily, and corner radius that authentically embody the active Design Skill "${skillSlug}" and the user's exact aesthetic direction (e.g. matte obsidian darkroom hardware #0B0B0E + #FF4D00, warm editorial paper #F4EFE6 + #B83A1A + serif, stark brutalist ink, studio gallery, etc.).`
        : tokenMode === 'reset'
          ? `Token Mode: RESET TO NEW SKILL DEFAULTS (Project switched Design Skill with inheritTokens=false). Recommended default tokens: ${JSON.stringify(skillDefaults)}. Do NOT reuse old accent ${project.tokens.accent}.`
          : `Token Mode: INHERIT CURRENT PROJECT TOKENS. Current .fly-ui/tokens.json: ${JSON.stringify(project.tokens)}.`

      const quickControls =
        skill?.preset?.quickControls && skill.preset.quickControls.length > 0
          ? skill.preset.quickControls
          : GENERIC_FALLBACK_QUICK_CONTROLS

      const systemPrompt = [
        `You are Fly-UI Stage 1 Design Brief Planner for Design Skill "${skillSlug}".`,
        skill ? `Skill Description: ${skill.document.frontmatter.description}` : '',
        ...skillGuidanceBlocks,
        autoBm25.promptBlock,
        tokenContextBlock,
        visionSummary ? `Reference Image Visual Analysis: ${visionSummary}` : '',
        `Available Quick Controls Schema: ${JSON.stringify(quickControls)}`,
        `Target Mode: ${params.targetMode ?? 'new'}${params.targetArtboardId ? ` (artboard=${params.targetArtboardId})` : ''}${params.targetLoc ? ` (loc=${params.targetLoc})` : ''}.`,
        'Brief Craft Requirements: Commit decisively to the active Design Skill aesthetic school and the authentic product form factor requested by the user at the primary 1280×800 desktop Artboard viewport (plus 768px/390px responsiveness). NEVER force a generic white SaaS dashboard when the prompt calls for a tactile hardware instrument, editorial magazine, luxury gallery, creative studio, or distinctive consumer product. Pick a domain-authentic full 6-color `colors` palette (`background`, `surface`, `text`, `muted`, `border`, `accent`), expressive `headingFamily` & `fontFamily`, intentional `radius`, and `direction` (honoring Token Mode above). Write a concrete `summary` / `summaryEn` specifying the exact spatial composition, tactile materials/surfaces, bespoke inline SVG centerpieces, and interactive state loops, and synthesize 3-6 actionable visual & UX directives into `knowledgeNotes` for Stage 2 execution.',
        'Return ONLY valid JSON immediately (only call tools if you need extra files or additional BM25 queries beyond the pre-retrieved knowledge above). JSON shape: { "title": string, "titleEn": string, "summary": string, "summaryEn": string, "accent": "#RRGGBB", "colors": { "background": "#RRGGBB", "surface": "#RRGGBB", "text": "#RRGGBB", "muted": "#RRGGBB", "border": "#RRGGBB", "accent": "#RRGGBB" }, "paletteName": string, "headingFamily": string, "fontFamily": string, "radius": number, "direction": string, "variantCount": 1|2|3 (default 1 unless user explicitly requests multiple variants), "artifactEngine": "app-runtime"|"static"|"auto", "controlValues": object, "knowledgeNotes": string[] }.',
        'Default Engine Rule: For normal web apps, dashboards, landing pages, admin consoles, tools, and interactive UI requests, set "artifactEngine": "app-runtime" (standalone React 19 + Tailwind CSS v4 + lucide-react project). ONLY set "static" when the user explicitly asks for a single-file static HTML/SVG page, or "auto" for non-web native code (SwiftUI, Flutter, Kotlin) or pure Markdown specs.',
      ]
        .filter(Boolean)
        .join('\n')

      const textAttachments = (params.attachments ?? [])
        .filter((a) => a.kind !== 'image' && a.content)
        .map((a) => `[Attachment: ${a.label}]\n${a.content}`)
        .join('\n\n')
      const userPrompt = [params.prompt, textAttachments].filter(Boolean).join('\n\n')

      let lastStage1ProgressMs = 0
      const idleTimeoutMs = this.deps.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
      const totalTimeoutMs = this.deps.streamTotalTimeoutMs ?? DEFAULT_STREAM_TOTAL_TIMEOUT_MS

      const reactResult = await runBoundedReActLoop({
        modelRouter: this.deps.modelRouter,
        roleSlot: 'architect',
        systemPrompt,
        initialMessages: [{ role: 'user', content: userPrompt }],
        tools,
        maxSteps: 6,
        idleTimeoutMs,
        totalTimeoutMs,
        signal: params.signal,
        onRouteSelected: (meta) => {
          recorder.setRouteMeta(meta)
        },
        onThinkingDelta: (delta, native) => {
          recorder.appendThinking(delta, native)
        },
        onStep: (stepIndex, toolCalls) => {
          const names = toolCalls.map((t) => t.name).join(', ')
          recorder.upsertStep({
            id: `stage1-step-${stepIndex}`,
            title: `阶段一 · 第 ${stepIndex} 步调用 ${names}`,
            titleEn: `Stage 1 · Step ${stepIndex} calling ${names}`,
            durationLabel: '...',
            status: 'running',
            kind: 'tool',
          })
          recorder.emitTraceUpdate(
            `阶段一：第 ${stepIndex} 步调用 ${names}...`,
            `Stage 1: Step ${stepIndex} calling ${names}...`,
          )
        },
        onToolResult: ({ step, toolCall, ok, error, durationMs }) => {
          const durLabel = durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : `${durationMs}ms`
          recorder.upsertStep({
            id: `stage1-tool-${step}-${toolCall.id}`,
            title: ok
              ? `工具 ${toolCall.name} 执行完成`
              : `工具 ${toolCall.name} 执行告警：${sanitizeDiagnosticText(error, undefined, 140)}`,
            titleEn: ok
              ? `Tool ${toolCall.name} completed`
              : `Tool ${toolCall.name} warning: ${sanitizeDiagnosticText(error, undefined, 140)}`,
            durationLabel: durLabel,
            status: ok ? 'done' : 'warn',
            kind: 'tool',
          })
          recorder.upsertStep({
            id: `stage1-step-${step}`,
            title: `阶段一 · 第 ${step} 步工具调用完成`,
            titleEn: `Stage 1 · Step ${step} tool call completed`,
            durationLabel: durLabel,
            status: ok ? 'done' : 'warn',
            kind: 'tool',
          })
          recorder.emitTraceUpdate(
            ok ? `阶段一：工具 ${toolCall.name} 完成` : `阶段一：工具 ${toolCall.name} 出现告警`,
            ok ? `Stage 1: Tool ${toolCall.name} finished` : `Stage 1: Tool ${toolCall.name} warning`,
          )
        },
        onProgress: ({ step, textBytes, toolBytes, thinkingBytes, activeFiles }) => {
          recorder.updateProgress({ step, textBytes, toolBytes, thinkingBytes, activeFiles })
          const now = Date.now()
          const total = textBytes + toolBytes
          if (total > 0 && (lastStage1ProgressMs === 0 || now - lastStage1ProgressMs >= 800)) {
            lastStage1ProgressMs = now
            const kb = (total / 1024).toFixed(1)
            recorder.emitTraceUpdate(
              `阶段一：正在接收 Design Brief 规划（${kb} KB）...`,
              `Stage 1: Receiving Design Brief plan (${kb} KB)...`,
            )
          }
        },
      })

      stage1StepsExecuted = reactResult.stepsExecuted
      stage1ToolCalls = reactResult.toolNamesCalled
      stage1FinishReason = reactResult.finishReason
      stage1RawExcerpt = sanitizeDiagnosticText(reactResult.text, undefined, 600)

      if (!reactResult.text.trim()) {
        if (reactResult.toolArgsParseError) {
          const isTrunc = reactResult.toolArgsParseError.finishReason === 'length'
          const diagnostics = buildStructuredDiagnostics({
            error: new Error(reactResult.toolArgsParseError.parseError),
            stage: 'stage1_brief',
            routeMeta: recorder.getRouteMeta() ?? reactResult.routeMeta,
            finishReason: reactResult.toolArgsParseError.finishReason,
            stepsExecuted: reactResult.stepsExecuted,
            toolCalls: reactResult.toolNamesCalled,
            rawExcerpt: reactResult.toolArgsParseError.rawExcerpt,
            errorCodeOverride: isTrunc ? ERROR_CODES.TOOL_ARGS_TRUNCATED : ERROR_CODES.TOOL_ARGS_INVALID,
          })
          recorder.upsertStep({
            id: 'stage1-plan',
            title: 'Design Brief 规划失败：工具参数解析异常',
            titleEn: 'Design Brief planning failed: invalid tool arguments',
            durationLabel: 'ERR',
            status: 'error',
            kind: 'phase',
          })
          throw new AgentStageError(diagnostics.summaryEn, {
            diagnostics,
            trace: recorder.snapshot('error', { diagnostics }),
          })
        }
        const diagnostics = buildStructuredDiagnostics({
          error: new Error('Empty LLM response in Stage 1 Design Brief planner'),
          stage: 'stage1_brief',
          routeMeta: recorder.getRouteMeta() ?? reactResult.routeMeta,
          finishReason: reactResult.finishReason,
          stepsExecuted: reactResult.stepsExecuted,
          toolCalls: reactResult.toolNamesCalled,
          rawExcerpt: '',
          errorCodeOverride: ERROR_CODES.EMPTY_RESPONSE,
        })
        recorder.upsertStep({
          id: 'stage1-plan',
          title: 'Design Brief 规划失败：模型返回空响应',
          titleEn: 'Design Brief planning failed: empty model response',
          durationLabel: 'ERR',
          status: 'error',
          kind: 'phase',
        })
        throw new AgentStageError(diagnostics.summaryEn, {
          diagnostics,
          trace: recorder.snapshot('error', { diagnostics }),
        })
      }

      let parsedJson: unknown
      let validatedPayload: ReturnType<typeof Stage1BriefPayloadSchema.parse>
      try {
        parsedJson = extractJsonFromLlmText(reactResult.text)
        validatedPayload = Stage1BriefPayloadSchema.parse(parsedJson)
      } catch (parseErr) {
        const diagnostics = buildStructuredDiagnostics({
          error: parseErr,
          stage: 'stage1_brief',
          routeMeta: recorder.getRouteMeta() ?? reactResult.routeMeta,
          finishReason: reactResult.finishReason,
          stepsExecuted: reactResult.stepsExecuted,
          toolCalls: reactResult.toolNamesCalled,
          rawExcerpt: stage1RawExcerpt,
          errorCodeOverride: ERROR_CODES.INVALID_FORMAT,
        })
        recorder.upsertStep({
          id: 'stage1-plan',
          title: 'Design Brief 规划失败：结构化 JSON 格式非法',
          titleEn: 'Design Brief planning failed: invalid structured JSON format',
          durationLabel: 'ERR',
          status: 'error',
          kind: 'phase',
        })
        throw new AgentStageError(diagnostics.summaryEn, {
          diagnostics,
          trace: recorder.snapshot('error', { diagnostics }),
          cause: parseErr,
        })
      }

      const defaultControlValues: Record<string, unknown> = {}
      for (const ctrl of quickControls) {
        defaultControlValues[ctrl.key] = ctrl.defaultValue
      }
      const mergedControlValues = {
        ...defaultControlValues,
        ...(validatedPayload.controlValues ?? {}),
      }

      let defaultEngine: ArtifactEngineChoice = params.artifactEngine ?? 'auto'
      if (defaultEngine === 'auto' && project.mode === 'repo') {
        try {
          const repoInfo = inspectLocalRepo(project.rootPath)
          defaultEngine = resolveDefaultArtifactEngine(project.mode, repoInfo.framework)
        } catch {
          // fallback to auto if repo directory is temporarily unavailable
        }
      }
      const resolvedArtifactEngine: ArtifactEngineChoice =
        params.artifactEngine ??
        validatedPayload.artifactEngine ??
        (mergedControlValues.artifactEngine === 'static' ||
        mergedControlValues.artifactEngine === 'app-runtime' ||
        mergedControlValues.artifactEngine === 'auto'
          ? mergedControlValues.artifactEngine
          : defaultEngine)

      const rawVariantCount =
        validatedPayload.variantCount ??
        (typeof mergedControlValues.variantCount === 'number'
          ? mergedControlValues.variantCount
          : undefined)
      const variantCount: 1 | 2 | 3 =
        params.targetMode === 'iterate'
          ? 1
          : rawVariantCount === 1 || rawVariantCount === 2 || rawVariantCount === 3
            ? rawVariantCount
            : 1

      const resolvedAccent = validatedPayload.accent ?? validatedPayload.colors?.accent ?? effectiveAccent
      const resolvedColors = validatedPayload.colors
        ? {
            ...validatedPayload.colors,
            accent: resolvedAccent,
          }
        : undefined

      const briefDraft: DesignBriefDraft = DesignBriefDraftSchema.parse({
        id: `brief-${randomUUID().slice(0, 8)}`,
        skillSlug,
        prompt: params.prompt,
        title: validatedPayload.title ?? `${skill?.summary.name ?? skillSlug} 设计简报`,
        titleEn: validatedPayload.titleEn ?? `${skill?.summary.name ?? skillSlug} Design Brief`,
        summary: validatedPayload.summary,
        summaryEn: validatedPayload.summaryEn,
        accent: resolvedAccent,
        direction:
          validatedPayload.direction ??
          String(
            mergedControlValues.aestheticDirection ??
              mergedControlValues.styleDirection ??
              mergedControlValues.aestheticPosture ??
              'editorial',
          ),
        variantCount,
        fastSkip: Boolean(params.fastSkip),
        confirmed: Boolean(params.fastSkip),
        artifactEngine: resolvedArtifactEngine,
        quickControls,
        controlValues: {
          ...mergedControlValues,
          artifactEngine: resolvedArtifactEngine,
        },
        tokenPlan: {
          mode: tokenMode,
          sourceSkillSlug: skillSlug,
          accent: resolvedAccent,
          paletteName: validatedPayload.paletteName ?? effectivePaletteName,
          fontFamily: validatedPayload.fontFamily ?? project.tokens.fontFamily,
          ...(validatedPayload.headingFamily ? { headingFamily: validatedPayload.headingFamily } : {}),
          radius: validatedPayload.radius ?? skillDefaults.radius ?? project.tokens.radius,
          ...(resolvedColors ? { colors: resolvedColors } : {}),
        },
        ...(visionSummary ? { visionSummary } : {}),
        ...(validatedPayload.knowledgeNotes ? { knowledgeNotes: validatedPayload.knowledgeNotes } : {}),
        targetMode: params.targetMode ?? 'new',
        targetArtboardId: params.targetArtboardId ?? null,
        targetLoc: params.targetLoc ?? null,
      })

      recorder.upsertStep({
        id: 'stage1-plan',
        title: `已完成 Design Brief 规划（调用工具 ${reactResult.toolNamesCalled.length} 次）`,
        titleEn: `Drafted Design Brief (${reactResult.toolNamesCalled.length} tool call(s))`,
        durationLabel: `${reactResult.stepsExecuted} step(s)`,
        status: 'done',
        kind: 'phase',
      })

      this.deps.workspaceStore.updateSession(params.projectId, (current) => ({
        ...current,
        briefDraft,
      }))

      if (params.emitBriefEvent !== false) {
        const briefTrace = recorder.snapshot('awaiting_brief', {
          brief: briefDraft,
          finished: true,
        })
        const briefMsgZh = '已生成动态 Design Brief 草案，请确认后进入页面生成'
        const briefMsgEn = 'Dynamic Design Brief ready — review and confirm to generate Artboards'
        this.deps.workspaceStore.upsertRunTraceMessage(params.projectId, {
          id: `brief-phase-${params.runId}`,
          runId: params.runId,
          role: 'phase',
          text: briefMsgZh,
          textEn: briefMsgEn,
          steps: briefTrace.steps,
          badge: 'BRIEF',
          brief: briefDraft,
          runTrace: briefTrace,
        })
        this.deps.emitEvent({
          runId: params.runId,
          type: 'brief',
          stage: 'stage1_brief',
          routeMeta: recorder.getRouteMeta(),
          message: briefMsgZh,
          messageEn: briefMsgEn,
          brief: briefDraft,
          steps: briefTrace.steps,
          progress: recorder.getProgress(),
          trace: briefTrace,
        })
      }

      return briefDraft
    } catch (err) {
      if (
        params.signal.aborted ||
        (err instanceof ModelAdapterError && err.kind === 'aborted') ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw err
      }
      if (err instanceof AgentStageError) {
        throw err
      }
      const diagnostics = buildStructuredDiagnostics({
        error: err,
        stage: 'stage1_brief',
        routeMeta: recorder.getRouteMeta(),
        finishReason: stage1FinishReason,
        stepsExecuted: stage1StepsExecuted,
        toolCalls: stage1ToolCalls,
        rawExcerpt: stage1RawExcerpt,
      })
      recorder.upsertStep({
        id: 'stage1-plan',
        title: `Design Brief 规划失败：${diagnostics.summary}`,
        titleEn: `Design Brief planning failed: ${diagnostics.summaryEn}`,
        durationLabel: 'ERR',
        status: 'error',
        kind: 'phase',
      })
      throw new AgentStageError(err instanceof Error ? err.message : diagnostics.summaryEn, {
        diagnostics,
        trace: recorder.snapshot('error', { diagnostics }),
        cause: err,
      })
    }
  }

  async runStage2Generation(params: Stage2RunParams): Promise<void> {
    const project = this.deps.workspaceStore.getProjectMeta(params.projectId)
    if (!project) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${params.projectId} not found`)
    }
    const session = this.deps.workspaceStore.getSession(params.projectId)
    const brief = params.brief ?? session?.briefDraft ?? null
    const skillSlug = brief?.skillSlug ?? project.activeSkillSlug
    const skill = this.resolveActiveSkillPackage(skillSlug)
    const isReset = Boolean(project.pendingTokenReset) || brief?.tokenPlan?.mode === 'reset'
    const skillDefaults = getSkillDefaultTokensPatch(skill, skillSlug)

    const targetMode: 'new' | 'iterate' =
      params.targetLoc || params.targetMode === 'iterate' || brief?.targetMode === 'iterate'
        ? 'iterate'
        : 'new'
    const targetArtboardId =
      params.targetArtboardId ?? brief?.targetArtboardId ?? undefined
    const targetLoc = params.targetLoc ?? brief?.targetLoc ?? undefined
    const effectiveLocs = [
      ...(params.targetLocs ?? []),
      ...(targetLoc ? [targetLoc] : []),
    ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
    const isScopedIteration = targetMode === 'iterate' && effectiveLocs.length > 0

    const effectiveAccent =
      params.accent ?? brief?.accent ?? (isReset ? skillDefaults.accent : project.tokens.accent) ?? '#2563EB'
    const effectiveDirection = params.direction ?? brief?.direction ?? 'editorial'
    const effectiveVariantCount: 1 | 2 | 3 =
      targetMode === 'iterate'
        ? 1
        : params.variantCount ?? brief?.variantCount ?? 1
    const effectiveControlValues = params.controlValues ?? brief?.controlValues ?? {}
    const stageKind: AgentRunStage = isScopedIteration ? 'scoped_iteration' : 'stage2_generate'
    const recorder =
      params.recorder ??
      new RunTraceRecorder({
        runId: params.runId,
        stage: stageKind,
        emit: this.deps.emitEvent,
      })
    recorder.setStage(stageKind)
    recorder.updateProgress({
      requestedCount: targetMode === 'iterate' ? 1 : effectiveVariantCount,
      stagedCount: 0,
    })
    const controlEngine =
      effectiveControlValues.artifactEngine === 'auto' ||
      effectiveControlValues.artifactEngine === 'static' ||
      effectiveControlValues.artifactEngine === 'app-runtime'
        ? effectiveControlValues.artifactEngine
        : undefined
    const effectiveArtifactEngine: ArtifactEngineChoice =
      params.artifactEngine ?? brief?.artifactEngine ?? controlEngine ?? 'auto'

    const briefTokenPlan = brief?.tokenPlan
    const baseTokens = isReset
      ? {
          ...skillDefaults,
          sourceSkillSlug: skillSlug,
          accent: effectiveAccent,
          ...(briefTokenPlan?.paletteName ? { paletteName: briefTokenPlan.paletteName } : {}),
          ...(briefTokenPlan?.fontFamily ? { fontFamily: briefTokenPlan.fontFamily } : {}),
          ...(briefTokenPlan?.radius !== undefined ? { radius: briefTokenPlan.radius } : {}),
          ...(briefTokenPlan?.fontFamily || briefTokenPlan?.headingFamily
            ? {
                typography: {
                  ...(skillDefaults.typography ?? {}),
                  ...(briefTokenPlan.fontFamily ? { fontFamily: briefTokenPlan.fontFamily } : {}),
                  ...(briefTokenPlan.headingFamily
                    ? { headingFamily: briefTokenPlan.headingFamily }
                    : {}),
                },
              }
            : {}),
          colors: {
            ...(skillDefaults.colors ?? {}),
            ...(briefTokenPlan?.colors ?? {}),
            accent: effectiveAccent,
          },
        }
      : {
          sourceSkillSlug: skillSlug,
          accent: effectiveAccent,
          ...(briefTokenPlan?.paletteName ? { paletteName: briefTokenPlan.paletteName } : {}),
          ...(briefTokenPlan?.fontFamily ? { fontFamily: briefTokenPlan.fontFamily } : {}),
          ...(briefTokenPlan?.radius !== undefined ? { radius: briefTokenPlan.radius } : {}),
          ...(briefTokenPlan?.fontFamily || briefTokenPlan?.headingFamily
            ? {
                typography: {
                  ...(briefTokenPlan.fontFamily ? { fontFamily: briefTokenPlan.fontFamily } : {}),
                  ...(briefTokenPlan.headingFamily
                    ? { headingFamily: briefTokenPlan.headingFamily }
                    : {}),
                },
              }
            : {}),
          colors: {
            ...(briefTokenPlan?.colors ?? {}),
            accent: effectiveAccent,
          },
        }

    const effectiveProjectTokens = mergeProjectTokens(
      project.tokens,
      {
        ...baseTokens,
        radius:
          briefTokenPlan?.radius ??
          (isReset ? (skillDefaults.radius ?? project.tokens.radius) : project.tokens.radius),
        fontFamily: briefTokenPlan?.fontFamily ?? project.tokens.fontFamily,
      },
      skillSlug,
    )

    const phaseMessage = targetLoc
      ? `阶段二：正在定点迭代 ${targetLoc} 并留存前置 Snapshot...`
      : targetMode === 'iterate'
        ? '阶段二：正在迭代当前 Artboard 并留存前置 Snapshot...'
        : effectiveArtifactEngine === 'app-runtime'
          ? `阶段二：正在生成 ${effectiveVariantCount} 份 React + Tailwind 多文件 Artboard...`
          : `阶段二：正在生成 ${effectiveVariantCount} 份 Artboard 产物...`
    const phaseMessageEn = targetLoc
      ? `Stage 2: Iterating scoped node ${targetLoc} with pre-edit Snapshot...`
      : targetMode === 'iterate'
        ? 'Stage 2: Iterating current Artboard with pre-edit Snapshot...'
        : effectiveArtifactEngine === 'app-runtime'
          ? `Stage 2: Generating ${effectiveVariantCount} React + Tailwind multi-file Artboard(s)...`
          : `Stage 2: Generating ${effectiveVariantCount} Artboard artifact(s)...`

    recorder.upsertStep({
      id: 'stage2-prep',
      title: `应用 Design Skill「${skill?.summary.name ?? skillSlug}」与 Project Tokens`,
      titleEn: `Applied Design Skill "${skill?.summary.name ?? skillSlug}" & Project Tokens`,
      durationLabel: '0.1s',
      status: 'done',
      kind: 'phase',
    })
    recorder.upsertStep({
      id: 'stage2-gen',
      title: phaseMessage,
      titleEn: phaseMessageEn,
      durationLabel: '...',
      status: 'running',
      kind: 'phase',
    })

    recorder.emitPhase(phaseMessage, phaseMessageEn)

    const stagedFiles: StagedArtboardItem[] = []
    let lastSecurityOrValidationError: Error | null = null
    let summaryFromPatchToolZh: string | undefined
    let summaryFromPatchToolEn: string | undefined
    const touchedRelPathsForInvalidate = new Set<string>()

    let targetEntry: ReturnType<ProjectWorkspaceStore['listArtboards']>[number] | undefined
    let targetAbDir = ''
    let existingDiskTextFiles: Record<string, string> = {}
    let scopedContext: ScopedIterationContext | null = null
    let targetContextSnippet = ''
    let targetTierHint = ''

    if (targetMode === 'iterate') {
      const existing = this.deps.workspaceStore.listArtboards(params.projectId)
      targetEntry = existing.find((e) => e.artboard.id === targetArtboardId) ?? existing[0]
      if (targetEntry) {
        targetTierHint = targetEntry.artboard.artifactTier ?? 'static'
        targetAbDir =
          targetEntry.artboardDir ??
          this.deps.workspaceStore.getArtboardDir(params.projectId, targetEntry.artboard.id)
        const diskFiles = this.deps.workspaceStore.readArtboardFiles(
          params.projectId,
          targetEntry.artboard.id,
        )
        for (const [rel, buf] of Object.entries(diskFiles)) {
          if (/^public\/assets\/.+\.(?:png|jpe?g|webp|gif|ico|bmp|avif)$/i.test(rel)) {
            continue
          }
          existingDiskTextFiles[rel] = buf.toString('utf8')
        }
        if (Object.keys(existingDiskTextFiles).length === 0 && targetEntry.html) {
          existingDiskTextFiles = { 'index.html': targetEntry.html }
        }

        if (isScopedIteration) {
          scopedContext = extractScopedIterationContext({
            artboardDir: targetAbDir,
            fallbackHtml: targetEntry.html,
            locs: effectiveLocs,
            contextLines: 20,
          })
          targetContextSnippet = scopedContext.promptBlock
        } else {
          const fileEntries = Object.entries(diskFiles).sort(([a], [b]) => a.localeCompare(b))
          if (fileEntries.length > 0) {
            let budget = 24_000
            const parts: string[] = []
            for (const [relPath, buf] of fileEntries) {
              if (budget <= 0) break
              const chunk = buf.toString('utf8').slice(0, budget)
              budget -= chunk.length
              parts.push(`--- FILE: ${relPath} ---\n${chunk}`)
            }
            targetContextSnippet = parts.join('\n\n')
          } else {
            targetContextSnippet = targetEntry.html.slice(0, 12000)
          }
        }
      }
    }

    const allowedScopedRelPaths = new Set(scopedContext?.matchedRelPaths ?? [])
    const targetTierResolved: ArtifactTier =
      targetEntry?.artboard.artifactTier ??
      (effectiveArtifactEngine === 'app-runtime' ? 'app-runtime' : 'static')

    const stageScopedMergedFiles = (
      mergedFiles: Record<string, string>,
      touchedPaths: string[],
    ): void => {
      const sanitizedFiles: Record<string, string> = {}
      for (const [rel, content] of Object.entries(mergedFiles)) {
        if (touchedPaths.includes(rel)) {
          const lower = rel.toLowerCase()
          const next =
            targetTierResolved === 'static' && (lower === 'index.html' || lower.endsWith('.html'))
              ? sanitizeSelfContainedHtml(content, effectiveProjectTokens)
              : /\.(?:tsx|ts|jsx|js|mts|mjs|css|html|htm|svg)$/i.test(lower)
                ? sanitizeSourceAssetReferences(content, effectiveProjectTokens)
                : content
          sanitizedFiles[rel] = next
          touchedRelPathsForInvalidate.add(rel)
        } else {
          sanitizedFiles[rel] = content
        }
      }

      stagedFiles.length = 0
      stagedFiles.push({
        title: targetEntry?.artboard.title ?? '局部迭代画框',
        titleEn: targetEntry?.artboard.titleEn ?? 'Scoped Iterated Artboard',
        variantLabel: targetEntry?.artboard.variantLabel,
        themeMode: targetEntry?.artboard.themeMode ?? 'light',
        artifactTier: targetTierResolved,
        html: sanitizedFiles['index.html'] ?? targetEntry?.html ?? '',
        files: sanitizedFiles,
      })
    }

    const patchArtboardSourceTool: ReActToolHandler = {
      definition: {
        name: 'patch_artboard_source',
        description:
          'Surgically patch 1..N matched files inside the target Artboard by replacing exact targetText anchors with replacementText. Validates path confinement and HTML/TSX syntax before staging, leaving untouched files 100% preserved.',
        inputSchema: {
          type: 'object',
          properties: {
            patches: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  filePath: {
                    type: 'string',
                    description: 'Safe relative path inside the Artboard (e.g. src/App.tsx)',
                  },
                  targetText: {
                    type: 'string',
                    description: 'Exact existing source lines in the file to replace',
                  },
                  replacementText: {
                    type: 'string',
                    description: 'Replacement source text',
                  },
                },
                required: ['filePath', 'targetText', 'replacementText'],
              },
            },
            summary: { type: 'string' },
            summaryEn: { type: 'string' },
          },
          required: ['patches'],
        },
      },
      execute: async (args) => {
        try {
          const rawPatches = tryParseToolJson(args.patches) as ScopedSourcePatchItem[]
          const result = applyScopedSourcePatches({
            currentFiles: existingDiskTextFiles,
            patches: rawPatches,
            artboardDir: targetAbDir || undefined,
            allowedRelPaths: allowedScopedRelPaths,
          })
          if (targetTierResolved === 'app-runtime') {
            const qualityIssue = validateArtboardPreflight(
              {
                title: targetEntry?.artboard.title ?? 'Scoped Artboard',
                titleEn: targetEntry?.artboard.titleEn ?? 'Scoped Artboard',
                themeMode: targetEntry?.artboard.themeMode ?? 'light',
                artifactTier: 'app-runtime',
                html: result.nextFiles['index.html'] ?? targetEntry?.html ?? '',
                files: result.nextFiles,
              },
              'iterate',
              { toolName: 'patch_artboard_source' },
            )
            if (qualityIssue) {
              throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: ${qualityIssue}`)
            }
          }
          if (typeof args.summary === 'string') summaryFromPatchToolZh = args.summary
          if (typeof args.summaryEn === 'string') summaryFromPatchToolEn = args.summaryEn
          stageScopedMergedFiles(result.nextFiles, result.touchedPaths)
          lastSecurityOrValidationError = null
          return JSON.stringify({
            ok: true,
            patchedFiles: result.touchedPaths,
            stagedCount: stagedFiles.length,
          })
        } catch (err) {
          const errorObj = err instanceof Error ? err : new Error(String(err))
          lastSecurityOrValidationError = errorObj
          if (errorObj.message.includes(ERROR_CODES.SECURITY_VIOLATION)) {
            stagedFiles.length = 0
          }
          return JSON.stringify({
            ok: false,
            error: errorObj.message,
          })
        }
      },
    }

    const writeArtboardTool: ReActToolHandler = {
      definition: {
        name: 'write_artboard_files',
        description: isScopedIteration
          ? 'Controlled merge-only fallback for Scoped Iteration: updates ONLY matched file(s) with full replacement content without deleting or overwriting untouched files.'
          : 'Write 1..3 Artboards (single-file static HTML, multi-file React+Tailwind+Lucide app-runtime, or non-web source-tree files) into the project staging buffer. Rejects any path traversal or absolute path.',
        inputSchema: {
          type: 'object',
          properties: {
            artboards: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  titleEn: { type: 'string' },
                  variantLabel: { type: 'string' },
                  themeMode: { type: 'string', enum: ['light', 'dark'] },
                  artifactTier: {
                    type: 'string',
                    enum: ['static', 'app-runtime', 'source-tree'],
                  },
                  html: { type: 'string' },
                  files: {
                    type: 'object',
                    description: 'Map of safe relative file path -> UTF-8 source content',
                  },
                },
              },
            },
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  relativePath: { type: 'string' },
                  content: { type: 'string' },
                  title: { type: 'string' },
                  titleEn: { type: 'string' },
                  variantLabel: { type: 'string' },
                  themeMode: { type: 'string', enum: ['light', 'dark'] },
                  artifactTier: {
                    type: 'string',
                    enum: ['static', 'app-runtime', 'source-tree'],
                  },
                },
                required: ['content'],
              },
            },
          },
        },
      },
      execute: async (args) => {
        try {
          if (isScopedIteration && Object.keys(existingDiskTextFiles).length > 0) {
            const rawFallbackFiles = extractRawFilesFromWriteToolArgs(args)
            const entries = Object.entries(rawFallbackFiles)
            if (entries.length === 0) {
              throw new Error(
                `${ERROR_CODES.INVALID_PAYLOAD}: Scoped fallback write_artboard_files requires non-empty files`,
              )
            }
            const merged = { ...existingDiskTextFiles }
            const touched: string[] = []
            for (const [rawPath, content] of entries) {
              const safeRel = normalizeSafeRelativePath(rawPath)
              const relPath = targetAbDir
                ? resolveConfinedArtboardSourceFile(targetAbDir, safeRel).relPath
                : safeRel
              if (allowedScopedRelPaths.size > 0 && !allowedScopedRelPaths.has(relPath)) {
                throw new Error(
                  `${ERROR_CODES.SECURITY_VIOLATION}: File "${relPath}" is outside matched scoped files (${[...allowedScopedRelPaths].join(', ')})`,
                )
              }
              const syntax = validateArtboardSourceSyntax(relPath, content)
              if (!syntax.ok) {
                throw new Error(
                  `${ERROR_CODES.INVALID_PAYLOAD}: Syntax validation failed for "${relPath}": ${syntax.error ?? 'invalid syntax'}`,
                )
              }
              merged[relPath] = content
              touched.push(relPath)
            }
            if (targetTierResolved === 'app-runtime') {
              const qualityIssue = validateArtboardPreflight(
                {
                  title: targetEntry?.artboard.title ?? 'Scoped Artboard',
                  titleEn: targetEntry?.artboard.titleEn ?? 'Scoped Artboard',
                  themeMode: targetEntry?.artboard.themeMode ?? 'light',
                  artifactTier: 'app-runtime',
                  html: merged['index.html'] ?? '',
                  files: merged,
                },
                'iterate',
              )
              if (qualityIssue) {
                throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: ${qualityIssue}`)
              }
            }
            stageScopedMergedFiles(merged, touched)
            lastSecurityOrValidationError = null
            return JSON.stringify({
              ok: true,
              stagedCount: stagedFiles.length,
              requiredCount: 1,
              remainingCount: 0,
              mergedFiles: touched,
            })
          }

          const parsedItems = parseWriteArtboardFilesToolArgs(args, effectiveProjectTokens, {
            requestedEngine: effectiveArtifactEngine,
          })
          const validBatchItems: StagedArtboardItem[] = []
          const rejectedIssues: string[] = []
          for (const item of parsedItems) {
            const qualityIssue = validateArtboardPreflight(item, targetMode)
            if (qualityIssue) {
              rejectedIssues.push(`${item.titleEn || item.title}: ${qualityIssue}`)
            } else {
              validBatchItems.push(item)
            }
          }

          if (validBatchItems.length === 0 && rejectedIssues.length > 0) {
            throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: ${rejectedIssues[0]}`)
          }

          if (
            validBatchItems.length === 1 &&
            stagedFiles.length > 0 &&
            stagedFiles.length < effectiveVariantCount
          ) {
            stagedFiles.push(validBatchItems[0])
          } else if (validBatchItems.length > 0) {
            if (rejectedIssues.length === 0) {
              stagedFiles.length = 0
              stagedFiles.push(...validBatchItems.slice(0, 3))
            } else {
              for (const validItem of validBatchItems) {
                if (stagedFiles.length < effectiveVariantCount) {
                  stagedFiles.push(validItem)
                }
              }
            }
          }

          const stagedPaths = stagedFiles.flatMap((item) => Object.keys(item.files ?? {}))
          recorder.updateProgress({
            stagedCount: stagedFiles.length,
            requestedCount: targetMode === 'iterate' ? 1 : effectiveVariantCount,
            activeFiles: stagedPaths.slice(0, 20),
          })

          if (rejectedIssues.length > 0) {
            const partialErr = new Error(`${ERROR_CODES.INVALID_PAYLOAD}: ${rejectedIssues.join('; ')}`)
            lastSecurityOrValidationError = partialErr
            const retryNum = recorder.incrementPreflightRetries()
            recorder.upsertStep({
              id: `preflight-retry-${retryNum}`,
              title: `预检自愈第 ${retryNum} 轮：部分 Variant 未通过预检（已暂存 ${stagedFiles.length}/${effectiveVariantCount}）`,
              titleEn: `Preflight self-heal #${retryNum}: variant rejected (${stagedFiles.length}/${effectiveVariantCount} staged)`,
              durationLabel: 'RETRY',
              status: 'warn',
              kind: 'preflight',
              detail: sanitizeDiagnosticText(rejectedIssues.join('; '), undefined, 240),
            })
            recorder.emitTraceUpdate(
              `阶段二：预检拦截异常方案，正在自愈补齐剩余 Variant（第 ${retryNum} 轮）...`,
              `Stage 2: Preflight rejected invalid variant; self-healing retry #${retryNum}...`,
            )
            const remainingAfterPartial = Math.max(0, effectiveVariantCount - stagedFiles.length)
            return JSON.stringify({
              ok: false,
              error: partialErr.message,
              stagedCount: stagedFiles.length,
              requiredCount: targetMode === 'iterate' ? 1 : effectiveVariantCount,
              remainingCount: remainingAfterPartial,
              nextHint: `Retained ${stagedFiles.length} valid Artboard(s). Fix the preflight issue and generate ${remainingAfterPartial} remaining Variant(s).`,
            })
          }

          lastSecurityOrValidationError = null
          const remainingCount =
            targetMode === 'iterate'
              ? 0
              : Math.max(0, effectiveVariantCount - stagedFiles.length)
          recorder.upsertStep({
            id: `preflight-ok-${stagedFiles.length}`,
            title: `预检通过 · 已暂存 ${stagedFiles.length}/${targetMode === 'iterate' ? 1 : effectiveVariantCount} 份 Artboard`,
            titleEn: `Preflight passed · staged ${stagedFiles.length}/${targetMode === 'iterate' ? 1 : effectiveVariantCount} Artboard(s)`,
            durationLabel: 'OK',
            status: 'done',
            kind: 'preflight',
          })
          recorder.emitTraceUpdate(
            `阶段二：预检通过，已暂存 ${stagedFiles.length} 份 Artboard`,
            `Stage 2: Preflight passed (${stagedFiles.length} Artboard(s) staged)`,
          )
          return JSON.stringify({
            ok: true,
            stagedCount: stagedFiles.length,
            requiredCount: targetMode === 'iterate' ? 1 : effectiveVariantCount,
            remainingCount,
            tiers: stagedFiles.map((s) => s.artifactTier),
            ...(remainingCount > 0
              ? {
                  nextHint: `Generate the next distinct Variant (${stagedFiles.length + 1}/${effectiveVariantCount}) by calling write_artboard_files with 1 Artboard.`,
                }
              : {}),
          })
        } catch (err) {
          const errorObj = err instanceof Error ? err : new Error(String(err))
          lastSecurityOrValidationError = errorObj
          if (errorObj.message.includes(ERROR_CODES.SECURITY_VIOLATION)) {
            stagedFiles.length = 0
          }
          const retryNum = recorder.incrementPreflightRetries()
          const safeIssue = sanitizeDiagnosticText(errorObj.message, undefined, 220)
          recorder.upsertStep({
            id: `preflight-retry-${retryNum}`,
            title: `预检自愈第 ${retryNum} 轮：${safeIssue}`,
            titleEn: `Preflight self-heal #${retryNum}: ${safeIssue}`,
            durationLabel: 'RETRY',
            status: 'warn',
            kind: 'preflight',
          })
          recorder.emitTraceUpdate(
            `阶段二：预检未通过，正在进行第 ${retryNum} 轮自愈重试...`,
            `Stage 2: Preflight failed, running self-heal retry #${retryNum}...`,
          )
          return JSON.stringify({
            ok: false,
            error: errorObj.message,
          })
        }
      },
    }

    const baseTools = this.createReadAndSearchTools({
      runId: params.runId,
      project,
      skill,
      signal: params.signal,
      includeShellCommand: false,
    })

    const engineRequirementBlock =
      effectiveArtifactEngine === 'app-runtime'
        ? [
            'ARTIFACT ENGINE: app-runtime (standalone runnable React 19 + Tailwind CSS v4 + lucide-react project).',
            '- Call `write_artboard_files` with `{ artboards: [{ title, titleEn, variantLabel, themeMode, artifactTier: "app-runtime", files: { "src/App.tsx": "..." } }] }`.',
            '- Fly-UI automatically scaffolds `package.json` (with dev/build/preview/typecheck scripts), `vite.config.ts`, `tsconfig.json`, `index.html`, `src/main.tsx`, and `src/index.css` (with `@import "tailwindcss" source("../");` and Project Tokens `--proj-*`). You only need to write `src/App.tsx` (and optional small helper files if needed) — implement the full multi-section layout, realistic domain content, working interactive React state (filters, tabs, view toggles, forms/modals), and rich Tailwind styling. Never emit a minimal stub or single-heading placeholder.',
            '- `src/App.tsx` MUST export a default component (`export default function App() { ... }`).',
            '- All TypeScript / TSX code MUST pass strict `tsc --noEmit` (`npm run typecheck`, with `strict: true`): explicitly type function/callback parameters, React state, and props with zero implicit `any` or mismatched types.',
            '- Strictly import ONLY `react`, `react-dom`, and `lucide-react` (real exported Lucide icon names only — do NOT invent icon names or import third-party packages like recharts/framer-motion/clsx/axios). Do NOT reference external http(s) scripts, CDNs, or external image URLs.',
            '- Write clean standard React + Tailwind JSX without manual `data-fly-loc` or `.editable-text` wrapper spans (Fly-UI instruments preview locators automatically in memory).',
          ].join('\n')
        : effectiveArtifactEngine === 'static'
          ? [
              'ARTIFACT ENGINE: static (100% self-contained single-file HTML).',
              '- Zero external http/https <script>, <link>, or <img> dependencies.',
              '- Inline <style> binding CSS custom properties: --proj-accent, --proj-radius, --proj-font.',
              '- Inline <svg> graphics where icons/illustrations are used.',
              '- Write clean semantic HTML without manual `data-fly-loc` or `.editable-text` wrapper spans (Fly-UI instruments preview locators automatically in memory).',
            ].join('\n')
          : [
              'ARTIFACT ENGINE: auto (prefer runnable React app by default):',
              '- DEFAULT to `artifactTier: "app-runtime"` (React 19 + Tailwind CSS v4 + lucide-react) for all normal web apps, dashboards, landing pages, tools, and UI requests. Provide complete working React state (`useState`/`useMemo`), `export default function App()`, strict TypeScript passing `tsc --noEmit`, and import ONLY `react`, `react-dom`, and real `lucide-react` icon names.',
              '- ONLY use `artifactTier: "static"` with self-contained HTML when the user explicitly requests a single-file static HTML/SVG prototype.',
              '- Use `artifactTier: "source-tree"` with multi-file `files` map for non-web native UI (SwiftUI `.swift`, Flutter `.dart`, Kotlin `.kt`) or spec docs (`.md`).',
              '- Never emit external http(s) scripts/images or traversal/absolute file paths.',
            ].join('\n')

    const stage2SkillGuidanceBlocks = this.loadSkillGuidanceBlocks(
      skill,
      'Active SKILL.md Guidance (already loaded — call write_artboard_files directly)',
    )
    const userPrompt = params.prompt ?? brief?.prompt ?? 'Generate high-craft UI Artboards'
    const stage2AutoBm25 = isScopedIteration
      ? { promptBlock: '', hitCount: 0, sourceSkillSlug: null }
      : this.buildAutoBm25KnowledgeContext({
          skill,
          prompt: [userPrompt, brief?.title, brief?.summary].filter(Boolean).join(' '),
        })

    const briefSpecLines = [
      brief?.title ? `Design Brief Title: ${brief.title}${brief.titleEn ? ` (${brief.titleEn})` : ''}` : '',
      brief?.summary ? `Design Brief Spec: ${brief.summary}` : '',
      brief?.summaryEn ? `Design Brief Spec (EN): ${brief.summaryEn}` : '',
      brief?.knowledgeNotes && brief.knowledgeNotes.length > 0
        ? `Synthesized Knowledge Notes:\n- ${brief.knowledgeNotes.join('\n- ')}`
        : '',
    ].filter(Boolean)

    const desktopCraftContractBlock = isScopedIteration
      ? 'VISUAL CRAFT & TOKEN FIDELITY (SCOPED): Preserve existing Project Tokens (`var(--proj-accent)`, `var(--proj-bg)`, `var(--proj-surface)`, `var(--proj-text)`, `var(--proj-muted)`, `var(--proj-border)`), `tabular-nums`, WCAG AA contrast, and surrounding visual polish while surgically updating only the targeted region.'
      : [
          'TARGET VIEWPORT & ART-DIRECTED EXECUTION (1280×800 Desktop-First):',
          '- The primary Artboard presents at a **1280×800 desktop viewport** (adapting cleanly to 768px tablet and 390px mobile with zero horizontal overflow). Exploit the full 1280px canvas width with an authentic composition tailored to the domain and the active Design Skill—NEVER collapse into a narrow centered single-column card and NEVER force a generic white SaaS admin sidebar/4-KPI boilerplate when the user asks for an instrument, studio hardware deck, editorial magazine, gallery, consumer showcase, or creative app.',
          '- Obey the Active Design Skill & Full Project Tokens Worldview: Faithfully render the planned polarity (darkroom matte charcoal, tactile archival paper, brutalist ink, or calm studio light) using `var(--proj-bg)`, `var(--proj-surface)`, `var(--proj-text)`, `var(--proj-muted)`, `var(--proj-border)`, `var(--proj-font-heading)`, `var(--proj-font)`, and `var(--proj-accent)`. Let `var(--proj-accent)` visibly power signature focal elements (primary CTAs, active step/LED/tab indicators, active waveform/chart strokes & gradients, tactile rings, and `color-mix(in srgb, var(--proj-accent) 12%, transparent)` accents) so changing `--proj-accent` transforms the page live.',
          '- Unmistakable Visual Craft & Tactile Detail: Commit to dramatic typographic scale contrast (bold oversized Display/Hero numerals or editorial headlines paired with crisp `10–11px uppercase tracking-[0.16em]` micro-labels and `tabular-nums`), physical surface depth (machined recessed panels with subtle specular top edge & inset shadows, architectural `1px` hairlines, subtle SVG `<feTurbulence>` / dot-grid micro-textures), and bespoke interactive inline `<svg viewBox="...">` centerpieces matched to the domain (e.g. rotary knobs with calibrated tick rings, animated oscilloscope/waveform displays, step-sequencer matrices, editorial illustrations, or gradient area/bar/donut charts).',
          '- Real Interactive Loop: Every control, knob, pad, toggle, filter, preset switcher, transport play/pause loop, or modal must genuinely mutate React state and update the rendered visuals smoothly—zero dead buttons, zero generic placeholder copy.',
          ...(targetMode === 'new' && effectiveVariantCount > 1
            ? [
                `- Multi-Variant Differentiation: Make all ${effectiveVariantCount} Variants structurally distinct explorations (varying layout topology, surface polarity, or visual density) rather than cosmetic color swaps.`,
              ]
            : []),
        ].join('\n')

    const stage2SystemPrompt = [
      `You are Fly-UI Stage 2 Artifact Generator for Design Skill "${skillSlug}".`,
      ...stage2SkillGuidanceBlocks,
      `Direction: ${effectiveDirection}. Accent: ${effectiveAccent}. Variant Count: ${effectiveVariantCount}. Artifact Engine: ${effectiveArtifactEngine}.`,
      `Control Values: ${JSON.stringify(effectiveControlValues)}.`,
      `Project Tokens: ${JSON.stringify(effectiveProjectTokens)}.`,
      ...briefSpecLines,
      stage2AutoBm25.promptBlock,
      brief?.visionSummary ? `Visual Reference Notes: ${brief.visionSummary}` : '',
      desktopCraftContractBlock,
      isScopedIteration
        ? `ITERATE MODE (SCOPED ITERATION, tier=${targetTierHint || effectiveArtifactEngine}): Surgically edit ONLY the targeted region (${effectiveLocs.join(', ')})${params.regionSummary ? ` [${params.regionSummary.count} element(s)]` : ''}. Scoped Source Context:\n${targetContextSnippet}`
        : targetMode === 'iterate'
          ? `ITERATE MODE (tier=${targetTierHint || effectiveArtifactEngine}): Update the existing Artboard${targetLoc ? ` focusing on data-fly-loc="${targetLoc}"` : ''}. Existing Artboard Source:\n${targetContextSnippet}`
          : `NEW ARTBOARD MODE: Generate ALL ${effectiveVariantCount} cohesive, distinct Artboard(s) (item 1 primary, items 2..${effectiveVariantCount} Variants) with complete, richly interactive multi-section UI. NEVER write a placeholder, stub, or single-element skeleton.`,
      engineRequirementBlock,
      isScopedIteration
        ? 'Call `patch_artboard_source` immediately with `{ patches: [{ filePath, targetText, replacementText }] }` to patch 1..N matched files cleanly without modifying untouched lines or files. Only if a complex cross-line rewrite prevents exact anchor matching, fall back to `write_artboard_files` with ONLY the modified matched file(s) (never delete or overwrite untouched files).'
        : targetMode === 'new' &&
            effectiveVariantCount > 1 &&
            effectiveArtifactEngine === 'app-runtime'
          ? `To prevent tool-call JSON truncation, call write_artboard_files with ONE complete React Artboard per call (${effectiveVariantCount} sequential calls total). After each call returns \`remainingCount > 0\`, immediately generate the next distinct Variant until all ${effectiveVariantCount} Artboards are staged.`
          : `Call write_artboard_files immediately in your first turn with all ${targetMode === 'iterate' ? 1 : effectiveVariantCount} complete Artboard(s) ({ artboards: [...] }) OR output valid JSON matching { "summary": string, "summaryEn": string, "artboards": [{ "title": string, "titleEn": string, "variantLabel": string, "themeMode": "light"|"dark", "artifactTier": "static"|"app-runtime"|"source-tree", "html"?: string, "files"?: Record<string, string> }] }.`,
    ]
      .filter(Boolean)
      .join('\n')

    const stage2RoleSlot: ModelRoleSlot = isScopedIteration ? 'fast' : 'architect'
    const stage2Tools: ReActToolHandler[] = isScopedIteration
      ? [patchArtboardSourceTool, writeArtboardTool, ...baseTools]
      : [writeArtboardTool, ...baseTools]
    let lastProgressEmitMs = 0
    let lastActiveFileCount = 0
    const idleTimeoutMs = this.deps.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
    const totalTimeoutMs = this.deps.streamTotalTimeoutMs ?? DEFAULT_STREAM_TOTAL_TIMEOUT_MS

    let stage2StepsExecuted: number | undefined
    let stage2ToolCalls: string[] = []
    let stage2FinishReason: 'stop' | 'tool_calls' | 'length' | 'safety' | 'content_filter' | 'unknown' =
      'unknown'
    let stage2RawExcerpt: string | undefined

    try {
      const reactResult = await runBoundedReActLoop({
        modelRouter: this.deps.modelRouter,
        roleSlot: stage2RoleSlot,
        systemPrompt: stage2SystemPrompt,
        initialMessages: [{ role: 'user', content: userPrompt }],
        tools: stage2Tools,
        maxSteps: effectiveVariantCount > 1 ? Math.max(6, effectiveVariantCount + 4) : 6,
        idleTimeoutMs,
        totalTimeoutMs,
        signal: params.signal,
        shouldFinalize: () =>
          targetMode === 'iterate'
            ? stagedFiles.length >= 1
            : stagedFiles.length >= effectiveVariantCount,
        emptyResponseNudge:
          'Your previous turn produced empty output without calling write_artboard_files. Call write_artboard_files immediately with the complete Artboard(s).',
        onRouteSelected: (meta) => {
          recorder.setRouteMeta(meta)
        },
        onThinkingDelta: (delta, native) => {
          recorder.appendThinking(delta, native)
        },
        onStep: (stepIndex, toolCalls) => {
          const names = toolCalls.map((t) => t.name).join(', ')
          recorder.upsertStep({
            id: `stage2-step-${stepIndex}`,
            title: `阶段二 · 第 ${stepIndex} 步执行 ${names}`,
            titleEn: `Stage 2 · Step ${stepIndex} calling ${names}`,
            durationLabel: '...',
            status: 'running',
            kind: 'tool',
          })
          recorder.emitPhase(
            `阶段二：第 ${stepIndex} 步执行 ${names}（已暂存 ${stagedFiles.length} 份 Artboard）...`,
            `Stage 2: step ${stepIndex} calling ${names} (${stagedFiles.length} Artboard(s) staged)...`,
          )
        },
        onToolResult: ({ step, toolCall, ok, error, durationMs }) => {
          const durLabel = durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : `${durationMs}ms`
          recorder.upsertStep({
            id: `stage2-step-${step}`,
            title: ok
              ? `阶段二 · 第 ${step} 步 ${toolCall.name} 完成`
              : `阶段二 · 第 ${step} 步 ${toolCall.name} 告警：${sanitizeDiagnosticText(error, undefined, 160)}`,
            titleEn: ok
              ? `Stage 2 · Step ${step} ${toolCall.name} completed`
              : `Stage 2 · Step ${step} ${toolCall.name} warning: ${sanitizeDiagnosticText(error, undefined, 160)}`,
            durationLabel: durLabel,
            status: ok ? 'done' : 'warn',
            kind: 'tool',
          })
          recorder.emitTraceUpdate(
            ok
              ? `阶段二：${toolCall.name} 执行完成`
              : `阶段二：${toolCall.name} 需要重试（${sanitizeDiagnosticText(error, undefined, 120)}）`,
            ok
              ? `Stage 2: ${toolCall.name} completed`
              : `Stage 2: ${toolCall.name} retry needed (${sanitizeDiagnosticText(error, undefined, 120)})`,
          )
        },
        onProgress: ({ step, textBytes, toolBytes, thinkingBytes, activeFiles }) => {
          recorder.updateProgress({ step, textBytes, toolBytes, thinkingBytes, activeFiles })
          const now = Date.now()
          const total = textBytes + toolBytes
          const filesGrew = activeFiles.length > lastActiveFileCount
          if (
            (total > 0 && (lastProgressEmitMs === 0 || now - lastProgressEmitMs >= 800)) ||
            filesGrew
          ) {
            lastProgressEmitMs = now
            lastActiveFileCount = activeFiles.length
            const kb = (total / 1024).toFixed(1)
            const fileSuffixZh =
              activeFiles.length > 0 ? ` · 正在写入 ${activeFiles[activeFiles.length - 1]}` : ''
            const fileSuffixEn =
              activeFiles.length > 0 ? ` · writing ${activeFiles[activeFiles.length - 1]}` : ''
            recorder.emitTraceUpdate(
              `阶段二：正在生成源码（已接收 ${kb} KB${fileSuffixZh}）...`,
              `Stage 2: streaming artifact code (${kb} KB received${fileSuffixEn})...`,
            )
          }
        },
      })

      stage2StepsExecuted = reactResult.stepsExecuted
      stage2ToolCalls = reactResult.toolNamesCalled
      stage2FinishReason = reactResult.finishReason
      stage2RawExcerpt = sanitizeDiagnosticText(
        reactResult.toolArgsParseError?.rawExcerpt || reactResult.text,
        undefined,
        600,
      )

      if (params.signal.aborted) {
        throw new ModelAdapterError('Stage 2 aborted by caller', {
          kind: 'aborted',
          retryable: false,
          tripsCircuitBreaker: false,
        })
      }

      let finalItems: StagedArtboardItem[] = [...stagedFiles]
      let summaryZh: string | undefined = summaryFromPatchToolZh
      let summaryEn: string | undefined = summaryFromPatchToolEn

      if (reactResult.text.trim()) {
        try {
          const parsed = extractJsonFromLlmText(reactResult.text) as Record<string, unknown>
          if (typeof parsed.summary === 'string') summaryZh = parsed.summary
          if (typeof parsed.summaryEn === 'string') summaryEn = parsed.summaryEn
          if (finalItems.length === 0) {
            if (isScopedIteration && lastSecurityOrValidationError) {
              throw lastSecurityOrValidationError
            }
            const validated = Stage2OutputSchema.parse(parsed)
            const assembledItems = validated.artboards
              .slice(0, effectiveVariantCount)
              .map((ab, idx) =>
                assembleArtboardItem(ab, idx, effectiveProjectTokens, {
                  requestedEngine: effectiveArtifactEngine,
                }),
              )
            const validAssembled: StagedArtboardItem[] = []
            const preflightErrors: string[] = []
            for (const item of assembledItems) {
              const qualityIssue = validateArtboardPreflight(item, targetMode)
              if (qualityIssue) {
                preflightErrors.push(`${item.titleEn || item.title}: ${qualityIssue}`)
              } else {
                validAssembled.push(item)
              }
            }
            if (validAssembled.length === 0 && preflightErrors.length > 0) {
              throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: ${preflightErrors[0]}`)
            }
            if (preflightErrors.length > 0) {
              lastSecurityOrValidationError = new Error(
                `${ERROR_CODES.INVALID_PAYLOAD}: ${preflightErrors.join('; ')}`,
              )
            }
            finalItems = validAssembled
          }
        } catch (err) {
          if (finalItems.length === 0) {
            if (lastSecurityOrValidationError) {
              throw lastSecurityOrValidationError
            }
            const msg = err instanceof Error ? err.message : String(err)
            if (msg.includes(ERROR_CODES.SECURITY_VIOLATION) || msg.includes(ERROR_CODES.INVALID_PAYLOAD)) {
              throw err
            }
            const diagnostics = buildStructuredDiagnostics({
              error: new Error(
                `Stage 2 did not produce valid Artboard output via tool or JSON output (steps=${reactResult.stepsExecuted}, tools=[${reactResult.toolNamesCalled.join(',')}], textLen=${reactResult.text.length})`,
              ),
              stage: stageKind,
              routeMeta: recorder.getRouteMeta() ?? reactResult.routeMeta,
              finishReason: reactResult.finishReason,
              stepsExecuted: reactResult.stepsExecuted,
              toolCalls: reactResult.toolNamesCalled,
              rawExcerpt: stage2RawExcerpt,
              errorCodeOverride: ERROR_CODES.INVALID_FORMAT,
            })
            recorder.upsertStep({
              id: 'stage2-gen',
              title: 'Stage 2 输出格式无效',
              titleEn: 'Stage 2 produced invalid output format',
              durationLabel: 'ERR',
              status: 'error',
              kind: 'phase',
            })
            throw new AgentStageError(diagnostics.summaryEn, {
              diagnostics,
              trace: recorder.snapshot('error', { diagnostics }),
              cause: err,
            })
          }
        }
      }

      if (finalItems.length === 0) {
        if (lastSecurityOrValidationError?.message.includes(ERROR_CODES.SECURITY_VIOLATION)) {
          throw lastSecurityOrValidationError
        }
        if (reactResult.toolArgsParseError) {
          const isTrunc = reactResult.toolArgsParseError.finishReason === 'length'
          const diagnostics = buildStructuredDiagnostics({
            error: new Error(
              isTrunc
                ? `Tool "${reactResult.toolArgsParseError.toolName}" arguments truncated (finishReason=length): ${reactResult.toolArgsParseError.parseError}`
                : `Tool "${reactResult.toolArgsParseError.toolName}" arguments JSON parse failed: ${reactResult.toolArgsParseError.parseError}`,
            ),
            stage: stageKind,
            routeMeta: recorder.getRouteMeta() ?? reactResult.routeMeta,
            finishReason: reactResult.toolArgsParseError.finishReason,
            stepsExecuted: reactResult.stepsExecuted,
            toolCalls: reactResult.toolNamesCalled,
            rawExcerpt: reactResult.toolArgsParseError.rawExcerpt,
            errorCodeOverride: isTrunc ? ERROR_CODES.TOOL_ARGS_TRUNCATED : ERROR_CODES.TOOL_ARGS_INVALID,
          })
          recorder.upsertStep({
            id: 'stage2-gen',
            title: isTrunc ? '工具参数达到输出上限被截断' : '工具参数 JSON 解析失败',
            titleEn: isTrunc ? 'Tool arguments truncated by length limit' : 'Tool arguments JSON invalid',
            durationLabel: 'ERR',
            status: 'error',
            kind: 'phase',
          })
          throw new AgentStageError(diagnostics.summaryEn, {
            diagnostics,
            trace: recorder.snapshot('error', { diagnostics }),
          })
        }
        if (lastSecurityOrValidationError) {
          throw lastSecurityOrValidationError
        }
        const diagnostics = buildStructuredDiagnostics({
          error: new Error(
            `Stage 2 produced zero Artboards (steps=${reactResult.stepsExecuted}, tools=[${reactResult.toolNamesCalled.join(',')}], textLen=${reactResult.text.length})`,
          ),
          stage: stageKind,
          routeMeta: recorder.getRouteMeta() ?? reactResult.routeMeta,
          finishReason: reactResult.finishReason,
          stepsExecuted: reactResult.stepsExecuted,
          toolCalls: reactResult.toolNamesCalled,
          rawExcerpt: stage2RawExcerpt,
          errorCodeOverride: ERROR_CODES.EMPTY_RESPONSE,
        })
        recorder.upsertStep({
          id: 'stage2-gen',
          title: 'Stage 2 未产出有效 Artboard（模型返回空结果）',
          titleEn: 'Stage 2 produced zero Artboards (empty response)',
          durationLabel: 'ERR',
          status: 'error',
          kind: 'phase',
        })
        throw new AgentStageError(diagnostics.summaryEn, {
          diagnostics,
          trace: recorder.snapshot('error', { diagnostics }),
        })
      }

      const validatedFinalItems: StagedArtboardItem[] = []
      let finalValidationReason: string | undefined
      for (const item of finalItems) {
        const qualityIssue = validateArtboardPreflight(item, targetMode)
        if (qualityIssue) {
          finalValidationReason = qualityIssue
        } else {
          validatedFinalItems.push(item)
        }
      }
      if (validatedFinalItems.length === 0) {
        throw new Error(
          `${ERROR_CODES.INVALID_PAYLOAD}: ${finalValidationReason ?? 'No valid Artboard passed preflight'}`,
        )
      }
      finalItems = validatedFinalItems

      const isPartialSuccess =
        targetMode === 'new' && effectiveVariantCount > 1 && finalItems.length < effectiveVariantCount
      let partialNotice: { kind: string; message: string; messageEn: string } | undefined
      if (isPartialSuccess) {
        const missingCount = effectiveVariantCount - finalItems.length
        const reasonDetail = sanitizeDiagnosticText(
          lastSecurityOrValidationError?.message ??
            finalValidationReason ??
            reactResult.toolArgsParseError?.parseError ??
            '模型未能在剩余步数内完成其余 Variant',
          undefined,
          200,
        )
        const reasonDetailEn = sanitizeDiagnosticText(
          lastSecurityOrValidationError?.message ??
            finalValidationReason ??
            reactResult.toolArgsParseError?.parseError ??
            'Model stopped before generating the remaining Variant(s)',
          undefined,
          200,
        )
        partialNotice = {
          kind: 'partial_variants',
          message: `已保留 ${finalItems.length}/${effectiveVariantCount} 份达标 Artboard，缺失 ${missingCount} 份（原因：${reasonDetail}）`,
          messageEn: `Kept ${finalItems.length}/${effectiveVariantCount} valid Artboard(s); ${missingCount} missing (reason: ${reasonDetailEn})`,
        }
        recorder.upsertStep({
          id: 'stage2-partial',
          title: partialNotice.message,
          titleEn: partialNotice.messageEn,
          durationLabel: 'WARN',
          status: 'warn',
          kind: 'preflight',
        })
      }

      if (targetMode === 'iterate') {
        finalItems = [finalItems[0]]
      }

      const existingIdsBeforeCommit = new Set(
        this.deps.workspaceStore.listArtboards(params.projectId).map((e) => e.artboard.id),
      )

      const committed = this.deps.workspaceStore.commitGeneratedArtboards({
        projectId: params.projectId,
        targetMode,
        targetArtboardId,
        tokensPatch: baseTokens,
        clearPendingTokenReset: isReset,
        items: finalItems,
        signal: params.signal,
      })

      syncPreviewForProject(this.deps.workspaceStore, this.deps.previewServer, params.projectId)
      if (committed.iteratedArtboardId) {
        this.deps.previewServer.invalidateArtboardFiles?.(
          params.projectId,
          committed.iteratedArtboardId,
          touchedRelPathsForInvalidate.size > 0 ? [...touchedRelPathsForInvalidate] : undefined,
        )
      }

      recorder.upsertStep({
        id: 'stage2-gen',
        title:
          partialNotice?.message ??
          summaryZh ??
          (targetMode === 'iterate'
            ? '已完成 Artboard 定点迭代，并自动留存前置 Snapshot'
            : `已生成 ${finalItems.length} 个 Artboard 产物并同步本地隔离预览`),
        titleEn:
          partialNotice?.messageEn ??
          summaryEn ??
          (targetMode === 'iterate'
            ? 'Completed Artboard iteration with immutable pre-edit Snapshot'
            : `Generated ${finalItems.length} Artboard(s) & synced local preview`),
        durationLabel: `${reactResult.stepsExecuted} step(s)`,
        status: isPartialSuccess ? 'warn' : 'done',
        kind: 'phase',
      })
      recorder.upsertStep({
        id: 'stage2-preview',
        title: `已落盘 .fly-ui/ 并更新本地受控预览（共 ${committed.artboards.length} 张 Artboard）`,
        titleEn: `Persisted to .fly-ui/ & updated local preview (${committed.artboards.length} Artboard(s) total)`,
        durationLabel: 'SYNCED',
        status: 'done',
        kind: 'phase',
      })

      // Auto Visual Audit & Visual Self-Heal after Stage 2 persistence (skips Scoped Iteration & source-tree)
      const prefs = this.deps.database.getPreferences()
      const shouldRunAutoVisualAudit =
        Boolean(this.visualAuditService) &&
        !isScopedIteration &&
        prefs.cdpAuditEnabled !== false &&
        params.cdpAudit !== false

      const collectedAudits: VisualAuditSummary[] = []
      if (shouldRunAutoVisualAudit && this.visualAuditService) {
        const candidateArtboards: Artboard[] =
          targetMode === 'iterate' && committed.iteratedArtboardId
            ? committed.artboards.filter((a) => a.id === committed.iteratedArtboardId)
            : committed.artboards.filter((a) => !existingIdsBeforeCommit.has(a.id))

        const eligibleArtboards = candidateArtboards.filter((ab) =>
          isVisualAuditEligibleArtboard(ab),
        )

        if (eligibleArtboards.length > 0) {
          recorder.setStage('visual_audit')
          recorder.emitTraceUpdate(
            `已进入 Visual Audit 阶段，正在逐张检测 ${eligibleArtboards.length} 份 Artboard...`,
            `Entered Visual Audit stage: inspecting ${eligibleArtboards.length} Artboard(s) sequentially...`,
          )

          let auditAborted = false
          const boundedMaxRounds = Math.min(
            CDP_AUDIT_MAX_ROUNDS_LIMIT,
            Math.max(0, Math.round(prefs.cdpAuditMaxRounds)),
          )

          for (const targetAb of eligibleArtboards) {
            if (params.signal.aborted) {
              auditAborted = true
              break
            }

            try {
              const auditRes = await this.visualAuditService.auditAndHealArtboard({
                runId: params.runId,
                projectId: params.projectId,
                artboardId: targetAb.id,
                mode: 'auto',
                maxRounds: boundedMaxRounds,
                recorder,
                signal: params.signal,
              })

              if (auditRes.skippedReason === 'cdp_unavailable') {
                break
              }

              collectedAudits.push(auditRes.summary)
              recorder.upsertVisualAudit(auditRes.summary)
              recorder.emitTraceUpdate(auditRes.summary.summary, auditRes.summary.summaryEn)
            } catch (auditErr) {
              const isAbort =
                params.signal.aborted ||
                (auditErr instanceof ModelAdapterError && auditErr.kind === 'aborted') ||
                (auditErr instanceof Error && auditErr.name === 'AbortError')
              if (isAbort) {
                auditAborted = true
                break
              }

              // Single-artboard audit/heal fault isolation: preserve all persisted Stage 2 Artboards
              // and continue auditing remaining Variants without collapsing the whole run to ERROR.
              const safeReason = sanitizeDiagnosticText(
                auditErr instanceof Error ? auditErr.message : String(auditErr),
                undefined,
                220,
              )
              const warnSummary: VisualAuditSummary = {
                artboardId: targetAb.id,
                artboardTitle: targetAb.title,
                artboardTitleEn: targetAb.titleEn,
                viewportPreset: 'desktop',
                passed: false,
                status: 'warn',
                mode: 'auto',
                visionStatus: 'skipped_not_needed',
                maxRounds: boundedMaxRounds,
                roundsExecuted: 0,
                rolledBack: false,
                metrics: {
                  runtimeErrors: 0,
                  compileErrors: 0,
                  consoleErrors: 0,
                  brokenImages: 0,
                  failedResources: 0,
                  overflowIssues: 0,
                  truncationIssues: 0,
                  overlapIssues: 0,
                  zeroSizeElements: 0,
                  blankScreen: false,
                  readyTimedOut: false,
                  hardFaultCount: 0,
                },
                issues: [],
                rounds: [],
                summary: `「${targetAb.title}」Visual Audit 执行异常（${safeReason}），已保留已落盘 Artboard 产物。`,
                summaryEn: `Visual Audit fault on "${targetAb.titleEn}" (${safeReason}); persisted Artboard preserved.`,
                auditedAt: new Date().toISOString(),
              }
              recorder.upsertStep({
                id: `visual-audit-${targetAb.id}-fault`,
                title: `「${targetAb.title}」Visual Audit 出现告警，已保留已落盘产物并继续其余 Variant`,
                titleEn: `Visual Audit warning on "${targetAb.titleEn}"; preserved disk artifact and continuing remaining Variant(s)`,
                detail: safeReason,
                detailEn: safeReason,
                durationLabel: 'WARN',
                status: 'warn',
                kind: 'phase',
              })
              collectedAudits.push(warnSummary)
              recorder.upsertVisualAudit(warnSummary)
              recorder.emitTraceUpdate(warnSummary.summary, warnSummary.summaryEn)
            }
          }

          // User aborted mid-audit: stop remaining audits while preserving all already-persisted Stage 2 Artboards
          if (auditAborted || params.signal.aborted) {
            throw new ModelAdapterError('Visual Audit aborted by caller', {
              kind: 'aborted',
              retryable: false,
              tripsCircuitBreaker: false,
            })
          }
        }
      }

      const latestArtboards =
        collectedAudits.length > 0
          ? this.deps.workspaceStore.listArtboards(params.projectId).map((e) => e.artboard)
          : committed.artboards

      const hasVisualAuditWarn = collectedAudits.some(
        (a) => a.status === 'warn' || a.status === 'failed' || a.rolledBack,
      )
      const isWarnOutcome = isPartialSuccess || hasVisualAuditWarn
      const healedAuditCount = collectedAudits.filter((a) => a.status === 'healed').length
      const rollbackAuditCount = collectedAudits.filter((a) => a.rolledBack).length

      let doneMessage =
        partialNotice?.message ??
        summaryZh ??
        (targetMode === 'iterate'
          ? '已完成 Artboard 定点迭代，并自动留存前置 Snapshot'
          : `已生成 ${finalItems.length} 个 Artboard 产物并同步本地隔离预览`)
      let doneMessageEn =
        partialNotice?.messageEn ??
        summaryEn ??
        (targetMode === 'iterate'
          ? 'Completed Artboard iteration with immutable pre-edit Snapshot'
          : `Generated ${finalItems.length} Artboard(s) & synced local preview`)

      if (rollbackAuditCount > 0) {
        doneMessage = `${doneMessage}（Visual Self-Heal 检测到 ${rollbackAuditCount} 张 Artboard 回归并已自动回滚至前置 Snapshot）`
        doneMessageEn = `${doneMessageEn} (Visual Self-Heal detected regression on ${rollbackAuditCount} Artboard(s) and rolled back to pre-heal Snapshot)`
      } else if (hasVisualAuditWarn) {
        doneMessage = `${doneMessage}（Visual Audit 检出待修复视觉/渲染问题，可在 Run Trace 中查看详情或一键修复）`
        doneMessageEn = `${doneMessageEn} (Visual Audit found remaining visual/rendering issues; review details or trigger self-heal in Run Trace)`
      } else if (healedAuditCount > 0) {
        doneMessage = `${doneMessage}（Visual Self-Heal 已自动修复 ${healedAuditCount} 张 Artboard 并通过复检）`
        doneMessageEn = `${doneMessageEn} (Visual Self-Heal automatically fixed ${healedAuditCount} Artboard(s) and passed verification)`
      }

      const confirmedBrief: DesignBriefDraft | null = brief
        ? {
            ...brief,
            accent: effectiveAccent,
            direction: effectiveDirection,
            variantCount: effectiveVariantCount,
            artifactEngine: effectiveArtifactEngine,
            controlValues: {
              ...effectiveControlValues,
              artifactEngine: effectiveArtifactEngine,
            },
            confirmed: true,
          }
        : null

      const finalTrace = recorder.snapshot(isWarnOutcome ? 'warn' : 'complete', {
        brief: confirmedBrief ?? undefined,
        finished: true,
      })
      const finalBadge = isWarnOutcome ? 'WARN' : 'DONE'
      const primaryVisualAudit = collectedAudits[0]

      this.deps.workspaceStore.updateSession(params.projectId, (current) => ({
        ...current,
        briefDraft: confirmedBrief,
      }))
      this.deps.workspaceStore.upsertRunTraceMessage(params.projectId, {
        id: `phase-${params.runId}`,
        runId: params.runId,
        role: 'phase',
        text: doneMessage,
        textEn: doneMessageEn,
        steps: finalTrace.steps,
        badge: finalBadge,
        brief: confirmedBrief ?? undefined,
        runTrace: finalTrace,
        ...(primaryVisualAudit ? { visualAudit: primaryVisualAudit } : {}),
        ...(collectedAudits.length > 0 ? { visualAudits: collectedAudits } : {}),
      })

      this.deps.emitEvent({
        runId: params.runId,
        type: 'complete',
        stage: collectedAudits.length > 0 ? 'visual_audit' : stageKind,
        routeMeta: recorder.getRouteMeta(),
        message: doneMessage,
        messageEn: doneMessageEn,
        badge: finalBadge,
        steps: finalTrace.steps,
        progress: recorder.getProgress(),
        trace: finalTrace,
        brief: confirmedBrief ?? undefined,
        artboards: latestArtboards,
        activeArtboardId: committed.activeArtboardId,
        iteratedArtboardId: committed.iteratedArtboardId,
        tokens: committed.meta.tokens,
        pendingTokenReset: Boolean(committed.meta.pendingTokenReset),
        ...(primaryVisualAudit ? { visualAudit: primaryVisualAudit } : {}),
        ...(collectedAudits.length > 0 ? { visualAudits: collectedAudits } : {}),
        ...(partialNotice ? { notice: partialNotice } : {}),
      })
    } catch (err) {
      if (
        params.signal.aborted ||
        (err instanceof ModelAdapterError && err.kind === 'aborted') ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw err
      }
      if (err instanceof AgentStageError) {
        throw err
      }
      const diagnostics = buildStructuredDiagnostics({
        error: err,
        stage: stageKind,
        routeMeta: recorder.getRouteMeta(),
        finishReason: stage2FinishReason,
        stepsExecuted: stage2StepsExecuted,
        toolCalls: stage2ToolCalls,
        rawExcerpt: stage2RawExcerpt,
      })
      recorder.upsertStep({
        id: 'stage2-gen',
        title: `生成失败：${diagnostics.summary}`,
        titleEn: `Generation failed: ${diagnostics.summaryEn}`,
        durationLabel: 'ERR',
        status: 'error',
        kind: 'phase',
      })
      throw new AgentStageError(err instanceof Error ? err.message : diagnostics.summaryEn, {
        diagnostics,
        trace: recorder.snapshot('error', { diagnostics }),
        cause: err,
      })
    }
  }
}
