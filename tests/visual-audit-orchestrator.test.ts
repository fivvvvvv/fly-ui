import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CDP_AUDIT_MAX_HEIGHT,
  ERROR_CODES,
} from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type {
  AgentSessionSnapshot,
  AgentStreamEvent,
  Artboard,
  ProjectMeta,
} from '@shared/types/domain'
import { BuiltInAgentProvider } from '@main/agent/builtInAgentProvider'
import { RunTraceRecorder } from '@main/agent/runTraceRecorder'
import { VisualAuditService } from '@main/agent/visualAuditService'
import { SandboxApprovalManager } from '@main/sandbox/sandboxApprovalManager'
import type { RawDomAuditSnapshot } from '@main/cdp/cdpAuditScript'
import { CdpEngine } from '@main/cdp/cdpEngine'
import type {
  CdpEventListener,
  CdpHostFactory,
  CdpSessionTransport,
} from '@main/cdp/cdpTypes'
import {
  type IpcRegistrar,
  type RegisteredIpcRuntime,
  registerIpcHandlers,
} from '@main/ipc/registerHandlers'
import { ModelRouter } from '@main/model/modelRouter'
import { syncPreviewForProject } from '@main/preview/previewSync'
import { StaticPreviewServer } from '@main/preview/staticPreviewServer'
import { AppDatabase } from '@main/storage/database'
import { ProjectWorkspaceStore } from '@main/storage/projectWorkspaceStore'
import { SafeStorageSecretStore, type SecretCipher } from '@main/storage/secretStore'

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const mockAsyncCipher: SecretCipher = {
  backendName: 'safeStorage',
  isEncryptionAvailableAsync: async () => true,
  encryptStringAsync: async (s: string) => Buffer.from(s.split('').reverse().join(''), 'utf8'),
  decryptStringAsync: async (b: Buffer) => ({
    shouldReEncrypt: false,
    result: b.toString('utf8').split('').reverse().join(''),
  }),
}

interface AuditScenarioState {
  dom: RawDomAuditSnapshot
  cdpExceptions?: string[]
  cdpConsoleErrors?: string[]
  screenshotBase64?: string
  pageHeight?: number
}

interface RecordedCdpObservation {
  url: string
  screenshotCalls: Array<Record<string, unknown>>
}

function makeCleanDom(overrides: Partial<RawDomAuditSnapshot> = {}): RawDomAuditSnapshot {
  return {
    compileErrors: [],
    runtimeErrors: [],
    brokenImages: [],
    overflowElements: [],
    truncatedTexts: [],
    overlaps: [],
    zeroSizeElements: [],
    matchedLocs: ['index.html:8:5', 'index.html:10:7'],
    visibleTextLength: 160,
    visiblePaintNodes: 8,
    rootOverflowPx: 0,
    pageWidth: 1280,
    pageHeight: 900,
    ...overrides,
  }
}

function createScriptedCdpHostFactory(
  resolver: (info: {
    url: string
    artboardId: string
    loadIndex: number
  }) => AuditScenarioState,
  observations: RecordedCdpObservation[],
): CdpHostFactory {
  let loadCount = 0
  return async () => {
    let attached = false
    let destroyed = false
    let currentState: AuditScenarioState = { dom: makeCleanDom() }
    let currentObs: RecordedCdpObservation | null = null
    const listeners = new Set<CdpEventListener>()

    const transport: CdpSessionTransport = {
      async attach() {
        attached = true
      },
      async detach() {
        attached = false
        listeners.clear()
      },
      isAttached: () => attached,
      onEvent(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      async loadUrl(url: string) {
        if (url === 'about:blank') return
        loadCount += 1
        const match = /\/artboard\/[^/]+\/([^/?]+)/.exec(url)
        const artboardId = match?.[1] ?? 'unknown'
        currentState = resolver({ url, artboardId, loadIndex: loadCount })
        currentObs = { url, screenshotCalls: [] }
        observations.push(currentObs)
        for (const exc of currentState.cdpExceptions ?? []) {
          for (const listener of [...listeners]) {
            listener('Runtime.exceptionThrown', {
              exceptionDetails: { text: exc },
            })
          }
        }
        for (const errMsg of currentState.cdpConsoleErrors ?? []) {
          for (const listener of [...listeners]) {
            listener('Runtime.consoleAPICalled', {
              type: 'error',
              args: [{ value: errMsg }],
            })
          }
        }
      },
      async setViewport() {
        // noop
      },
      async sendCommand<T = Record<string, unknown>>(
        method: string,
        params?: Record<string, unknown>,
      ): Promise<T> {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr.includes('__fly_cdp_ready_probe')) {
            return { result: { value: { ready: true, earlyError: false } } } as T
          }
          if (expr.includes('__fly_cdp_deterministic_audit')) {
            return { result: { value: currentState.dom } } as T
          }
          return { result: { value: {} } } as T
        }
        if (method === 'Page.getLayoutMetrics') {
          const h = currentState.pageHeight ?? currentState.dom.pageHeight ?? 900
          return {
            cssContentSize: { width: 1280, height: h },
            contentSize: { width: 1280, height: h },
          } as T
        }
        if (method === 'Page.captureScreenshot') {
          currentObs?.screenshotCalls.push(params ?? {})
          return { data: currentState.screenshotBase64 ?? TINY_PNG_BASE64 } as T
        }
        return {} as T
      },
      async clearStorageData() {
        // noop
      },
      async destroy() {
        attached = false
        destroyed = true
      },
      isDestroyed: () => destroyed,
    }
    return transport
  }
}

interface RecordedLlmCall {
  path: string
  model: string
  stream: boolean
  hasImagePart: boolean
  hasTools: boolean
  toolNames: string[]
  lastRole: string
}

async function startStubLlmServer(
  handler: (req: {
    callIndex: number
    body: Record<string, unknown>
    hasImagePart: boolean
    model: string
    stream: boolean
  }) => {
    status?: number
    jsonBody?: Record<string, unknown>
    sseChunks?: Array<Record<string, unknown>>
  },
): Promise<{
  server: Server
  baseUrl: string
  calls: RecordedLlmCall[]
  close: () => Promise<void>
}> {
  const calls: RecordedLlmCall[] = []
  let callIndex = 0
  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = JSON.parse(raw) as Record<string, unknown>
    const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
    const hasImagePart = messages.some(
      (m) =>
        Array.isArray(m.content) &&
        (m.content as Array<Record<string, unknown>>).some((p) => p.type === 'image_url'),
    )
    const tools = Array.isArray(body.tools) ? (body.tools as Array<Record<string, unknown>>) : []
    const toolNames = tools
      .map((t) => (t.function as Record<string, unknown> | undefined)?.name)
      .filter((n): n is string => typeof n === 'string')
    const model = String(body.model ?? '')
    const stream = Boolean(body.stream)
    const lastRole = String(messages[messages.length - 1]?.role ?? '')

    callIndex += 1
    calls.push({
      path: req.url ?? '/',
      model,
      stream,
      hasImagePart,
      hasTools: toolNames.length > 0,
      toolNames,
      lastRole,
    })

    const out = handler({ callIndex, body, hasImagePart, model, stream })
    const status = out.status ?? 200
    if (out.sseChunks) {
      res.writeHead(status, { 'Content-Type': 'text/event-stream' })
      for (const chunk of out.sseChunks) {
        res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      }
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(out.jsonBody ?? {}))
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as { port: number }
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

describe('Phase 5A T2 — VisualAuditService two-stage self-heal, degradation & regression rollback', () => {
  let tempDir: string
  let db: AppDatabase
  let secretStore: SafeStorageSecretStore
  let workspaceStore: ProjectWorkspaceStore
  let previewServer: StaticPreviewServer
  let modelRouter: ModelRouter
  let activeCdpEngine: CdpEngine | null = null

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-visual-audit-'))
    db = new AppDatabase({ dbPath: join(tempDir, 'app.db'), defaultTheme: 'obsidian' })
    secretStore = new SafeStorageSecretStore(db.db, mockAsyncCipher)
    workspaceStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
    })
    workspaceStore.bootstrap()
    previewServer = new StaticPreviewServer()
    await previewServer.start()
    modelRouter = new ModelRouter({
      database: db,
      secretStore,
      retryDelayMs: 5,
    })
    activeCdpEngine = null
  })

  afterEach(async () => {
    await activeCdpEngine?.dispose()
    await previewServer.stop()
    try {
      db.close()
    } catch {
      // ignore
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  async function seedStaticProject(html: string) {
    const project = workspaceStore.createProject({
      name: 'Visual Audit Test Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const committed = workspaceStore.commitGeneratedArtboards({
      projectId: project.id,
      targetMode: 'new',
      items: [
        {
          title: '待检首页',
          titleEn: 'Audit Landing',
          themeMode: 'light',
          artifactTier: 'static',
          html,
        },
      ],
    })
    syncPreviewForProject(workspaceStore, previewServer, project.id)
    return { project, artboard: committed.artboards[0] }
  }

  async function registerSlotRoute(params: {
    id?: string
    roleSlot: 'architect' | 'vision'
    baseUrl: string
    modelName: string
    label: string
  }) {
    const secretRef = `route:${params.roleSlot}-${params.modelName}`
    await secretStore.setSecret(secretRef, `sk-test-${params.roleSlot}-secret`)
    db.saveModelRoute({
      id: params.id ?? `route-${params.roleSlot}-${params.modelName}`,
      roleSlot: params.roleSlot,
      provider: 'openai',
      label: params.label,
      baseUrl: params.baseUrl,
      modelName: params.modelName,
      priority: 1,
      enabled: true,
      secretRef,
    })
  }

  it('routes vision review -> architect surgical patch with pre-heal Snapshot and clears faults cleanly', async () => {
    const brokenHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head>
<body>
  <main style="width:1600px">
    <h1>Landing Hero</h1>
    <img src="missing-hero.png" alt="hero" />
    <p>Original overview text for the product hero section.</p>
  </main>
</body>
</html>`

    const { project, artboard } = await seedStaticProject(brokenHtml)
    const initialSnapshotCount = artboard.snapshots.length
    const cdpObservations: RecordedCdpObservation[] = []

    const cdpEngine = new CdpEngine({
      previewBaseUrlProvider: () => previewServer.getBaseUrl(),
      resolveArtboardInfo: (pid, abId) => {
        const found = workspaceStore.listArtboards(pid).find((e) => e.artboard.id === abId)
        return found
          ? { previewPath: found.artboard.previewPath, artifactTier: found.artboard.artifactTier }
          : null
      },
      hostFactory: createScriptedCdpHostFactory(({ artboardId }) => {
        const diskHtml = workspaceStore.readArtboardFiles(project.id, artboardId)['index.html']?.toString('utf8') ?? ''
        const stillBroken = diskHtml.includes('missing-hero.png') || diskHtml.includes('width:1600px')
        return {
          dom: stillBroken
            ? makeCleanDom({
                brokenImages: [{ src: 'missing-hero.png', alt: 'hero', loc: 'index.html:7:5' }],
                rootOverflowPx: 320,
              })
            : makeCleanDom(),
          pageHeight: 5200,
        }
      }, cdpObservations),
    })
    activeCdpEngine = cdpEngine

    const llmStub = await startStubLlmServer(({ model, hasImagePart, body }) => {
      if (model === 'vision-reviewer-v1') {
        const currentHtml =
          workspaceStore.readArtboardFiles(project.id, artboard.id)['index.html']?.toString('utf8') ??
          ''
        const fixed = !currentHtml.includes('missing-hero.png') && !currentHtml.includes('width:1600px')
        return {
          jsonBody: {
            choices: [
              {
                message: {
                  content: JSON.stringify(
                    fixed
                      ? {
                          passed: true,
                          issues: [],
                          summary: '复审通过，页面布局与图片正常',
                          summaryEn: 'Recheck passed; layout and visuals look clean',
                        }
                      : {
                          passed: false,
                          issues: [
                            {
                              severity: 'high',
                              category: 'visual_defect',
                              message: '首屏主图裂图且容器横向超出视口',
                              messageEn:
                                'Hero image is broken and container overflows viewport horizontally',
                              loc: 'index.html:7:5',
                              suggestion: '移除裂图占位并将容器宽度限制为 100%',
                              suggestionEn:
                                'Replace broken image with inline SVG and constrain container width to 100%',
                            },
                          ],
                          summary: '检出首屏裂图与横向溢出',
                          summaryEn: 'Detected broken hero image and horizontal overflow',
                        },
                  ),
                },
                finish_reason: 'stop',
              },
            ],
          },
        }
      }

      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
      const hasToolMsg = msgs.some((m) => m.role === 'tool')
      if (!hasToolMsg) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_patch_1',
                        function: {
                          name: 'patch_artboard_source',
                          arguments: JSON.stringify({
                            patches: [
                              {
                                filePath: 'index.html',
                                targetText:
                                  '  <main style="width:1600px">\n    <h1>Landing Hero</h1>\n    <img src="missing-hero.png" alt="hero" />',
                                replacementText:
                                  '  <main style="max-width:100%">\n    <h1>Landing Hero</h1>\n    <svg width="120" height="80" aria-label="hero"><rect width="120" height="80" fill="#2563EB"/></svg>',
                              },
                            ],
                            summary: '已修复裂图并消除横向溢出',
                            summaryEn: 'Fixed broken image and removed horizontal overflow',
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }

      return {
        sseChunks: [
          {
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    summary: '视觉自愈完成',
                    summaryEn: hasImagePart ? 'unexpected image' : 'Visual self-heal complete',
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          },
        ],
      }
    })

    try {
      await registerSlotRoute({
        roleSlot: 'vision',
        baseUrl: llmStub.baseUrl,
        modelName: 'vision-reviewer-v1',
        label: 'Vision Reviewer',
      })
      await registerSlotRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'architect-healer-v1',
        label: 'Architect Healer',
      })

      const service = new VisualAuditService({
        cdpEngine,
        modelRouter,
        workspaceStore,
        previewServer,
      })

      const emitted: AgentStreamEvent[] = []
      const recorder = new RunTraceRecorder({
        runId: 'run-va-1',
        stage: 'visual_audit',
        emit: (ev) => emitted.push(ev),
      })

      const result = await service.auditAndHealArtboard({
        runId: 'run-va-1',
        projectId: project.id,
        artboardId: artboard.id,
        mode: 'auto',
        maxRounds: 2,
        recorder,
        signal: new AbortController().signal,
      })

      expect(result.healed).toBe(true)
      expect(result.rolledBack).toBe(false)
      expect(result.summary.status).toBe('healed')
      expect(result.summary.passed).toBe(true)
      expect(result.summary.visionStatus).toBe('used')
      expect(result.summary.roundsExecuted).toBe(1)
      expect(result.summary.metrics.hardFaultCount).toBe(0)
      expect(result.summary.issues.length).toBeGreaterThan(0)
      expect(result.summary.issues.every((i) => i.fixed === true)).toBe(true)
      expect(result.summary.rounds.some((r) => Boolean(r.snapshotIdBeforeHeal))).toBe(true)

      // Verify vision review used vision slot WITH image part, while architect heal used architect slot WITHOUT image part
      const visionCalls = llmStub.calls.filter((c) => c.model === 'vision-reviewer-v1')
      const architectCalls = llmStub.calls.filter((c) => c.model === 'architect-healer-v1')
      expect(visionCalls.length).toBeGreaterThanOrEqual(1)
      expect(visionCalls[0]?.hasImagePart).toBe(true)
      expect(architectCalls.length).toBeGreaterThanOrEqual(1)
      expect(architectCalls.every((c) => c.hasImagePart === false)).toBe(true)
      expect(architectCalls[0]?.toolNames).toContain('patch_artboard_source')

      // Verify screenshot capture enforced 1x scale & 4000px max height cap
      const firstShotClip = cdpObservations[0]?.screenshotCalls[0]?.clip as
        | { height?: number; scale?: number }
        | undefined
      expect(firstShotClip?.height).toBe(CDP_AUDIT_MAX_HEIGHT)
      expect(firstShotClip?.scale).toBe(1)

      // Verify pre-heal Snapshot was created before disk write & disk contains fixed markup
      const updatedAb = workspaceStore
        .listArtboards(project.id)
        .find((e) => e.artboard.id === artboard.id)
      expect(updatedAb?.artboard.snapshots.length).toBe(initialSnapshotCount + 1)
      const finalHtml = readFileSync(
        join(workspaceStore.getArtboardDir(project.id, artboard.id), 'index.html'),
        'utf8',
      )
      expect(finalHtml).toContain('max-width:100%')
      expect(finalHtml).not.toContain('missing-hero.png')

      // Verify zero PNG base64 leaked into summary or emitted stream events
      expect(JSON.stringify(result.summary)).not.toContain(TINY_PNG_BASE64)
      expect(JSON.stringify(emitted)).not.toContain(TINY_PNG_BASE64)
    } finally {
      await llmStub.close()
    }
  })

  it('gracefully degrades when model rejects image inputs: passes clean page with bilingual notice, and heals deterministic hard faults via text-only architect', async () => {
    const cleanHtml = `<!DOCTYPE html><html><body><main><h1>Clean Page</h1><p>Zero faults rendered cleanly.</p></main></body></html>`
    const brokenHtml = `<!DOCTYPE html><html><body><main><img src="broken.png" alt="broken"/><p>Broken content</p></main></body></html>`

    const cleanSetup = await seedStaticProject(cleanHtml)
    const brokenSetup = await seedStaticProject(brokenHtml)

    const cdpObservations: RecordedCdpObservation[] = []
    const cdpEngine = new CdpEngine({
      previewBaseUrlProvider: () => previewServer.getBaseUrl(),
      resolveArtboardInfo: (pid, abId) => {
        const found = workspaceStore.listArtboards(pid).find((e) => e.artboard.id === abId)
        return found
          ? { previewPath: found.artboard.previewPath, artifactTier: found.artboard.artifactTier }
          : null
      },
      hostFactory: createScriptedCdpHostFactory(({ artboardId }) => {
        const projectId =
          artboardId === cleanSetup.artboard.id ? cleanSetup.project.id : brokenSetup.project.id
        const diskHtml =
          workspaceStore.readArtboardFiles(projectId, artboardId)['index.html']?.toString('utf8') ??
          ''
        if (diskHtml.includes('broken.png')) {
          return {
            dom: makeCleanDom({
              brokenImages: [{ src: 'broken.png', alt: 'broken', loc: 'index.html:1:35' }],
            }),
          }
        }
        return { dom: makeCleanDom() }
      }, cdpObservations),
    })
    activeCdpEngine = cdpEngine

    // Single text-only architect route (no vision slot configured -> ModelRouter falls back to architect, which rejects image_url with HTTP 400)
    const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
      if (hasImagePart) {
        return {
          status: 400,
          jsonBody: {
            error: {
              message: 'This model does not support image_url / multimodal vision inputs',
            },
          },
        }
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
      if (!msgs.some((m) => m.role === 'tool')) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_fix_broken_img',
                        function: {
                          name: 'patch_artboard_source',
                          arguments: JSON.stringify({
                            patches: [
                              {
                                filePath: 'index.html',
                                targetText: '<img src="broken.png" alt="broken"/>',
                                replacementText:
                                  '<svg width="64" height="64" aria-label="fixed"><rect width="64" height="64" fill="#2563EB"/></svg>',
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [
          {
            choices: [{ delta: { content: '{"summary":"ok"}' }, finish_reason: 'stop' }],
          },
        ],
      }
    })

    try {
      await registerSlotRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'text-only-coder',
        label: 'Text-Only Architect',
      })

      const service = new VisualAuditService({
        cdpEngine,
        modelRouter,
        workspaceStore,
        previewServer,
      })

      // Path A: 0 deterministic faults + text-only model rejects image -> passed with degraded_no_vision bilingual notice & zero edits
      const cleanRes = await service.auditAndHealArtboard({
        runId: 'run-degrade-clean',
        projectId: cleanSetup.project.id,
        artboardId: cleanSetup.artboard.id,
        mode: 'auto',
        maxRounds: 1,
        signal: new AbortController().signal,
      })
      expect(cleanRes.summary.passed).toBe(true)
      expect(cleanRes.summary.status).toBe('passed')
      expect(cleanRes.summary.visionStatus).toBe('degraded_no_vision')
      expect(cleanRes.summary.visionNotice).toBeTruthy()
      expect(cleanRes.summary.visionNoticeEn).toBeTruthy()
      expect(cleanRes.healed).toBe(false)
      expect(cleanRes.summary.roundsExecuted).toBe(0)

      // Path B: deterministic hard fault + text-only model rejects image -> falls back to text-only architect heal and clears fault
      const brokenRes = await service.auditAndHealArtboard({
        runId: 'run-degrade-broken',
        projectId: brokenSetup.project.id,
        artboardId: brokenSetup.artboard.id,
        mode: 'auto',
        maxRounds: 1,
        signal: new AbortController().signal,
      })
      expect(brokenRes.healed).toBe(true)
      expect(brokenRes.summary.passed).toBe(true)
      expect(brokenRes.summary.status).toBe('healed')
      expect(brokenRes.summary.visionStatus).toBe('degraded_no_vision')
      expect(brokenRes.summary.visionNotice).toBeTruthy()
      expect(brokenRes.summary.visionNoticeEn).toBeTruthy()
      expect(brokenRes.summary.metrics.hardFaultCount).toBe(0)

      const healedHtml = readFileSync(
        join(workspaceStore.getArtboardDir(brokenSetup.project.id, brokenSetup.artboard.id), 'index.html'),
        'utf8',
      )
      expect(healedHtml).not.toContain('broken.png')
    } finally {
      await llmStub.close()
    }
  })

  it('automatically rolls back to pre-heal Snapshot and marks WARN when recheck detects regression (new runtime error, blank screen, or increased fault count)', async () => {
    const regressionCases: Array<{
      name: string
      recheckState: AuditScenarioState
      expectedReasonPattern: RegExp
    }> = [
      {
        name: 'new JS runtime error',
        recheckState: {
          dom: makeCleanDom(),
          cdpExceptions: ['TypeError: Cannot read properties of undefined (reading "map")'],
        },
        expectedReasonPattern: /runtime|exception|error/i,
      },
      {
        name: 'newly introduced blank screen',
        recheckState: {
          dom: makeCleanDom({
            visibleTextLength: 0,
            visiblePaintNodes: 0,
          }),
        },
        expectedReasonPattern: /blank/i,
      },
      {
        name: 'increased deterministic hard fault count',
        recheckState: {
          dom: makeCleanDom({
            brokenImages: [
              { src: 'a.png', alt: 'a' },
              { src: 'b.png', alt: 'b' },
            ],
            rootOverflowPx: 200,
          }),
        },
        expectedReasonPattern: /increased|fault|regression/i,
      },
    ]

    for (const tc of regressionCases) {
      const originalHtml = `<!DOCTYPE html><html><body><main><h1>Stable Hero (${tc.name})</h1><img src="broken.png" alt="broken"/></main></body></html>`
      const { project, artboard } = await seedStaticProject(originalHtml)

      const cdpObservations: RecordedCdpObservation[] = []
      const cdpEngine = new CdpEngine({
        previewBaseUrlProvider: () => previewServer.getBaseUrl(),
        resolveArtboardInfo: (pid, abId) => {
          const found = workspaceStore.listArtboards(pid).find((e) => e.artboard.id === abId)
          return found
            ? { previewPath: found.artboard.previewPath, artifactTier: found.artboard.artifactTier }
            : null
        },
        hostFactory: createScriptedCdpHostFactory(({ artboardId }) => {
          const diskHtml =
            workspaceStore.readArtboardFiles(project.id, artboardId)['index.html']?.toString('utf8') ??
            ''
          if (diskHtml.includes('REGRESSED_PATCH')) {
            return tc.recheckState
          }
          return {
            dom: makeCleanDom({
              brokenImages: [{ src: 'broken.png', alt: 'broken', loc: 'index.html:1:50' }],
            }),
          }
        }, cdpObservations),
      })
      activeCdpEngine = cdpEngine

      const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
        if (hasImagePart) {
          return { status: 400, jsonBody: { error: { message: 'image unsupported' } } }
        }
        const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
        if (!msgs.some((m) => m.role === 'tool')) {
          return {
            sseChunks: [
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_bad_patch',
                          function: {
                            name: 'patch_artboard_source',
                            arguments: JSON.stringify({
                              patches: [
                                {
                                  filePath: 'index.html',
                                  targetText: '<img src="broken.png" alt="broken"/>',
                                  replacementText: '<div data-marker="REGRESSED_PATCH">Broken rewrite</div>',
                                },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ],
          }
        }
        return {
          sseChunks: [{ choices: [{ delta: { content: '{}' }, finish_reason: 'stop' }] }],
        }
      })

      try {
        await registerSlotRoute({
          id: 'route-regressing-arch',
          roleSlot: 'architect',
          baseUrl: llmStub.baseUrl,
          modelName: 'regressing-architect',
          label: 'Regressing Architect',
        })
        modelRouter.resetCooldown()

        const service = new VisualAuditService({
          cdpEngine,
          modelRouter,
          workspaceStore,
          previewServer,
        })

        const res = await service.auditAndHealArtboard({
          runId: `run-reg-${tc.name.replace(/\s+/g, '-')}`,
          projectId: project.id,
          artboardId: artboard.id,
          mode: 'auto',
          maxRounds: 3,
          signal: new AbortController().signal,
        })

        expect(res.rolledBack, tc.name).toBe(true)
        expect(res.summary.rolledBack, tc.name).toBe(true)
        expect(res.summary.status, tc.name).toBe('warn')
        expect(res.summary.passed, tc.name).toBe(false)
        expect(res.summary.roundsExecuted, tc.name).toBe(1) // halted immediately after rollback
        expect(res.summary.rollbackSnapshotId, tc.name).toBeTruthy()
        expect(res.summary.rollbackReason, tc.name).toBeTruthy()
        expect(res.summary.rollbackReasonEn, tc.name).toMatch(tc.expectedReasonPattern)

        // Verify disk was restored exactly to pre-heal originalHtml
        const restoredHtml = readFileSync(
          join(workspaceStore.getArtboardDir(project.id, artboard.id), 'index.html'),
          'utf8',
        )
        expect(restoredHtml, tc.name).toBe(originalHtml)

        // Verify activeSnapshotId points to rollbackSnapshotId
        const abAfter = workspaceStore
          .listArtboards(project.id)
          .find((e) => e.artboard.id === artboard.id)?.artboard
        expect(abAfter?.activeSnapshotId, tc.name).toBe(res.summary.rollbackSnapshotId)
        expect(
          abAfter?.snapshots.some((s) => s.id === res.summary.rollbackSnapshotId),
          tc.name,
        ).toBe(true)
      } finally {
        await llmStub.close()
        await cdpEngine.dispose()
        activeCdpEngine = null
      }
    }
  })

  it('rejects bad syntax/preflight patches without polluting disk or creating orphan snapshots', async () => {
    const validAppTsx = `export default function App() {
  return (
    <main className="p-6">
      <h1 className="text-2xl font-bold">Analytics Console</h1>
      <img src="missing.png" alt="chart" />
    </main>
  )
}
`
    const project = workspaceStore.createProject({
      name: 'Preflight Guard Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const committed = workspaceStore.commitGeneratedArtboards({
      projectId: project.id,
      targetMode: 'new',
      items: [
        {
          title: '应用画框',
          titleEn: 'App Artboard',
          themeMode: 'light',
          artifactTier: 'app-runtime',
          html: '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
          files: {
            'index.html':
              '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
            'src/main.tsx':
              "import { createRoot } from 'react-dom/client'; import App from './App'; createRoot(document.getElementById('root')!).render(<App />);",
            'src/App.tsx': validAppTsx,
            'src/index.css': '@import "tailwindcss" source("../");',
            'package.json': '{"name":"app","private":true}',
          },
        },
      ],
    })
    const artboard = committed.artboards[0]
    const snapCountBefore = artboard.snapshots.length
    syncPreviewForProject(workspaceStore, previewServer, project.id)

    const cdpEngine = new CdpEngine({
      previewBaseUrlProvider: () => previewServer.getBaseUrl(),
      resolveArtboardInfo: (pid, abId) => {
        const found = workspaceStore.listArtboards(pid).find((e) => e.artboard.id === abId)
        return found
          ? { previewPath: found.artboard.previewPath, artifactTier: found.artboard.artifactTier }
          : null
      },
      hostFactory: createScriptedCdpHostFactory(
        () => ({
          dom: makeCleanDom({
            brokenImages: [{ src: 'missing.png', alt: 'chart', loc: 'src/App.tsx:5:7' }],
          }),
        }),
        [],
      ),
    })
    activeCdpEngine = cdpEngine

    const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
      if (hasImagePart) {
        return { status: 400, jsonBody: { error: { message: 'unsupported image' } } }
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
      if (msgs.filter((m) => m.role === 'tool').length === 0) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_bad_syntax',
                        function: {
                          name: 'patch_artboard_source',
                          arguments: JSON.stringify({
                            patches: [
                              {
                                filePath: 'src/App.tsx',
                                targetText: '<img src="missing.png" alt="chart" />',
                                replacementText: '<div><<<UNCLOSED SYNTAX</div>',
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [{ choices: [{ delta: { content: '{"summary":"gave up"}' }, finish_reason: 'stop' }] }],
      }
    })

    try {
      await registerSlotRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'broken-patch-architect',
        label: 'Broken Patch Architect',
      })

      const service = new VisualAuditService({
        cdpEngine,
        modelRouter,
        workspaceStore,
        previewServer,
      })

      const res = await service.auditAndHealArtboard({
        runId: 'run-bad-patch',
        projectId: project.id,
        artboardId: artboard.id,
        mode: 'auto',
        maxRounds: 1,
        signal: new AbortController().signal,
      })

      expect(res.healed).toBe(false)
      expect(res.summary.status).toBe('warn')
      expect(res.summary.passed).toBe(false)
      // Disk file must remain untouched and no orphan snapshot created
      const diskAppTsx = readFileSync(
        join(workspaceStore.getArtboardDir(project.id, artboard.id), 'src/App.tsx'),
        'utf8',
      )
      expect(diskAppTsx).toBe(validAppTsx)
      const abAfter = workspaceStore
        .listArtboards(project.id)
        .find((e) => e.artboard.id === artboard.id)?.artboard
      expect(abAfter?.snapshots.length).toBe(snapCountBefore)
      expect(ERROR_CODES.INVALID_PAYLOAD).toBeTruthy()
    } finally {
      await llmStub.close()
    }
  })

  it('mandatorily rolls back pre-heal Snapshot when post-write recheck is aborted or throws a non-abort CDP exception', async () => {
    const project = workspaceStore.createProject({
      name: 'Recheck Abort Rollback Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const initialHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head>
<body>
  <main>
    <h1>Original Unpatched Hero</h1>
    <img src="broken-recheck.png" alt="hero" />
  </main>
</body>
</html>`
    const committed = workspaceStore.commitGeneratedArtboards({
      projectId: project.id,
      targetMode: 'new',
      items: [
        {
          title: '复检回滚测试页',
          titleEn: 'Recheck Rollback Page',
          themeMode: 'light',
          artifactTier: 'static',
          html: initialHtml,
        },
      ],
    })
    const artboard = committed.artboards[0]
    syncPreviewForProject(workspaceStore, previewServer, project.id)
    const htmlPath = join(workspaceStore.getArtboardDir(project.id, artboard.id), 'index.html')

    let recheckFailureMode: 'abort' | 'throw' = 'abort'
    let abortCtrl = new AbortController()
    let loadSeq = 0
    let observedPatchedOnDiskBeforeFail = false

    const observations: RecordedCdpObservation[] = []
    const cdpEngine = new CdpEngine({
      previewBaseUrlProvider: () => previewServer.getBaseUrl(),
      hostFactory: createScriptedCdpHostFactory(({ loadIndex }) => {
        loadSeq = loadIndex
        const currentDisk = readFileSync(htmlPath, 'utf8')
        if (currentDisk.includes('Patched Pending Recheck')) {
          observedPatchedOnDiskBeforeFail = true
          if (recheckFailureMode === 'abort') {
            abortCtrl.abort()
            const err = new Error('Simulated abort during recheck')
            err.name = 'AbortError'
            throw err
          }
          throw new Error('Simulated CDP target crash during recheck')
        }
        return {
          dom: makeCleanDom({
            brokenImages: [{ src: 'broken-recheck.png', alt: 'hero', loc: 'index.html:7:5' }],
          }),
        }
      }, observations),
      readyPollIntervalMs: 5,
    })
    activeCdpEngine = cdpEngine

    const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
      if (hasImagePart) {
        return { status: 400, jsonBody: { error: { message: 'text-only model' } } }
      }
      const msgs = body.messages as Array<{ role?: string }>
      const hasToolMsg = msgs.some((m) => m.role === 'tool')
      if (!hasToolMsg) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_patch_recheck',
                        function: {
                          name: 'patch_artboard_source',
                          arguments: JSON.stringify({
                            patches: [
                              {
                                filePath: 'index.html',
                                targetText: '<h1>Original Unpatched Hero</h1>\n    <img src="broken-recheck.png" alt="hero" />',
                                replacementText:
                                  '<h1>Patched Pending Recheck</h1>\n    <svg width="32" height="32"></svg>',
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [{ choices: [{ delta: { content: '{"summary":"patched"}' }, finish_reason: 'stop' }] }],
      }
    })

    try {
      await registerSlotRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'recheck-architect',
        label: 'Recheck Architect',
      })

      const service = new VisualAuditService({
        cdpEngine,
        modelRouter,
        workspaceStore,
        previewServer,
      })

      // 1) Abort during post-write recheck -> MUST rollback disk & preview to pre-heal Snapshot before rethrowing abort
      recheckFailureMode = 'abort'
      abortCtrl = new AbortController()
      observedPatchedOnDiskBeforeFail = false

      await expect(
        service.auditAndHealArtboard({
          runId: 'run-recheck-abort',
          projectId: project.id,
          artboardId: artboard.id,
          mode: 'auto',
          maxRounds: 1,
          signal: abortCtrl.signal,
        }),
      ).rejects.toThrow(/abort/i)

      expect(observedPatchedOnDiskBeforeFail).toBe(true)
      expect(readFileSync(htmlPath, 'utf8')).toContain('Original Unpatched Hero')
      expect(readFileSync(htmlPath, 'utf8')).not.toContain('Patched Pending Recheck')
      expect(previewServer.getRawHtml(project.id, artboard.id)).toContain('Original Unpatched Hero')

      // 2) Non-abort CDP exception during post-write recheck -> MUST rollback disk & return safe WARN summary
      recheckFailureMode = 'throw'
      abortCtrl = new AbortController()
      observedPatchedOnDiskBeforeFail = false

      const throwRes = await service.auditAndHealArtboard({
        runId: 'run-recheck-crash',
        projectId: project.id,
        artboardId: artboard.id,
        mode: 'auto',
        maxRounds: 2,
        signal: abortCtrl.signal,
      })

      expect(observedPatchedOnDiskBeforeFail).toBe(true)
      expect(loadSeq).toBeGreaterThanOrEqual(4)
      expect(throwRes.healed).toBe(false)
      expect(throwRes.rolledBack).toBe(true)
      expect(throwRes.summary.status).toBe('warn')
      expect(throwRes.summary.rolledBack).toBe(true)
      expect(throwRes.summary.rollbackSnapshotId).toBeTruthy()
      expect(throwRes.summary.rollbackReason).toContain('复检异常')
      expect(throwRes.summary.rollbackReasonEn).toContain('post-write recheck failed')
      expect(throwRes.summary.rounds.some((r) => r.rolledBack === true)).toBe(true)
      expect(readFileSync(htmlPath, 'utf8')).toContain('Original Unpatched Hero')
      expect(readFileSync(htmlPath, 'utf8')).not.toContain('Patched Pending Recheck')
    } finally {
      await llmStub.close()
    }
  })
})

class MockIpcRegistrar implements IpcRegistrar {
  public readonly handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>
  >()

  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>,
  ): void {
    this.handlers.set(channel, listener)
  }

  async invoke<T = unknown>(channel: string, payload?: unknown): Promise<T> {
    const fn = this.handlers.get(channel)
    if (!fn) throw new Error(`Missing handler for ${channel}`)
    return (await fn({} as IpcMainInvokeEvent, payload)) as T
  }
}

async function waitForTerminalEvent(
  events: AgentStreamEvent[],
  runId: string,
  timeoutMs = 8000,
): Promise<AgentStreamEvent> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const ev = events.find(
      (e) =>
        e.runId === runId &&
        (e.type === 'complete' || e.type === 'error' || e.type === 'cancelled'),
    )
    if (ev) return ev
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`Timed out waiting for terminal event for runId=${runId}`)
}

describe('Phase 5A T2 — Design Flow Stage 2 Visual Self-Heal orchestration, skips & multi-variant isolation', () => {
  let tempDir: string
  let db: AppDatabase
  let secretStore: SafeStorageSecretStore
  let server: StaticPreviewServer
  let ipc: MockIpcRegistrar
  let events: AgentStreamEvent[]
  let ipcRuntime: RegisteredIpcRuntime | null = null
  let cdpObservations: RecordedCdpObservation[]
  let cdpResolver: (info: {
    url: string
    artboardId: string
    loadIndex: number
  }) => AuditScenarioState

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-t2-flow-'))
    db = new AppDatabase({ dbPath: join(tempDir, 'app.db'), defaultTheme: 'obsidian' })
    secretStore = new SafeStorageSecretStore(db.db, mockAsyncCipher)
    server = new StaticPreviewServer()
    await server.start()
    ipc = new MockIpcRegistrar()
    events = []
    cdpObservations = []
    cdpResolver = () => ({ dom: makeCleanDom() })

    ipcRuntime = registerIpcHandlers({
      ipcMain: ipc,
      database: db,
      secretStore,
      previewServer: server,
      cdpHostFactory: createScriptedCdpHostFactory(
        (info) => cdpResolver(info),
        cdpObservations,
      ),
      platform: 'darwin',
      userDataPath: tempDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
      encryptionAvailable: true,
      emitAgentEvent: (ev) => events.push(ev),
    })
  })

  afterEach(async () => {
    await ipcRuntime?.cdpEngine.dispose()
    await server.stop()
    try {
      db.close()
    } catch {
      // ignore
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  async function saveRoute(opts: {
    roleSlot: 'architect' | 'vision' | 'fast'
    baseUrl: string
    modelName: string
    label: string
  }) {
    const secretRef = `route:${opts.roleSlot}-${opts.modelName}`
    await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
      keyId: secretRef,
      plaintext: `sk-${opts.roleSlot}-key-1234`,
    })
    await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
      roleSlot: opts.roleSlot,
      provider: 'openai',
      label: opts.label,
      baseUrl: opts.baseUrl,
      modelName: opts.modelName,
      priority: 1,
      enabled: true,
      secretRef,
    })
  }

  it('auto-triggers Stage 2 Visual Audit & multi-round Self-Heal, respects cdpAuditEnabled / cdpAuditMaxRounds (0/1/2) / request cdpAudit:false, and leaks zero PNG base64', async () => {
    const htmlWithTwoFaults = `<!DOCTYPE html>
<html lang="zh-CN">
<head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head>
<body>
  <main style="width:1600px">
    <header><h1>Telemetry Workbench</h1></header>
    <section>
      <img src="broken-chart.png" alt="chart" />
      <p>Comprehensive workspace dashboard for real-time product analytics and operations.</p>
    </section>
  </main>
</body>
</html>`

    const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Stage 2 Audit Policy Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    const workspaceDirForAb = (abId: string) => join(proj.rootPath, 'artboards', abId, 'index.html')

    cdpResolver = ({ artboardId }) => {
      const diskHtml = readFileSync(workspaceDirForAb(artboardId), 'utf8')
      const hasBrokenImg = diskHtml.includes('broken-chart.png')
      const hasOverflow = diskHtml.includes('width:1600px')
      return {
        dom: makeCleanDom({
          brokenImages: hasBrokenImg
            ? [{ src: 'broken-chart.png', alt: 'chart', loc: 'index.html:8:7' }]
            : [],
          rootOverflowPx: hasOverflow ? 320 : 0,
        }),
      }
    }

    let healPatchRound = 0
    const llmStub = await startStubLlmServer(({ model, body }) => {
      if (model === 'vision-slot-model') {
        const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
        const userParts = Array.isArray(msgs[msgs.length - 1]?.content)
          ? (msgs[msgs.length - 1]?.content as Array<Record<string, unknown>>)
          : []
        const promptText = userParts
          .filter((p) => p.type === 'text')
          .map((p) => String(p.text ?? ''))
          .join('\n')
        const hasFault = !promptText.includes('"hardFaultCount":0')
        return {
          jsonBody: {
            choices: [
              {
                message: {
                  content: JSON.stringify(
                    hasFault
                      ? {
                          passed: false,
                          issues: [
                            {
                              severity: 'high',
                              category: 'visual_defect',
                              message: '页面存在裂图或溢出',
                              messageEn: 'Rendered page contains broken image or overflow',
                              loc: 'index.html:8:7',
                            },
                          ],
                          summary: '需修复裂图或溢出',
                          summaryEn: 'Broken image or overflow requires fix',
                        }
                      : {
                          passed: true,
                          issues: [],
                          summary: '视觉审诊通过',
                          summaryEn: 'Visual review passed',
                        },
                  ),
                },
                finish_reason: 'stop',
              },
            ],
          },
        }
      }

      const systemPrompt = String(
        (Array.isArray(body.messages)
          ? (body.messages as Array<Record<string, unknown>>).find((m) => m.role === 'system')
              ?.content
          : '') ?? '',
      )
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
      const hasToolResult = msgs.some((m) => m.role === 'tool')

      // Stage 1 brief
      if (systemPrompt.includes('Stage 1 Design Brief Planner')) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    content: JSON.stringify({
                      title: '遥测工作台',
                      titleEn: 'Telemetry Workbench',
                      summary: '静态页自检验证',
                      summaryEn: 'Static page visual audit test',
                      accent: '#2563EB',
                      direction: 'editorial',
                      variantCount: 1,
                      artifactEngine: 'static',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            },
          ],
        }
      }

      // Stage 2 generation
      if (systemPrompt.includes('Stage 2 Artifact Generator')) {
        if (!hasToolResult) {
          return {
            sseChunks: [
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_stage2_write',
                          function: {
                            name: 'write_artboard_files',
                            arguments: JSON.stringify({
                              artboards: [
                                {
                                  title: '主方案',
                                  titleEn: 'Primary Proposal',
                                  themeMode: 'light',
                                  artifactTier: 'static',
                                  html: htmlWithTwoFaults,
                                },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ],
          }
        }
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: { content: JSON.stringify({ summary: '完成生成', summaryEn: 'Generated' }) },
                  finish_reason: 'stop',
                },
              ],
            },
          ],
        }
      }

      // Visual Self-Heal architect: fix one issue per round to prove maxRounds=2 multi-round convergence
      if (!hasToolResult) {
        healPatchRound += 1
        const userText = String(msgs.find((m) => m.role === 'user')?.content ?? '')
        const patch = userText.includes('broken-chart.png')
          ? {
              filePath: 'index.html',
              targetText: '<img src="broken-chart.png" alt="chart" />',
              replacementText:
                '<svg width="96" height="48" aria-label="chart"><rect width="96" height="48" fill="#2563EB"/></svg>',
            }
          : {
              filePath: 'index.html',
              targetText: '<main style="width:1600px">',
              replacementText: '<main style="max-width:100%">',
            }
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `call_heal_${healPatchRound}`,
                        function: {
                          name: 'patch_artboard_source',
                          arguments: JSON.stringify({ patches: [patch] }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [{ choices: [{ delta: { content: '{"summary":"healed"}' }, finish_reason: 'stop' }] }],
      }
    })

    try {
      await saveRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'architect-slot-model',
        label: 'Architect Slot',
      })
      await saveRoute({
        roleSlot: 'vision',
        baseUrl: llmStub.baseUrl,
        modelName: 'vision-slot-model',
        label: 'Vision Slot',
      })

      // 1) cdpAuditMaxRounds: 0 -> runs read-only audit, warns on faults without mutating disk
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        cdpAuditEnabled: true,
        cdpAuditMaxRounds: 0,
      })
      const run0 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Build telemetry workbench (readonly audit)',
        attachmentLabels: [],
        cdpAudit: true,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const ev0 = await waitForTerminalEvent(events, run0.runId)
      expect(ev0.type, ev0.messageEn ?? ev0.message).toBe('complete')
      expect(ev0.badge).toBe('WARN')
      expect(ev0.trace?.status).toBe('warn')
      expect(ev0.visualAudit?.status).toBe('warn')
      expect(ev0.visualAudit?.maxRounds).toBe(0)
      expect(ev0.visualAudit?.roundsExecuted).toBe(0)
      expect(ev0.visualAudit?.metrics.hardFaultCount).toBe(2)
      expect(
        events.some((e) => e.runId === run0.runId && e.type === 'trace_update' && e.stage === 'visual_audit'),
      ).toBe(true)

      // 2) cdpAuditMaxRounds: 2 -> fixes 1 fault per round across 2 rounds -> healed & DONE
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        cdpAuditEnabled: true,
        cdpAuditMaxRounds: 2,
      })
      const run2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Build telemetry workbench (2-round self-heal)',
        attachmentLabels: [],
        cdpAudit: true,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const ev2 = await waitForTerminalEvent(events, run2.runId)
      expect(ev2.type, ev2.messageEn ?? ev2.message).toBe('complete')
      expect(ev2.badge).toBe('DONE')
      expect(ev2.trace?.status).toBe('complete')
      expect(ev2.visualAudit?.status).toBe('healed')
      expect(ev2.visualAudit?.passed).toBe(true)
      expect(ev2.visualAudit?.roundsExecuted).toBe(2)
      expect(ev2.visualAudit?.metrics.hardFaultCount).toBe(0)

      // 3) Request-level cdpAudit: false skips CDP completely even when cdpAuditEnabled is true
      const cdpCountBeforeReqSkip = cdpObservations.length
      const runReqSkip = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Build page with per-request audit disabled',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const evReqSkip = await waitForTerminalEvent(events, runReqSkip.runId)
      expect(evReqSkip.type, evReqSkip.messageEn ?? evReqSkip.message).toBe('complete')
      expect(cdpObservations.length).toBe(cdpCountBeforeReqSkip)
      expect(evReqSkip.visualAudit).toBeUndefined()

      // 4) Global preference cdpAuditEnabled: false skips CDP completely
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        cdpAuditEnabled: false,
      })
      const cdpCountBeforePrefSkip = cdpObservations.length
      const runPrefSkip = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Build page with global audit disabled',
        attachmentLabels: [],
        cdpAudit: true,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const evPrefSkip = await waitForTerminalEvent(events, runPrefSkip.runId)
      expect(evPrefSkip.type, evPrefSkip.messageEn ?? evPrefSkip.message).toBe('complete')
      expect(cdpObservations.length).toBe(cdpCountBeforePrefSkip)
      expect(evPrefSkip.visualAudit).toBeUndefined()

      // Verify zero PNG dataBase64 leaked into persisted current.json or any emitted AgentStreamEvent
      const sessionRaw = readFileSync(join(proj.rootPath, '.fly-ui', 'sessions', 'current.json'), 'utf8')
      expect(sessionRaw).not.toContain(TINY_PNG_BASE64)
      expect(sessionRaw).not.toContain('dataBase64')
      expect(JSON.stringify(events)).not.toContain(TINY_PNG_BASE64)
      const parsedSession = JSON.parse(sessionRaw) as AgentSessionSnapshot
      expect(parsedSession.messages.some((m) => m.visualAudit?.status === 'healed')).toBe(true)
    } finally {
      await llmStub.close()
    }
  })

  it('skips Visual Audit for source-tree artifacts and Scoped Iteration, and isolates multi-Variant rollback so healthy Variants remain untouched', async () => {
    const cleanVariantHtml = `<!DOCTYPE html><html><head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head><body><main><h1 data-fly-loc="index.html:1:1">Healthy Variant A</h1><p>Clean multi-section content with zero faults and balanced spacing.</p></main></body></html>`
    const faultyVariantHtml = `<!DOCTYPE html><html><head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head><body><main><h1>Faulty Variant B</h1><img src="broken-b.png" alt="broken b"/><p>Variant B description paragraph with realistic layout details.</p></main></body></html>`

    const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Isolation & Skip Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    let scenarioMode: 'source-tree' | 'multi-variant' | 'scoped' = 'source-tree'
    cdpResolver = ({ artboardId }) => {
      const diskHtml = readFileSync(join(proj.rootPath, 'artboards', artboardId, 'index.html'), 'utf8')
      if (diskHtml.includes('VARIANT_B_REGRESSED')) {
        return {
          dom: makeCleanDom(),
          cdpExceptions: ['ReferenceError: brokenWidget is not defined'],
        }
      }
      if (diskHtml.includes('broken-b.png')) {
        return {
          dom: makeCleanDom({
            brokenImages: [{ src: 'broken-b.png', alt: 'broken b', loc: 'index.html:1:120' }],
          }),
        }
      }
      return { dom: makeCleanDom() }
    }

    const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
      if (hasImagePart) {
        return { status: 400, jsonBody: { error: { message: 'unsupported image input' } } }
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
      const sys = String(msgs.find((m) => m.role === 'system')?.content ?? '')
      const hasTool = msgs.some((m) => m.role === 'tool')

      if (sys.includes('Stage 1 Design Brief Planner')) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    content: JSON.stringify({
                      title: '隔离验证',
                      titleEn: 'Isolation Brief',
                      accent: '#2563EB',
                      direction: 'editorial',
                      variantCount: scenarioMode === 'multi-variant' ? 2 : 1,
                      artifactEngine: scenarioMode === 'source-tree' ? 'auto' : 'static',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            },
          ],
        }
      }

      if (sys.includes('Stage 2 Artifact Generator')) {
        if (!hasTool) {
          if (scenarioMode === 'source-tree') {
            return {
              sseChunks: [
                {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call_swift',
                            function: {
                              name: 'write_artboard_files',
                              arguments: JSON.stringify({
                                artboards: [
                                  {
                                    title: 'SwiftUI 视图',
                                    titleEn: 'SwiftUI View',
                                    themeMode: 'light',
                                    artifactTier: 'source-tree',
                                    files: {
                                      'ContentView.swift':
                                        'import SwiftUI\nstruct ContentView: View { var body: some View { Text("Hello") } }',
                                    },
                                  },
                                ],
                              }),
                            },
                          },
                        ],
                      },
                      finish_reason: 'tool_calls',
                    },
                  ],
                },
              ],
            }
          }

          if (scenarioMode === 'multi-variant') {
            return {
              sseChunks: [
                {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call_two_variants',
                            function: {
                              name: 'write_artboard_files',
                              arguments: JSON.stringify({
                                artboards: [
                                  {
                                    title: '方案 A',
                                    titleEn: 'Variant A',
                                    themeMode: 'light',
                                    artifactTier: 'static',
                                    html: cleanVariantHtml,
                                  },
                                  {
                                    title: '方案 B',
                                    titleEn: 'Variant B',
                                    variantLabel: 'Variant',
                                    themeMode: 'light',
                                    artifactTier: 'static',
                                    html: faultyVariantHtml,
                                  },
                                ],
                              }),
                            },
                          },
                        ],
                      },
                      finish_reason: 'tool_calls',
                    },
                  ],
                },
              ],
            }
          }

          // Scoped iteration patch
          return {
            sseChunks: [
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_scoped_patch',
                          function: {
                            name: 'patch_artboard_source',
                            arguments: JSON.stringify({
                              patches: [
                                {
                                  filePath: 'index.html',
                                  targetText: 'Healthy Variant A',
                                  replacementText: 'Scoped Updated Variant A',
                                },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ],
          }
        }
        return {
          sseChunks: [{ choices: [{ delta: { content: '{"summary":"ok"}' }, finish_reason: 'stop' }] }],
        }
      }

      // Visual Self-Heal for Variant B introduces regression
      if (!hasTool) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_regressing_b',
                        function: {
                          name: 'patch_artboard_source',
                          arguments: JSON.stringify({
                            patches: [
                              {
                                filePath: 'index.html',
                                targetText: '<img src="broken-b.png" alt="broken b"/>',
                                replacementText: '<div data-reg="VARIANT_B_REGRESSED">oops</div>',
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [{ choices: [{ delta: { content: '{}' }, finish_reason: 'stop' }] }],
      }
    })

    try {
      await saveRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'iso-architect',
        label: 'Isolation Architect',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        cdpAuditEnabled: true,
        cdpAuditMaxRounds: 1,
      })

      // A) source-tree artifact skips Visual Audit completely
      scenarioMode = 'source-tree'
      const runSourceTree = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Write a native SwiftUI view',
        attachmentLabels: [],
        cdpAudit: true,
        fastSkip: true,
      })
      const evSourceTree = await waitForTerminalEvent(events, runSourceTree.runId)
      expect(evSourceTree.type, evSourceTree.messageEn ?? evSourceTree.message).toBe('complete')
      expect(evSourceTree.badge).toBe('DONE')
      expect(cdpObservations).toHaveLength(0)

      // B) Multi-Variant: Variant A passes cleanly; Variant B regresses -> rolls back ONLY Variant B, run ends with WARN
      scenarioMode = 'multi-variant'
      const runMulti = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Generate 2 variants',
        attachmentLabels: [],
        cdpAudit: true,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const evMulti = await waitForTerminalEvent(events, runMulti.runId)
      expect(evMulti.type, evMulti.messageEn ?? evMulti.message).toBe('complete')
      expect(evMulti.badge).toBe('WARN')
      expect(evMulti.trace?.status).toBe('warn')
      expect(evMulti.visualAudits).toHaveLength(2)

      const auditA = evMulti.visualAudits?.find((a) => a.artboardTitleEn === 'Variant A')
      const auditB = evMulti.visualAudits?.find((a) => a.artboardTitleEn === 'Variant B')
      expect(auditA?.status).toBe('passed')
      expect(auditA?.rolledBack).toBe(false)
      expect(auditB?.status).toBe('warn')
      expect(auditB?.rolledBack).toBe(true)
      expect(auditB?.rollbackSnapshotId).toBeTruthy()

      const allArtboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const abA = allArtboards.find((a) => a.titleEn === 'Variant A')!
      const abB = allArtboards.find((a) => a.titleEn === 'Variant B')!
      expect(readFileSync(join(proj.rootPath, 'artboards', abA.id, 'index.html'), 'utf8')).toContain(
        'Healthy Variant A',
      )
      // Variant B was rolled back to its original pre-heal HTML (no VARIANT_B_REGRESSED)
      const diskB = readFileSync(join(proj.rootPath, 'artboards', abB.id, 'index.html'), 'utf8')
      expect(diskB).toContain('broken-b.png')
      expect(diskB).not.toContain('VARIANT_B_REGRESSED')

      // C) Scoped Iteration does NOT auto-trigger full-page Visual Audit
      scenarioMode = 'scoped'
      const cdpBeforeScoped = cdpObservations.length
      const scopedRun = await ipc.invoke<{ runId: string }>(
        IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI,
        {
          projectId: proj.id,
          artboardId: abA.id,
          loc: 'index.html:1:1',
          instruction: 'Rename title to Scoped Updated Variant A',
        },
      )
      const evScoped = await waitForTerminalEvent(events, scopedRun.runId)
      expect(evScoped.type, evScoped.messageEn ?? evScoped.message).toBe('complete')
      expect(cdpObservations.length).toBe(cdpBeforeScoped)
      expect(evScoped.visualAudit).toBeUndefined()
    } finally {
      await llmStub.close()
    }
  })

  it('supports manual read-only agent:runVisualAudit and latest-disk-verified agent:runVisualSelfHeal (including no-op DONE when already fixed and default 1-round heal when cdpAuditMaxRounds is 0)', async () => {
    const faultyHtml = `<!DOCTYPE html><html><head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head><body><main><h1>Manual Audit Artboard</h1><img src="manual-broken.png" alt="manual"/><p>Rich dashboard section for manual visual audit and self-heal verification.</p></main></body></html>`

    const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Manual Visual Audit Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    // Seed an artboard via Stage 2 with cdpAudit disabled first
    let llmMode: 'stage2' | 'heal' = 'stage2'
    const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
      if (hasImagePart) {
        return { status: 400, jsonBody: { error: { message: 'model does not support image input' } } }
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
      const sys = String(msgs.find((m) => m.role === 'system')?.content ?? '')
      const hasTool = msgs.some((m) => m.role === 'tool')

      if (sys.includes('Stage 1 Design Brief Planner')) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    content: JSON.stringify({
                      title: '手动测试',
                      titleEn: 'Manual Test',
                      accent: '#2563EB',
                      direction: 'editorial',
                      variantCount: 1,
                      artifactEngine: 'static',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            },
          ],
        }
      }

      if (llmMode === 'stage2') {
        if (!hasTool) {
          return {
            sseChunks: [
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_seed',
                          function: {
                            name: 'write_artboard_files',
                            arguments: JSON.stringify({
                              artboards: [
                                {
                                  title: '手动受检页',
                                  titleEn: 'Manual Audited Page',
                                  themeMode: 'light',
                                  artifactTier: 'static',
                                  html: faultyHtml,
                                },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ],
          }
        }
        return {
          sseChunks: [{ choices: [{ delta: { content: '{"summary":"seeded"}' }, finish_reason: 'stop' }] }],
        }
      }

      if (!hasTool) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_manual_heal',
                        function: {
                          name: 'patch_artboard_source',
                          arguments: JSON.stringify({
                            patches: [
                              {
                                filePath: 'index.html',
                                targetText: '<img src="manual-broken.png" alt="manual"/>',
                                replacementText:
                                  '<svg width="64" height="64" aria-label="fixed"><rect width="64" height="64" fill="#2563EB"/></svg>',
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [{ choices: [{ delta: { content: '{"summary":"manual healed"}' }, finish_reason: 'stop' }] }],
      }
    })

    try {
      await saveRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'manual-architect',
        label: 'Manual Architect',
      })

      const seedRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Seed manual audit page',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const seedEv = await waitForTerminalEvent(events, seedRun.runId)
      expect(seedEv.type, seedEv.messageEn ?? seedEv.message).toBe('complete')

      const [ab] = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const abHtmlPath = join(proj.rootPath, 'artboards', ab.id, 'index.html')
      const seededDiskHtml = readFileSync(abHtmlPath, 'utf8')
      const initialSnaps = ab.snapshots.length

      cdpResolver = ({ artboardId }) => {
        const htmlNow = readFileSync(join(proj.rootPath, 'artboards', artboardId, 'index.html'), 'utf8')
        return htmlNow.includes('manual-broken.png')
          ? {
              dom: makeCleanDom({
                brokenImages: [{ src: 'manual-broken.png', alt: 'manual', loc: 'index.html:1:120' }],
              }),
            }
          : { dom: makeCleanDom() }
      }

      // 1) Manual read-only agent:runVisualAudit -> persists independent Run Trace, does not modify disk or create snapshot
      llmMode = 'heal'
      const auditRes = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT,
        {
          projectId: proj.id,
          artboardId: ab.id,
          viewportPreset: 'desktop',
        },
      )
      expect(auditRes.code).toBeUndefined()
      const auditEv = await waitForTerminalEvent(events, auditRes.runId)
      expect(auditEv.type, auditEv.messageEn ?? auditEv.message).toBe('complete')
      expect(auditEv.stage).toBe('visual_audit')
      expect(auditEv.badge).toBe('WARN')
      expect(auditEv.visualAudit?.mode).toBe('manual_audit')
      expect(auditEv.visualAudit?.maxRounds).toBe(0)
      expect(auditEv.visualAudit?.roundsExecuted).toBe(0)
      expect(auditEv.visualAudit?.metrics.brokenImages).toBe(1)
      expect(readFileSync(abHtmlPath, 'utf8')).toBe(seededDiskHtml)

      const abAfterAudit = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      )[0]
      expect(abAfterAudit.snapshots.length).toBe(initialSnaps)

      // 2) Manual agent:runVisualSelfHeal when user has cdpAuditMaxRounds: 0 -> defaults to 1 round because user clicked fix explicitly
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        cdpAuditMaxRounds: 0,
      })
      const healRes = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL,
        {
          projectId: proj.id,
          artboardId: ab.id,
          sourceRunId: auditRes.runId,
        },
      )
      expect(healRes.code).toBeUndefined()
      const healEv = await waitForTerminalEvent(events, healRes.runId)
      expect(healEv.type, healEv.messageEn ?? healEv.message).toBe('complete')
      expect(healEv.badge).toBe('DONE')
      expect(healEv.visualAudit?.mode).toBe('manual_self_heal')
      expect(healEv.visualAudit?.status).toBe('healed')
      expect(healEv.visualAudit?.maxRounds).toBe(1)
      expect(healEv.visualAudit?.roundsExecuted).toBe(1)
      expect(healEv.visualAudit?.metrics.hardFaultCount).toBe(0)
      expect(readFileSync(abHtmlPath, 'utf8')).not.toContain('manual-broken.png')

      const abAfterHeal = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      )[0]
      expect(abAfterHeal.snapshots.length).toBe(initialSnaps + 1)

      // 3) Manual agent:runVisualSelfHeal after issues are already fixed on disk -> verifies latest disk source, closes DONE with zero code edits & zero new snapshots
      const architectCallsBeforeNoop = llmStub.calls.filter((c) => !c.hasImagePart).length
      const noopHealRes = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL,
        {
          projectId: proj.id,
          artboardId: ab.id,
          sourceRunId: auditRes.runId,
        },
      )
      const noopHealEv = await waitForTerminalEvent(events, noopHealRes.runId)
      expect(noopHealEv.type, noopHealEv.messageEn ?? noopHealEv.message).toBe('complete')
      expect(noopHealEv.badge).toBe('DONE')
      expect(noopHealEv.visualAudit?.status).toBe('passed')
      expect(noopHealEv.visualAudit?.roundsExecuted).toBe(0)
      expect(noopHealEv.visualAudit?.summary).toContain('无待修复')
      expect(noopHealEv.visualAudit?.summaryEn).toMatch(/no actionable issues remain/i)
      // Zero architect patch calls & zero empty snapshots created
      expect(llmStub.calls.filter((c) => !c.hasImagePart).length).toBe(architectCallsBeforeNoop)
      const abAfterNoop = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      )[0]
      expect(abAfterNoop.snapshots.length).toBe(initialSnaps + 1)

      // Verify independent Run Traces persisted in current.json with zero PNG base64
      const sessionRaw = readFileSync(join(proj.rootPath, '.fly-ui', 'sessions', 'current.json'), 'utf8')
      expect(sessionRaw).not.toContain(TINY_PNG_BASE64)
      expect(sessionRaw).not.toContain('dataBase64')
      const session = JSON.parse(sessionRaw) as AgentSessionSnapshot
      expect(session.messages.some((m) => m.runId === auditRes.runId && m.visualAudit?.mode === 'manual_audit')).toBe(true)
      expect(session.messages.some((m) => m.runId === healRes.runId && m.visualAudit?.mode === 'manual_self_heal')).toBe(true)
      expect(session.messages.some((m) => m.runId === noopHealRes.runId && m.visualAudit?.status === 'passed')).toBe(true)
    } finally {
      await llmStub.close()
    }
  })

  it('enforces per-project concurrency lock across Design Flow / Visual Audit / Self-Heal and preserves disk files on AbortController cancel', async () => {
    const baseHtml = `<!DOCTYPE html><html><head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head><body><main><h1>Lock & Cancel Base</h1><img src="lock-broken.png" alt="broken"/><p>Original content that must stay intact when cancelled mid-heal.</p></main></body></html>`

    const projA = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Lock Project A',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const projB = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Lock Project B',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    // Seed both projects with a static artboard via a fast helper LLM first
    let holdHealRequest = false
    const heldResolvers: Array<() => void> = []
    let heldRequestEntered: (() => void) | null = null
    const heldEnteredPromise = new Promise<void>((resolve) => {
      heldRequestEntered = resolve
    })

    const stubServer = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
      const hasImagePart = msgs.some(
        (m) =>
          Array.isArray(m.content) &&
          (m.content as Array<Record<string, unknown>>).some((p) => p.type === 'image_url'),
      )
      if (hasImagePart) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'unsupported image' } }))
        return
      }
      const sys = String(msgs.find((m) => m.role === 'system')?.content ?? '')
      const hasTool = msgs.some((m) => m.role === 'tool')

      if (holdHealRequest && sys.includes('Visual Self-Heal Specialist')) {
        heldRequestEntered?.()
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        // Keep stream open until aborted or released
        await new Promise<void>((resolve) => {
          heldResolvers.push(resolve)
          req.on('close', () => resolve())
        })
        if (!res.writableEnded) {
          res.write('data: [DONE]\n\n')
          res.end()
        }
        return
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sys.includes('Stage 1 Design Brief Planner')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: '锁测试',
                    titleEn: 'Lock Test',
                    accent: '#2563EB',
                    direction: 'editorial',
                    variantCount: 1,
                    artifactEngine: 'static',
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else if (!hasTool) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_seed_lock',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: '并发受检页',
                              titleEn: 'Lock Audited Page',
                              themeMode: 'light',
                              artifactTier: 'static',
                              html: baseHtml,
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '{"summary":"ok"}' }, finish_reason: 'stop' }],
          })}\n\n`,
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((resolve) => stubServer.listen(0, '127.0.0.1', () => resolve()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await saveRoute({
        roleSlot: 'architect',
        baseUrl: stubUrl,
        modelName: 'lock-architect',
        label: 'Lock Architect',
      })

      const seedA = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: projA.id,
        prompt: 'Seed A',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const evSeedA = await waitForTerminalEvent(events, seedA.runId)
      expect(evSeedA.type, evSeedA.messageEn ?? evSeedA.message).toBe('complete')

      const seedB = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: projB.id,
        prompt: 'Seed B',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const evSeedB = await waitForTerminalEvent(events, seedB.runId)
      expect(evSeedB.type, evSeedB.messageEn ?? evSeedB.message).toBe('complete')

      const [abA] = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: projA.id,
      })
      const [abB] = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: projB.id,
      })
      const htmlPathA = join(projA.rootPath, 'artboards', abA.id, 'index.html')
      const originalDiskHtmlA = readFileSync(htmlPathA, 'utf8')
      const initialSnapsA = abA.snapshots.length

      cdpResolver = ({ artboardId }) => {
        if (artboardId === abA.id) {
          return {
            dom: makeCleanDom({
              brokenImages: [{ src: 'lock-broken.png', alt: 'broken', loc: 'index.html:1:100' }],
            }),
          }
        }
        return { dom: makeCleanDom() }
      }

      // Start a long-running manual Visual Self-Heal on Project A (stalls in architect LLM call)
      holdHealRequest = true
      const activeHealA = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL,
        {
          projectId: projA.id,
          artboardId: abA.id,
          maxRounds: 1,
        },
      )
      expect(activeHealA.code).toBeUndefined()
      await heldEnteredPromise

      // Concurrent runs on SAME Project A must be rejected with RUN_IN_PROGRESS
      const dupAuditA = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT,
        { projectId: projA.id, artboardId: abA.id },
      )
      expect(dupAuditA.code).toBe('RUN_IN_PROGRESS')

      const dupHealA = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL,
        { projectId: projA.id, artboardId: abA.id },
      )
      expect(dupHealA.code).toBe('RUN_IN_PROGRESS')

      const dupPromptA = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_SEND_PROMPT,
        {
          projectId: projA.id,
          prompt: 'Should be blocked while Visual Self-Heal holds project lock',
          attachmentLabels: [],
          cdpAudit: true,
        },
      )
      expect(dupPromptA.code).toBe('RUN_IN_PROGRESS')

      const dupScopedA = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI,
        {
          projectId: projA.id,
          artboardId: abA.id,
          loc: 'index.html:1:1',
          instruction: 'Blocked scoped edit',
        },
      )
      expect(dupScopedA.code).toBe('RUN_IN_PROGRESS')

      // Project B is independent and must NOT be blocked by Project A's lock
      const auditB = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT,
        { projectId: projB.id, artboardId: abB.id },
      )
      expect(auditB.code).toBeUndefined()
      const evAuditB = await waitForTerminalEvent(events, auditB.runId)
      expect(evAuditB.type, evAuditB.messageEn ?? evAuditB.message).toBe('complete')
      expect(evAuditB.visualAudit?.passed).toBe(true)

      // Cancel Project A's active self-heal -> preserves original disk file & snapshots, and unlocks Project A immediately
      const cancelRes = await ipc.invoke<{ cancelled: boolean }>(IPC_CHANNELS.AGENT_CANCEL_RUN, {
        runId: activeHealA.runId,
      })
      expect(cancelRes.cancelled).toBe(true)
      expect(
        events.some((e) => e.runId === activeHealA.runId && e.type === 'cancelled'),
      ).toBe(true)
      expect(readFileSync(htmlPathA, 'utf8')).toBe(originalDiskHtmlA)
      const abAAfterCancel = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: projA.id })
      )[0]
      expect(abAAfterCancel.snapshots.length).toBe(initialSnapsA)

      // After cancel, Project A's lock is released -> new manual audit succeeds
      writeFileSync(htmlPathA, originalDiskHtmlA.replace('lock-broken.png', 'fixed-manually.svg'), 'utf8')
      holdHealRequest = false
      const nextAuditA = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT,
        { projectId: projA.id, artboardId: abA.id },
      )
      expect(nextAuditA.code).toBeUndefined()
      const evNextA = await waitForTerminalEvent(events, nextAuditA.runId)
      expect(evNextA.type, evNextA.messageEn ?? evNextA.message).toBe('complete')
    } finally {
      for (const release of heldResolvers) release()
      stubServer.closeAllConnections?.()
      await new Promise<void>((resolve) => stubServer.close(() => resolve()))
    }
  })

  it('supports controlled multi-file write_artboard_files healing for app-runtime while blocking managed scaffold overwrites, and honors sendPrompt(cdpAudit:false) through confirmBrief', async () => {
    const brokenAppTsx = `import { Banner } from './Banner'
export default function App() {
  return (
    <main className="p-6">
      <Banner />
      <p>Dashboard telemetry overview with live cards and status indicators.</p>
    </main>
  )
}
`
    const brokenBannerTsx = `export function Banner() {
  return (
    <header className="flex items-center gap-4">
      <img src="broken-banner.png" alt="banner" />
      <h1>System Health</h1>
    </header>
  )
}
`
    const fixedAppTsx = `import { Banner } from './Banner'
export default function App() {
  return (
    <main className="p-6 max-w-full">
      <Banner />
      <p>Dashboard telemetry overview with live cards and status indicators.</p>
    </main>
  )
}
`
    const fixedBannerTsx = `export function Banner() {
  return (
    <header className="flex items-center gap-4">
      <svg width="48" height="48" aria-label="banner"><rect width="48" height="48" fill="#2563EB" /></svg>
      <h1>System Health</h1>
    </header>
  )
}
`
    const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'App Runtime Multi-File Heal Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    let scaffoldBlockedObserved = false
    const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
      if (hasImagePart) {
        return { status: 400, jsonBody: { error: { message: 'unsupported image' } } }
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
      const sys = String(msgs.find((m) => m.role === 'system')?.content ?? '')
      const toolMsgs = msgs.filter((m) => m.role === 'tool')

      if (sys.includes('Stage 1 Design Brief Planner')) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    content: JSON.stringify({
                      title: '应用监控',
                      titleEn: 'App Telemetry',
                      accent: '#2563EB',
                      direction: 'editorial',
                      variantCount: 1,
                      artifactEngine: 'app-runtime',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            },
          ],
        }
      }

      if (sys.includes('Stage 2 Artifact Generator')) {
        if (toolMsgs.length === 0) {
          return {
            sseChunks: [
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_write_app',
                          function: {
                            name: 'write_artboard_files',
                            arguments: JSON.stringify({
                              artboards: [
                                {
                                  title: '监控应用',
                                  titleEn: 'Telemetry App',
                                  themeMode: 'light',
                                  artifactTier: 'app-runtime',
                                  files: {
                                    'src/App.tsx': brokenAppTsx,
                                    'src/Banner.tsx': brokenBannerTsx,
                                  },
                                },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ],
          }
        }
        return {
          sseChunks: [{ choices: [{ delta: { content: '{"summary":"seeded app"}' }, finish_reason: 'stop' }] }],
        }
      }

      // Visual Self-Heal: attempt forbidden package.json overwrite first -> rejected -> then valid multi-file write_artboard_files
      if (toolMsgs.length === 0) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_bad_scaffold',
                        function: {
                          name: 'write_artboard_files',
                          arguments: JSON.stringify({
                            files: {
                              'package.json': '{"name":"hijacked"}',
                            },
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      if (toolMsgs.length === 1) {
        if (String(toolMsgs[0]?.content ?? '').includes(ERROR_CODES.SECURITY_VIOLATION)) {
          scaffoldBlockedObserved = true
        }
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_good_multifile',
                        function: {
                          name: 'write_artboard_files',
                          arguments: JSON.stringify({
                            files: {
                              'src/App.tsx': fixedAppTsx,
                              'src/Banner.tsx': fixedBannerTsx,
                            },
                            summary: '跨文件修复裂图与容器宽度',
                            summaryEn: 'Multi-file fix for broken image and layout width',
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [{ choices: [{ delta: { content: '{"summary":"done"}' }, finish_reason: 'stop' }] }],
      }
    })

    try {
      await saveRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'multifile-architect',
        label: 'Multi-File Architect',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        cdpAuditEnabled: true,
        cdpAuditMaxRounds: 1,
      })

      // Two-stage flow with sendPrompt(cdpAudit: false) -> confirmBrief should honor cdpAudit: false and skip CDP
      const s1 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Build Telemetry App',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })
      let briefEv: AgentStreamEvent | undefined
      const dBrief = Date.now() + 5000
      while (Date.now() < dBrief) {
        briefEv = events.find((e) => e.runId === s1.runId && e.type === 'brief')
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefEv?.brief?.id).toBeTruthy()

      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 1,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })
      const evS2 = await waitForTerminalEvent(events, s2.runId)
      expect(evS2.type, evS2.messageEn ?? evS2.message).toBe('complete')
      expect(cdpObservations).toHaveLength(0)

      const [appAb] = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const pkgBefore = readFileSync(join(proj.rootPath, 'artboards', appAb.id, 'package.json'), 'utf8')

      cdpResolver = ({ artboardId }) => {
        const bannerNow = readFileSync(
          join(proj.rootPath, 'artboards', artboardId, 'src', 'Banner.tsx'),
          'utf8',
        )
        return bannerNow.includes('broken-banner.png')
          ? {
              dom: makeCleanDom({
                brokenImages: [{ src: 'broken-banner.png', alt: 'banner', loc: 'src/Banner.tsx:4:7' }],
              }),
            }
          : { dom: makeCleanDom() }
      }

      const healRes = await ipc.invoke<{ runId: string; code?: string }>(
        IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL,
        {
          projectId: proj.id,
          artboardId: appAb.id,
          maxRounds: 1,
        },
      )
      expect(healRes.code).toBeUndefined()
      const evHeal = await waitForTerminalEvent(events, healRes.runId)
      expect(evHeal.type, evHeal.messageEn ?? evHeal.message).toBe('complete')
      expect(evHeal.badge).toBe('DONE')
      expect(evHeal.visualAudit?.status).toBe('healed')
      expect(scaffoldBlockedObserved).toBe(true)

      // Managed package.json untouched while src/App.tsx and src/Banner.tsx were updated cleanly
      expect(readFileSync(join(proj.rootPath, 'artboards', appAb.id, 'package.json'), 'utf8')).toBe(
        pkgBefore,
      )
      expect(
        readFileSync(join(proj.rootPath, 'artboards', appAb.id, 'src', 'Banner.tsx'), 'utf8'),
      ).not.toContain('broken-banner.png')
      expect(
        readFileSync(join(proj.rootPath, 'artboards', appAb.id, 'src', 'App.tsx'), 'utf8'),
      ).toContain('max-w-full')
    } finally {
      await llmStub.close()
    }
  })

  it('isolates single-Variant non-abort audit failure during multi-Variant Stage 2 so remaining Variants heal and run completes with WARN', async () => {
    const variant1Html = `<!DOCTYPE html>
<html lang="zh-CN">
<head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head>
<body><main><h1>Variant Alpha</h1><p>First persisted design exploration card with full hero layout.</p></main></body>
</html>`
    const variant2BrokenHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head>
<body><main><h1>Variant Beta</h1><img src="broken-beta.png" alt="beta" /><p>Second persisted design exploration card.</p></main></body>
</html>`

    const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Multi-Variant Fault Isolation Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
      if (hasImagePart) {
        return { status: 400, jsonBody: { error: { message: 'unsupported image' } } }
      }
      const msgs = body.messages as Array<{ role?: string; content?: string }>
      const sys = String(msgs.find((m) => m.role === 'system')?.content ?? '')
      const hasTool = msgs.some((m) => m.role === 'tool')

      if (sys.includes('Stage 1 Design Brief Planner')) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    content: JSON.stringify({
                      title: '双 Variant 隔离测试',
                      titleEn: 'Dual Variant Isolation',
                      accent: '#2563EB',
                      direction: 'editorial',
                      variantCount: 2,
                      artifactEngine: 'static',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            },
          ],
        }
      }

      if (sys.includes('Visual Self-Heal Specialist')) {
        if (!hasTool) {
          return {
            sseChunks: [
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_heal_beta',
                          function: {
                            name: 'patch_artboard_source',
                            arguments: JSON.stringify({
                              patches: [
                                {
                                  filePath: 'index.html',
                                  targetText: '<img src="broken-beta.png" alt="beta" />',
                                  replacementText: '<svg width="32" height="32"></svg>',
                                },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            ],
          }
        }
        return {
          sseChunks: [{ choices: [{ delta: { content: '{"summary":"healed beta"}' }, finish_reason: 'stop' }] }],
        }
      }

      // Stage 2 generation producing 2 variants
      if (!hasTool) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_write_two_variants',
                        function: {
                          name: 'write_artboard_files',
                          arguments: JSON.stringify({
                            artboards: [
                              {
                                title: 'Variant Alpha',
                                titleEn: 'Variant Alpha',
                                themeMode: 'light',
                                artifactTier: 'static',
                                html: variant1Html,
                              },
                              {
                                title: 'Variant Beta',
                                titleEn: 'Variant Beta',
                                variantLabel: 'Beta',
                                themeMode: 'dark',
                                artifactTier: 'static',
                                html: variant2BrokenHtml,
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [{ choices: [{ delta: { content: '{"summary":"generated two variants"}' }, finish_reason: 'stop' }] }],
      }
    })

    // First variant throws a non-abort CDP error (containing a query token that must be redacted);
    // second variant fails initial check then heals cleanly.
    let firstVariantId: string | null = null
    cdpResolver = ({ artboardId }) => {
      if (firstVariantId === null) {
        firstVariantId = artboardId
      }
      if (artboardId === firstVariantId) {
        throw new Error('CDP execution crashed at http://127.0.0.1:9999/?token=secret-cdp-leak-999')
      }
      const betaHtml = readFileSync(join(proj.rootPath, 'artboards', artboardId, 'index.html'), 'utf8')
      return betaHtml.includes('broken-beta.png')
        ? {
            dom: makeCleanDom({
              brokenImages: [{ src: 'broken-beta.png', alt: 'beta', loc: 'index.html:4:30' }],
            }),
          }
        : { dom: makeCleanDom() }
    }

    try {
      await saveRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'isolation-architect',
        label: 'Isolation Architect',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        cdpAuditEnabled: true,
        cdpAuditMaxRounds: 1,
      })

      const run = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Generate 2 variants with fault isolation',
        attachmentLabels: [],
        cdpAudit: true,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const terminal = await waitForTerminalEvent(events, run.runId)

      // Must complete with WARN (NOT ERROR) and preserve BOTH persisted artboards
      expect(terminal.type, terminal.messageEn ?? terminal.message).toBe('complete')
      expect(terminal.badge).toBe('WARN')
      expect(terminal.artboards).toHaveLength(2)
      expect(terminal.visualAudits).toHaveLength(2)

      const alphaAudit = terminal.visualAudits?.find((a) => a.artboardId === firstVariantId)
      const betaAudit = terminal.visualAudits?.find((a) => a.artboardId !== firstVariantId)
      expect(alphaAudit?.status).toBe('warn')
      expect(alphaAudit?.summary).not.toContain('secret-cdp-leak-999')
      expect(alphaAudit?.summaryEn).not.toContain('secret-cdp-leak-999')
      expect(betaAudit?.status).toBe('healed')
      expect(betaAudit?.passed).toBe(true)

      const betaDisk = readFileSync(
        join(proj.rootPath, 'artboards', betaAudit!.artboardId, 'index.html'),
        'utf8',
      )
      expect(betaDisk).not.toContain('broken-beta.png')
    } finally {
      await llmStub.close()
    }
  })

  it('keeps project lock held on cancelRun until the old background task finishes cleanup in finally, then unlocks cleanly', async () => {
    const localWorkspace = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
    })
    localWorkspace.bootstrap()
    const proj = localWorkspace.createProject({
      name: 'Cancel Lock Race Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const committed = localWorkspace.commitGeneratedArtboards({
      projectId: proj.id,
      targetMode: 'new',
      items: [
        {
          title: '取消锁竞态页',
          titleEn: 'Cancel Lock Page',
          themeMode: 'light',
          artifactTier: 'static',
          html: '<!DOCTYPE html><html><body><main><h1>Lock Guard</h1><p>Content body for lock guard test.</p></main></body></html>',
        },
      ],
    })
    const ab = committed.artboards[0]
    syncPreviewForProject(localWorkspace, server, proj.id)

    let auditEntered!: () => void
    const auditEnteredPromise = new Promise<void>((resolve) => {
      auditEntered = resolve
    })
    let allowTeardownExit!: () => void
    const teardownGate = new Promise<void>((resolve) => {
      allowTeardownExit = resolve
    })
    let callCount = 0

    // Fake CdpEngine whose 1st runDeterministicAudit lingers in teardown after abort until gate releases
    const gatedCdpEngine = {
      async runDeterministicAudit(opts: { signal?: AbortSignal }) {
        callCount += 1
        if (callCount === 1) {
          auditEntered()
          await new Promise<void>((resolve) => {
            if (opts.signal?.aborted) {
              resolve()
              return
            }
            opts.signal?.addEventListener('abort', () => resolve(), { once: true })
          })
          // Simulate ongoing rollback / disk cleanup before finally exits
          await teardownGate
          const err = new Error('aborted after cleanup')
          err.name = 'AbortError'
          throw err
        }
        return {
          audit: {
            artboardId: ab.id,
            passed: true,
            consoleErrors: 0,
            overflowIssues: 0,
            brokenImages: 0,
            summary: '确定性视觉自检通过（桌面，0 项故障）',
            summaryEn: 'Deterministic visual audit passed (Desktop, 0 faults)',
            viewportPreset: 'desktop' as const,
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
            hardFaultCount: 0,
            matchedLocs: [],
            pageWidth: 1280,
            pageHeight: 800,
            readyTimedOut: false,
            auditedAt: new Date().toISOString(),
          },
        }
      },
    } as unknown as CdpEngine

    const providerEvents: AgentStreamEvent[] = []
    const router = new ModelRouter({ database: db, secretStore, retryDelayMs: 5 })
    const approvalManager = new SandboxApprovalManager({ emitEvent: (ev) => providerEvents.push(ev) })
    const provider = new BuiltInAgentProvider({
      database: db,
      secretStore,
      workspaceStore: localWorkspace,
      previewServer: server,
      modelRouter: router,
      approvalManager,
      cdpEngine: gatedCdpEngine,
      userDataPath: tempDir,
      emitEvent: (ev) => providerEvents.push(ev),
    })

    const firstRun = await provider.runVisualAudit({ projectId: proj.id, artboardId: ab.id })
    await auditEnteredPromise

    // Trigger cancelRun synchronously while background task is still inside teardownGate
    const cancelled = provider.cancelRun(firstRun.runId)
    expect(cancelled).toBe(true)

    // While old run has NOT exited finally, new run MUST be rejected with RUN_IN_PROGRESS
    const racingRun = await provider.runVisualAudit({ projectId: proj.id, artboardId: ab.id })
    expect(racingRun.code).toBe(ERROR_CODES.RUN_IN_PROGRESS)
    const busyEv = providerEvents.find(
      (e) => e.runId === racingRun.runId && e.errorCode === ERROR_CODES.RUN_IN_PROGRESS,
    )
    expect(busyEv?.message).toContain('Visual Audit')
    expect(busyEv?.message).not.toContain('visual_audit')
    expect(busyEv?.messageEn).toContain('Visual Audit')
    expect(busyEv?.messageEn).not.toContain('visual_audit')

    // Release teardown gate and wait for old run to settle -> lock is now released
    allowTeardownExit()
    await provider.waitForRunSettled(firstRun.runId)

    const nextRun = await provider.runVisualAudit({ projectId: proj.id, artboardId: ab.id })
    expect(nextRun.code).toBeUndefined()
    const terminal = await waitForTerminalEvent(providerEvents, nextRun.runId)
    expect(terminal.type, terminal.messageEn ?? terminal.message).toBe('complete')
    expect(terminal.badge).toBe('DONE')
  })

  it('consumes sourceRunId in runVisualSelfHeal: skips redundant vision call when source had only deterministic faults now fixed, but runs vision when source had unresolved high-priority visual defects', async () => {
    const htmlWithImg = `<!DOCTYPE html>
<html lang="zh-CN">
<head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head>
<body><main><h1>Source Context Check</h1><img src="broken-source.png" alt="src" /><p>Detailed section copy for sourceRunId verification.</p></main></body>
</html>`
    const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'SourceRunId Context Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    let visionReplyMode: 'clean' | 'high_defect' = 'clean'
    const llmStub = await startStubLlmServer(({ hasImagePart, body }) => {
      if (hasImagePart) {
        if (visionReplyMode === 'high_defect') {
          return {
            jsonBody: {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      passed: false,
                      issues: [
                        {
                          severity: 'high',
                          category: 'contrast',
                          message: '正文与背景对比度不足',
                          messageEn: 'Insufficient body text contrast against surface',
                        },
                      ],
                      summary: '检出高优先级对比度缺陷',
                      summaryEn: 'Detected high-priority contrast defect',
                    }),
                  },
                },
              ],
            },
          }
        }
        return {
          jsonBody: {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    passed: true,
                    issues: [],
                    summary: '视觉审诊通过',
                    summaryEn: 'Vision review passed',
                  }),
                },
              },
            ],
          },
        }
      }

      const msgs = body.messages as Array<{ role?: string; content?: string }>
      const sys = String(msgs.find((m) => m.role === 'system')?.content ?? '')
      const hasTool = msgs.some((m) => m.role === 'tool')
      if (sys.includes('Stage 1 Design Brief Planner')) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    content: JSON.stringify({
                      title: '来源追踪页',
                      titleEn: 'Source Tracking Page',
                      accent: '#2563EB',
                      direction: 'editorial',
                      variantCount: 1,
                      artifactEngine: 'static',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            },
          ],
        }
      }
      if (!hasTool) {
        return {
          sseChunks: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_seed_source_ctx',
                        function: {
                          name: 'write_artboard_files',
                          arguments: JSON.stringify({
                            artboards: [
                              {
                                title: '来源关联画框',
                                titleEn: 'Source Linked Artboard',
                                themeMode: 'light',
                                artifactTier: 'static',
                                html: htmlWithImg,
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ],
        }
      }
      return {
        sseChunks: [{ choices: [{ delta: { content: '{"summary":"ok"}' }, finish_reason: 'stop' }] }],
      }
    })

    try {
      await saveRoute({
        roleSlot: 'architect',
        baseUrl: llmStub.baseUrl,
        modelName: 'ctx-architect',
        label: 'Context Architect',
      })
      await saveRoute({
        roleSlot: 'vision',
        baseUrl: llmStub.baseUrl,
        modelName: 'ctx-vision',
        label: 'Context Vision',
      })

      const seed = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Seed sourceRunId artboard',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'static',
      })
      const evSeed = await waitForTerminalEvent(events, seed.runId)
      expect(evSeed.type, evSeed.messageEn ?? evSeed.message).toBe('complete')

      const [ab] = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const htmlPath = join(proj.rootPath, 'artboards', ab.id, 'index.html')

      cdpResolver = () => {
        const disk = readFileSync(htmlPath, 'utf8')
        return disk.includes('broken-source.png')
          ? {
              dom: makeCleanDom({
                brokenImages: [{ src: 'broken-source.png', alt: 'src', loc: 'index.html:4:40' }],
              }),
            }
          : { dom: makeCleanDom() }
      }

      // Case A: Source manual audit detects ONLY a deterministic broken image (vision clean)
      visionReplyMode = 'clean'
      const sourceAuditA = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT, {
        projectId: proj.id,
        artboardId: ab.id,
      })
      const evSourceA = await waitForTerminalEvent(events, sourceAuditA.runId)
      expect(evSourceA.type, evSourceA.messageEn ?? evSourceA.message).toBe('complete')
      expect(evSourceA.badge).toBe('WARN')
      expect(evSourceA.visualAudit?.metrics.brokenImages).toBe(1)

      // User manually fixes the deterministic broken image on disk
      writeFileSync(
        htmlPath,
        readFileSync(htmlPath, 'utf8').replace(
          '<img src="broken-source.png" alt="src" />',
          '<svg width="32" height="32"></svg>',
        ),
        'utf8',
      )

      const visionCallsBeforeHealA = llmStub.calls.filter((c) => c.hasImagePart).length
      const healA = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL, {
        projectId: proj.id,
        artboardId: ab.id,
        sourceRunId: sourceAuditA.runId,
      })
      const evHealA = await waitForTerminalEvent(events, healA.runId)
      expect(evHealA.type, evHealA.messageEn ?? evHealA.message).toBe('complete')
      expect(evHealA.badge).toBe('DONE')
      expect(evHealA.visualAudit?.status).toBe('passed')
      expect(evHealA.visualAudit?.visionStatus).toBe('skipped_not_needed')
      expect(
        evHealA.steps?.some((st) => st.title.includes(sourceAuditA.runId)),
      ).toBe(true)
      // Must have skipped redundant multimodal vision call completely!
      expect(llmStub.calls.filter((c) => c.hasImagePart).length).toBe(visionCallsBeforeHealA)

      // Case B: Source manual audit detects an unresolved high-priority vision defect (deterministic clean)
      visionReplyMode = 'high_defect'
      const sourceAuditB = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT, {
        projectId: proj.id,
        artboardId: ab.id,
      })
      const evSourceB = await waitForTerminalEvent(events, sourceAuditB.runId)
      expect(evSourceB.type, evSourceB.messageEn ?? evSourceB.message).toBe('complete')
      expect(evSourceB.badge).toBe('WARN')

      // Now vision recheck confirms contrast was fixed; self-heal MUST still invoke vision because source had high vision defect
      visionReplyMode = 'clean'
      const visionCallsBeforeHealB = llmStub.calls.filter((c) => c.hasImagePart).length
      const healB = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL, {
        projectId: proj.id,
        artboardId: ab.id,
        sourceRunId: sourceAuditB.runId,
      })
      const evHealB = await waitForTerminalEvent(events, healB.runId)
      expect(evHealB.type, evHealB.messageEn ?? evHealB.message).toBe('complete')
      expect(evHealB.badge).toBe('DONE')
      expect(evHealB.visualAudit?.visionStatus).toBe('used')
      expect(llmStub.calls.filter((c) => c.hasImagePart).length).toBe(visionCallsBeforeHealB + 1)
    } finally {
      await llmStub.close()
    }
  })
})


