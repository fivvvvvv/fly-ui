import { randomUUID } from 'node:crypto'
import type { IpcMainInvokeEvent } from 'electron'
import { ERROR_CODES, PROVIDER_PRESETS } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  AddMcpServerInputSchema,
  CallMcpToolInputSchema,
  CancelRunInputSchema,
  CdpArtboardInputSchema,
  ConfirmBriefInputSchema,
  CreateProjectInputSchema,
  DeleteModelRouteInputSchema,
  ExportTargetInputSchema,
  ForkVariantInputSchema,
  HasSecretInputSchema,
  ImportLocalSkillInputSchema,
  ListArtboardsInputSchema,
  MountRepoInputSchema,
  OpenProjectInputSchema,
  PatchElementInputSchema,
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
  SwitchSkillInputSchema,
  TestConnectionInputSchema,
  UpdateArtboardPositionInputSchema,
  UpdateTokensInputSchema,
} from '@shared/ipc/schemas'
import type {
  AgentStreamEvent,
  AppSettingsSnapshot,
  Artboard,
  DesignBriefDraft,
  DesignSkillSummary,
  ModelConnectionTestResult,
  ProjectMeta,
} from '@shared/types/domain'
import { createDemoArtboards, DEMO_PROJECT_ID } from '../demo/demoProject'
import type { StaticPreviewServer } from '../preview/staticPreviewServer'
import type { AppDatabase } from '../storage/database'
import type { SafeStorageSecretStore } from '../storage/secretStore'

export interface IpcRegistrar {
  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>,
  ): void
}

export interface MainIpcDependencies {
  ipcMain: IpcRegistrar
  database: AppDatabase
  secretStore: SafeStorageSecretStore
  previewServer: StaticPreviewServer
  platform: string
  userDataPath: string
  encryptionAvailable: boolean
  emitAgentEvent?: (event: AgentStreamEvent) => void
}

const BUNDLED_SKILLS: DesignSkillSummary[] = [
  {
    slug: 'superdesign',
    name: 'SuperDesign',
    summary: {
      zh: '代码库上下文感知、无限画布多变体探索与组件落地。',
      en: 'Repo-context aware multi-variant canvas exploration and component synthesis.',
    },
    bundled: true,
    installed: true,
    hasPreset: true,
    tags: ['Preset', 'MIT'],
    source: 'bundled',
  },
  {
    slug: 'ui-ux-pro-max',
    name: 'ui-ux-pro-max',
    summary: {
      zh: '内置色板/字体/样式知识库 + BM25 检索（断网 TS 自动兜底）。',
      en: 'Curated palette/typography/style knowledge base + BM25 offline TS fallback.',
    },
    bundled: true,
    installed: true,
    hasPreset: true,
    tags: ['Preset', 'BM25'],
    source: 'bundled',
  },
  {
    slug: 'frontend-design',
    name: 'Frontend Design',
    summary: {
      zh: '强美学方向承诺、防 AI-slop 约束与严格无障碍底线检查。',
      en: 'Distinctive aesthetic commitment, anti-AI-slop rules & A11y baseline checks.',
    },
    bundled: true,
    installed: true,
    hasPreset: true,
    tags: ['Preset', 'A11y'],
    source: 'bundled',
  },
]

const MOCK_MARKET_SKILLS: DesignSkillSummary[] = [
  {
    slug: 'editorial-landing-kit',
    name: 'editorial-landing-kit',
    summary: {
      zh: '面向品牌落地页的瑞士网格与编辑级字阶系统（标准 SKILL.md）。',
      en: 'Swiss grid & editorial typographic scale system for brand landing pages.',
    },
    bundled: false,
    installed: false,
    hasPreset: false,
    tags: ['skillhub.cn', 'SKILL.md'],
    source: 'skillhub.cn',
  },
  {
    slug: 'mobile-ios-craft',
    name: 'mobile-ios-craft',
    summary: {
      zh: '高保真移动端导航与触控热区设计规范，原生兼容视口切换。',
      en: 'High-craft mobile navigation & touch target specifications across viewports.',
    },
    bundled: false,
    installed: false,
    hasPreset: false,
    tags: ['skillhub.cn', 'Mobile'],
    source: 'skillhub.cn',
  },
]

function parseOrThrow<T>(
  schema: { safeParse: (d: unknown) => { success: true; data: T } | { success: false; error: { message: string } } },
  raw: unknown,
): T {
  const result = schema.safeParse(raw)
  if (!result.success) {
    const err = new Error(`${ERROR_CODES.INVALID_PAYLOAD}: ${result.error.message}`)
    throw err
  }
  return result.data
}

export function registerIpcHandlers(deps: MainIpcDependencies): void {
  const { ipcMain, database, secretStore, previewServer } = deps

  // Initialize in-memory Phase 1 Artboard store from built-in offline demo project
  const artboardMap = new Map<string, Artboard[]>()
  const demoBundles = createDemoArtboards(DEMO_PROJECT_ID)
  artboardMap.set(
    DEMO_PROJECT_ID,
    demoBundles.map((b) => {
      previewServer.registerArtboard({
        projectId: DEMO_PROJECT_ID,
        artboardId: b.artboard.id,
        html: b.html,
      })
      return b.artboard
    }),
  )

  const activeRuns = new Map<string, NodeJS.Timeout[]>()

  const scheduleMockAgentRun = (runId: string, label: string): void => {
    const timers: NodeJS.Timeout[] = []
    const emit = (ev: AgentStreamEvent) => deps.emitAgentEvent?.(ev)

    emit({
      runId,
      type: 'phase',
      message: label,
      steps: [
        {
          id: 'step-1',
          title: '读取项目 tokens.json 与当前 Design Skill 约束 (Phase 1 Mock)',
          durationLabel: '0.2s',
          status: 'done',
        },
        {
          id: 'step-2',
          title: '调度编排流程与画板更新预览...',
          durationLabel: '...',
          status: 'running',
        },
      ],
    })

    const t = setTimeout(() => {
      activeRuns.delete(runId)
      emit({
        runId,
        type: 'complete',
        message: '已完成 Phase 1 交互链路演示（真实 Agent Runtime 将在 Phase 2 接入）',
        steps: [
          {
            id: 'step-1',
            title: '读取项目 tokens.json 与当前 Design Skill 约束',
            durationLabel: '0.2s',
            status: 'done',
          },
          {
            id: 'step-2',
            title: '生成结构化 Design Brief 并更新本地预览状态',
            durationLabel: '0.9s',
            status: 'done',
          },
          {
            id: 'step-3',
            title: 'CDP 视觉自检占位通道就绪（Phase 5 启用真实离屏观测）',
            durationLabel: 'MOCK',
            status: 'done',
          },
        ],
      })
    }, 1100)

    timers.push(t)
    activeRuns.set(runId, timers)
  }

  // -------------------------------------------------------------------------
  // 1. project:*
  // -------------------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.PROJECT_LIST_RECENT, () => {
    return database.listProjects()
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_GET_META, (_e, raw) => {
    const input = parseOrThrow(OpenProjectInputSchema, raw)
    const proj = database.getProject(input.projectId)
    if (!proj) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_OPEN, (_e, raw) => {
    const input = parseOrThrow(OpenProjectInputSchema, raw)
    const proj = database.getProject(input.projectId)
    if (!proj) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_CREATE, (_e, raw) => {
    const input = parseOrThrow(CreateProjectInputSchema, raw)
    const id = `proj-${randomUUID().slice(0, 8)}`
    const proj = database.createProject({
      id,
      name: input.name,
      mode: input.mode,
      rootPath: input.rootPath ?? `fly-ui://projects/${id}`,
      activeSkillSlug: input.activeSkillSlug,
    })
    const bundles = createDemoArtboards(id)
    artboardMap.set(
      id,
      bundles.map((b) => {
        previewServer.registerArtboard({ projectId: id, artboardId: b.artboard.id, html: b.html })
        return b.artboard
      }),
    )
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_MOUNT_REPO, (_e, raw) => {
    const input = parseOrThrow(MountRepoInputSchema, raw)
    const id = `repo-${randomUUID().slice(0, 8)}`
    const folderName = input.name ?? (input.repoPath.split('/').filter(Boolean).pop() || 'Mounted Repo')
    const proj = database.createProject({
      id,
      name: folderName,
      mode: 'repo',
      rootPath: input.repoPath,
      activeSkillSlug: 'superdesign',
    })
    const bundles = createDemoArtboards(id)
    artboardMap.set(
      id,
      bundles.map((b) => {
        previewServer.registerArtboard({ projectId: id, artboardId: b.artboard.id, html: b.html })
        return b.artboard
      }),
    )
    return proj
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, (_e, raw) => {
    const input = parseOrThrow(UpdateTokensInputSchema, raw)
    const updated = database.updateProjectTokens(input.projectId, input.tokens)
    if (!updated) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    return updated
  })

  // -------------------------------------------------------------------------
  // 2. skill:* (Phase 1 offline bundled list + Phase 2 mock hub contracts)
  // -------------------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.SKILL_LIST_INSTALLED, () => {
    return BUNDLED_SKILLS
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, (_e, raw) => {
    const input = parseOrThrow(SwitchSkillInputSchema, raw)
    const updated = database.updateProjectSkill(input.projectId, input.skillSlug)
    if (!updated) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_SEARCH_HUB, (_e, raw) => {
    const input = parseOrThrow(SearchSkillHubInputSchema, raw)
    const q = input.query.toLowerCase()
    if (!q) return MOCK_MARKET_SKILLS
    return MOCK_MARKET_SKILLS.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.summary.zh.toLowerCase().includes(q) ||
        s.summary.en.toLowerCase().includes(q),
    )
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_INSTALL, (_e, raw) => {
    const input = parseOrThrow(SkillSlugInputSchema, raw)
    return {
      ok: true,
      phaseTarget: 2,
      implemented: false,
      message: `Phase 1 mock contract: SkillHub download for "${input.slug}" will execute in Phase 2.`,
    }
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_IMPORT_LOCAL, (_e, raw) => {
    const input = parseOrThrow(ImportLocalSkillInputSchema, raw)
    return {
      ok: true,
      phaseTarget: 2,
      implemented: false,
      message: `Phase 1 mock contract: Local SKILL.md import (${input.sourcePath}) will execute in Phase 2.`,
    }
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_UPDATE, (_e, raw) => {
    const input = parseOrThrow(SkillSlugInputSchema, raw)
    return {
      ok: true,
      phaseTarget: 2,
      implemented: false,
      message: `Phase 1 mock contract: Skill update for "${input.slug}" is scheduled for Phase 2.`,
    }
  })

  // -------------------------------------------------------------------------
  // 3. agent:* (Phase 1 mock orchestrator contracts)
  // -------------------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.AGENT_START_BRIEF, (_e, raw) => {
    const input = parseOrThrow(StartBriefInputSchema, raw)
    const draft: DesignBriefDraft = {
      id: `brief-${randomUUID().slice(0, 8)}`,
      skillSlug: input.skillSlug,
      prompt: input.prompt,
      accent: '#2563EB',
      direction: 'editorial',
      variantCount: 2,
      fastSkip: false,
      confirmed: false,
    }
    return draft
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, (_e, raw) => {
    const input = parseOrThrow(ConfirmBriefInputSchema, raw)
    database.updateProjectTokens(input.projectId, { accent: input.accent })
    const runId = `run-${randomUUID().slice(0, 8)}`
    scheduleMockAgentRun(runId, `已确认 Design Brief（${input.variantCount} 个 Variant）`)
    return { runId }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_SEND_PROMPT, (_e, raw) => {
    const input = parseOrThrow(SendPromptInputSchema, raw)
    const runId = `run-${randomUUID().slice(0, 8)}`
    scheduleMockAgentRun(runId, input.prompt.slice(0, 80))
    return { runId }
  })

  ipcMain.handle(IPC_CHANNELS.AGENT_CANCEL_RUN, (_e, raw) => {
    const input = parseOrThrow(CancelRunInputSchema, raw)
    const timers = activeRuns.get(input.runId)
    if (!timers) return { cancelled: false }
    for (const t of timers) clearTimeout(t)
    activeRuns.delete(input.runId)
    deps.emitAgentEvent?.({
      runId: input.runId,
      type: 'cancelled',
      message: 'Cancelled by user',
    })
    return { cancelled: true }
  })

  // -------------------------------------------------------------------------
  // 4. canvas:*
  // -------------------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, (_e, raw) => {
    const input = parseOrThrow(ListArtboardsInputSchema, raw)
    return artboardMap.get(input.projectId) ?? []
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_FORK_VARIANT, (_e, raw) => {
    const input = parseOrThrow(ForkVariantInputSchema, raw)
    const list = artboardMap.get(input.projectId) ?? []
    const source = list.find((a) => a.id === input.sourceArtboardId)
    if (!source) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${input.sourceArtboardId} not found`)
    }
    const forkIndex = list.filter((a) => a.parentId !== null).length
    const newId = `ab-fork-${forkIndex + 1}-${randomUUID().slice(0, 4)}`
    const forked: Artboard = {
      ...source,
      id: newId,
      parentId: source.id,
      variantLabel: 'Variant',
      originLabel: `↳ 来自 ${source.title.split(' ')[0]}`,
      title: input.label ?? `Fork 变体 #${forkIndex + 1}`,
      titleEn: input.label ?? `Fork Variant #${forkIndex + 1}`,
      previewPath: `/artboard/${input.projectId}/${newId}/`,
      x: 64 + Math.max(0, forkIndex - 2) * 642,
      y: 624,
      snapshots: [
        {
          id: `snap-${randomUUID().slice(0, 6)}`,
          artboardId: newId,
          label: `#1 Fork 自 ${source.title}`,
          reason: 'Variant Fork',
          timestamp: new Date().toTimeString().slice(0, 5),
          accentHex: source.snapshots[0]?.accentHex ?? '#2563EB',
          radiusPx: source.snapshots[0]?.radiusPx ?? 10,
        },
      ],
    }
    forked.activeSnapshotId = forked.snapshots[0].id

    const sourceHtml = previewServer.getRawHtml(input.projectId, source.id)
    if (sourceHtml) {
      previewServer.registerArtboard({
        projectId: input.projectId,
        artboardId: newId,
        html: sourceHtml,
      })
    }

    list.push(forked)
    artboardMap.set(input.projectId, list)
    return forked
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, (_e, raw) => {
    const input = parseOrThrow(RollbackSnapshotInputSchema, raw)
    const list = artboardMap.get(input.projectId) ?? []
    const ab = list.find((a) => a.id === input.artboardId)
    if (!ab) throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${input.artboardId} not found`)
    const snap = ab.snapshots.find((s) => s.id === input.snapshotId)
    if (!snap) throw new Error(`${ERROR_CODES.NOT_FOUND}: Snapshot ${input.snapshotId} not found`)
    ab.activeSnapshotId = snap.id
    return ab
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, (_e, raw) => {
    const input = parseOrThrow(PatchElementInputSchema, raw)
    previewServer.patchElementHtml(input.projectId, input.artboardId, input.loc, input.patch)
    return { ok: true }
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, (_e, raw) => {
    const input = parseOrThrow(SelectAreaForAiInputSchema, raw)
    const runId = `run-${randomUUID().slice(0, 8)}`
    scheduleMockAgentRun(runId, `局部 AI 指令 (${input.loc}): ${input.instruction}`)
    return { runId }
  })

  ipcMain.handle(IPC_CHANNELS.CANVAS_UPDATE_POSITION, (_e, raw) => {
    const input = parseOrThrow(UpdateArtboardPositionInputSchema, raw)
    const list = artboardMap.get(input.projectId) ?? []
    const ab = list.find((a) => a.id === input.artboardId)
    if (ab) {
      ab.x = input.x
      ab.y = input.y
    }
    return { ok: Boolean(ab) }
  })

  // -------------------------------------------------------------------------
  // 5. cdp:* (Phase 1 typed stubs -> Phase 5)
  // -------------------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.CDP_CAPTURE_PNG, (_e, raw) => {
    const input = parseOrThrow(CdpArtboardInputSchema, raw)
    return {
      ok: true,
      phaseTarget: 5,
      implemented: false,
      message: `Phase 1 stub: Offscreen CDP PNG capture for ${input.artboardId} arrives in Phase 5.`,
    }
  })

  ipcMain.handle(IPC_CHANNELS.CDP_RUN_VISUAL_AUDIT, (_e, raw) => {
    const input = parseOrThrow(CdpArtboardInputSchema, raw)
    return {
      artboardId: input.artboardId,
      passed: true,
      consoleErrors: 0,
      overflowIssues: 0,
      brokenImages: 0,
      summary: 'Phase 1 mock CDP visual audit passed (real WebContentsView CDP arrives in Phase 5).',
    }
  })

  ipcMain.handle(IPC_CHANNELS.CDP_INSPECT_COMPUTED_STYLES, (_e, raw) => {
    parseOrThrow(CdpArtboardInputSchema, raw)
    return {
      ok: true,
      phaseTarget: 5,
      implemented: false,
      message: 'Phase 1 stub: CDP computed styles inspection arrives in Phase 5.',
    }
  })

  // -------------------------------------------------------------------------
  // 6. mcp:* (Phase 1 config storage + Phase 5 host stubs)
  // -------------------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.MCP_LIST_SERVERS, () => {
    return database.listMcpServers()
  })

  ipcMain.handle(IPC_CHANNELS.MCP_ADD_SERVER, (_e, raw) => {
    const input = parseOrThrow(AddMcpServerInputSchema, raw)
    return database.addMcpServer({
      id: `mcp-${randomUUID().slice(0, 8)}`,
      name: input.name,
      transport: input.transport,
      endpoint: input.endpoint,
      connected: false,
    })
  })

  ipcMain.handle(IPC_CHANNELS.MCP_CONNECT_FIGMA_OAUTH, () => {
    return {
      ok: true,
      phaseTarget: 5,
      implemented: false,
      message: 'Phase 1 stub: Figma Official MCP OAuth PKCE flow arrives in Phase 5.',
    }
  })

  ipcMain.handle(IPC_CHANNELS.MCP_CALL_TOOL, (_e, raw) => {
    const input = parseOrThrow(CallMcpToolInputSchema, raw)
    return {
      ok: true,
      phaseTarget: 5,
      implemented: false,
      message: `Phase 1 stub: MCP tool "${input.toolName}" on "${input.serverId}" arrives in Phase 5.`,
    }
  })

  ipcMain.handle(IPC_CHANNELS.MCP_GET_FIGMA_QUOTA_HINT, () => {
    const figma = database.listMcpServers().find((s) => s.id === 'figma-official')
    return {
      used: figma?.quotaUsed ?? 6,
      limit: figma?.quotaLimit ?? 20,
      plan: 'Starter',
    }
  })

  // -------------------------------------------------------------------------
  // 7. export:* (Phase 1 typed stubs -> Phase 5)
  // -------------------------------------------------------------------------
  const makeExportStub = (kind: string) => (_e: IpcMainInvokeEvent, raw: unknown) => {
    const input = parseOrThrow(ExportTargetInputSchema, raw)
    return {
      ok: true,
      phaseTarget: 5,
      implemented: false,
      message: `Phase 1 stub: ${kind} export for ${input.artboardId} arrives in Phase 5.`,
    }
  }

  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_PNG, makeExportStub('PNG'))
  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_SVG, makeExportStub('SVG'))
  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_FIGMA_MCP, makeExportStub('Figma MCP'))
  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_PROJECT_ZIP, makeExportStub('Project ZIP'))
  ipcMain.handle(IPC_CHANNELS.EXPORT_WRITE_BACK_TO_REPO, makeExportStub('Repo Diff Writeback'))

  // -------------------------------------------------------------------------
  // 8. settings:* (Real SQLite + safeStorage credential security)
  // -------------------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_CONFIG, (): AppSettingsSnapshot => {
    return {
      preferences: database.getPreferences(),
      modelRoutes: database.listModelRoutes(),
      mcpServers: database.listMcpServers(),
      runtime: {
        platform: deps.platform,
        encryptionAvailable: deps.encryptionAvailable,
        encryptionBackend: deps.encryptionAvailable ? 'safeStorage' : 'unavailable',
        previewBaseUrl: previewServer.getBaseUrl(),
        userDataPath: deps.userDataPath,
        phase: 1,
      },
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, (_e, raw) => {
    const input = parseOrThrow(SaveModelRouteInputSchema, raw)
    const id = input.id ?? `route-${input.roleSlot}-${input.provider}`
    const route = database.saveModelRoute({
      id,
      roleSlot: input.roleSlot,
      provider: input.provider,
      label: input.label,
      baseUrl: input.baseUrl,
      modelName: input.modelName,
      priority: input.priority,
      enabled: input.enabled,
      secretRef: input.secretRef,
    })
    database.logAudit('settings', `Saved model route ${route.id} (${route.provider})`)
    return route
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_DELETE_MODEL_ROUTE, (_e, raw) => {
    const input = parseOrThrow(DeleteModelRouteInputSchema, raw)
    return { deleted: database.deleteModelRoute(input.id) }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_SECRET, (_e, raw) => {
    const input = parseOrThrow(SetSecretInputSchema, raw)
    const result = secretStore.setSecret(input.keyId, input.plaintext)
    database.logAudit('security', `Encrypted secret stored for ref=${input.keyId} via ${result.encryptionBackend}`)
    return result
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_HAS_SECRET, (_e, raw) => {
    const input = parseOrThrow(HasSecretInputSchema, raw)
    return secretStore.hasSecret(input.keyId)
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_TEST_CONNECTION, (_e, raw): ModelConnectionTestResult => {
    const input = parseOrThrow(TestConnectionInputSchema, raw)
    const preset = PROVIDER_PRESETS.find((p) => p.id === input.provider)
    const candidate = input.candidateApiKey?.trim()
    const hasStored = input.secretRef ? secretStore.hasSecret(input.secretRef).exists : false

    if (preset?.requiresKey && !candidate && !hasStored) {
      return {
        ok: false,
        provider: input.provider,
        latencyMs: 0,
        message: '请先输入 API Key 后再测试连通性 / Enter an API Key first',
        mode: 'phase1-contract',
      }
    }

    if (candidate && preset?.requiresKey && candidate.length < 8) {
      return {
        ok: false,
        provider: input.provider,
        latencyMs: 0,
        message: 'API Key 长度过短，请检查格式 / API Key format looks invalid',
        mode: 'phase1-contract',
      }
    }

    try {
      new URL(input.baseUrl)
    } catch {
      return {
        ok: false,
        provider: input.provider,
        latencyMs: 0,
        message: 'Base URL 格式无效 / Invalid Base URL',
        mode: 'phase1-contract',
      }
    }

    return {
      ok: true,
      provider: input.provider,
      latencyMs: 18,
      message: `${preset?.name ?? input.provider} 配置校验通过 · safeStorage 加密通道就绪（Phase 1 契约模拟）`,
      mode: 'phase1-contract',
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_LOCALE, (_e, raw) => {
    const input = parseOrThrow(SetLocaleInputSchema, raw)
    return database.updatePreferences({ locale: input.locale })
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_THEME, (_e, raw) => {
    const input = parseOrThrow(SetThemeInputSchema, raw)
    return database.updatePreferences({ theme: input.theme, themeExplicit: true })
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, (_e, raw) => {
    const input = parseOrThrow(SetPreferencesInputSchema, raw)
    return database.updatePreferences(input)
  })
}

export type { ProjectMeta }
