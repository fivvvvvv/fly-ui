import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type {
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
  ModelConnectionTestResult,
  ProjectMeta,
  SkillHubSearchResult,
  SkillOperationResult,
} from '@shared/types/domain'
import type { CdpHostFactory, CdpSessionTransport } from '@main/cdp/cdpTypes'
import { DEMO_PROJECT_ID } from '@main/demo/demoProject'
import {
  registerIpcHandlers,
  type IpcRegistrar,
  type RegisteredIpcRuntime,
} from '@main/ipc/registerHandlers'
import { StaticPreviewServer } from '@main/preview/staticPreviewServer'
import { SandboxApprovalManager } from '@main/sandbox/sandboxApprovalManager'
import { SandboxExecutor } from '@main/sandbox/sandboxExecutor'
import { AppDatabase } from '@main/storage/database'
import { ProjectWorkspaceStore } from '@main/storage/projectWorkspaceStore'
import { SafeStorageSecretStore, type SecretCipher } from '@main/storage/secretStore'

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

const mockAsyncCipher: SecretCipher = {
  backendName: 'safeStorage',
  isEncryptionAvailableAsync: async () => true,
  encryptStringAsync: async (s: string) => Buffer.from(s.split('').reverse().join(''), 'utf8'),
  decryptStringAsync: async (b: Buffer) => ({
    shouldReEncrypt: false,
    result: b.toString('utf8').split('').reverse().join(''),
  }),
}

const IPC_MOCK_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function createMockCdpHostFactory(): CdpHostFactory {
  return async () => {
    let attached = false
    let destroyed = false
    const transport: CdpSessionTransport = {
      async attach() {
        attached = true
      },
      async detach() {
        attached = false
      },
      isAttached() {
        return attached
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
          if (expr.includes('__fly_cdp_target_clip')) {
            if (expr.includes('missing-loc')) {
              return { result: { value: { found: false } } } as T
            }
            return {
              result: {
                value: {
                  found: true,
                  zeroSize: false,
                  rect: { x: 16, y: 24, width: 240, height: 80 },
                },
              },
            } as T
          }
          if (expr.includes('__fly_cdp_deterministic_audit')) {
            return {
              result: {
                value: {
                  compileErrors: [],
                  runtimeErrors: [],
                  brokenImages: [],
                  overflowElements: [],
                  truncatedTexts: [],
                  overlaps: [],
                  zeroSizeElements: [],
                  matchedLocs: ['index.html:4:5'],
                  visibleTextLength: 120,
                  visiblePaintNodes: 6,
                  rootOverflowPx: 0,
                  pageWidth: 1280,
                  pageHeight: 900,
                },
              },
            } as T
          }
          if (expr.includes('__fly_cdp_inspect_styles')) {
            return {
              result: {
                value: {
                  found: true,
                  truncated: false,
                  nodes: [
                    {
                      tagName: 'h1',
                      loc: 'index.html:4:5',
                      textPreview: 'Demo Heading',
                      rect: { x: 24, y: 32, width: 320, height: 40 },
                      styles: { color: 'rgb(20, 20, 19)', fontSize: '28px' },
                      childrenCount: 0,
                      depth: 1,
                    },
                  ],
                },
              },
            } as T
          }
        }
        if (method === 'Page.getLayoutMetrics') {
          return { cssContentSize: { width: 1280, height: 900 } } as T
        }
        if (method === 'Page.captureScreenshot') {
          return { data: IPC_MOCK_PNG_BASE64 } as T
        }
        return {} as T
      },
      onEvent() {
        return () => {}
      },
      async loadUrl() {},
      async setViewport() {},
      async clearStorageData() {},
      async destroy() {
        attached = false
        destroyed = true
      },
      isDestroyed() {
        return destroyed
      },
    }
    return transport
  }
}

describe('IPC Contracts (Domain Handlers + Zod + Security)', () => {
  let tempDir: string
  let dbPath: string
  let ipc: MockIpcRegistrar
  let db: AppDatabase
  let server: StaticPreviewServer
  let ipcRuntime: RegisteredIpcRuntime
  let events: AgentStreamEvent[]
  let docsDir: string
  let pickedDir: string
  let pickedSkillZip: string
  let pickedImageFile: string

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-ipc-'))
    docsDir = join(tempDir, 'host-docs')
    pickedDir = join(tempDir, 'custom-picked-project')
    pickedSkillZip = join(tempDir, 'picked-skill.zip')
    pickedImageFile = join(tempDir, 'picked-image.png')
    dbPath = join(tempDir, 'app.db')
    ipc = new MockIpcRegistrar()
    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockAsyncCipher)
    server = new StaticPreviewServer()
    await server.start()
    events = []

    ipcRuntime = registerIpcHandlers({
      ipcMain: ipc,
      database: db,
      secretStore,
      previewServer: server,
      cdpHostFactory: createMockCdpHostFactory(),
      platform: 'darwin',
      userDataPath: tempDir,
      documentsPath: docsDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
      pickDirectory: async () => ({ canceled: false, path: pickedDir }),
      pickSkillImportSource: async () => ({ canceled: false, path: pickedSkillZip }),
      pickImage: async () => ({ canceled: false, path: pickedImageFile }),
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
      // ignore if closed in restart test
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('registers all 8 IPC namespaces from ARCHITECTURE.md Sec 2.3', () => {
    const expectedChannels = Object.values(IPC_CHANNELS).filter(
      (ch) =>
        ch !== IPC_CHANNELS.AGENT_STREAM_EVENT && ch !== IPC_CHANNELS.SETTINGS_THEME_SYNC,
    )
    for (const ch of expectedChannels) {
      expect(ipc.handlers.has(ch)).toBe(true)
    }
  })

  it('validates payloads via Zod including rejecting non-http(s) baseUrl protocols', async () => {
    await expect(
      ipc.invoke(IPC_CHANNELS.SETTINGS_SET_THEME, { theme: 'neon-rainbow' }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)

    await expect(
      ipc.invoke(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, {
        projectId: DEMO_PROJECT_ID,
        tokens: { accent: 'not-a-hex' },
      }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)

    await expect(
      ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, { keyId: 'k1', plaintext: '   ' }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)

    // Reject file:// and javascript: protocols in model route and test connection
    await expect(
      ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'ollama',
        label: 'Local',
        baseUrl: 'file:///etc/passwd',
        modelName: 'llama3',
        priority: 1,
        enabled: true,
        secretRef: 'provider:ollama:architect',
      }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)

    await expect(
      ipc.invoke(IPC_CHANNELS.SETTINGS_TEST_CONNECTION, {
        provider: 'openai',
        baseUrl: 'javascript:alert(1)',
        modelName: 'gpt-4.1',
      }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)
  })

  it('rejects saving a key-requiring provider route when no secret exists yet', async () => {
    await expect(
      ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'anthropic',
        label: 'Anthropic Claude',
        baseUrl: 'https://api.anthropic.com',
        modelName: 'claude-sonnet-4-5',
        priority: 1,
        enabled: true,
        secretRef: 'provider:anthropic:architect',
      }),
    ).rejects.toThrow(ERROR_CODES.SECRET_REQUIRED)

    // Local Ollama (requiresKey: false) is allowed without an API key
    const ollamaRoute = await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
      roleSlot: 'architect',
      provider: 'ollama',
      label: 'Local Ollama',
      baseUrl: 'http://127.0.0.1:11434',
      modelName: 'qwen2.5-coder:14b',
      priority: 1,
      enabled: true,
      secretRef: 'provider:ollama:architect',
    })
    expect((ollamaRoute as { provider: string }).provider).toBe('ollama')
  })

  it('stores secrets securely and never leaks plaintext keys in settings:getConfig', async () => {
    const rawKey = 'sk-openai-secret-998877'
    const secretRes = await ipc.invoke<{ exists: boolean; masked: string }>(
      IPC_CHANNELS.SETTINGS_SET_SECRET,
      { keyId: 'provider:openai:architect', plaintext: rawKey },
    )
    expect(secretRes.exists).toBe(true)

    await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
      roleSlot: 'architect',
      provider: 'openai',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      modelName: 'gpt-4.1',
      priority: 1,
      enabled: true,
      secretRef: 'provider:openai:architect',
    })

    const snapshot = await ipc.invoke<AppSettingsSnapshot>(IPC_CHANNELS.SETTINGS_GET_CONFIG)
    expect(JSON.stringify(snapshot)).not.toContain(rawKey)
    expect(snapshot.modelRoutes[0].hasSecret).toBe(true)
    expect(snapshot.runtime.previewBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('allows multiple routes in the same roleSlot and provider with independent UUIDs and secrets', async () => {
    const key1 = 'sk-primary-alpha-1111'
    const key2 = 'sk-backup-beta-2222'
    await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
      keyId: 'route:openai-primary',
      plaintext: key1,
    })
    await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
      keyId: 'route:openai-backup',
      plaintext: key2,
    })

    const r1 = await ipc.invoke<{ id: string; secretRef: string; priority: number }>(
      IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE,
      {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'OpenAI Primary',
        baseUrl: 'https://api.openai.com/v1',
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:openai-primary',
      },
    )
    const r2 = await ipc.invoke<{ id: string; secretRef: string; priority: number }>(
      IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE,
      {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'OpenAI Backup',
        baseUrl: 'https://proxy.example.com/v1',
        modelName: 'gpt-4.1-mini',
        priority: 2,
        enabled: true,
        secretRef: 'route:openai-backup',
      },
    )

    expect(r1.id).not.toBe(r2.id)
    const snapshot = await ipc.invoke<AppSettingsSnapshot>(IPC_CHANNELS.SETTINGS_GET_CONFIG)
    expect(snapshot.modelRoutes).toHaveLength(2)
    expect(snapshot.modelRoutes.map((r) => r.priority)).toEqual([1, 2])
    expect(snapshot.modelRoutes[0].maskedSecret).toBe('sk-p••••111')
    expect(snapshot.modelRoutes[1].maskedSecret).toBe('sk-b••••222')
    expect(JSON.stringify(snapshot)).not.toContain(key1)
    expect(JSON.stringify(snapshot)).not.toContain(key2)
  })

  it('persists created project artboards & forked variants across simulated app restart', async () => {
    const created = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Brand Refresh',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    const initial = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
      projectId: created.id,
    })
    expect(initial).toEqual([])

    const seededStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
      documentsPath: docsDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
    })
    const seeded = seededStore.commitGeneratedArtboards({
      projectId: created.id,
      targetMode: 'new',
      items: [
        {
          title: '品牌首页 v1',
          titleEn: 'Brand Home v1',
          themeMode: 'light',
          html: '<!DOCTYPE html><html><body><h1 data-fly-loc="Hero.tsx:26:6"><span class="editable-text">Brand Refresh Hero</span></h1></body></html>',
        },
      ],
    })
    const primaryId = seeded.artboards[0].id

    const forked = await ipc.invoke<Artboard>(IPC_CHANNELS.CANVAS_FORK_VARIANT, {
      projectId: created.id,
      sourceArtboardId: primaryId,
    })
    expect(forked.parentId).toBe(primaryId)

    // Simulate full Electron restart: close DB + stop preview server, then recreate both
    await server.stop()
    db.close()

    const restartedDb = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    const restartedServer = new StaticPreviewServer()
    await restartedServer.start()
    const restartedIpc = new MockIpcRegistrar()
    registerIpcHandlers({
      ipcMain: restartedIpc,
      database: restartedDb,
      secretStore: new SafeStorageSecretStore(restartedDb.db, mockAsyncCipher),
      previewServer: restartedServer,
      platform: 'darwin',
      userDataPath: tempDir,
      encryptionAvailable: true,
    })

    try {
      const restoredArtboards = await restartedIpc.invoke<Artboard[]>(
        IPC_CHANNELS.CANVAS_LIST_ARTBOARDS,
        { projectId: created.id },
      )
      expect(restoredArtboards).toHaveLength(2)

      const res = await fetch(`${restartedServer.getBaseUrl()}${forked.previewPath}`)
      expect(res.status).toBe(200)
      const html = await res.text()
      expect(html).toContain('Brand Refresh Hero')
      expect(html).toContain('data-fly-bridge="true"')
    } finally {
      await restartedServer.stop()
      restartedDb.close()
      // Re-init clean empty instances for afterEach safety
      db = new AppDatabase({ dbPath: ':memory:', defaultTheme: 'obsidian' })
      server = new StaticPreviewServer()
    }
  })

  it('handles Phase 2 Agent missing-key guard, Loopback run + cancel, and Skill/CDP/MCP/Export typed contracts cleanly', async () => {
    const skills = await ipc.invoke(IPC_CHANNELS.SKILL_LIST_INSTALLED)
    expect(Array.isArray(skills)).toBe(true)

    // Without configured routes, returns MODEL_NOT_CONFIGURED and emits missing_key
    const unconfigured = await ipc.invoke<{ runId: string; code?: string }>(
      IPC_CHANNELS.AGENT_SEND_PROMPT,
      {
        projectId: DEMO_PROJECT_ID,
        prompt: 'Refine hero contrast',
        attachmentLabels: [],
        cdpAudit: true,
      },
    )
    expect(unconfigured.code).toBe(ERROR_CODES.MODEL_NOT_CONFIGURED)
    expect(events.some((e) => e.runId === unconfigured.runId && e.type === 'missing_key')).toBe(true)

    // With a Loopback stub route configured, starts real phase run and supports immediate abort
    const stubServer: Server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"title":"Wait' } }] })}\n\n`)
      req.on('close', () => {
        try {
          res.end()
        } catch {
          // ignore
        }
      })
    })
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:ipc-contract-stub',
        plaintext: 'sk-ipc-contract-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'IPC Contract Stub',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:ipc-contract-stub',
      })

      const { runId } = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: DEMO_PROJECT_ID,
        prompt: 'Refine hero contrast',
        attachmentLabels: [],
        cdpAudit: true,
      })
      expect(runId).toMatch(/^run-/)
      await new Promise((r) => setTimeout(r, 40))
      expect(events.some((e) => e.runId === runId && e.type === 'phase')).toBe(true)

      const cancel = await ipc.invoke<{ cancelled: boolean }>(IPC_CHANNELS.AGENT_CANCEL_RUN, {
        runId,
      })
      expect(cancel.cancelled).toBe(true)
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }

    const cdpAudit = await ipc.invoke<{ passed: boolean }>(IPC_CHANNELS.CDP_RUN_VISUAL_AUDIT, {
      projectId: DEMO_PROJECT_ID,
      artboardId: 'ab-v1',
    })
    expect(cdpAudit.passed).toBe(true)

    const exportStub = await ipc.invoke<{ implemented: boolean; phaseTarget: number }>(
      IPC_CHANNELS.EXPORT_TO_PNG,
      { projectId: DEMO_PROJECT_ID, artboardId: 'ab-v1', scale: 2 },
    )
    expect(exportStub.implemented).toBe(false)
    expect(exportStub.phaseTarget).toBe(5)
  })

  it('performs real live HTTP probe in settings:testConnection with bilingual diagnostics', async () => {
    let stubMode: 'ok' | 'auth_fail' | 'not_found' | 'ollama_tags_missing' = 'ok'
    const stubServer = createServer((req, res) => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            models: stubMode === 'ollama_tags_missing' ? [{ name: 'other-model:latest' }] : [{ name: 'qwen2.5-coder:14b' }],
          }),
        )
        return
      }
      if (stubMode === 'auth_fail') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Invalid API key' } }))
        return
      }
      if (stubMode === 'not_found') {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Model not found' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'probe-ok', choices: [{ message: { content: 'pong' } }] }))
    })
    await new Promise<void>((resolve) => stubServer.listen(0, '127.0.0.1', () => resolve()))
    const addr = stubServer.address()
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind stub')
    const stubBaseUrl = `http://127.0.0.1:${addr.port}`

    try {
      // 1) Live success with candidateApiKey
      const okRes = await ipc.invoke<ModelConnectionTestResult>(IPC_CHANNELS.SETTINGS_TEST_CONNECTION, {
        provider: 'openai',
        baseUrl: `${stubBaseUrl}/v1`,
        modelName: 'gpt-4.1',
        candidateApiKey: 'sk-live-probe-123456',
      })
      expect(okRes.ok).toBe(true)
      expect(okRes.mode).toBe('live')
      expect(okRes.latencyMs).toBeGreaterThanOrEqual(1)
      expect(okRes.message).toContain('实时探测成功')
      expect(okRes.messageEn).toContain('live probe succeeded')

      // 2) Live success using stored secretRef without passing candidateApiKey
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:stored-probe',
        plaintext: 'sk-stored-probe-987654',
      })
      const storedRes = await ipc.invoke<ModelConnectionTestResult>(
        IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
        {
          provider: 'anthropic',
          baseUrl: stubBaseUrl,
          modelName: 'claude-sonnet-4-5',
          secretRef: 'route:stored-probe',
        },
      )
      expect(storedRes.ok).toBe(true)
      expect(storedRes.mode).toBe('live')

      // 3) 401 auth failure
      stubMode = 'auth_fail'
      const authRes = await ipc.invoke<ModelConnectionTestResult>(
        IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
        {
          provider: 'openai',
          baseUrl: `${stubBaseUrl}/v1`,
          modelName: 'gpt-4.1',
          candidateApiKey: 'sk-bad-key-123456',
        },
      )
      expect(authRes.ok).toBe(false)
      expect(authRes.mode).toBe('live')
      expect(authRes.message).toContain('鉴权失败')
      expect(authRes.messageEn).toContain('Authentication failed')

      // 4) 404 model not found
      stubMode = 'not_found'
      const notFoundRes = await ipc.invoke<ModelConnectionTestResult>(
        IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
        {
          provider: 'openai',
          baseUrl: `${stubBaseUrl}/v1`,
          modelName: 'nonexistent-model',
          candidateApiKey: 'sk-valid-key-123456',
        },
      )
      expect(notFoundRes.ok).toBe(false)
      expect(notFoundRes.mode).toBe('live')
      expect(notFoundRes.message).toContain('未找到模型')
      expect(notFoundRes.messageEn).toContain('not found')

      // 5) Ollama tags missing model
      stubMode = 'ollama_tags_missing'
      const ollamaMissing = await ipc.invoke<ModelConnectionTestResult>(
        IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
        {
          provider: 'ollama',
          baseUrl: stubBaseUrl,
          modelName: 'qwen2.5-coder:14b',
        },
      )
      expect(ollamaMissing.ok).toBe(false)
      expect(ollamaMissing.mode).toBe('live')
      expect(ollamaMissing.messageEn).toContain('qwen2.5-coder:14b')

      // 6) Unreachable endpoint after closing server
      await new Promise<void>((resolve) => stubServer.close(() => resolve()))
      const unreachableRes = await ipc.invoke<ModelConnectionTestResult>(
        IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
        {
          provider: 'openai',
          baseUrl: `${stubBaseUrl}/v1`,
          modelName: 'gpt-4.1',
          candidateApiKey: 'sk-valid-key-123456',
        },
      )
      expect(unreachableRes.ok).toBe(false)
      expect(unreachableRes.mode).toBe('live')
      expect(unreachableRes.message).toContain('无法连接端点')
      expect(unreachableRes.messageEn).toContain('Endpoint unreachable')
    } finally {
      if (stubServer.listening) {
        await new Promise<void>((resolve) => stubServer.close(() => resolve()))
      }
    }
  })

  it('supports project:pickDirectory, disk .fly-ui/ creation, FLY_UI_USER_DATA_DIR protection, multi-project preview isolation & full restart recovery', async () => {
    const picked = await ipc.invoke<{ canceled: boolean; path: string | null }>(
      IPC_CHANNELS.PROJECT_PICK_DIRECTORY,
    )
    expect(picked).toEqual({ canceled: false, path: pickedDir })

    // 1) Create Project A via default isolated path (never writes to docsDir, starts with 0 Artboards)
    const projA = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Alpha Studio',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    expect(projA.rootPath.startsWith(join(tempDir, 'projects'))).toBe(true)
    expect(existsSync(docsDir)).toBe(false)
    expect(existsSync(join(projA.rootPath, '.fly-ui', 'project.json'))).toBe(true)
    expect(existsSync(join(projA.rootPath, '.fly-ui', 'tokens.json'))).toBe(true)
    expect(existsSync(join(projA.rootPath, '.fly-ui', 'artboards.json'))).toBe(true)
    expect(existsSync(join(projA.rootPath, '.fly-ui', 'sessions', 'current.json'))).toBe(true)
    expect(await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: projA.id })).toEqual([])

    const helperStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
      documentsPath: docsDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
    })
    const seededA = helperStore.commitGeneratedArtboards({
      projectId: projA.id,
      targetMode: 'new',
      items: [
        {
          title: 'Alpha 主页',
          titleEn: 'Alpha Home',
          themeMode: 'light',
          html: '<!DOCTYPE html><html><body><h1 data-fly-loc="Hero.tsx:26:6"><span class="editable-text">ALPHA_INIT</span></h1></body></html>',
        },
      ],
    })
    const abAId = seededA.artboards[0].id
    const abASnap1 = seededA.artboards[0].activeSnapshotId
    expect(existsSync(join(projA.rootPath, 'artboards', abAId, 'index.html'))).toBe(true)
    await ipc.invoke(IPC_CHANNELS.PROJECT_OPEN, { projectId: projA.id })

    // Patch Project A artboard & move position & update structured tokens
    await ipc.invoke(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, {
      projectId: projA.id,
      artboardId: abAId,
      loc: 'Hero.tsx:26:6',
      patch: { text: 'ALPHA_UNIQUE_HEADLINE' },
    })
    await ipc.invoke(IPC_CHANNELS.CANVAS_UPDATE_POSITION, {
      projectId: projA.id,
      artboardId: abAId,
      x: 180,
      y: 220,
    })
    const updatedA = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, {
      projectId: projA.id,
      tokens: { colors: { accent: '#0D9488' }, radius: 14 },
    })
    expect(updatedA.tokens.schemaVersion).toBe(1)
    expect(updatedA.tokens.accent).toBe('#0D9488')
    expect(updatedA.tokens.colors.accent).toBe('#0D9488')

    // Switch active skill and verify tokens.json sourceSkillSlug & project.json stay in sync
    await ipc.invoke<ProjectMeta>(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, {
      projectId: projA.id,
      skillSlug: 'frontend-design',
      inheritTokens: true,
    })
    const diskTokensA = JSON.parse(
      readFileSync(join(projA.rootPath, '.fly-ui', 'tokens.json'), 'utf8'),
    )
    expect(diskTokensA.schemaVersion).toBe(1)
    expect(diskTokensA.sourceSkillSlug).toBe('frontend-design')
    expect(diskTokensA.colors.accent).toBe('#0D9488')

    // 2) Create Project B via picked explicit rootPath and commit & patch its artboard
    const projB = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'Beta Studio',
      mode: 'standalone',
      rootPath: picked.path ?? undefined,
      activeSkillSlug: 'ui-ux-pro-max',
    })
    expect(projB.rootPath).toBe(pickedDir)
    const seededB = helperStore.commitGeneratedArtboards({
      projectId: projB.id,
      targetMode: 'new',
      items: [
        {
          title: 'Beta 主页',
          titleEn: 'Beta Home',
          themeMode: 'light',
          html: '<!DOCTYPE html><html><body><h1 data-fly-loc="Hero.tsx:26:6"><span class="editable-text">BETA_INIT</span></h1></body></html>',
        },
      ],
    })
    const abBId = seededB.artboards[0].id
    await ipc.invoke(IPC_CHANNELS.PROJECT_OPEN, { projectId: projB.id })
    await ipc.invoke(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, {
      projectId: projB.id,
      artboardId: abBId,
      loc: 'Hero.tsx:26:6',
      patch: { text: 'BETA_UNIQUE_HEADLINE' },
    })

    // While Project B is active, Project B preview returns 200 and Project A returns 404 (no cross-project leakage!)
    const resBActive = await fetch(`${server.getBaseUrl()}/artboard/${projB.id}/${abBId}/`)
    expect(resBActive.status).toBe(200)
    expect(await resBActive.text()).toContain('BETA_UNIQUE_HEADLINE')

    const resALeak = await fetch(`${server.getBaseUrl()}/artboard/${projA.id}/${abAId}/`)
    expect(resALeak.status).toBe(404)

    // Switch back to Project A via project:open -> Project A returns 200 with disk HTML, Project B returns 404
    await ipc.invoke(IPC_CHANNELS.PROJECT_OPEN, { projectId: projA.id })
    const resAActive = await fetch(`${server.getBaseUrl()}/artboard/${projA.id}/${abAId}/`)
    expect(resAActive.status).toBe(200)
    expect(await resAActive.text()).toContain('ALPHA_UNIQUE_HEADLINE')

    const resBLeak = await fetch(`${server.getBaseUrl()}/artboard/${projB.id}/${abBId}/`)
    expect(resBLeak.status).toBe(404)

    // Rollback snapshot on Project A (auto-captures Pre-rollback Protection snapshot with ALPHA_UNIQUE_HEADLINE)
    const rolled = await ipc.invoke<Artboard>(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, {
      projectId: projA.id,
      artboardId: abAId,
      snapshotId: abASnap1,
    })
    expect(rolled.activeSnapshotId).toBe(abASnap1)

    // Simulate full restart and verify Project A disk state & preview recovery
    await server.stop()
    db.close()

    const restartedDb = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    const restartedServer = new StaticPreviewServer()
    await restartedServer.start()
    const restartedIpc = new MockIpcRegistrar()
    registerIpcHandlers({
      ipcMain: restartedIpc,
      database: restartedDb,
      secretStore: new SafeStorageSecretStore(restartedDb.db, mockAsyncCipher),
      previewServer: restartedServer,
      platform: 'darwin',
      userDataPath: tempDir,
      documentsPath: docsDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
      encryptionAvailable: true,
    })

    try {
      const restoredMetaA = await restartedIpc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_OPEN, {
        projectId: projA.id,
      })
      expect(restoredMetaA.tokens.accent).toBe('#0D9488')
      const restoredArtboardsA = await restartedIpc.invoke<Artboard[]>(
        IPC_CHANNELS.CANVAS_LIST_ARTBOARDS,
        { projectId: projA.id },
      )
      const ab1 = restoredArtboardsA.find((a) => a.id === abAId)!
      expect(ab1.x).toBe(180)
      expect(ab1.y).toBe(220)
      expect(ab1.activeSnapshotId).toBe(abASnap1)

      const resRestoredA = await fetch(`${restartedServer.getBaseUrl()}/artboard/${projA.id}/${abAId}/`)
      expect(resRestoredA.status).toBe(200)
      expect(await resRestoredA.text()).toContain('ALPHA_INIT')
    } finally {
      await restartedServer.stop()
      restartedDb.close()
      db = new AppDatabase({ dbPath: ':memory:', defaultTheme: 'obsidian' })
      server = new StaticPreviewServer()
    }
  })

  it('executes full T3 Skill Engine IPC lifecycle (bundled presets, loopback registry, safe import, uninstall protection, and pendingTokenReset)', async () => {
    // Helper to build minimal zip buffer
    const buildZip = (entries: Array<{ name: string; content: string }>): Buffer => {
      const locals: Buffer[] = []
      const centrals: Buffer[] = []
      let offset = 0
      for (const e of entries) {
        const nameBuf = Buffer.from(e.name, 'utf8')
        const rawBuf = Buffer.from(e.content, 'utf8')
        const compBuf = deflateRawSync(rawBuf)
        let crc = 0xffffffff
        for (let i = 0; i < rawBuf.length; i += 1) {
          crc ^= rawBuf[i]
          for (let b = 0; b < 8; b += 1) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
          }
        }
        crc = (crc ^ 0xffffffff) >>> 0
        const lh = Buffer.alloc(30 + nameBuf.length)
        lh.writeUInt32LE(0x04034b50, 0)
        lh.writeUInt16LE(20, 4)
        lh.writeUInt16LE(0x0800, 6)
        lh.writeUInt16LE(8, 8)
        lh.writeUInt32LE(crc, 14)
        lh.writeUInt32LE(compBuf.length, 18)
        lh.writeUInt32LE(rawBuf.length, 22)
        lh.writeUInt16LE(nameBuf.length, 26)
        nameBuf.copy(lh, 30)
        locals.push(lh, compBuf)

        const ch = Buffer.alloc(46 + nameBuf.length)
        ch.writeUInt32LE(0x02014b50, 0)
        ch.writeUInt16LE((3 << 8) | 20, 4)
        ch.writeUInt16LE(20, 6)
        ch.writeUInt16LE(0x0800, 8)
        ch.writeUInt16LE(8, 10)
        ch.writeUInt32LE(crc, 16)
        ch.writeUInt32LE(compBuf.length, 20)
        ch.writeUInt32LE(rawBuf.length, 24)
        ch.writeUInt16LE(nameBuf.length, 28)
        ch.writeUInt32LE((0o100644 << 16) >>> 0, 38)
        ch.writeUInt32LE(offset, 42)
        nameBuf.copy(ch, 46)
        centrals.push(ch)
        offset += lh.length + compBuf.length
      }
      const cdir = Buffer.concat(centrals)
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(entries.length, 8)
      eocd.writeUInt16LE(entries.length, 10)
      eocd.writeUInt32LE(cdir.length, 12)
      eocd.writeUInt32LE(offset, 16)
      return Buffer.concat([...locals, cdir, eocd])
    }

    // 1) Bundled 3 Design Skills loaded with presets
    const bundled = await ipc.invoke<DesignSkillSummary[]>(IPC_CHANNELS.SKILL_LIST_INSTALLED)
    expect(bundled.map((s) => s.slug).sort()).toEqual([
      'frontend-design',
      'superdesign',
      'ui-ux-pro-max',
    ])
    expect(bundled.every((s) => s.bundled && s.hasPreset)).toBe(true)

    // 2) Loopback Registry search, install, update, and offline failure
    let hubUrl = ''
    let hubVersion = '1.0.0'
    const hubServer: Server = createServer((req, res) => {
      const u = new URL(req.url ?? '/', hubUrl || 'http://127.0.0.1')
      if (u.pathname === '/api/v1/search') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            results: [
              {
                slug: 'swiss-poster-kit',
                displayName: 'Swiss Poster Kit',
                summary: { zh: '瑞士海报栅格', en: 'Swiss poster grid' },
                version: hubVersion,
              },
            ],
          }),
        )
        return
      }
      if (u.pathname === '/api/v1/skills/swiss-poster-kit') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            slug: 'swiss-poster-kit',
            version: hubVersion,
            downloadUrl: `${hubUrl}/dl/swiss-${hubVersion}.zip`,
          }),
        )
        return
      }
      if (u.pathname.startsWith('/dl/swiss-')) {
        res.writeHead(200, { 'Content-Type': 'application/zip' })
        res.end(
          buildZip([
            {
              name: 'SKILL.md',
              content: `---\nname: swiss-poster-kit\ndescription: Swiss poster grid\nversion: ${hubVersion}\n---\nBody`,
            },
          ]),
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((r) => {
      hubServer.listen(0, '127.0.0.1', () => {
        const addr = hubServer.address() as { port: number }
        hubUrl = `http://127.0.0.1:${addr.port}`
        r()
      })
    })

    try {
      const searchRes = await ipc.invoke<SkillHubSearchResult>(IPC_CHANNELS.SKILL_SEARCH_HUB, {
        query: 'swiss',
        registry: 'skillhub.cn',
        baseUrl: hubUrl,
      })
      expect(searchRes.ok).toBe(true)
      expect(searchRes.items[0].slug).toBe('swiss-poster-kit')

      const installRes = await ipc.invoke<SkillOperationResult>(IPC_CHANNELS.SKILL_INSTALL, {
        slug: 'swiss-poster-kit',
        registry: 'skillhub.cn',
        baseUrl: hubUrl,
      })
      expect(installRes.ok).toBe(true)
      expect(installRes.skill?.version).toBe('1.0.0')

      hubVersion = '1.5.0'
      const updateRes = await ipc.invoke<SkillOperationResult>(IPC_CHANNELS.SKILL_UPDATE, {
        slug: 'swiss-poster-kit',
        registry: 'skillhub.cn',
        baseUrl: hubUrl,
      })
      expect(updateRes.ok).toBe(true)
      expect(updateRes.skill?.version).toBe('1.5.0')

      const offlineRes = await ipc.invoke<SkillOperationResult>(IPC_CHANNELS.SKILL_INSTALL, {
        slug: 'nonexistent-offline',
        registry: 'skillhub.cn',
        baseUrl: 'http://127.0.0.1:1',
      })
      expect(offlineRes.ok).toBe(false)
      expect(offlineRes.messageEn.length).toBeGreaterThan(0)
    } finally {
      await new Promise<void>((r) => hubServer.close(() => r()))
    }

    // 3) Native skill import picker + local zip import + Zip Slip block + Uninstall protection
    const pickedSkill = await ipc.invoke<{ canceled: boolean; path: string | null }>(
      IPC_CHANNELS.SKILL_PICK_IMPORT_SOURCE,
      { mode: 'auto' },
    )
    expect(pickedSkill).toEqual({ canceled: false, path: pickedSkillZip })

    writeFileSync(
      pickedSkillZip,
      buildZip([
        {
          name: 'SKILL.md',
          content: '---\nname: local-badge\ndescription: Local badge skill\n---\n',
        },
      ]),
    )
    const localRes = await ipc.invoke<SkillOperationResult>(IPC_CHANNELS.SKILL_IMPORT_LOCAL, {
      sourcePath: pickedSkill.path,
    })
    expect(localRes.ok).toBe(true)

    const slipZipPath = join(tempDir, 'slip.zip')
    writeFileSync(
      slipZipPath,
      buildZip([
        { name: 'SKILL.md', content: '---\nname: bad-slip\ndescription: bad\n---\n' },
        { name: '../outside.txt', content: 'x' },
      ]),
    )
    const slipRes = await ipc.invoke<SkillOperationResult>(IPC_CHANNELS.SKILL_IMPORT_LOCAL, {
      sourcePath: slipZipPath,
    })
    expect(slipRes.ok).toBe(false)
    expect(slipRes.code).toBe(ERROR_CODES.SECURITY_VIOLATION)
    expect(existsSync(join(tempDir, 'outside.txt'))).toBe(false)

    // Bundled skills cannot be uninstalled; user skills can
    const protectedRes = await ipc.invoke<SkillOperationResult>(IPC_CHANNELS.SKILL_UNINSTALL, {
      slug: 'ui-ux-pro-max',
    })
    expect(protectedRes.ok).toBe(false)
    expect(protectedRes.code).toBe(ERROR_CODES.PROTECTED_SKILL)

    const uninstallRes = await ipc.invoke<SkillOperationResult>(IPC_CHANNELS.SKILL_UNINSTALL, {
      slug: 'local-badge',
    })
    expect(uninstallRes.ok).toBe(true)

    // 4) Cross-skill switch: inheritTokens=false marks pendingTokenReset without mutating tokens.json or Artboard HTML
    const customMeta = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, {
      projectId: DEMO_PROJECT_ID,
      tokens: { accent: '#0D9488' },
    })
    const tokensBefore = readFileSync(
      join(customMeta.rootPath, '.fly-ui', 'tokens.json'),
      'utf8',
    )
    const htmlBefore = readFileSync(
      join(customMeta.rootPath, 'artboards', 'ab-v1', 'index.html'),
      'utf8',
    )

    const switchedNoInherit = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, {
      projectId: DEMO_PROJECT_ID,
      skillSlug: 'ui-ux-pro-max',
      inheritTokens: false,
    })
    expect(switchedNoInherit.activeSkillSlug).toBe('ui-ux-pro-max')
    expect(switchedNoInherit.pendingTokenReset).toBe(true)
    expect(switchedNoInherit.tokens.accent).toBe('#0D9488')
    expect(
      readFileSync(join(customMeta.rootPath, '.fly-ui', 'tokens.json'), 'utf8'),
    ).toBe(tokensBefore)
    expect(
      readFileSync(join(customMeta.rootPath, 'artboards', 'ab-v1', 'index.html'), 'utf8'),
    ).toBe(htmlBefore)

    // Switch back with inheritTokens=true clears pendingTokenReset while keeping tokens
    const switchedInherit = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, {
      projectId: DEMO_PROJECT_ID,
      skillSlug: 'frontend-design',
      inheritTokens: true,
    })
    expect(switchedInherit.pendingTokenReset).toBe(false)
    expect(switchedInherit.tokens.accent).toBe('#0D9488')
  })

  it('suspends L2 operations for Permission Prompt, resolves via agent:resolvePermission (allow-once/allow-session/deny), and resolves deny on agent:cancelRun', async () => {
    const localIpc = new MockIpcRegistrar()
    const localEvents: AgentStreamEvent[] = []
    const approvalManager = new SandboxApprovalManager({
      emitEvent: (ev) => localEvents.push(ev),
    })

    registerIpcHandlers({
      ipcMain: localIpc,
      database: db,
      secretStore: new SafeStorageSecretStore(db.db, mockAsyncCipher),
      previewServer: server,
      platform: 'darwin',
      userDataPath: tempDir,
      documentsPath: docsDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
      encryptionAvailable: true,
      approvalManager,
      emitAgentEvent: (ev) => localEvents.push(ev),
    })

    // Zod validation rejects invalid decision
    await expect(
      localIpc.invoke(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, {
        runId: 'run-1',
        requestId: 'perm-1',
        decision: 'always-god-mode',
      }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)

    const projDir = join(tempDir, 'sbx-proj')
    const skillDir = join(tempDir, 'sbx-skill')
    mkdirSync(projDir, { recursive: true })
    mkdirSync(skillDir, { recursive: true })
    const executor = new SandboxExecutor({
      projectDir: projDir,
      skillDir,
      userDataPath: tempDir,
      trustMode: false,
      requestPermission: (req, signal) => approvalManager.requestPermission(req, signal),
    })

    // 1) L2 command suspends and emits permission_request; allow-once resolves only that call
    const run1 = 'run-l2-once'
    const exec1Promise = executor.executeCommand({
      command: process.execPath,
      args: ['-e', 'console.log("ONCE_OK")'],
      runId: run1,
    })

    await new Promise((r) => setTimeout(r, 20))
    const req1Event = localEvents.find(
      (e) => e.runId === run1 && e.type === 'permission_request',
    )
    expect(req1Event?.permissionRequest).toBeDefined()
    expect(req1Event?.permissionRequest?.tier).toBe('L2')

    const res1Ack = await localIpc.invoke<{ resolved: boolean; decision: string }>(
      IPC_CHANNELS.AGENT_RESOLVE_PERMISSION,
      {
        runId: run1,
        requestId: req1Event!.permissionRequest!.requestId,
        decision: 'allow-once',
      },
    )
    expect(res1Ack).toEqual({ resolved: true, decision: 'allow-once' })
    const exec1 = await exec1Promise
    expect(exec1.ok).toBe(true)
    expect(exec1.stdout.trim()).toBe('ONCE_OK')

    // 2) Second matching L2 command still prompts after allow-once; allow-session caches scope
    const run2 = 'run-l2-session'
    const exec2Promise = executor.executeCommand({
      command: process.execPath,
      args: ['-e', 'console.log("SESSION_OK_1")'],
      runId: run2,
    })
    await new Promise((r) => setTimeout(r, 20))
    const req2Event = localEvents.find(
      (e) => e.runId === run2 && e.type === 'permission_request',
    )
    expect(req2Event?.permissionRequest).toBeDefined()

    await localIpc.invoke(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, {
      runId: run2,
      requestId: req2Event!.permissionRequest!.requestId,
      decision: 'allow-session',
    })
    const exec2 = await exec2Promise
    expect(exec2.ok).toBe(true)
    expect(exec2.stdout.trim()).toBe('SESSION_OK_1')

    // Third matching command in same session auto-approves without emitting permission_request
    const eventsBefore = localEvents.length
    const exec3 = await executor.executeCommand({
      command: process.execPath,
      args: ['-e', 'console.log("SESSION_OK_2")'],
      runId: 'run-l2-session-2',
    })
    expect(exec3.ok).toBe(true)
    expect(exec3.stdout.trim()).toBe('SESSION_OK_2')
    expect(localEvents.slice(eventsBefore).some((e) => e.type === 'permission_request')).toBe(false)

    // 3) deny decision blocks execution cleanly
    const run4 = 'run-l2-deny'
    const exec4Promise = executor.executeCommand({
      command: 'npm',
      args: ['install', 'evil-pkg'],
      runId: run4,
    })
    await new Promise((r) => setTimeout(r, 20))
    const req4Event = localEvents.find(
      (e) => e.runId === run4 && e.type === 'permission_request',
    )
    expect(req4Event?.permissionRequest?.operationKind).toBe('package_install')
    await localIpc.invoke(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, {
      runId: run4,
      requestId: req4Event!.permissionRequest!.requestId,
      decision: 'deny',
    })
    const exec4 = await exec4Promise
    expect(exec4.ok).toBe(false)
    expect(exec4.denied).toBe(true)

    // 4) Cancelling a run while a Permission Prompt is pending resolves it as deny immediately
    const run5 = 'run-l2-cancel'
    const exec5Promise = executor.executeCommand({
      command: 'bash',
      args: ['-c', 'echo should-not-run'],
      runId: run5,
    })
    await new Promise((r) => setTimeout(r, 20))
    const req5Event = localEvents.find(
      (e) => e.runId === run5 && e.type === 'permission_request',
    )
    expect(req5Event?.permissionRequest).toBeDefined()

    const cancelRes = await localIpc.invoke<{ cancelled: boolean }>(
      IPC_CHANNELS.AGENT_CANCEL_RUN,
      { runId: run5 },
    )
    expect(cancelRes.cancelled).toBe(true)
    const exec5 = await exec5Promise
    expect(exec5.ok).toBe(false)
    expect(exec5.denied).toBe(true)
    expect(localEvents.some((e) => e.runId === run5 && e.type === 'cancelled')).toBe(true)
  })

  it('validates and persists optional http/https pythonMirrorUrl in settings:setPreferences and allows clearing it', async () => {
    const saved = await ipc.invoke<{ pythonMirrorUrl?: string }>(
      IPC_CHANNELS.SETTINGS_SET_PREFERENCES,
      { pythonMirrorUrl: 'https://mirror.example.com/python/' },
    )
    expect(saved.pythonMirrorUrl).toBe('https://mirror.example.com/python/')

    await expect(
      ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        pythonMirrorUrl: 'javascript:alert(1)',
      }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)

    const cleared = await ipc.invoke<{ pythonMirrorUrl?: string }>(
      IPC_CHANNELS.SETTINGS_SET_PREFERENCES,
      { pythonMirrorUrl: '' },
    )
    expect(cleared.pythonMirrorUrl).toBeUndefined()
  })

  it('picks, imports, lists, and serves local project assets over same-origin /assets/<projectId>/<file>', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    writeFileSync(pickedImageFile, pngBytes)

    const picked = await ipc.invoke<{ canceled: boolean; path: string | null }>(
      IPC_CHANNELS.PROJECT_PICK_IMAGE,
    )
    expect(picked).toEqual({ canceled: false, path: pickedImageFile })

    const imported = await ipc.invoke<{
      fileName: string
      relativePath: string
      previewUrl: string
      mimeType: string
      sizeBytes: number
    }>(IPC_CHANNELS.PROJECT_IMPORT_ASSET, {
      projectId: DEMO_PROJECT_ID,
      sourcePath: picked.path,
    })
    expect(imported.fileName).toBe('picked-image.png')
    expect(imported.relativePath).toBe('assets/picked-image.png')
    expect(imported.previewUrl).toBe(`/assets/${DEMO_PROJECT_ID}/picked-image.png`)
    expect(imported.mimeType).toBe('image/png')
    expect(imported.sizeBytes).toBe(pngBytes.length)

    const listed = await ipc.invoke<Array<{ fileName: string }>>(
      IPC_CHANNELS.PROJECT_LIST_ASSETS,
      { projectId: DEMO_PROJECT_ID },
    )
    expect(listed.map((a) => a.fileName)).toContain('picked-image.png')

    const httpRes = await fetch(`${server.getBaseUrl()}${imported.previewUrl}`)
    expect(httpRes.status).toBe(200)
    expect(httpRes.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await httpRes.arrayBuffer()).equals(pngBytes)).toBe(true)

    await expect(
      ipc.invoke(IPC_CHANNELS.PROJECT_IMPORT_ASSET, {
        projectId: DEMO_PROJECT_ID,
        sourcePath: `${tempDir}/../escape.png`,
      }),
    ).rejects.toThrow()
  })

  it('validates ArtifactTier, optional snapshotId in ForkVariantInputSchema, and defaults legacy artboard artifactTier to static', async () => {
    const { ArtifactTierSchema, ForkVariantInputSchema } = await import('@shared/ipc/schemas')
    expect(ArtifactTierSchema.parse('static')).toBe('static')
    expect(ArtifactTierSchema.parse('app-runtime')).toBe('app-runtime')
    expect(ArtifactTierSchema.parse('source-tree')).toBe('source-tree')
    expect(ArtifactTierSchema.safeParse('unknown-tier').success).toBe(false)

    const parsedFork = ForkVariantInputSchema.parse({
      projectId: 'proj-1',
      sourceArtboardId: 'ab-1',
      snapshotId: 'snap-2',
    })
    expect(parsedFork.snapshotId).toBe('snap-2')
    expect(
      ForkVariantInputSchema.safeParse({
        projectId: 'proj-1',
        sourceArtboardId: 'ab-1',
        snapshotId: '   ',
      }).success,
    ).toBe(false)

    // Existing artboards without artifactTier in artboards.json default to 'static'
    const listed = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
      projectId: DEMO_PROJECT_ID,
    })
    expect(listed.length).toBeGreaterThan(0)
    for (const ab of listed) {
      expect(ab.artifactTier).toBe('static')
    }
  })

  it('forks a new non-overlapping Variant from any historical snapshotId via canvas:forkVariant IPC with full file tree & bilingual origin labels', async () => {
    const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_OPEN, {
      projectId: DEMO_PROJECT_ID,
    })
    // Patch ab-v1 so current files differ, then fork directly from snapV1Id (original before mutation!)
    const ab1List = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
      projectId: proj.id,
    })
    const ab1 = ab1List.find((a) => a.id === 'ab-v1')!
    const snapV1Id = ab1.activeSnapshotId

    // Mutate ab-v1 on disk via CANVAS_PATCH_ELEMENT -> current HTML now says MUTATED_HEADLINE_V2
    const ab1ServedHtml = await (
      await fetch(`${server.getBaseUrl()}${ab1.previewPath}`)
    ).text()
    const h1LocMatch = /<h1[^>]*data-fly-loc="(index\.html:\d+:\d+)"/.exec(ab1ServedHtml)
    expect(h1LocMatch).not.toBeNull()
    const patchRes = await ipc.invoke<{ ok: boolean }>(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, {
      projectId: proj.id,
      artboardId: 'ab-v1',
      loc: h1LocMatch![1],
      patch: { text: 'MUTATED_HEADLINE_V2' },
    })
    expect(patchRes.ok).toBe(true)
    // Trigger rollback to s2 after creating a Pre-rollback Snapshot, or fork directly from snapV1Id (original before mutation!)
    const forkedFromHist = await ipc.invoke<Artboard>(IPC_CHANNELS.CANVAS_FORK_VARIANT, {
      projectId: proj.id,
      sourceArtboardId: 'ab-v1',
      snapshotId: snapV1Id,
    })

    expect(forkedFromHist.parentId).toBe('ab-v1')
    expect(forkedFromHist.forkedFromSnapshotId).toBe(snapV1Id)
    expect(forkedFromHist.originLabel).toContain(ab1.title.split(' ')[0])
    expect(forkedFromHist.originLabelEn).toContain(ab1.titleEn.split(' ')[0])
    expect(forkedFromHist.originLabel).toContain('#4')

    // Preview of forked Variant must reflect snapV1Id (NOT MUTATED_HEADLINE_V2!)
    const forkedHtml = await (
      await fetch(`${server.getBaseUrl()}${forkedFromHist.previewPath}`)
    ).text()
    expect(forkedHtml).not.toContain('MUTATED_HEADLINE_V2')

    // Fork a second and third Variant from ab-v1 and ab-v2 -> none of them overlap!
    const forked2 = await ipc.invoke<Artboard>(IPC_CHANNELS.CANVAS_FORK_VARIANT, {
      projectId: proj.id,
      sourceArtboardId: 'ab-v1',
      snapshotId: snapV1Id,
    })
    const forked3 = await ipc.invoke<Artboard>(IPC_CHANNELS.CANVAS_FORK_VARIANT, {
      projectId: proj.id,
      sourceArtboardId: 'ab-v2',
    })

    const allAfter = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
      projectId: proj.id,
    })
    const overlaps = (a: Artboard, b: Artboard): boolean =>
      a.x < b.x + b.width + 20 &&
      a.x + a.width + 20 > b.x &&
      a.y < b.y + b.height + 20 &&
      a.y + a.height + 20 > b.y

    for (let i = 0; i < allAfter.length; i += 1) {
      for (let j = i + 1; j < allAfter.length; j += 1) {
        expect(overlaps(allAfter[i], allAfter[j])).toBe(false)
      }
    }
    expect(forked2.id).not.toBe(forked3.id)
  })

  it('validates artifactEngine in Brief & Prompt IPC schemas and keeps tokens.json untouched before brief confirmation', async () => {
    const llmServer = createServer(async (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  title: 'Brief Engine IPC Check',
                  titleEn: 'Brief Engine IPC Check',
                  accent: '#0D9488',
                  direction: 'editorial',
                  variantCount: 2,
                }),
              },
              finish_reason: 'stop',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()))
    const addr = llmServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:ipc-brief',
        plaintext: 'sk-ipc-brief',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'IPC Brief Architect',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:ipc-brief',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Brief Guard IPC Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      const tokensPath = join(proj.rootPath, '.fly-ui', 'tokens.json')
      const tokensBefore = readFileSync(tokensPath, 'utf8')

      // Switch skill with inheritTokens = false -> sets pendingTokenReset=true without wiping tokens.json
      const switched = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, {
        projectId: proj.id,
        skillSlug: 'ui-ux-pro-max',
        inheritTokens: false,
      })
      expect(switched.pendingTokenReset).toBe(true)

      await expect(
        ipc.invoke(IPC_CHANNELS.AGENT_START_BRIEF, {
          projectId: proj.id,
          skillSlug: 'ui-ux-pro-max',
          prompt: 'Invalid engine check',
          artifactEngine: 'svelte-unknown',
        }),
      ).rejects.toThrow(/INVALID_PAYLOAD/)

      const draft = await ipc.invoke<DesignBriefDraft>(IPC_CHANNELS.AGENT_START_BRIEF, {
        projectId: proj.id,
        skillSlug: 'ui-ux-pro-max',
        prompt: 'Build React dashboard',
        artifactEngine: 'app-runtime',
      })
      expect(draft.artifactEngine).toBe('app-runtime')
      expect(draft.tokenPlan?.mode).toBe('reset')
      expect(draft.confirmed).toBe(false)

      // Disk tokens.json and pendingTokenReset must remain untouched until confirmBrief
      expect(readFileSync(tokensPath, 'utf8')).toBe(tokensBefore)
      const metaAfterBrief = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_GET_META, {
        projectId: proj.id,
      })
      expect(metaAfterBrief.pendingTokenReset).toBe(true)
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('wires Phase 5A CDP channels, cdpAuditMaxRounds preferences, and manual visual audit/self-heal contracts with zero debugger leaks', async () => {
    // 1) Preferences persistence & Zod bounds for cdpAuditMaxRounds (0..3)
    const prefsUpdated = await ipc.invoke<AppPreferences>(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
      cdpAuditMaxRounds: 2,
    })
    expect(prefsUpdated.cdpAuditMaxRounds).toBe(2)

    await expect(
      ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, { cdpAuditMaxRounds: 4 }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)
    await expect(
      ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, { cdpAuditMaxRounds: -1 }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)

    // 2) cdp:capturePng (success + explicit loc miss returns NODE_NOT_FOUND)
    const pngOk = await ipc.invoke<CdpCapturePngResult>(IPC_CHANNELS.CDP_CAPTURE_PNG, {
      projectId: DEMO_PROJECT_ID,
      artboardId: 'ab-v1',
      scale: 2,
      transparent: true,
      fullPage: true,
    })
    expect(pngOk.ok).toBe(true)
    expect(pngOk.scale).toBe(2)
    expect(pngOk.transparent).toBe(true)
    expect(pngOk.dataBase64).toBe(IPC_MOCK_PNG_BASE64)

    const pngMiss = await ipc.invoke<CdpCapturePngResult>(IPC_CHANNELS.CDP_CAPTURE_PNG, {
      projectId: DEMO_PROJECT_ID,
      artboardId: 'ab-v1',
      loc: 'missing-loc:1:1',
    })
    expect(pngMiss.ok).toBe(false)
    expect(pngMiss.errorCode).toBe(ERROR_CODES.CDP_NODE_NOT_FOUND)

    // 3) cdp:runVisualAudit returns extended deterministic metrics & bilingual summary
    const audit = await ipc.invoke<CdpAuditSummary>(IPC_CHANNELS.CDP_RUN_VISUAL_AUDIT, {
      projectId: DEMO_PROJECT_ID,
      artboardId: 'ab-v1',
      viewportPreset: 'desktop',
    })
    expect(audit.passed).toBe(true)
    expect(audit.viewportPreset).toBe('desktop')
    expect(audit.hardFaultCount).toBe(0)
    expect(audit.summaryEn).toContain('passed')
    expect(audit.metrics.brokenImages).toBe(0)

    // 4) cdp:inspectComputedStyles returns structured node geometry & styles
    const styles = await ipc.invoke<CdpComputedStylesResult>(
      IPC_CHANNELS.CDP_INSPECT_COMPUTED_STYLES,
      {
        projectId: DEMO_PROJECT_ID,
        artboardId: 'ab-v1',
      },
    )
    expect(styles.ok).toBe(true)
    expect(styles.nodes).toHaveLength(1)
    expect(styles.nodes[0]?.styles.fontSize).toBe('28px')

    // 5) cdp:getDiagnostics proves zero attached debugger leaks
    const diag = await ipc.invoke<CdpDiagnosticsCounters>(IPC_CHANNELS.CDP_GET_DIAGNOSTICS)
    expect(diag.attachedDebuggers).toBe(0)
    expect(diag.totalSessionsCreated).toBe(4)
    expect(diag.totalSessionsDisposed).toBe(4)

    // 6) Manual agent:runVisualAudit & agent:runVisualSelfHeal contracts registered & validated
    const manualAudit = await ipc.invoke<{ runId: string; code?: string }>(
      IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT,
      {
        projectId: DEMO_PROJECT_ID,
        artboardId: 'ab-v1',
        viewportPreset: 'desktop',
      },
    )
    expect(manualAudit.runId).toBeTruthy()

    const manualHeal = await ipc.invoke<{ runId: string; code?: string }>(
      IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL,
      {
        projectId: DEMO_PROJECT_ID,
        artboardId: 'ab-v1',
        maxRounds: 2,
      },
    )
    expect(manualHeal.runId).toBeTruthy()

    await expect(
      ipc.invoke(IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT, {
        projectId: DEMO_PROJECT_ID,
        artboardId: 'ab-does-not-exist',
      }),
    ).rejects.toThrow(ERROR_CODES.NOT_FOUND)
  })
})

describe('Issue #22: Cooldown Reset on Save/Secret/Retry IPC & Probe HTTP 200 Error Detection', () => {
  let tempDir: string
  let dbPath: string
  let ipc: MockIpcRegistrar
  let db: AppDatabase
  let server: StaticPreviewServer
  let events: AgentStreamEvent[]

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-ipc-obs-'))
    dbPath = join(tempDir, 'app.db')
    ipc = new MockIpcRegistrar()
    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockAsyncCipher)
    server = new StaticPreviewServer()
    await server.start()
    events = []

    registerIpcHandlers({
      ipcMain: ipc,
      database: db,
      secretStore,
      previewServer: server,
      platform: 'darwin',
      userDataPath: tempDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
      encryptionAvailable: true,
      emitAgentEvent: (ev) => events.push(ev),
    })
  })

  afterEach(async () => {
    await server.stop()
    try {
      db.close()
    } catch {
      // ignore
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('rejects HTTP 200 JSON error payloads in settings:testConnection instead of false green', async () => {
    const stubServer: Server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          error: {
            message: 'Invalid API key provided via relay',
            code: 'invalid_api_key',
          },
        }),
      )
    })
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubBaseUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      const res = await ipc.invoke<ModelConnectionTestResult>(IPC_CHANNELS.SETTINGS_TEST_CONNECTION, {
        provider: 'openai',
        baseUrl: stubBaseUrl,
        modelName: 'gpt-4.1',
        candidateApiKey: 'sk-fake-relay-key-1234',
      })
      expect(res.ok).toBe(false)
      expect(res.messageEn).toMatch(/auth|invalid|failed/i)
    } finally {
      stubServer.closeAllConnections?.()
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('clears 60s route cooldown immediately on settings:saveModelRoute, settings:setSecret, and agent:retryRun (replaying exact stage parameters)', async () => {
    let mode: 'fail_401' | 'ok' = 'fail_401'
    let serverHits = 0
    const llmServer: Server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      serverHits += 1
      if (mode === 'fail_401') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Temporary key rejection' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  title: '恢复成功简报',
                  titleEn: 'Recovered Brief',
                  summary: '清冷却后立即恢复',
                  summaryEn: 'Recovered right after cooldown reset',
                  accent: '#2563EB',
                  direction: 'editorial',
                  variantCount: 1,
                  artifactEngine: 'app-runtime',
                }),
              },
              finish_reason: 'stop',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    })

    await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()))
    const addr = llmServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:cd-test',
        plaintext: 'sk-cooldown-initial-key-12345',
      })
      const savedRoute = await ipc.invoke<{ id: string }>(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        id: 'route-cd-1',
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Cooldown Test Route',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:cd-test',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Cooldown Reset Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      // 1) First run fails with 401 -> puts route-cd-1 into 60s cooldown
      const firstRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Design an observability dashboard',
        attachmentLabels: [],
        cdpAudit: false,
      })

      let firstErr: AgentStreamEvent | undefined
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        firstErr = events.find((e) => e.runId === firstRun.runId && e.type === 'error')
        if (firstErr) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(firstErr).toBeDefined()
      expect(serverHits).toBe(1)

      // Flip server healthy — WITHOUT cooldown reset, startBrief would fail with ALL_IN_COOLDOWN (0 server hits)
      mode = 'ok'
      await expect(
        ipc.invoke(IPC_CHANNELS.AGENT_START_BRIEF, {
          projectId: proj.id,
          skillSlug: 'superdesign',
          prompt: 'Still cooling down',
        }),
      ).rejects.toThrow(/cooldown/i)
      expect(serverHits).toBe(1)

      // 2) Saving the Model Route immediately clears 60s cooldown -> request succeeds right away!
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        id: savedRoute.id,
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Cooldown Test Route Updated',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:cd-test',
      })
      const briefAfterSave = await ipc.invoke<DesignBriefDraft>(IPC_CHANNELS.AGENT_START_BRIEF, {
        projectId: proj.id,
        skillSlug: 'superdesign',
        prompt: 'Immediately after save route',
      })
      expect(briefAfterSave.titleEn).toBe('Recovered Brief')
      expect(serverHits).toBe(2)

      // 3) Trip cooldown again, then test agent:retryRun clears cooldown & replays failed run!
      mode = 'fail_401'
      const failedRun2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Design a clean analytics page',
        attachmentLabels: [],
        cdpAudit: false,
      })
      let err2: AgentStreamEvent | undefined
      const d2 = Date.now() + 4000
      while (Date.now() < d2) {
        err2 = events.find((e) => e.runId === failedRun2.runId && e.type === 'error')
        if (err2) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(err2).toBeDefined()
      expect(serverHits).toBe(3)

      mode = 'ok'
      const retryRes = await ipc.invoke<{
        runId: string
        cooldownCleared?: boolean
      }>(IPC_CHANNELS.AGENT_RETRY_RUN, {
        projectId: proj.id,
        runId: failedRun2.runId,
      })
      expect(retryRes.cooldownCleared).toBe(true)
      expect(retryRes.runId).toBeTruthy()

      let briefAfterRetry: AgentStreamEvent | undefined
      const d3 = Date.now() + 4000
      while (Date.now() < d3) {
        briefAfterRetry = events.find(
          (e) => e.runId === retryRes.runId && (e.type === 'brief' || e.type === 'error'),
        )
        if (briefAfterRetry) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefAfterRetry?.type, briefAfterRetry?.messageEn ?? briefAfterRetry?.message).toBe(
        'brief',
      )
      expect(briefAfterRetry?.brief?.prompt).toBe('Design a clean analytics page')
      expect(serverHits).toBe(4)

      // 4) Trip cooldown again, then updating secret via settings:setSecret also clears cooldown immediately!
      mode = 'fail_401'
      await expect(
        ipc.invoke(IPC_CHANNELS.AGENT_START_BRIEF, {
          projectId: proj.id,
          skillSlug: 'superdesign',
          prompt: 'Trigger cooldown before secret update',
        }),
      ).rejects.toThrow(/401|auth/i)
      expect(serverHits).toBe(5)

      mode = 'ok'
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:cd-test',
        plaintext: 'sk-fresh-working-key-99999',
      })
      const briefAfterSecret = await ipc.invoke<DesignBriefDraft>(IPC_CHANNELS.AGENT_START_BRIEF, {
        projectId: proj.id,
        skillSlug: 'superdesign',
        prompt: 'Immediately after secret update',
      })
      expect(briefAfterSecret.titleEn).toBe('Recovered Brief')
      expect(serverHits).toBe(6)
    } finally {
      llmServer.closeAllConnections?.()
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })
})
