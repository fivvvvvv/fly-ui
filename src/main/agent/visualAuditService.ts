import {
  CDP_AUDIT_MAX_HEIGHT,
  CDP_AUDIT_MAX_ROUNDS_LIMIT,
  ERROR_CODES,
  type ViewportPreset,
} from '@shared/constants/workbench'
import { isVisualAuditEligibleArtboard } from '@shared/utils/workbenchMath'
import type {
  AgentPhaseStep,
  ArtifactTier,
  CdpAuditSummary,
  ProjectTokens,
  VisualAuditDeterministicMetrics,
  VisualAuditIssue,
  VisualAuditIssueCategory,
  VisualAuditIssueSeverity,
  VisualAuditRoundSummary,
  VisualAuditSummary,
  VisualAuditVisionStatus,
} from '@shared/types/domain'
import {
  applyScopedSourcePatches,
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
import { type ModelRouter, ModelRouterError } from '../model/modelRouter'
import type { LlmContentPart } from '../model/types'
import { syncPreviewForProject } from '../preview/previewSync'
import type { StaticPreviewServer } from '../preview/staticPreviewServer'
import { normalizeSafeRelativePath } from '../storage/casSnapshotStore'
import type { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import {
  extractRawFilesFromWriteToolArgs,
  tryParseToolJson,
  validateArtboardPreflight,
} from './artifactAssembler'
import { sanitizeSelfContainedHtml, sanitizeSourceAssetReferences } from './htmlSanitizer'
import { type ReActToolHandler, runBoundedReActLoop } from './reactLoop'
import { sanitizeDiagnosticText } from './runDiagnostics'
import type { RunTraceRecorder } from './runTraceRecorder'
import { extractJsonFromLlmText } from './schemas'

export interface VisualAuditServiceDeps {
  cdpEngine: CdpEngine
  modelRouter: ModelRouter
  workspaceStore: ProjectWorkspaceStore
  previewServer: StaticPreviewServer
  streamIdleTimeoutMs?: number
  streamTotalTimeoutMs?: number
}

export interface AuditAndHealArtboardParams {
  runId: string
  projectId: string
  artboardId: string
  mode: 'auto' | 'manual_audit' | 'manual_self_heal'
  maxRounds: number
  viewportPreset?: ViewportPreset
  verifyLatestFirst?: boolean
  sourceRunId?: string
  sourceAuditSummary?: VisualAuditSummary
  recorder?: RunTraceRecorder
  signal: AbortSignal
}

export interface AuditAndHealArtboardResult {
  summary: VisualAuditSummary
  healed: boolean
  rolledBack: boolean
  skippedReason?: 'unsupported_tier' | 'cdp_unavailable' | 'no_issues_remaining'
}

const VALID_ISSUE_CATEGORIES = new Set<VisualAuditIssueCategory>([
  'runtime_error',
  'compile_error',
  'broken_image',
  'failed_resource',
  'horizontal_overflow',
  'text_truncation',
  'overlap',
  'zero_size',
  'blank_screen',
  'contrast',
  'visual_defect',
])

const PROTECTED_APP_RUNTIME_CONFIG_FILES = new Set([
  'package.json',
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'tsconfig.json',
])

const BINARY_ASSET_FILE_RE = /\.(?:png|jpe?g|webp|gif|ico|bmp|avif|woff2?|ttf|otf|eot|mp4|webm|mp3|wav)$/i

const EMPTY_METRICS: VisualAuditDeterministicMetrics = {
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
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (err instanceof ModelAdapterError && err.kind === 'aborted') return true
  if (err instanceof Error && err.name === 'AbortError') return true
  return false
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ModelAdapterError('Visual Audit aborted by caller', {
      kind: 'aborted',
      retryable: false,
      tripsCircuitBreaker: false,
    })
  }
}

function countRuntimeAndCompileErrors(metrics: VisualAuditDeterministicMetrics): number {
  return metrics.runtimeErrors + metrics.compileErrors + metrics.consoleErrors
}

export interface RegressionCheckResult {
  regressed: boolean
  reasonZh?: string
  reasonEn?: string
}

/**
 * 复检回归判定守卫：
 * 1) 新增 JS 运行时异常 / Console Error / 编译错误；
 * 2) 新引入白屏；
 * 3) 确定性硬故障总数上升。
 */
export function evaluateVisualAuditRegression(
  before: CdpAuditSummary,
  recheck: CdpAuditSummary,
): RegressionCheckResult {
  const beforeErrors = countRuntimeAndCompileErrors(before.metrics)
  const recheckErrors = countRuntimeAndCompileErrors(recheck.metrics)
  if (recheckErrors > beforeErrors) {
    return {
      regressed: true,
      reasonZh: `复检新增运行时/编译异常（${beforeErrors} → ${recheckErrors}），已自动回滚至修复前 Snapshot。`,
      reasonEn: `Recheck introduced new runtime/compile error(s) (${beforeErrors} -> ${recheckErrors}); automatically rolled back to pre-heal Snapshot.`,
    }
  }

  if (!before.metrics.blankScreen && recheck.metrics.blankScreen) {
    return {
      regressed: true,
      reasonZh: '复检检测到页面引入白屏回归，已自动回滚至修复前 Snapshot。',
      reasonEn: 'Recheck detected a newly introduced blank screen regression; automatically rolled back to pre-heal Snapshot.',
    }
  }

  if (recheck.hardFaultCount > before.hardFaultCount) {
    return {
      regressed: true,
      reasonZh: `复检确定性硬故障总数上升（${before.hardFaultCount} → ${recheck.hardFaultCount}），已自动回滚至修复前 Snapshot。`,
      reasonEn: `Deterministic hard fault count increased on recheck (${before.hardFaultCount} -> ${recheck.hardFaultCount}); automatically rolled back to pre-heal Snapshot.`,
    }
  }

  return { regressed: false }
}

function normalizeVisionSeverity(raw: unknown): VisualAuditIssueSeverity {
  if (typeof raw !== 'string') return 'medium'
  const norm = raw.trim().toLowerCase()
  if (norm === 'critical') return 'critical'
  if (norm === 'high') return 'high'
  if (norm === 'low') return 'low'
  return 'medium'
}

function normalizeVisionCategory(raw: unknown): VisualAuditIssueCategory {
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase() as VisualAuditIssueCategory
    if (VALID_ISSUE_CATEGORIES.has(norm)) return norm
  }
  return 'visual_defect'
}

interface ParsedVisionReview {
  passed: boolean
  issues: VisualAuditIssue[]
  summary?: string
  summaryEn?: string
}

function parseVisionReviewJson(rawText: string, round: number): ParsedVisionReview {
  const parsed = extractJsonFromLlmText(rawText)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Vision review output is not a JSON object')
  }
  const obj = parsed as Record<string, unknown>
  const rawIssues = Array.isArray(obj.issues) ? obj.issues : []
  const issues: VisualAuditIssue[] = []

  rawIssues.slice(0, 20).forEach((item, idx) => {
    if (!item || typeof item !== 'object') return
    const rec = item as Record<string, unknown>
    const msgZh =
      typeof rec.message === 'string' && rec.message.trim()
        ? rec.message.trim().slice(0, 400)
        : typeof rec.messageEn === 'string' && rec.messageEn.trim()
          ? rec.messageEn.trim().slice(0, 400)
          : ''
    const msgEn =
      typeof rec.messageEn === 'string' && rec.messageEn.trim()
        ? rec.messageEn.trim().slice(0, 400)
        : msgZh
    if (!msgZh && !msgEn) return

    const loc =
      typeof rec.loc === 'string' && rec.loc.trim() ? rec.loc.trim().slice(0, 200) : undefined
    const selector =
      typeof rec.selector === 'string' && rec.selector.trim()
        ? rec.selector.trim().slice(0, 200)
        : undefined
    const suggestion =
      typeof rec.suggestion === 'string' && rec.suggestion.trim()
        ? rec.suggestion.trim().slice(0, 400)
        : undefined
    const suggestionEn =
      typeof rec.suggestionEn === 'string' && rec.suggestionEn.trim()
        ? rec.suggestionEn.trim().slice(0, 400)
        : suggestion

    issues.push({
      id: `vision-r${round}-${idx + 1}`,
      category: normalizeVisionCategory(rec.category),
      severity: normalizeVisionSeverity(rec.severity),
      source: 'vision',
      message: msgZh,
      messageEn: msgEn,
      ...(loc ? { loc } : {}),
      ...(selector ? { selector } : {}),
      ...(suggestion ? { suggestion } : {}),
      ...(suggestionEn ? { suggestionEn } : {}),
    })
  })

  const hasHighIssues = issues.some((i) => i.severity === 'critical' || i.severity === 'high')
  const explicitPassed = typeof obj.passed === 'boolean' ? obj.passed : !hasHighIssues
  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 500)
      : undefined
  const summaryEn =
    typeof obj.summaryEn === 'string' && obj.summaryEn.trim()
      ? obj.summaryEn.trim().slice(0, 500)
      : summary

  return {
    passed: explicitPassed && !hasHighIssues,
    issues,
    summary,
    summaryEn,
  }
}

function classifyVisionDegradation(err: unknown): {
  status: 'degraded_no_vision' | 'degraded_error'
  notice: string
  noticeEn: string
} {
  const detail = err instanceof Error ? err.message : String(err)

  if (
    err instanceof ModelRouterError &&
    (err.code === 'NO_ROUTES' || err.code === 'MISSING_SECRET')
  ) {
    return {
      status: 'degraded_no_vision',
      notice:
        '未配置可用多模态模型，已仅依据确定性检测完成 Visual Audit；可在设置中配置支持图片的 vision Model Slot 启用视觉审诊。',
      noticeEn:
        'No multimodal model configured; completed Visual Audit with deterministic checks only. Configure an image-capable vision Model Slot in Settings to enable visual review.',
    }
  }

  const isUnsupportedImage =
    (err instanceof ModelAdapterError && err.kind === 'bad_request') ||
    /image|vision|multimodal|unsupported|media|image_url|content_part|does not support/i.test(detail)

  if (isUnsupportedImage) {
    return {
      status: 'degraded_no_vision',
      notice:
        '当前可用模型不支持图片输入，已平滑降级为纯确定性检测；可在模型设置中配置支持视觉的 vision Model Slot。',
      noticeEn:
        'Active model does not support image inputs; gracefully degraded to deterministic checks. Configure an image-capable vision Model Slot in Model Settings.',
    }
  }

  const safeDetail = sanitizeDiagnosticText(detail, undefined, 160)
  return {
    status: 'degraded_error',
    notice: `多模态视觉审诊暂不可用（${safeDetail}），已平滑降级为纯确定性检测；可在设置中检查 vision Model Slot 配置。`,
    noticeEn: `Multimodal visual review unavailable (${safeDetail}); gracefully degraded to deterministic checks. Verify your vision Model Slot in Settings.`,
  }
}

function hasActionableHighVisionDefect(issues: VisualAuditIssue[]): boolean {
  return issues.some(
    (issue) =>
      issue.source === 'vision' && (issue.severity === 'critical' || issue.severity === 'high'),
  )
}

function issueKey(issue: VisualAuditIssue): string {
  return `${issue.source}|${issue.category}|${issue.loc ?? ''}|${issue.messageEn.slice(0, 80).toLowerCase()}`
}

function reconcileIssuesAfterFix(
  trackedIssues: VisualAuditIssue[],
  nextDeterministicIssues: VisualAuditIssue[],
  nextVisionIssues?: VisualAuditIssue[],
): VisualAuditIssue[] {
  const nextDetKeys = new Set(nextDeterministicIssues.map(issueKey))
  const nextDetCategories = new Set(nextDeterministicIssues.map((i) => i.category))
  const nextVisionKeys = nextVisionIssues ? new Set(nextVisionIssues.map(issueKey)) : null

  const reconciled: VisualAuditIssue[] = []
  const seenKeys = new Set<string>()

  for (const prev of trackedIssues) {
    const key = issueKey(prev)
    seenKeys.add(key)
    if (prev.source === 'deterministic') {
      const stillPresent = nextDetKeys.has(key) || (nextDeterministicIssues.length > 0 && nextDetCategories.has(prev.category) && !prev.loc)
      reconciled.push({
        ...prev,
        fixed: nextDeterministicIssues.length === 0 || !stillPresent,
      })
    } else if (nextVisionKeys !== null) {
      const stillPresent = nextVisionKeys.has(key)
      reconciled.push({
        ...prev,
        fixed: !stillPresent,
      })
    } else {
      // 未重跑 vision 复审（例如降级或确定性修复清零场景），保持原有记录
      reconciled.push({ ...prev })
    }
  }

  for (const fresh of nextDeterministicIssues) {
    const key = issueKey(fresh)
    if (!seenKeys.has(key)) {
      seenKeys.add(key)
      reconciled.push({ ...fresh, fixed: false })
    }
  }

  if (nextVisionIssues) {
    for (const fresh of nextVisionIssues) {
      const key = issueKey(fresh)
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        reconciled.push({ ...fresh, fixed: false })
      }
    }
  }

  return reconciled
}

function readArtboardTextFiles(
  workspaceStore: ProjectWorkspaceStore,
  projectId: string,
  artboardId: string,
  fallbackHtml: string,
): Record<string, string> {
  const diskBuffers = workspaceStore.readArtboardFiles(projectId, artboardId)
  const textFiles: Record<string, string> = {}
  for (const [rel, buf] of Object.entries(diskBuffers)) {
    if (BINARY_ASSET_FILE_RE.test(rel)) continue
    textFiles[rel] = buf.toString('utf8')
  }
  if (Object.keys(textFiles).length === 0 && fallbackHtml) {
    textFiles['index.html'] = fallbackHtml
  }
  return textFiles
}

function formatArtboardSourceContext(
  files: Record<string, string>,
  priorityLocs: string[],
): string {
  const locFileHints = new Set(
    priorityLocs
      .map((loc) => loc.split(':')[0]?.trim())
      .filter((v): v is string => Boolean(v)),
  )

  const keys = Object.keys(files).sort((a, b) => {
    const score = (p: string): number => {
      if (locFileHints.has(p)) return 0
      if (p === 'src/App.tsx' || p === 'src/App.jsx' || p === 'index.html') return 1
      if (p.startsWith('src/')) return 2
      if (PROTECTED_APP_RUNTIME_CONFIG_FILES.has(p.toLowerCase())) return 4
      return 3
    }
    return score(a) - score(b) || a.localeCompare(b)
  })

  let budget = 32_000
  const blocks: string[] = [`Artboard Files (${keys.length}): ${keys.join(', ')}`]
  for (const rel of keys) {
    if (budget <= 0) break
    if (PROTECTED_APP_RUNTIME_CONFIG_FILES.has(rel.toLowerCase())) continue
    const content = files[rel]
    const numbered = content
      .split(/\r?\n/)
      .map((line, idx) => `${idx + 1}: ${line}`)
      .join('\n')
      .slice(0, budget)
    budget -= numbered.length
    blocks.push(`--- FILE: ${rel} ---\n${numbered}`)
  }
  return blocks.join('\n\n')
}

export class VisualAuditService {
  constructor(private readonly deps: VisualAuditServiceDeps) {}

  private emitProgress(
    recorder: RunTraceRecorder | undefined,
    step: AgentPhaseStep,
    messageZh: string,
    messageEn: string,
  ): void {
    if (!recorder) return
    recorder.upsertStep(step)
    recorder.emitTraceUpdate(messageZh, messageEn)
  }

  private async runVisionReview(params: {
    audit: CdpAuditSummary
    screenshotBuffer?: Buffer
    round: number
    signal: AbortSignal
  }): Promise<{
    visionStatus: VisualAuditVisionStatus
    visionNotice?: string
    visionNoticeEn?: string
    issues: VisualAuditIssue[]
    summary?: string
    summaryEn?: string
  }> {
    if (!params.screenshotBuffer || params.screenshotBuffer.byteLength === 0) {
      return {
        visionStatus: 'skipped_not_needed',
        issues: [],
      }
    }

    const slotChain = this.deps.modelRouter.resolveSlotChain('vision')
    if (slotChain.allEnabled.length === 0) {
      const degraded = classifyVisionDegradation(
        new ModelRouterError('NO_ROUTES', 'No enabled Model Route for vision'),
      )
      return {
        visionStatus: degraded.status,
        visionNotice: degraded.notice,
        visionNoticeEn: degraded.noticeEn,
        issues: [],
      }
    }

    const reportCompact = {
      viewportPreset: params.audit.viewportPreset,
      passed: params.audit.passed,
      hardFaultCount: params.audit.hardFaultCount,
      metrics: params.audit.metrics,
      deterministicIssues: params.audit.issues.map((i) => ({
        category: i.category,
        severity: i.severity,
        messageEn: i.messageEn,
        loc: i.loc,
        selector: i.selector,
      })),
      matchedLocs: (params.audit.matchedLocs ?? []).slice(0, 60),
    }

    const contentParts: LlmContentPart[] = [
      {
        type: 'text',
        text: [
          'Review this rendered Artboard screenshot together with its deterministic CDP audit JSON.',
          'Report ONLY concrete, actionable visual or layout defects (broken layout, severe overlap, illegible contrast, clipping, missing content, broken image). Do NOT invent minor nitpicks when the UI looks clean.',
          'Respond ONLY with strict JSON: { "passed": boolean, "issues": [{ "severity": "high"|"medium"|"low", "category": "visual_defect"|"contrast"|"overlap"|"text_truncation"|"horizontal_overflow"|"broken_image"|"blank_screen", "message": "中文描述", "messageEn": "English description", "loc"?: "data-fly-loc", "selector"?: "css selector", "suggestion"?: "中文建议", "suggestionEn"?: "English suggestion" }], "summary": "中文总结", "summaryEn": "English summary" }.',
          `Deterministic Audit JSON:\n${JSON.stringify(reportCompact)}`,
        ].join('\n\n'),
      },
      {
        type: 'image',
        mimeType: 'image/png',
        dataBase64: params.screenshotBuffer.toString('base64'),
      },
    ]

    try {
      const res = await this.deps.modelRouter.generate('vision', {
        systemPrompt:
          'You are Fly-UI Visual Audit Specialist. Evaluate rendered UI screenshots strictly and accurately, outputting valid JSON only.',
        messages: [{ role: 'user', content: contentParts }],
        stream: false,
        maxTokens: 1200,
        timeoutMs: Math.min(30_000, this.deps.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS),
        signal: params.signal,
      })
      const parsed = parseVisionReviewJson(res.text, params.round)
      return {
        visionStatus: 'used',
        issues: parsed.issues,
        summary: parsed.summary,
        summaryEn: parsed.summaryEn,
      }
    } catch (err) {
      if (isAbortError(err, params.signal)) {
        throw err
      }
      const degraded = classifyVisionDegradation(err)
      if (degraded.status === 'degraded_no_vision' && slotChain.resolvedFromSlot === 'architect') {
        const failedRouteId =
          err instanceof ModelAdapterError ? err.routeMeta?.routeId : undefined
        if (failedRouteId) {
          this.deps.modelRouter.resetCooldown(failedRouteId)
        }
      }
      return {
        visionStatus: degraded.status,
        visionNotice: degraded.notice,
        visionNoticeEn: degraded.noticeEn,
        issues: [],
      }
    }
  }

  private async runArchitectHealRound(params: {
    projectId: string
    artboardId: string
    artboardTitle: string
    artboardTitleEn: string
    artboardTier: ArtifactTier
    themeMode: 'light' | 'dark'
    artboardDir: string
    tokens: ProjectTokens
    currentFiles: Record<string, string>
    deterministicAudit: CdpAuditSummary
    activeIssues: VisualAuditIssue[]
    round: number
    maxRounds: number
    signal: AbortSignal
  }): Promise<{
    nextFiles: Record<string, string>
    touchedPaths: string[]
    summaryZh?: string
    summaryEn?: string
  } | null> {
    throwIfAborted(params.signal)

    let stagedNextFiles: Record<string, string> | null = null
    let stagedTouchedPaths: string[] = []
    let summaryZh: string | undefined
    let summaryEn: string | undefined

    const sanitizeMergedFiles = (
      merged: Record<string, string>,
      touched: string[],
    ): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [rel, content] of Object.entries(merged)) {
        if (touched.includes(rel)) {
          const lower = rel.toLowerCase()
          if (params.artboardTier === 'static' && (lower === 'index.html' || lower.endsWith('.html'))) {
            out[rel] = sanitizeSelfContainedHtml(content, params.tokens)
          } else if (/\.(?:tsx|ts|jsx|js|mts|mjs|css|html|htm|svg)$/i.test(lower)) {
            out[rel] = sanitizeSourceAssetReferences(content, params.tokens)
          } else {
            out[rel] = content
          }
        } else {
          out[rel] = content
        }
      }
      return out
    }

    const validateCandidateFiles = (
      merged: Record<string, string>,
      toolName: 'patch_artboard_source' | 'write_artboard_files',
    ): void => {
      if (params.artboardTier === 'app-runtime') {
        const preflightIssue = validateArtboardPreflight(
          {
            title: params.artboardTitle,
            titleEn: params.artboardTitleEn,
            themeMode: params.themeMode,
            artifactTier: 'app-runtime',
            html: merged['index.html'] ?? '',
            files: merged,
          },
          'iterate',
          { toolName },
        )
        if (preflightIssue) {
          throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: ${preflightIssue}`)
        }
      }
    }

    const patchTool: ReActToolHandler = {
      definition: {
        name: 'patch_artboard_source',
        description:
          'Preferred surgical tool to patch 1..N files inside the target Artboard by replacing exact targetText anchors with replacementText. Validates path confinement, syntax, and preflight before staging.',
        inputSchema: {
          type: 'object',
          properties: {
            patches: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  filePath: { type: 'string' },
                  targetText: { type: 'string' },
                  replacementText: { type: 'string' },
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
          for (const patch of Array.isArray(rawPatches) ? rawPatches : []) {
            const p = typeof patch?.filePath === 'string' ? normalizeSafeRelativePath(patch.filePath) : ''
            if (
              params.artboardTier === 'app-runtime' &&
              PROTECTED_APP_RUNTIME_CONFIG_FILES.has(p.toLowerCase())
            ) {
              throw new Error(
                `${ERROR_CODES.SECURITY_VIOLATION}: Managed scaffold file "${p}" cannot be modified during Visual Self-Heal`,
              )
            }
          }
          const patched = applyScopedSourcePatches({
            currentFiles: params.currentFiles,
            patches: rawPatches,
            artboardDir: params.artboardDir,
          })
          validateCandidateFiles(patched.nextFiles, 'patch_artboard_source')
          stagedNextFiles = sanitizeMergedFiles(patched.nextFiles, patched.touchedPaths)
          stagedTouchedPaths = patched.touchedPaths
          if (typeof args.summary === 'string') summaryZh = args.summary.trim()
          if (typeof args.summaryEn === 'string') summaryEn = args.summaryEn.trim()
          return JSON.stringify({ ok: true, patchedFiles: patched.touchedPaths })
        } catch (err) {
          return JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      },
    }

    const writeTool: ReActToolHandler = {
      definition: {
        name: 'write_artboard_files',
        description:
          'Controlled merge-only multi-file update fallback for Visual Self-Heal when cross-file refactoring or full-file rewrite is required. Rejects path traversal and managed scaffold overwrites.',
        inputSchema: {
          type: 'object',
          properties: {
            files: {
              type: 'object',
              description: 'Map of safe relative file path -> UTF-8 source content',
            },
            html: { type: 'string' },
            summary: { type: 'string' },
            summaryEn: { type: 'string' },
          },
        },
      },
      execute: async (args) => {
        try {
          const rawFiles = extractRawFilesFromWriteToolArgs(args)
          const entries = Object.entries(rawFiles)
          if (entries.length === 0) {
            throw new Error(
              `${ERROR_CODES.INVALID_PAYLOAD}: write_artboard_files requires non-empty files`,
            )
          }
          const merged = { ...params.currentFiles }
          const touched: string[] = []
          for (const [rawPath, content] of entries) {
            const safeRel = normalizeSafeRelativePath(rawPath)
            const relPath = resolveConfinedArtboardSourceFile(params.artboardDir, safeRel).relPath
            if (
              params.artboardTier === 'app-runtime' &&
              PROTECTED_APP_RUNTIME_CONFIG_FILES.has(relPath.toLowerCase())
            ) {
              throw new Error(
                `${ERROR_CODES.SECURITY_VIOLATION}: Managed scaffold file "${relPath}" cannot be overwritten`,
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
          validateCandidateFiles(merged, 'write_artboard_files')
          stagedNextFiles = sanitizeMergedFiles(merged, touched)
          stagedTouchedPaths = touched
          if (typeof args.summary === 'string') summaryZh = args.summary.trim()
          if (typeof args.summaryEn === 'string') summaryEn = args.summaryEn.trim()
          return JSON.stringify({ ok: true, updatedFiles: touched })
        } catch (err) {
          return JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      },
    }

    const priorityLocs = params.activeIssues
      .map((i) => i.loc)
      .filter((loc): loc is string => Boolean(loc))
    const sourceContext = formatArtboardSourceContext(params.currentFiles, priorityLocs)

    const systemPrompt = [
      `You are Fly-UI Architect Visual Self-Heal Specialist (Round ${params.round}/${params.maxRounds}, tier=${params.artboardTier}).`,
      'Your task is to fix ONLY the reported rendering, runtime, asset, layout, or visual defects with minimal, surgical changes that preserve all existing working UI and design intent.',
      '- Prefer calling `patch_artboard_source` with exact `targetText` anchors. Fall back to `write_artboard_files` only when multi-line or cross-file rewrite makes exact anchor matching impractical.',
      '- Never introduce external http(s) scripts/images, invalid syntax, missing local imports, or unsupported npm packages.',
      params.artboardTier === 'app-runtime'
        ? '- For app-runtime, only import from `react`, `react-dom`, and real `lucide-react` icons; keep `export default function App()`.'
        : '- For static HTML, keep all styles/SVGs self-contained inline.',
    ].join('\n')

    const userPrompt = [
      `Deterministic Audit Metrics:\n${JSON.stringify(params.deterministicAudit.metrics)}`,
      `Issues To Fix:\n${JSON.stringify(
        params.activeIssues.map((i) => ({
          severity: i.severity,
          category: i.category,
          source: i.source,
          messageEn: i.messageEn,
          loc: i.loc,
          selector: i.selector,
          suggestionEn: i.suggestionEn,
        })),
        null,
        2,
      )}`,
      `Current Artboard Source Files:\n${sourceContext}`,
      'Call `patch_artboard_source` (or `write_artboard_files`) immediately to fix these issues cleanly.',
    ].join('\n\n')

    const idleTimeoutMs = this.deps.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
    const totalTimeoutMs = this.deps.streamTotalTimeoutMs ?? DEFAULT_STREAM_TOTAL_TIMEOUT_MS

    await runBoundedReActLoop({
      modelRouter: this.deps.modelRouter,
      roleSlot: 'architect',
      systemPrompt,
      initialMessages: [{ role: 'user', content: userPrompt }],
      tools: [patchTool, writeTool],
      maxSteps: 4,
      idleTimeoutMs,
      totalTimeoutMs,
      signal: params.signal,
      shouldFinalize: () => stagedNextFiles !== null,
      emptyResponseNudge:
        'Call patch_artboard_source or write_artboard_files immediately with the validated source fix.',
    })

    if (!stagedNextFiles || stagedTouchedPaths.length === 0) {
      return null
    }
    return {
      nextFiles: stagedNextFiles,
      touchedPaths: stagedTouchedPaths,
      summaryZh,
      summaryEn,
    }
  }

  async auditAndHealArtboard(
    params: AuditAndHealArtboardParams,
  ): Promise<AuditAndHealArtboardResult> {
    throwIfAborted(params.signal)

    const project = this.deps.workspaceStore.getProjectMeta(params.projectId)
    if (!project) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${params.projectId} not found`)
    }
    const entry = this.deps.workspaceStore
      .listArtboards(params.projectId)
      .find((item) => item.artboard.id === params.artboardId)
    if (!entry) {
      throw new Error(
        `${ERROR_CODES.NOT_FOUND}: Artboard ${params.artboardId} not found in project ${params.projectId}`,
      )
    }

    const artboard = entry.artboard
    const viewportPreset: ViewportPreset = params.viewportPreset ?? 'desktop'
    const maxRounds = Math.min(CDP_AUDIT_MAX_ROUNDS_LIMIT, Math.max(0, Math.round(params.maxRounds)))
    const tier: ArtifactTier = artboard.artifactTier ?? 'static'
    const isEligibleTier = isVisualAuditEligibleArtboard(artboard)

    if (!isEligibleTier) {
      const skippedSummary: VisualAuditSummary = {
        artboardId: artboard.id,
        artboardTitle: artboard.title,
        artboardTitleEn: artboard.titleEn,
        viewportPreset,
        passed: true,
        status: 'skipped',
        mode: params.mode,
        visionStatus: 'skipped_not_needed',
        maxRounds,
        roundsExecuted: 0,
        rolledBack: false,
        metrics: { ...EMPTY_METRICS },
        issues: [],
        rounds: [],
        summary: `已跳过 Visual Audit（${artboard.title} 为 ${tier} 产物或只读基线，无需浏览器视觉检测）`,
        summaryEn: `Skipped Visual Audit ("${artboard.titleEn}" is ${tier} or read-only baseline).`,
        auditedAt: new Date().toISOString(),
      }
      return {
        summary: skippedSummary,
        healed: false,
        rolledBack: false,
        skippedReason: 'unsupported_tier',
      }
    }

    if (this.deps.previewServer.getRawHtml(params.projectId, artboard.id) === null) {
      syncPreviewForProject(this.deps.workspaceStore, this.deps.previewServer, params.projectId)
    }

    const stepPrefix = `visual-audit-${artboard.id}`
    const sourceHasUnresolvedHighVision = params.sourceAuditSummary
      ? hasActionableHighVisionDefect(
          params.sourceAuditSummary.issues.filter((i) => i.fixed !== true),
        )
      : false

    if (params.sourceRunId) {
      const openSourceIssues = params.sourceAuditSummary
        ? params.sourceAuditSummary.issues.filter((i) => i.fixed !== true).length
        : undefined
      this.emitProgress(
        params.recorder,
        {
          id: `${stepPrefix}-source-ctx`,
          title:
            openSourceIssues !== undefined
              ? `已关联来源 Visual Audit（${params.sourceRunId}，原待处理 ${openSourceIssues} 项）`
              : `已关联来源 Visual Audit（${params.sourceRunId}）`,
          titleEn:
            openSourceIssues !== undefined
              ? `Linked source Visual Audit (${params.sourceRunId}, ${openSourceIssues} open issue(s))`
              : `Linked source Visual Audit (${params.sourceRunId})`,
          ...(params.sourceAuditSummary
            ? {
                detail: sourceHasUnresolvedHighVision
                  ? '来源自检含未修复的高优先级视觉缺陷，复核时将保留多模态视觉审诊。'
                  : '来源自检未检出高优先级视觉缺陷，将优先核验最新源码确定性故障。',
                detailEn: sourceHasUnresolvedHighVision
                  ? 'Source audit reported unresolved high-priority visual defect(s); multimodal vision review will run during verification.'
                  : 'Source audit reported no unresolved high-priority visual defects; deterministic faults will be verified first.',
              }
            : {}),
          durationLabel: 'CTX',
          status: 'done',
          kind: 'phase',
        },
        `已关联来源 Visual Audit（${params.sourceRunId}），正在复核「${artboard.title}」最新源码...`,
        `Linked source Visual Audit (${params.sourceRunId}); verifying latest source for "${artboard.titleEn}"...`,
      )
    }

    this.emitProgress(
      params.recorder,
      {
        id: `${stepPrefix}-det`,
        title: `正在对「${artboard.title}」执行离屏确定性 Visual Audit...`,
        titleEn: `Running offscreen deterministic Visual Audit on "${artboard.titleEn}"...`,
        durationLabel: '...',
        status: 'running',
        kind: 'phase',
      },
      `正在对「${artboard.title}」执行离屏确定性视觉自检...`,
      `Running offscreen deterministic Visual Audit on "${artboard.titleEn}"...`,
    )

    let initialDetResult: Awaited<ReturnType<CdpEngine['runDeterministicAudit']>>
    try {
      initialDetResult = await this.deps.cdpEngine.runDeterministicAudit({
        projectId: params.projectId,
        artboardId: artboard.id,
        previewPath: artboard.previewPath,
        artifactTier: tier,
        viewportPreset,
        captureScreenshot: true,
        screenshotMaxHeight: CDP_AUDIT_MAX_HEIGHT,
        signal: params.signal,
      })
    } catch (err) {
      if (isAbortError(err, params.signal)) {
        throw err
      }
      const detail = err instanceof Error ? err.message : String(err)
      if (params.mode === 'auto' && detail.includes(ERROR_CODES.CDP_UNAVAILABLE)) {
        const skippedSummary: VisualAuditSummary = {
          artboardId: artboard.id,
          artboardTitle: artboard.title,
          artboardTitleEn: artboard.titleEn,
          viewportPreset,
          passed: true,
          status: 'skipped',
          mode: params.mode,
          visionStatus: 'skipped_not_needed',
          maxRounds,
          roundsExecuted: 0,
          rolledBack: false,
          metrics: { ...EMPTY_METRICS },
          issues: [],
          rounds: [],
          summary: '当前运行环境无可用离屏 CDP 宿主，已跳过自动 Visual Audit。',
          summaryEn: 'Offscreen CDP host unavailable in current runtime; skipped automatic Visual Audit.',
          auditedAt: new Date().toISOString(),
        }
        return {
          summary: skippedSummary,
          healed: false,
          rolledBack: false,
          skippedReason: 'cdp_unavailable',
        }
      }
      throw err
    }

    throwIfAborted(params.signal)

    let currentAudit = initialDetResult.audit
    const initialDetIssues = [...currentAudit.issues]

    this.emitProgress(
      params.recorder,
      {
        id: `${stepPrefix}-det`,
        title:
          currentAudit.hardFaultCount === 0
            ? `「${artboard.title}」确定性检测通过（0 项硬故障）`
            : `「${artboard.title}」确定性检测发现 ${currentAudit.hardFaultCount} 项硬故障`,
        titleEn:
          currentAudit.hardFaultCount === 0
            ? `"${artboard.titleEn}" deterministic audit passed (0 hard faults)`
            : `"${artboard.titleEn}" deterministic audit found ${currentAudit.hardFaultCount} hard fault(s)`,
        durationLabel: currentAudit.hardFaultCount === 0 ? 'OK' : `${currentAudit.hardFaultCount} FAULT`,
        status: currentAudit.hardFaultCount === 0 ? 'done' : 'warn',
        kind: 'phase',
      },
      currentAudit.summary,
      currentAudit.summaryEn,
    )

    // Step 2: vision Model Slot review (with graceful degradation & sourceRunId shortcut)
    const canSkipRedundantVision =
      Boolean(params.verifyLatestFirst) &&
      Boolean(params.sourceAuditSummary) &&
      currentAudit.hardFaultCount === 0 &&
      !sourceHasUnresolvedHighVision

    let visionStatus: VisualAuditVisionStatus
    let visionNotice: string | undefined
    let visionNoticeEn: string | undefined
    let currentVisionIssues: VisualAuditIssue[]
    let initialVisionSummary: string | undefined
    let initialVisionSummaryEn: string | undefined

    if (canSkipRedundantVision) {
      initialDetResult.screenshotBuffer = undefined
      visionStatus = 'skipped_not_needed'
      currentVisionIssues = []
      this.emitProgress(
        params.recorder,
        {
          id: `${stepPrefix}-vision`,
          title: `「${artboard.title}」最新源码确定性复核已清零且来源自检无高优视觉缺陷，跳过重复视觉调用`,
          titleEn: `"${artboard.titleEn}" passed deterministic recheck with no unresolved high-priority visual defects in source audit; skipped redundant vision call`,
          durationLabel: 'SKIP',
          status: 'done',
          kind: 'phase',
        },
        `「${artboard.title}」最新源码确定性复核通过且无需二次多模态审诊，直接收口。`,
        `"${artboard.titleEn}" passed deterministic recheck; skipped redundant multimodal vision call.`,
      )
    } else {
      this.emitProgress(
        params.recorder,
        {
          id: `${stepPrefix}-vision`,
          title: `正在调用 vision Model Slot 对「${artboard.title}」执行多模态审诊...`,
          titleEn: `Running vision Model Slot review on "${artboard.titleEn}"...`,
          durationLabel: '...',
          status: 'running',
          kind: 'phase',
        },
        `正在对「${artboard.title}」执行多模态视觉审诊...`,
        `Running multimodal visual review on "${artboard.titleEn}"...`,
      )

      const initialVision = await this.runVisionReview({
        audit: currentAudit,
        screenshotBuffer: initialDetResult.screenshotBuffer,
        round: 0,
        signal: params.signal,
      })
      // Release local PNG buffer reference promptly
      initialDetResult.screenshotBuffer = undefined

      visionStatus = initialVision.visionStatus
      visionNotice = initialVision.visionNotice
      visionNoticeEn = initialVision.visionNoticeEn
      currentVisionIssues = [...initialVision.issues]
      initialVisionSummary = initialVision.summary
      initialVisionSummaryEn = initialVision.summaryEn

      this.emitProgress(
        params.recorder,
        {
          id: `${stepPrefix}-vision`,
          title:
            visionStatus === 'used'
              ? `「${artboard.title}」视觉审诊完成（发现 ${currentVisionIssues.length} 项视觉提示）`
              : `「${artboard.title}」已平滑降级为纯确定性检测`,
          titleEn:
            visionStatus === 'used'
              ? `"${artboard.titleEn}" vision review finished (${currentVisionIssues.length} visual note(s))`
              : `"${artboard.titleEn}" gracefully degraded to deterministic checks`,
          durationLabel: visionStatus === 'used' ? 'VISION' : 'FALLBACK',
          status: visionStatus === 'used' ? 'done' : 'warn',
          kind: 'phase',
          ...(visionNotice ? { detail: visionNotice, detailEn: visionNoticeEn } : {}),
        },
        visionNotice ?? initialVisionSummary ?? currentAudit.summary,
        visionNoticeEn ?? initialVisionSummaryEn ?? currentAudit.summaryEn,
      )
    }

    let trackedIssues: VisualAuditIssue[] = [...initialDetIssues, ...currentVisionIssues]

    const rounds: VisualAuditRoundSummary[] = [
      {
        round: 0,
        phase: 'initial',
        passed: currentAudit.hardFaultCount === 0 && !hasActionableHighVisionDefect(currentVisionIssues),
        hardFaultCount: currentAudit.hardFaultCount,
        issueCount: trackedIssues.length,
        completedAt: new Date().toISOString(),
      },
    ]

    const needsInitialHeal =
      currentAudit.hardFaultCount > 0 || hasActionableHighVisionDefect(currentVisionIssues)

    // Case 1: Clean (no hard faults & no high-priority visual defects)
    if (!needsInitialHeal) {
      const noIssuesRemaining = params.mode === 'manual_self_heal' && Boolean(params.verifyLatestFirst)
      const summaryZh = noIssuesRemaining
        ? `已基于最新磁盘源码复核「${artboard.title}」，当前已无待修复问题，跳过代码修改。`
        : visionStatus === 'used'
          ? initialVisionSummary ?? `「${artboard.title}」Visual Audit 通过（0 项硬故障，视觉审诊通过）。`
          : `「${artboard.title}」确定性 Visual Audit 通过（0 项硬故障）。${visionNotice ?? ''}`
      const summaryEn = noIssuesRemaining
        ? `Re-verified latest source on disk for "${artboard.titleEn}": no actionable issues remain; skipped code edits.`
        : visionStatus === 'used'
          ? initialVisionSummaryEn ?? `"${artboard.titleEn}" passed Visual Audit (0 hard faults, vision review passed).`
          : `"${artboard.titleEn}" passed deterministic Visual Audit (0 hard faults). ${visionNoticeEn ?? ''}`.trim()

      const summary: VisualAuditSummary = {
        artboardId: artboard.id,
        artboardTitle: artboard.title,
        artboardTitleEn: artboard.titleEn,
        viewportPreset,
        passed: true,
        status: 'passed',
        mode: params.mode,
        visionStatus,
        ...(visionNotice ? { visionNotice } : {}),
        ...(visionNoticeEn ? { visionNoticeEn } : {}),
        maxRounds,
        roundsExecuted: 0,
        rolledBack: false,
        metrics: { ...currentAudit.metrics },
        issues: trackedIssues,
        rounds,
        summary: summaryZh,
        summaryEn,
        auditedAt: new Date().toISOString(),
      }
      params.recorder?.upsertVisualAudit(summary)
      return {
        summary,
        healed: false,
        rolledBack: false,
        ...(noIssuesRemaining ? { skippedReason: 'no_issues_remaining' as const } : {}),
      }
    }

    // Case 2: Issues exist, but maxRounds === 0 (read-only audit)
    if (maxRounds === 0) {
      const summary: VisualAuditSummary = {
        artboardId: artboard.id,
        artboardTitle: artboard.title,
        artboardTitleEn: artboard.titleEn,
        viewportPreset,
        passed: false,
        status: 'warn',
        mode: params.mode,
        visionStatus,
        ...(visionNotice ? { visionNotice } : {}),
        ...(visionNoticeEn ? { visionNoticeEn } : {}),
        maxRounds: 0,
        roundsExecuted: 0,
        rolledBack: false,
        metrics: { ...currentAudit.metrics },
        issues: trackedIssues,
        rounds,
        summary: `「${artboard.title}」只读 Visual Audit 检出 ${trackedIssues.length} 项待修复问题（未修改源码）。`,
        summaryEn: `Read-only Visual Audit on "${artboard.titleEn}" detected ${trackedIssues.length} issue(s) (source untouched).`,
        auditedAt: new Date().toISOString(),
      }
      params.recorder?.upsertVisualAudit(summary)
      return {
        summary,
        healed: false,
        rolledBack: false,
      }
    }

    // Step 3: Architect Model Slot bounded self-heal loop with mandatory pre-heal Snapshot & regression rollback guard
    const artboardDir =
      entry.artboardDir ?? this.deps.workspaceStore.getArtboardDir(params.projectId, artboard.id)
    let roundsExecuted = 0
    let anyHealed = false
    let rolledBack = false
    let rollbackSnapshotId: string | undefined
    let rollbackReason: string | undefined
    let rollbackReasonEn: string | undefined

    for (let round = 1; round <= maxRounds; round += 1) {
      throwIfAborted(params.signal)

      const activeIssues = [
        ...currentAudit.issues,
        ...currentVisionIssues.filter(
          (i) => i.severity === 'critical' || i.severity === 'high',
        ),
      ]
      if (activeIssues.length === 0) {
        break
      }

      const architectChain = this.deps.modelRouter.resolveSlotChain('architect')
      if (architectChain.allEnabled.length === 0) {
        throw new ModelRouterError(
          'NO_ROUTES',
          `${ERROR_CODES.MODEL_NOT_CONFIGURED}: No active architect Model Route configured for Visual Self-Heal`,
          { roleSlot: 'architect' },
        )
      }

      this.emitProgress(
        params.recorder,
        {
          id: `${stepPrefix}-heal-${round}`,
          title: `Visual Self-Heal 第 ${round}/${maxRounds} 轮：正在由 architect Model Slot 施治「${artboard.title}」...`,
          titleEn: `Visual Self-Heal round ${round}/${maxRounds}: patching "${artboard.titleEn}" via architect Model Slot...`,
          durationLabel: '...',
          status: 'running',
          kind: 'retry',
        },
        `Visual Self-Heal 第 ${round}/${maxRounds} 轮：正在为「${artboard.title}」生成源码补丁...`,
        `Visual Self-Heal round ${round}/${maxRounds}: generating source patch for "${artboard.titleEn}"...`,
      )

      const currentFiles = readArtboardTextFiles(
        this.deps.workspaceStore,
        params.projectId,
        artboard.id,
        entry.html,
      )

      const patchOutcome = await this.runArchitectHealRound({
        projectId: params.projectId,
        artboardId: artboard.id,
        artboardTitle: artboard.title,
        artboardTitleEn: artboard.titleEn,
        artboardTier: tier,
        themeMode: artboard.themeMode,
        artboardDir,
        tokens: project.tokens,
        currentFiles,
        deterministicAudit: currentAudit,
        activeIssues,
        round,
        maxRounds,
        signal: params.signal,
      })

      throwIfAborted(params.signal)

      if (!patchOutcome) {
        this.emitProgress(
          params.recorder,
          {
            id: `${stepPrefix}-heal-${round}`,
            title: `Visual Self-Heal 第 ${round} 轮未产出通过预检的有效补丁，已保留原磁盘源码`,
            titleEn: `Visual Self-Heal round ${round} produced no preflight-valid patch; disk source preserved`,
            durationLabel: 'WARN',
            status: 'warn',
            kind: 'preflight',
          },
          `Visual Self-Heal 第 ${round} 轮未能产出有效补丁，已保留原磁盘文件。`,
          `Visual Self-Heal round ${round} produced no valid patch; original source kept intact.`,
        )
        rounds.push({
          round,
          phase: 'self_heal',
          passed: false,
          hardFaultCount: currentAudit.hardFaultCount,
          issueCount: activeIssues.length,
          completedAt: new Date().toISOString(),
        })
        break
      }

      // Mandatory immutable pre-heal Snapshot BEFORE touching disk
      const preSnap = this.deps.workspaceStore.createSnapshot(params.projectId, artboard.id, {
        label: `Visual Self-Heal 第 ${round} 轮前留存`,
        labelEn: `Pre-Visual-Self-Heal Round #${round}`,
        reason: 'Pre-Visual-Self-Heal Snapshot',
      })

      const rollbackPreHealSnapshot = () => {
        this.deps.workspaceStore.rollbackSnapshot(params.projectId, artboard.id, preSnap.id)
        syncPreviewForProject(this.deps.workspaceStore, this.deps.previewServer, params.projectId)
        this.deps.previewServer.invalidateArtboardFiles?.(
          params.projectId,
          artboard.id,
          patchOutcome.touchedPaths,
        )
      }

      // Apply only touched files to preserve binary assets & untouched scaffold files
      const filesToWrite: Record<string, string> = {}
      for (const rel of patchOutcome.touchedPaths) {
        filesToWrite[rel] = patchOutcome.nextFiles[rel]
      }

      // Recheck via deterministic CDP audit (+ optional 1x screenshot if vision recheck needed)
      const shouldCaptureForVisionRecheck =
        visionStatus === 'used' &&
        (hasActionableHighVisionDefect(currentVisionIssues) || round < maxRounds)

      let recheckResult: Awaited<ReturnType<CdpEngine['runDeterministicAudit']>>
      try {
        this.deps.workspaceStore.writeArtboardFiles(params.projectId, artboard.id, filesToWrite, {
          replace: false,
        })
        syncPreviewForProject(this.deps.workspaceStore, this.deps.previewServer, params.projectId)
        this.deps.previewServer.invalidateArtboardFiles?.(
          params.projectId,
          artboard.id,
          patchOutcome.touchedPaths,
        )
        roundsExecuted += 1

        recheckResult = await this.deps.cdpEngine.runDeterministicAudit({
          projectId: params.projectId,
          artboardId: artboard.id,
          previewPath: artboard.previewPath,
          artifactTier: tier,
          viewportPreset,
          captureScreenshot: shouldCaptureForVisionRecheck,
          screenshotMaxHeight: CDP_AUDIT_MAX_HEIGHT,
          signal: params.signal,
        })

        throwIfAborted(params.signal)
      } catch (recheckErr) {
        // Never leave unverified post-write patches on disk on abort or recheck exception
        rollbackPreHealSnapshot()
        if (isAbortError(recheckErr, params.signal)) {
          throw recheckErr
        }

        const safeErr = sanitizeDiagnosticText(
          recheckErr instanceof Error ? recheckErr.message : String(recheckErr),
          undefined,
          180,
        )
        rolledBack = true
        rollbackSnapshotId = preSnap.id
        rollbackReason = `第 ${round} 轮写盘后复检异常（${safeErr}），已自动回滚至修复前 Snapshot。`
        rollbackReasonEn = `Round ${round} post-write recheck failed (${safeErr}); automatically rolled back to pre-heal Snapshot.`

        rounds.push({
          round,
          phase: 'self_heal',
          passed: false,
          hardFaultCount: currentAudit.hardFaultCount,
          issueCount: activeIssues.length,
          snapshotIdBeforeHeal: preSnap.id,
          healedFiles: patchOutcome.touchedPaths,
          rolledBack: true,
          rollbackReason,
          rollbackReasonEn,
          completedAt: new Date().toISOString(),
        })

        this.emitProgress(
          params.recorder,
          {
            id: `${stepPrefix}-heal-${round}`,
            title: `第 ${round} 轮复检异常，已自动回滚至前置 Snapshot (${preSnap.id})`,
            titleEn: `Round ${round} recheck failed; rolled back to pre-heal Snapshot (${preSnap.id})`,
            durationLabel: 'ROLLBACK',
            status: 'warn',
            kind: 'preflight',
            detail: rollbackReason,
            detailEn: rollbackReasonEn,
          },
          rollbackReason,
          rollbackReasonEn,
        )
        break
      }

      const recheckAudit = recheckResult.audit
      const regression = evaluateVisualAuditRegression(currentAudit, recheckAudit)

      if (regression.regressed) {
        recheckResult.screenshotBuffer = undefined
        rollbackPreHealSnapshot()

        rolledBack = true
        rollbackSnapshotId = preSnap.id
        rollbackReason = regression.reasonZh
        rollbackReasonEn = regression.reasonEn

        rounds.push({
          round,
          phase: 'self_heal',
          passed: false,
          hardFaultCount: recheckAudit.hardFaultCount,
          issueCount: recheckAudit.issues.length,
          snapshotIdBeforeHeal: preSnap.id,
          healedFiles: patchOutcome.touchedPaths,
          rolledBack: true,
          rollbackReason,
          rollbackReasonEn,
          completedAt: new Date().toISOString(),
        })

        this.emitProgress(
          params.recorder,
          {
            id: `${stepPrefix}-heal-${round}`,
            title: `第 ${round} 轮复检发现回归，已自动回滚至前置 Snapshot (${preSnap.id})`,
            titleEn: `Round ${round} recheck detected regression; rolled back to pre-heal Snapshot (${preSnap.id})`,
            durationLabel: 'ROLLBACK',
            status: 'warn',
            kind: 'preflight',
            detail: rollbackReason,
            detailEn: rollbackReasonEn,
          },
          rollbackReason ?? '检测到回归并已自动回滚。',
          rollbackReasonEn ?? 'Regression detected and rolled back automatically.',
        )
        break
      }

      // No regression — evaluate vision recheck if applicable
      let recheckVisionIssues: VisualAuditIssue[] | undefined
      if (shouldCaptureForVisionRecheck && recheckResult.screenshotBuffer) {
        const visionRecheck = await this.runVisionReview({
          audit: recheckAudit,
          screenshotBuffer: recheckResult.screenshotBuffer,
          round,
          signal: params.signal,
        })
        recheckResult.screenshotBuffer = undefined
        if (visionRecheck.visionStatus === 'used') {
          recheckVisionIssues = visionRecheck.issues
          currentVisionIssues = [...visionRecheck.issues]
        } else {
          visionStatus = visionRecheck.visionStatus
          visionNotice = visionRecheck.visionNotice
          visionNoticeEn = visionRecheck.visionNoticeEn
          // Smooth fallback: deterministic audit passed without regression
          currentVisionIssues = []
          recheckVisionIssues = []
        }
      } else {
        recheckResult.screenshotBuffer = undefined
      }

      anyHealed = true
      currentAudit = recheckAudit
      trackedIssues = reconcileIssuesAfterFix(
        trackedIssues,
        recheckAudit.issues,
        recheckVisionIssues,
      )

      const roundCleared =
        recheckAudit.hardFaultCount === 0 && !hasActionableHighVisionDefect(currentVisionIssues)

      rounds.push({
        round,
        phase: 'recheck',
        passed: roundCleared,
        hardFaultCount: recheckAudit.hardFaultCount,
        issueCount: recheckAudit.issues.length + currentVisionIssues.length,
        snapshotIdBeforeHeal: preSnap.id,
        healedFiles: patchOutcome.touchedPaths,
        rolledBack: false,
        completedAt: new Date().toISOString(),
      })

      this.emitProgress(
        params.recorder,
        {
          id: `${stepPrefix}-heal-${round}`,
          title: roundCleared
            ? `Visual Self-Heal 第 ${round} 轮复检通过，已消除全部阻断缺陷`
            : `Visual Self-Heal 第 ${round} 轮完成（剩余 ${recheckAudit.hardFaultCount} 项确定性故障）`,
          titleEn: roundCleared
            ? `Visual Self-Heal round ${round} verified clean — all blocking issues resolved`
            : `Visual Self-Heal round ${round} finished (${recheckAudit.hardFaultCount} deterministic fault(s) remaining)`,
          durationLabel: roundCleared ? 'HEALED' : `R${round}`,
          status: roundCleared ? 'done' : 'warn',
          kind: 'retry',
        },
        roundCleared
          ? `「${artboard.title}」第 ${round} 轮视觉自愈复检通过！`
          : `「${artboard.title}」第 ${round} 轮自愈完成，准备核对剩余问题...`,
        roundCleared
          ? `"${artboard.titleEn}" Visual Self-Heal round ${round} passed verification!`
          : `"${artboard.titleEn}" Visual Self-Heal round ${round} completed; checking remaining issues...`,
      )

      if (roundCleared) {
        break
      }
    }

    const finalCleared =
      !rolledBack &&
      currentAudit.hardFaultCount === 0 &&
      !hasActionableHighVisionDefect(currentVisionIssues)

    const finalStatus: VisualAuditSummary['status'] = rolledBack
      ? 'warn'
      : finalCleared
        ? anyHealed
          ? 'healed'
          : 'passed'
        : 'warn'

    const remainingCount = trackedIssues.filter((i) => i.fixed !== true).length
    const finalSummaryZh = rolledBack
      ? rollbackReason ?? `「${artboard.title}」自愈复检触发回归，已回滚至前置 Snapshot。`
      : finalStatus === 'healed'
        ? `「${artboard.title}」经过 ${roundsExecuted} 轮 Visual Self-Heal 已修复全部阻断问题并通过复检。`
        : `「${artboard.title}」执行 ${roundsExecuted} 轮自愈后仍有 ${remainingCount} 项残余问题，请查看缺陷列表或手动继续修复。`

    const finalSummaryEn = rolledBack
      ? rollbackReasonEn ?? `"${artboard.titleEn}" self-heal triggered a regression and rolled back to pre-heal Snapshot.`
      : finalStatus === 'healed'
        ? `"${artboard.titleEn}" resolved all blocking issues across ${roundsExecuted} Visual Self-Heal round(s) and passed verification.`
        : `"${artboard.titleEn}" completed ${roundsExecuted} self-heal round(s) with ${remainingCount} remaining issue(s); review details or trigger manual fix.`

    const summary: VisualAuditSummary = {
      artboardId: artboard.id,
      artboardTitle: artboard.title,
      artboardTitleEn: artboard.titleEn,
      viewportPreset,
      passed: finalCleared,
      status: finalStatus,
      mode: params.mode,
      visionStatus,
      ...(visionNotice ? { visionNotice } : {}),
      ...(visionNoticeEn ? { visionNoticeEn } : {}),
      maxRounds,
      roundsExecuted,
      rolledBack,
      ...(rollbackSnapshotId ? { rollbackSnapshotId } : {}),
      ...(rollbackReason ? { rollbackReason } : {}),
      ...(rollbackReasonEn ? { rollbackReasonEn } : {}),
      metrics: { ...currentAudit.metrics },
      issues: trackedIssues,
      rounds,
      summary: finalSummaryZh,
      summaryEn: finalSummaryEn,
      auditedAt: new Date().toISOString(),
    }

    params.recorder?.upsertVisualAudit(summary)
    return {
      summary,
      healed: anyHealed && !rolledBack,
      rolledBack,
    }
  }
}
