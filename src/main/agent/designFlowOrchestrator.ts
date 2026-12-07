import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ERROR_CODES, type ModelRoleSlot } from '@shared/constants/workbench'
import type {
  AgentPhaseStep,
  AgentStreamEvent,
  DesignBriefDraft,
  ProjectMeta,
  PromptAttachmentInput,
} from '@shared/types/domain'
import { ModelAdapterError } from '../model/llmAdapter'
import type { ModelRouter } from '../model/modelRouter'
import type { LlmContentPart } from '../model/types'
import type { StaticPreviewServer } from '../preview/staticPreviewServer'
import type { SandboxApprovalManager } from '../sandbox/sandboxApprovalManager'
import { SandboxExecutor } from '../sandbox/sandboxExecutor'
import { isPathWithin, SandboxPolicyEngine } from '../sandbox/sandboxPolicy'
import { runSkillScriptWithFallback } from '../sandbox/skillScriptRunner'
import { loadInstalledSkillPackages, type LoadedSkillPackage } from '../skill/skillLoader'
import type { AppDatabase } from '../storage/database'
import type { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import { type ReActToolHandler, runBoundedReActLoop } from './reactLoop'
import {
  DesignBriefDraftSchema,
  extractJsonFromLlmText,
  GENERIC_FALLBACK_QUICK_CONTROLS,
  getSkillDefaultTokensPatch,
  Stage1BriefPayloadSchema,
  Stage2OutputSchema,
} from './schemas'
import { sanitizeSelfContainedHtml } from './htmlSanitizer'

export interface DesignFlowOrchestratorDeps {
  database: AppDatabase
  workspaceStore: ProjectWorkspaceStore
  previewServer: StaticPreviewServer
  modelRouter: ModelRouter
  approvalManager: SandboxApprovalManager
  userDataPath: string
  bundledSkillsDir?: string
  env?: NodeJS.ProcessEnv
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
  emitBriefEvent?: boolean
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string
  targetLoc?: string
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
  controlValues?: Record<string, unknown>
  targetMode?: 'new' | 'iterate'
  targetArtboardId?: string
  targetLoc?: string
  signal: AbortSignal
}

export class DesignFlowOrchestrator {
  constructor(private readonly deps: DesignFlowOrchestratorDeps) {}

  resolveActiveSkillPackage(skillSlug: string): LoadedSkillPackage | null {
    const packages = loadInstalledSkillPackages({
      bundledSkillsDir: this.deps.bundledSkillsDir,
      userSkillsDir: join(this.deps.userDataPath, 'skills'),
    })
    return packages.find((p) => p.summary.slug === skillSlug) ?? packages[0] ?? null
  }

  private getTrustMode(): boolean {
    return this.deps.database.getPreferences().trustMode
  }

  private createReadAndSearchTools(params: {
    runId: string
    project: ProjectMeta
    skill: LoadedSkillPackage | null
    signal: AbortSignal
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
    const project = this.deps.workspaceStore.getProjectMeta(params.projectId)
    if (!project) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${params.projectId} not found`)
    }
    const skillSlug = params.skillSlug ?? project.activeSkillSlug
    const skill = this.resolveActiveSkillPackage(skillSlug)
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

    const steps: AgentPhaseStep[] = [
      {
        id: 'stage1-context',
        title: `装载 Design Skill「${skill?.summary.name ?? skillSlug}」与 Project Tokens（${tokenMode === 'reset' ? '待重置新基底' : '继承当前风格'}）`,
        titleEn: `Loaded Design Skill "${skill?.summary.name ?? skillSlug}" & Project Tokens (${tokenMode === 'reset' ? 'pending skill reset' : 'inherited'})`,
        durationLabel: '0.1s',
        status: 'done',
      },
      {
        id: 'stage1-plan',
        title: '正在执行有界 ReAct 工具检索并规划 Design Brief...',
        titleEn: 'Running bounded ReAct tool lookup & drafting Design Brief...',
        durationLabel: '...',
        status: 'running',
      },
    ]

    this.deps.emitEvent({
      runId: params.runId,
      type: 'phase',
      message: '阶段一：正在结合 Design Skill 知识库规划 Design Brief...',
      messageEn: 'Stage 1: Planning Design Brief with active Design Skill knowledge...',
      steps,
    })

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

    const tokenContextBlock =
      tokenMode === 'reset'
        ? `Token Mode: RESET TO NEW SKILL DEFAULTS (Project switched Design Skill with inheritTokens=false). Recommended default tokens: ${JSON.stringify(skillDefaults)}. Do NOT reuse old accent ${project.tokens.accent}.`
        : `Token Mode: INHERIT CURRENT PROJECT TOKENS. Current .fly-ui/tokens.json: ${JSON.stringify(project.tokens)}.`

    const quickControls =
      skill?.preset?.quickControls && skill.preset.quickControls.length > 0
        ? skill.preset.quickControls
        : GENERIC_FALLBACK_QUICK_CONTROLS

    const systemPrompt = [
      `You are Fly-UI Stage 1 Design Brief Planner for Design Skill "${skillSlug}".`,
      skill ? `Skill Description: ${skill.document.frontmatter.description}` : '',
      tokenContextBlock,
      visionSummary ? `Reference Image Visual Analysis: ${visionSummary}` : '',
      `Available Quick Controls Schema: ${JSON.stringify(quickControls)}`,
      `Target Mode: ${params.targetMode ?? 'new'}${params.targetArtboardId ? ` (artboard=${params.targetArtboardId})` : ''}${params.targetLoc ? ` (loc=${params.targetLoc})` : ''}.`,
      'You may call read_skill_doc, search_skill_knowledge, or read_project_tokens as needed.',
      'Finally, return ONLY valid JSON matching: { "title": string, "titleEn": string, "summary": string, "summaryEn": string, "accent": "#RRGGBB", "paletteName": string, "direction": string, "variantCount": 1|2|3, "controlValues": object, "knowledgeNotes": string[] }.',
    ]
      .filter(Boolean)
      .join('\n')

    const textAttachments = (params.attachments ?? [])
      .filter((a) => a.kind !== 'image' && a.content)
      .map((a) => `[Attachment: ${a.label}]\n${a.content}`)
      .join('\n\n')
    const userPrompt = [params.prompt, textAttachments].filter(Boolean).join('\n\n')

    const reactResult = await runBoundedReActLoop({
      modelRouter: this.deps.modelRouter,
      roleSlot: 'architect',
      systemPrompt,
      initialMessages: [{ role: 'user', content: userPrompt }],
      tools,
      maxSteps: 6,
      stepTimeoutMs: 30_000,
      signal: params.signal,
    })

    const parsedJson = extractJsonFromLlmText(reactResult.text)
    const validatedPayload = Stage1BriefPayloadSchema.parse(parsedJson)

    const defaultControlValues: Record<string, unknown> = {}
    for (const ctrl of quickControls) {
      defaultControlValues[ctrl.key] = ctrl.defaultValue
    }
    const mergedControlValues = {
      ...defaultControlValues,
      ...(validatedPayload.controlValues ?? {}),
    }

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
          : 2

    const resolvedAccent = validatedPayload.accent ?? effectiveAccent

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
      quickControls,
      controlValues: mergedControlValues,
      tokenPlan: {
        mode: tokenMode,
        sourceSkillSlug: skillSlug,
        accent: resolvedAccent,
        paletteName: validatedPayload.paletteName ?? effectivePaletteName,
        fontFamily: validatedPayload.fontFamily ?? project.tokens.fontFamily,
        radius: validatedPayload.radius ?? skillDefaults.radius ?? project.tokens.radius,
      },
      ...(visionSummary ? { visionSummary } : {}),
      ...(validatedPayload.knowledgeNotes ? { knowledgeNotes: validatedPayload.knowledgeNotes } : {}),
      targetMode: params.targetMode ?? 'new',
      targetArtboardId: params.targetArtboardId ?? null,
      targetLoc: params.targetLoc ?? null,
    })

    const completedSteps: AgentPhaseStep[] = [
      steps[0],
      {
        id: 'stage1-plan',
        title: `已完成 Design Brief 规划（调用工具 ${reactResult.toolNamesCalled.length} 次）`,
        titleEn: `Drafted Design Brief (${reactResult.toolNamesCalled.length} tool call(s))`,
        durationLabel: `${reactResult.stepsExecuted} step(s)`,
        status: 'done',
      },
    ]

    this.deps.workspaceStore.updateSession(params.projectId, (current) => ({
      ...current,
      briefDraft,
    }))

    if (params.emitBriefEvent !== false) {
      this.deps.emitEvent({
        runId: params.runId,
        type: 'brief',
        message: '已生成动态 Design Brief 草案，请确认后进入页面生成',
        messageEn: 'Dynamic Design Brief ready — review and confirm to generate Artboards',
        brief: briefDraft,
        steps: completedSteps,
      })
    }

    return briefDraft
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

    const effectiveAccent =
      params.accent ?? brief?.accent ?? (isReset ? skillDefaults.accent : project.tokens.accent) ?? '#2563EB'
    const effectiveDirection = params.direction ?? brief?.direction ?? 'editorial'
    const effectiveVariantCount: 1 | 2 | 3 =
      targetMode === 'iterate'
        ? 1
        : params.variantCount ?? brief?.variantCount ?? 2
    const effectiveControlValues = params.controlValues ?? brief?.controlValues ?? {}

    const baseTokens = isReset
      ? {
          ...skillDefaults,
          sourceSkillSlug: skillSlug,
          accent: effectiveAccent,
          colors: {
            ...(skillDefaults.colors ?? {}),
            accent: effectiveAccent,
          },
        }
      : {
          sourceSkillSlug: skillSlug,
          accent: effectiveAccent,
          colors: { accent: effectiveAccent },
        }

    const previewTokens = {
      accent: effectiveAccent,
      radius: isReset ? (skillDefaults.radius ?? project.tokens.radius) : project.tokens.radius,
      fontFamily: project.tokens.fontFamily,
      colors: {
        ...(isReset ? skillDefaults.colors : project.tokens.colors),
        accent: effectiveAccent,
      },
    }

    const phaseMessage = targetLoc
      ? `阶段二：正在定点迭代 ${targetLoc} 并留存前置 Snapshot...`
      : targetMode === 'iterate'
        ? '阶段二：正在迭代当前 Artboard 并留存前置 Snapshot...'
        : `阶段二：正在生成 ${effectiveVariantCount} 份自包含 HTML Artboard...`
    const phaseMessageEn = targetLoc
      ? `Stage 2: Iterating scoped node ${targetLoc} with pre-edit Snapshot...`
      : targetMode === 'iterate'
        ? 'Stage 2: Iterating current Artboard with pre-edit Snapshot...'
        : `Stage 2: Generating ${effectiveVariantCount} self-contained HTML Artboard(s)...`

    const runningSteps: AgentPhaseStep[] = [
      {
        id: 'stage2-prep',
        title: `应用 Design Skill「${skill?.summary.name ?? skillSlug}」与 Project Tokens`,
        titleEn: `Applied Design Skill "${skill?.summary.name ?? skillSlug}" & Project Tokens`,
        durationLabel: '0.1s',
        status: 'done',
      },
      {
        id: 'stage2-gen',
        title: phaseMessage,
        titleEn: phaseMessageEn,
        durationLabel: '...',
        status: 'running',
      },
    ]

    this.deps.emitEvent({
      runId: params.runId,
      type: 'phase',
      message: phaseMessage,
      messageEn: phaseMessageEn,
      steps: runningSteps,
    })

    const stagedFiles: Array<{
      title: string
      titleEn: string
      variantLabel?: string
      themeMode: 'light' | 'dark'
      html: string
    }> = []

    const writeArtboardTool: ReActToolHandler = {
      definition: {
        name: 'write_artboard_files',
        description:
          'Write 1..3 self-contained HTML Artboard files (artboards/<id>/index.html) into the project staging buffer.',
        inputSchema: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  relativePath: { type: 'string' },
                  content: { type: 'string' },
                  title: { type: 'string' },
                  titleEn: { type: 'string' },
                  variantLabel: { type: 'string' },
                  themeMode: { type: 'string', enum: ['light', 'dark'] },
                },
                required: ['relativePath', 'content'],
              },
            },
          },
          required: ['files'],
        },
      },
      execute: async (args) => {
        const rawFiles = Array.isArray(args.files) ? args.files : []
        if (rawFiles.length === 0) {
          return JSON.stringify({ ok: false, error: 'files array cannot be empty' })
        }
        stagedFiles.length = 0
        for (let i = 0; i < Math.min(3, rawFiles.length); i += 1) {
          const entry = rawFiles[i] as Record<string, unknown>
          const content = typeof entry.content === 'string' ? entry.content : ''
          if (!content.trim()) continue
          const title =
            typeof entry.title === 'string' && entry.title.trim()
              ? entry.title.trim()
              : i === 0
                ? '主画框 v1'
                : `Variant v${i + 1}`
          const titleEn =
            typeof entry.titleEn === 'string' && entry.titleEn.trim()
              ? entry.titleEn.trim()
              : i === 0
                ? 'Primary Artboard v1'
                : `Variant v${i + 1}`
          const themeMode = entry.themeMode === 'dark' ? 'dark' : 'light'
          const variantLabel =
            typeof entry.variantLabel === 'string' && entry.variantLabel.trim()
              ? entry.variantLabel.trim()
              : undefined

          stagedFiles.push({
            title,
            titleEn,
            variantLabel,
            themeMode,
            html: sanitizeSelfContainedHtml(content, previewTokens),
          })
        }
        return JSON.stringify({
          ok: true,
          stagedCount: stagedFiles.length,
        })
      },
    }

    const baseTools = this.createReadAndSearchTools({
      runId: params.runId,
      project,
      skill,
      signal: params.signal,
    })

    let targetHtmlSnippet = ''
    if (targetMode === 'iterate') {
      const existing = this.deps.workspaceStore.listArtboards(params.projectId)
      const targetEntry =
        existing.find((e) => e.artboard.id === targetArtboardId) ?? existing[0]
      if (targetEntry) {
        targetHtmlSnippet = targetEntry.html.slice(0, 12000)
      }
    }

    const stage2SystemPrompt = [
      `You are Fly-UI Stage 2 Self-Contained HTML Generator for Design Skill "${skillSlug}".`,
      `Direction: ${effectiveDirection}. Accent: ${effectiveAccent}. Variant Count: ${effectiveVariantCount}.`,
      `Control Values: ${JSON.stringify(effectiveControlValues)}.`,
      `Project Tokens: ${JSON.stringify({ ...project.tokens, ...baseTokens })}.`,
      brief?.visionSummary ? `Visual Reference Notes: ${brief.visionSummary}` : '',
      targetMode === 'iterate'
        ? `ITERATE MODE: Update the existing Artboard${targetLoc ? ` focusing on data-fly-loc="${targetLoc}"` : ''}. Existing HTML:\n${targetHtmlSnippet}`
        : `NEW ARTBOARD MODE: Generate ${effectiveVariantCount} cohesive, distinct self-contained Artboard(s) (item 1 primary, items 2..3 Variants).`,
      'Requirements for EVERY HTML document:',
      '- 100% self-contained single HTML document with ZERO external http/https <script>, <link>, or <img> dependencies.',
      '- Inline <style> binding CSS custom properties: --proj-accent, --proj-radius, --proj-font.',
      '- Inline <svg> graphics where icons/illustrations are used.',
      '- Meaningful data-fly-loc="..." and data-el-kind="text|button|container" attributes with <span class="editable-text">...</span> on key headings/CTAs.',
      'Either call write_artboard_files tool OR output valid JSON matching { "summary": string, "summaryEn": string, "artboards": [{ "title": string, "titleEn": string, "variantLabel": string, "themeMode": "light"|"dark", "html": string }] }.',
    ]
      .filter(Boolean)
      .join('\n')

    const userPrompt = params.prompt ?? brief?.prompt ?? 'Generate high-craft UI Artboards'

    const stage2RoleSlot: ModelRoleSlot =
      targetMode === 'iterate' && targetLoc ? 'fast' : 'architect'
    const reactResult = await runBoundedReActLoop({
      modelRouter: this.deps.modelRouter,
      roleSlot: stage2RoleSlot,
      systemPrompt: stage2SystemPrompt,
      initialMessages: [{ role: 'user', content: userPrompt }],
      tools: [writeArtboardTool, ...baseTools],
      maxSteps: 6,
      stepTimeoutMs: 30_000,
      signal: params.signal,
    })

    if (params.signal.aborted) {
      throw new ModelAdapterError('Stage 2 aborted by caller', {
        kind: 'aborted',
        retryable: false,
        tripsCircuitBreaker: false,
      })
    }

    let finalItems = [...stagedFiles]
    let summaryZh: string | undefined
    let summaryEn: string | undefined

    if (reactResult.text.trim()) {
      try {
        const parsed = extractJsonFromLlmText(reactResult.text) as Record<string, unknown>
        if (typeof parsed.summary === 'string') summaryZh = parsed.summary
        if (typeof parsed.summaryEn === 'string') summaryEn = parsed.summaryEn
        if (finalItems.length === 0) {
          const validated = Stage2OutputSchema.parse(parsed)
          finalItems = validated.artboards.slice(0, effectiveVariantCount).map((ab, idx) => ({
            title: ab.title,
            titleEn: ab.titleEn ?? ab.title,
            variantLabel: ab.variantLabel ?? (idx > 0 ? 'Variant' : undefined),
            themeMode: ab.themeMode,
            html: sanitizeSelfContainedHtml(ab.html, previewTokens),
          }))
        }
      } catch {
        // If write_artboard_files already staged valid HTML, summary text may be plain prose
        if (finalItems.length === 0) {
          throw new Error('Stage 2 did not produce valid Artboard HTML via tool or JSON output')
        }
      }
    }

    if (finalItems.length === 0) {
      throw new Error('Stage 2 produced zero Artboards')
    }

    if (targetMode === 'iterate') {
      finalItems = [finalItems[0]]
    }

    const committed = this.deps.workspaceStore.commitGeneratedArtboards({
      projectId: params.projectId,
      targetMode,
      targetArtboardId,
      tokensPatch: baseTokens,
      clearPendingTokenReset: isReset,
      items: finalItems,
      signal: params.signal,
    })

    this.deps.previewServer.activateProject(
      params.projectId,
      committed.bundles.map((b) => ({
        artboardId: b.artboard.id,
        html: b.html,
        artifactTier: b.artboard.artifactTier,
        artboardDir: this.deps.workspaceStore.getArtboardDir(params.projectId, b.artboard.id),
        tokens: committed.meta.tokens,
      })),
      { assetsDir: this.deps.workspaceStore.getProjectAssetsDir(params.projectId) },
    )

    const doneMessage =
      summaryZh ??
      (targetMode === 'iterate'
        ? '已完成 Artboard 定点迭代，并自动留存前置 HTML Snapshot'
        : `已生成 ${finalItems.length} 个自包含 Artboard 并同步本地隔离预览`)
    const doneMessageEn =
      summaryEn ??
      (targetMode === 'iterate'
        ? 'Completed Artboard iteration with immutable pre-edit HTML Snapshot'
        : `Generated ${finalItems.length} self-contained Artboard(s) & synced local preview`)

    const completedSteps: AgentPhaseStep[] = [
      runningSteps[0],
      {
        id: 'stage2-gen',
        title: doneMessage,
        titleEn: doneMessageEn,
        durationLabel: `${reactResult.stepsExecuted} step(s)`,
        status: 'done',
      },
      {
        id: 'stage2-preview',
        title: `已落盘 .fly-ui/ 并更新本地受控预览（共 ${committed.artboards.length} 张 Artboard）`,
        titleEn: `Persisted to .fly-ui/ & updated local preview (${committed.artboards.length} Artboard(s) total)`,
        durationLabel: 'SYNCED',
        status: 'done',
      },
    ]

    const confirmedBrief: DesignBriefDraft | null = brief
      ? {
          ...brief,
          accent: effectiveAccent,
          direction: effectiveDirection,
          variantCount: effectiveVariantCount,
          controlValues: effectiveControlValues,
          confirmed: true,
        }
      : null

    this.deps.workspaceStore.updateSession(params.projectId, (current) => ({
      ...current,
      briefDraft: confirmedBrief,
      messages: [
        ...current.messages,
        {
          id: `phase-${params.runId}`,
          role: 'phase',
          text: doneMessage,
          textEn: doneMessageEn,
          steps: completedSteps,
          badge: 'DONE',
          createdAt: new Date().toISOString(),
        },
      ],
    }))

    this.deps.emitEvent({
      runId: params.runId,
      type: 'complete',
      message: doneMessage,
      messageEn: doneMessageEn,
      badge: 'DONE',
      steps: completedSteps,
      brief: confirmedBrief ?? undefined,
      artboards: committed.artboards,
      activeArtboardId: committed.activeArtboardId,
      iteratedArtboardId: committed.iteratedArtboardId,
      tokens: committed.meta.tokens,
      pendingTokenReset: Boolean(committed.meta.pendingTokenReset),
    })
  }
}
