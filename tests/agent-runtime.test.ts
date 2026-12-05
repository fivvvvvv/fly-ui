import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type {
  AgentStreamEvent,
  AppSettingsSnapshot,
  Artboard,
  ProjectMeta,
} from '@shared/types/domain'
import { registerIpcHandlers, type IpcRegistrar } from '@main/ipc/registerHandlers'
import { StaticPreviewServer } from '@main/preview/staticPreviewServer'
import { AppDatabase } from '@main/storage/database'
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

describe('Phase 2 BuiltInAgentProvider & DesignFlowOrchestrator', () => {
  let tempDir: string
  let dbPath: string
  let ipc: MockIpcRegistrar
  let db: AppDatabase
  let server: StaticPreviewServer
  let events: AgentStreamEvent[]

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-agent-'))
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

  it('reports runtime.phase = 2 and blocks Design Flow with MODEL_NOT_CONFIGURED without writing fake Artboards', async () => {
    const settings = await ipc.invoke<AppSettingsSnapshot>(IPC_CHANNELS.SETTINGS_GET_CONFIG)
    expect(settings.runtime.phase).toBe(2)

    const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
      name: 'No Key Guard Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const beforeArtboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
      projectId: proj.id,
    })

    const sendRes = await ipc.invoke<{ runId: string; code?: string }>(
      IPC_CHANNELS.AGENT_SEND_PROMPT,
      {
        projectId: proj.id,
        prompt: 'Design a minimalist fintech dashboard',
        attachmentLabels: [],
        cdpAudit: true,
      },
    )
    expect(sendRes.code).toBe(ERROR_CODES.MODEL_NOT_CONFIGURED)

    const missingEvent = events.find(
      (ev) => ev.runId === sendRes.runId && ev.type === 'missing_key',
    )
    expect(missingEvent).toBeDefined()
    expect(missingEvent?.errorCode).toBe(ERROR_CODES.MODEL_NOT_CONFIGURED)
    expect(missingEvent?.messageEn?.length).toBeGreaterThan(0)

    const scopedRes = await ipc.invoke<{ runId: string; code?: string }>(
      IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI,
      {
        projectId: proj.id,
        artboardId: beforeArtboards[0].id,
        loc: 'Hero.tsx:26:6',
        instruction: 'Make title bolder',
      },
    )
    expect(scopedRes.code).toBe(ERROR_CODES.MODEL_NOT_CONFIGURED)

    const afterArtboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
      projectId: proj.id,
    })
    expect(afterArtboards).toHaveLength(beforeArtboards.length)
  })

  it('executes Stage 1 bounded ReAct tool loop, emits Zod-validated DesignBriefDraft with preset quickControls, and falls back to generic 3-item quickControls for preset-less skill', async () => {
    const capturedRequests: Array<{ body: Record<string, unknown>; path: string }> = []
    let turn = 0
    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      capturedRequests.push({ body: parsed, path: req.url ?? '/' })

      turn += 1
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (turn === 1) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_skill_doc',
                      function: { name: 'read_skill_doc', arguments: '{"relativePath":"SKILL.md"}' },
                    },
                    {
                      index: 1,
                      id: 'call_bm25',
                      function: {
                        name: 'search_skill_knowledge',
                        arguments: '{"query":"fintech palette typography"}',
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      const briefJson = JSON.stringify({
        title: '高可信金融仪表盘',
        titleEn: 'High-Trust Fintech Dashboard',
        summary: '结合 ui-ux-pro-max 色板检索与瑞士排版约束',
        summaryEn: 'Combines ui-ux-pro-max palette search with Swiss typography discipline',
        accent: '#0D9488',
        direction: 'fintech',
        variantCount: 2,
        controlValues: { styleDirection: 'fintech', paletteMood: 'cobalt-precision' },
      })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: briefJson }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    })

    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:stub-arch',
        plaintext: 'sk-stub-architect-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Stub Architect',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:stub-arch',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Stage 1 Skill Project',
        mode: 'standalone',
        activeSkillSlug: 'ui-ux-pro-max',
      })

      const sendRes = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Design a restrained fintech telemetry console',
        attachmentLabels: [],
        cdpAudit: true,
      })

      // Wait for async Stage 1 brief event
      const deadline = Date.now() + 4000
      let briefEvent: AgentStreamEvent | undefined
      while (Date.now() < deadline) {
        briefEvent = events.find((e) => e.runId === sendRes.runId && e.type === 'brief')
        if (briefEvent) break
        await new Promise((r) => setTimeout(r, 20))
      }

      expect(briefEvent?.brief).toBeDefined()
      expect(briefEvent?.brief?.skillSlug).toBe('ui-ux-pro-max')
      expect(briefEvent?.brief?.confirmed).toBe(false)
      expect(briefEvent?.brief?.quickControls?.map((c) => c.key)).toEqual([
        'styleDirection',
        'paletteMood',
      ])
      expect(briefEvent?.brief?.controlValues?.paletteMood).toBe('cobalt-precision')
      expect(capturedRequests.length).toBeGreaterThanOrEqual(2)

      // Check tool results were fed back into second request
      const secondMessages = capturedRequests[1].body.messages as Array<{
        role: string
        content: string
      }>
      const toolOutputs = secondMessages.filter((m) => m.role === 'tool').map((m) => m.content)
      expect(toolOutputs.some((t) => t.includes('ui-ux-pro-max'))).toBe(true)
      expect(toolOutputs.some((t) => t.includes('ts-bm25-fallback') || t.includes('hits'))).toBe(
        true,
      )

      // Now install a third-party skill WITHOUT preset.flyui.json and verify generic 3-item fallback
      const customSkillDir = join(tempDir, 'skills', 'bare-custom-skill')
      mkdirSync(customSkillDir, { recursive: true })
      writeFileSync(
        join(customSkillDir, 'SKILL.md'),
        '---\nname: bare-custom-skill\ndescription: Minimal third-party skill without preset\n---\nAlways use crisp spacing.',
        'utf8',
      )
      await ipc.invoke(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, {
        projectId: proj.id,
        skillSlug: 'bare-custom-skill',
        inheritTokens: true,
      })

      turn = 0
      const sendRes2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Design an editorial monograph page',
        attachmentLabels: [],
        cdpAudit: true,
      })

      const deadline2 = Date.now() + 4000
      let briefEvent2: AgentStreamEvent | undefined
      while (Date.now() < deadline2) {
        briefEvent2 = events.find((e) => e.runId === sendRes2.runId && e.type === 'brief')
        if (briefEvent2) break
        await new Promise((r) => setTimeout(r, 20))
      }

      expect(briefEvent2?.brief?.skillSlug).toBe('bare-custom-skill')
      expect(briefEvent2?.brief?.quickControls).toHaveLength(3)
      expect(briefEvent2?.brief?.quickControls?.map((c) => c.type)).toEqual([
        'color-palette',
        'chips',
        'variant-count',
      ])
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('routes reference images to vision slot with architect fallback and emits bilingual notice when model rejects images', async () => {
    const requestedModels: string[] = []
    let rejectImages = false
    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        model: string
        messages: Array<{ role: string; content: unknown }>
      }
      requestedModels.push(parsed.model)

      const hasImagePart = parsed.messages.some(
        (m) => Array.isArray(m.content) && m.content.some((p) => (p as { type?: string }).type === 'image_url'),
      )

      if (hasImagePart && rejectImages) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'This model does not support image inputs' } }))
        return
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const content = hasImagePart
        ? 'Detected warm alabaster background, 1px hairline borders, cobalt #2563EB accent.'
        : JSON.stringify({
            title: '视觉参考落地页面',
            titleEn: 'Reference-Guided Landing',
            accent: '#2563EB',
            direction: 'editorial',
            variantCount: 2,
          })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    })

    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:arch-mm',
        plaintext: 'sk-arch-mm-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Architect MM',
        baseUrl: stubUrl,
        modelName: 'arch-multimodal-model',
        priority: 1,
        enabled: true,
        secretRef: 'route:arch-mm',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Vision Routing Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      // 1) Without vision route configured, image analysis falls back to architect
      const run1 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Match this visual style',
        attachmentLabels: ['ref.png'],
        attachments: [
          {
            kind: 'image',
            label: 'ref.png',
            content: '[Reference Image]',
            mimeType: 'image/png',
            dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          },
        ],
        cdpAudit: true,
      })

      const deadline1 = Date.now() + 4000
      let brief1: AgentStreamEvent | undefined
      while (Date.now() < deadline1) {
        brief1 = events.find((e) => e.runId === run1.runId && e.type === 'brief')
        if (brief1) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(requestedModels[0]).toBe('arch-multimodal-model')
      expect(brief1?.brief?.visionSummary).toContain('warm alabaster')

      // 2) Add dedicated vision route that rejects images -> emits clear bilingual notice & continues
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:vision-only',
        plaintext: 'sk-vision-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'vision',
        provider: 'openai',
        label: 'Vision Text-Only Stub',
        baseUrl: stubUrl,
        modelName: 'text-only-stub',
        priority: 1,
        enabled: true,
        secretRef: 'route:vision-only',
      })
      rejectImages = true
      requestedModels.length = 0

      const run2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Build clean pricing card',
        attachmentLabels: ['ref.png'],
        attachments: [
          {
            kind: 'image',
            label: 'ref.png',
            content: '[Reference Image]',
            mimeType: 'image/png',
            dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          },
        ],
        cdpAudit: true,
      })

      const deadline2 = Date.now() + 4000
      let brief2: AgentStreamEvent | undefined
      while (Date.now() < deadline2) {
        brief2 = events.find((e) => e.runId === run2.runId && e.type === 'brief')
        if (brief2) break
        await new Promise((r) => setTimeout(r, 20))
      }

      expect(requestedModels[0]).toBe('text-only-stub')
      const noticeEvent = events.find(
        (e) => e.runId === run2.runId && e.notice && e.notice.messageEn.toLowerCase().includes('image'),
      )
      expect(noticeEvent).toBeDefined()
      expect(brief2?.brief).toBeDefined()
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('drafts Stage 1 Design Brief using current tokens when inheriting, or new skill defaults when pendingTokenReset is true', async () => {
    const promptsSeen: string[] = []
    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      promptsSeen.push(Buffer.concat(chunks).toString('utf8'))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  title: 'Brief Plan',
                  titleEn: 'Brief Plan',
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
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:tok-test',
        plaintext: 'sk-tok-test-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Token Test Route',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:tok-test',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Token Semantics Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      await ipc.invoke(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, {
        projectId: proj.id,
        tokens: { accent: '#123456', paletteName: 'Custom Brand Blue' },
      })

      // 1) Switch skill with inheritTokens: true -> tokens.json injected, brief uses #123456
      await ipc.invoke(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, {
        projectId: proj.id,
        skillSlug: 'frontend-design',
        inheritTokens: true,
      })
      const runInherit = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Create product showcase',
        attachmentLabels: [],
        cdpAudit: true,
      })
      const deadline1 = Date.now() + 4000
      let briefInherit: AgentStreamEvent | undefined
      while (Date.now() < deadline1) {
        briefInherit = events.find((e) => e.runId === runInherit.runId && e.type === 'brief')
        if (briefInherit) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(promptsSeen[0]).toContain('#123456')
      expect(briefInherit?.brief?.tokenPlan?.mode).toBe('inherit')
      expect(briefInherit?.brief?.accent).toBe('#123456')

      // 2) Switch skill with inheritTokens: false -> pendingTokenReset=true -> brief drafted with new skill default (#0D9488 for ui-ux-pro-max)
      await ipc.invoke(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, {
        projectId: proj.id,
        skillSlug: 'ui-ux-pro-max',
        inheritTokens: false,
      })
      const runReset = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Create wellness portal',
        attachmentLabels: [],
        cdpAudit: true,
      })
      const deadline2 = Date.now() + 4000
      let briefReset: AgentStreamEvent | undefined
      while (Date.now() < deadline2) {
        briefReset = events.find((e) => e.runId === runReset.runId && e.type === 'brief')
        if (briefReset) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefReset?.brief?.tokenPlan?.mode).toBe('reset')
      expect(briefReset?.brief?.accent).toBe('#0D9488')

      // Existing tokens.json on disk is STILL #123456 until Stage 2 confirmation!
      const diskTokensBeforeConfirm = JSON.parse(
        readFileSync(join(proj.rootPath, '.fly-ui', 'tokens.json'), 'utf8'),
      ) as { accent: string }
      expect(diskTokensBeforeConfirm.accent).toBe('#123456')
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('executes Stage 2 via confirmBrief and fastSkip, writes self-contained HTML via write_artboard_files, places non-overlapping Artboards with Variant parentId, and commits pendingTokenReset', async () => {
    const buildSelfContainedHtml = (heading: string, isDark = false) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${heading}</title>
  <style>
    :root { --proj-accent: #0D9488; --proj-radius: 8px; --proj-font: 'Inter', sans-serif; }
    body { margin: 0; background: ${isDark ? '#111215' : '#FAF9F6'}; color: ${isDark ? '#F4F4F5' : '#141413'}; font-family: var(--proj-font); }
    .btn { background: var(--proj-accent); border-radius: var(--proj-radius); color: #fff; padding: 10px 16px; }
  </style>
</head>
<body>
  <main>
    <svg width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="var(--proj-accent)" /></svg>
    <h1 data-fly-loc="Hero.tsx:10:4" data-el-kind="text"><span class="editable-text">${heading}</span></h1>
    <button class="btn" data-fly-loc="Hero.tsx:12:4" data-el-kind="button"><span class="editable-text">Get Started</span></button>
  </main>
</body>
</html>`

    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const bodyStr = Buffer.concat(chunks).toString('utf8')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      if (bodyStr.includes('Stage 1 Design Brief Planner')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: '健康管理矩阵',
                    titleEn: 'Wellness Matrix',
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
        return
      }

      // Stage 2: use write_artboard_files tool call on first Stage 2 turn, then confirm stop
      if (!bodyStr.includes('"role":"tool"')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_write_ab',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          files: [
                            {
                              relativePath: 'artboards/gen-1/index.html',
                              title: '首页 Daylight',
                              titleEn: 'Landing Daylight',
                              themeMode: 'light',
                              content: `${buildSelfContainedHtml('Daylight Wellness', false)}<script src="https://evil.cdn/x.js"></script>`,
                            },
                            {
                              relativePath: 'artboards/gen-2/index.html',
                              title: '暗房 Variant',
                              titleEn: 'Darkroom Variant',
                              variantLabel: 'Variant',
                              themeMode: 'dark',
                              content: buildSelfContainedHtml('Darkroom Wellness', true),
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
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  summary: '已生成 2 个自包含 Artboard',
                  summaryEn: 'Generated 2 self-contained Artboards',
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

    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:stage2',
        plaintext: 'sk-stage2-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Stage 2 Architect',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:stage2',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Stage 2 Gen Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      await ipc.invoke(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, {
        projectId: proj.id,
        skillSlug: 'ui-ux-pro-max',
        inheritTokens: false,
      })

      const sendRes = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Build wellness landing with darkroom variant',
        attachmentLabels: [],
        cdpAudit: true,
      })

      let briefEv: AgentStreamEvent | undefined
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        briefEv = events.find((e) => e.runId === sendRes.runId && e.type === 'brief')
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefEv?.brief).toBeDefined()

      const confirmRes = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: proj.id,
        accent: '#0D9488',
        direction: 'editorial',
        variantCount: 2,
        fastSkip: false,
      })

      let completeEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 4000
      while (Date.now() < d2) {
        completeEv = events.find((e) => e.runId === confirmRes.runId && e.type === 'complete')
        if (completeEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(completeEv).toBeDefined()
      expect(completeEv?.pendingTokenReset).toBe(false)

      const updatedMeta = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_GET_META, {
        projectId: proj.id,
      })
      expect(updatedMeta.pendingTokenReset).toBe(false)
      expect(updatedMeta.tokens.accent).toBe('#0D9488')
      expect(updatedMeta.tokens.sourceSkillSlug).toBe('ui-ux-pro-max')

      const artboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      expect(artboards).toHaveLength(5) // 3 initial + 2 newly generated
      const genPrimary = artboards[3]
      const genVariant = artboards[4]
      expect(genPrimary.parentId).toBeNull()
      expect(genVariant.parentId).toBe(genPrimary.id)
      // Non-overlapping coordinates
      expect(genVariant.x).toBeGreaterThanOrEqual(genPrimary.x + genPrimary.width)
      expect(genPrimary.y).toBeGreaterThanOrEqual(artboards[0].y + artboards[0].height)

      // External scripts stripped and preview server serves real HTML
      const previewRes = await fetch(`${server.getBaseUrl()}${genPrimary.previewPath}`)
      expect(previewRes.status).toBe(200)
      const servedHtml = await previewRes.text()
      expect(servedHtml).toContain('Daylight Wellness')
      expect(servedHtml).toContain('--proj-accent')
      expect(servedHtml).toContain('data-fly-loc=')
      expect(servedHtml).not.toContain('https://evil.cdn')

      // Test fastSkip: skips Stage 1 pause and completes Stage 2 directly
      const fastRes = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Fast skip quick analytics panel',
        attachmentLabels: [],
        cdpAudit: true,
        fastSkip: true,
      })
      let fastComplete: AgentStreamEvent | undefined
      const d3 = Date.now() + 4000
      while (Date.now() < d3) {
        fastComplete = events.find((e) => e.runId === fastRes.runId && e.type === 'complete')
        if (fastComplete) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(fastComplete).toBeDefined()
      expect(events.some((e) => e.runId === fastRes.runId && e.type === 'brief')).toBe(false)
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('supports iterate mode and canvas:selectAreaForAI with immutable pre-edit HTML Snapshot capture and exact HTML rollback', async () => {
    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const html = `<!DOCTYPE html><html><head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head><body><h1 data-fly-loc="Hero.tsx:26:6"><span class="editable-text">ITERATED_HEADLINE_V2</span></h1></body></html>`
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  artboards: [
                    {
                      title: '迭代后画框',
                      titleEn: 'Iterated Artboard',
                      themeMode: 'light',
                      html,
                    },
                  ],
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
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:iter',
        plaintext: 'sk-iter-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Iterate Architect',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:iter',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Iterate Snapshot Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      const beforeList = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const targetAb = beforeList[0]
      const originalHtml = readFileSync(
        join(proj.rootPath, 'artboards', targetAb.id, 'index.html'),
        'utf8',
      )
      const originalSnapCount = targetAb.snapshots.length

      // Run scoped AI edit on targetAb
      const scopedRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: targetAb.id,
        loc: 'Hero.tsx:26:6',
        instruction: 'Update headline to ITERATED_HEADLINE_V2',
      })

      let completeEv: AgentStreamEvent | undefined
      const d = Date.now() + 4000
      while (Date.now() < d) {
        completeEv = events.find((e) => e.runId === scopedRun.runId && e.type === 'complete')
        if (completeEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(completeEv).toBeDefined()

      const afterList = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      expect(afterList).toHaveLength(beforeList.length) // updated in-place, not duplicated
      const updatedAb = afterList.find((a) => a.id === targetAb.id)!
      expect(updatedAb.snapshots.length).toBeGreaterThanOrEqual(originalSnapCount + 2)

      const updatedHtmlOnDisk = readFileSync(
        join(proj.rootPath, 'artboards', targetAb.id, 'index.html'),
        'utf8',
      )
      expect(updatedHtmlOnDisk).toContain('ITERATED_HEADLINE_V2')

      // Find the pre-edit snapshot and rollback to it -> exact original HTML restored on disk & preview!
      const preEditSnap = updatedAb.snapshots.find((s) => s.reason === 'Pre-edit Snapshot')
      expect(preEditSnap).toBeDefined()

      const rolled = await ipc.invoke<Artboard>(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, {
        projectId: proj.id,
        artboardId: targetAb.id,
        snapshotId: preEditSnap!.id,
      })
      expect(rolled.activeSnapshotId).toBe(preEditSnap!.id)
      const restoredHtmlOnDisk = readFileSync(
        join(proj.rootPath, 'artboards', targetAb.id, 'index.html'),
        'utf8',
      )
      expect(restoredHtmlOnDisk).toBe(originalHtml)

      const previewAfterRollback = await fetch(`${server.getBaseUrl()}${targetAb.previewPath}`)
      expect(await previewAfterRollback.text()).not.toContain('ITERATED_HEADLINE_V2')
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('aborts in-flight LLM stream & child process on agent:cancelRun with zero disk mutation and persists failover/permission/session history across restart', async () => {
    let stubPhase: 'slow_stream' | 'l2_and_failover' = 'slow_stream'
    let primaryHits = 0
    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const bodyStr = Buffer.concat(chunks).toString('utf8')

      if (stubPhase === 'slow_stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"title":"Partial' } }] })}\n\n`)
        // Hold stream open until client aborts
        req.on('close', () => {
          try {
            res.end()
          } catch {
            // ignore
          }
        })
        return
      }

      // Primary route key triggers 429; backup route succeeds and triggers L2 tool call once
      const auth = req.headers.authorization ?? ''
      if (auth.includes('sk-primary-429')) {
        primaryHits += 1
        res.writeHead(429, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Rate limited' } }))
        return
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (!bodyStr.includes('"role":"tool"')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_l2_cmd',
                      function: {
                        name: 'run_sandbox_command',
                        arguments: JSON.stringify({
                          command: process.execPath,
                          args: ['-e', 'console.log("L2_SANDBOX_OK")'],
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
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  title: '容灾与审批完成',
                  titleEn: 'Failover & L2 Approved Brief',
                  accent: '#2563EB',
                  direction: 'editorial',
                  variantCount: 1,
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

    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:primary-429',
        plaintext: 'sk-primary-429-secret',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Primary 429',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:primary-429',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Abort & Session Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      const tokensBefore = readFileSync(join(proj.rootPath, '.fly-ui', 'tokens.json'), 'utf8')
      const artboardsBefore = readFileSync(
        join(proj.rootPath, '.fly-ui', 'artboards.json'),
        'utf8',
      )

      // 1) Abort mid-SSE-stream on confirmBrief -> cancels cleanly & leaves tokens.json/artboards.json intact
      const abortRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: 'brief-abort',
        projectId: proj.id,
        accent: '#EA580C',
        direction: 'hardware',
        variantCount: 2,
        fastSkip: false,
      })
      await new Promise((r) => setTimeout(r, 80))
      const cancelRes = await ipc.invoke<{ cancelled: boolean }>(IPC_CHANNELS.AGENT_CANCEL_RUN, {
        runId: abortRun.runId,
      })
      expect(cancelRes.cancelled).toBe(true)
      expect(events.some((e) => e.runId === abortRun.runId && e.type === 'cancelled')).toBe(true)
      expect(readFileSync(join(proj.rootPath, '.fly-ui', 'tokens.json'), 'utf8')).toBe(tokensBefore)
      expect(readFileSync(join(proj.rootPath, '.fly-ui', 'artboards.json'), 'utf8')).toBe(
        artboardsBefore,
      )

      // 2) Add backup route + test 429 failover + L2 Permission Prompt inside ReAct loop + session persistence
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:backup-ok',
        plaintext: 'sk-backup-ok-secret',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Backup OK',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1-mini',
        priority: 2,
        enabled: true,
        secretRef: 'route:backup-ok',
      })
      stubPhase = 'l2_and_failover'

      const runOk = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Inspect workspace via sandbox and plan brief',
        attachmentLabels: [],
        cdpAudit: true,
      })

      // Wait for L2 permission_request
      let permEvent: AgentStreamEvent | undefined
      const dPerm = Date.now() + 5000
      while (Date.now() < dPerm) {
        permEvent = events.find(
          (e) => e.runId === runOk.runId && e.type === 'permission_request',
        )
        if (permEvent) break
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(permEvent?.permissionRequest).toBeDefined()
      expect(primaryHits).toBeGreaterThanOrEqual(1)
      expect(events.some((e) => e.runId === runOk.runId && e.type === 'failover')).toBe(true)

      await ipc.invoke(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, {
        runId: runOk.runId,
        requestId: permEvent!.permissionRequest!.requestId,
        decision: 'allow-once',
      })

      let briefEv: AgentStreamEvent | undefined
      const dBrief = Date.now() + 5000
      while (Date.now() < dBrief) {
        briefEv = events.find((e) => e.runId === runOk.runId && e.type === 'brief')
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(briefEv?.brief?.titleEn).toBe('Failover & L2 Approved Brief')

      // Simulate restart & check session restoration via agent:getSession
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
        env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
        encryptionAvailable: true,
      })

      try {
        const restoredSession = await restartedIpc.invoke<{
          messages: Array<{ role: string; text: string }>
          briefDraft: { titleEn?: string } | null
        }>(IPC_CHANNELS.AGENT_GET_SESSION, { projectId: proj.id })

        expect(restoredSession).not.toBeNull()
        expect(restoredSession.briefDraft?.titleEn).toBe('Failover & L2 Approved Brief')
        expect(restoredSession.messages.some((m) => m.role === 'user')).toBe(true)
        expect(restoredSession.messages.some((m) => m.role === 'failover')).toBe(true)
        expect(restoredSession.messages.some((m) => m.role === 'permission')).toBe(true)
      } finally {
        await restartedServer.stop()
        restartedDb.close()
        db = new AppDatabase({ dbPath: ':memory:', defaultTheme: 'obsidian' })
        server = new StaticPreviewServer()
      }
    } finally {
      if (stubServer.listening) {
        await new Promise<void>((r) => stubServer.close(() => r()))
      }
    }
  })

  it('rejects Stage 2 raw plain-text <html> fallback without write_artboard_files tool or Stage2OutputSchema JSON', async () => {
    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const sysMsg = body.messages?.find((m) => m.role === 'system')?.content ?? ''
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: 'Strict JSON Brief',
                    titleEn: 'Strict JSON Brief',
                    accent: '#2563EB',
                    direction: 'editorial',
                    variantCount: 1,
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else {
        // Raw plain-text HTML without tool call or Stage2OutputSchema JSON
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: '<!DOCTYPE html><html><body><h1>RAW_TEXT_SHOULD_FAIL</h1></body></html>',
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:strict-stage2',
        plaintext: 'sk-strict-stage2',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Strict Architect',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:strict-stage2',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Strict Stage2 Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      const beforeArtboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })

      const run = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Strict Stage 2 test',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
      })

      let errorEv: AgentStreamEvent | undefined
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        errorEv = events.find((e) => e.runId === run.runId && e.type === 'error')
        if (errorEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(errorEv).toBeDefined()
      expect(events.some((e) => e.runId === run.runId && e.type === 'complete')).toBe(false)

      const afterArtboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      expect(afterArtboards).toHaveLength(beforeArtboards.length)
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('routes scoped AI rewrite (selectAreaForAI) to the fast Model Slot when configured and falls back to architect when not', async () => {
    const modelsCalled: string[] = []
    const stubServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string }
      if (body.model) modelsCalled.push(body.model)

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const html = `<!DOCTYPE html><html><head><style>:root{--proj-accent:#2563EB;--proj-radius:10px;--proj-font:sans-serif;}</style></head><body><h1 data-fly-loc="Hero.tsx:26:6"><span class="editable-text">FAST_SLOT_UPDATED</span></h1></body></html>`
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  artboards: [
                    {
                      title: 'Fast Slot Artboard',
                      titleEn: 'Fast Slot Artboard',
                      themeMode: 'light',
                      html,
                    },
                  ],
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
    await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', () => r()))
    const addr = stubServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:arch-slot',
        plaintext: 'sk-arch-slot',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Architect Route',
        baseUrl: stubUrl,
        modelName: 'architect-model-id',
        priority: 1,
        enabled: true,
        secretRef: 'route:arch-slot',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Fast Slot Routing Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      const artboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })

      // 1) Without a fast route -> falls back to architect
      const fallbackRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: artboards[0].id,
        loc: 'Hero.tsx:26:6',
        instruction: 'Fallback to architect',
      })
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        if (events.some((e) => e.runId === fallbackRun.runId && e.type === 'complete')) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(modelsCalled).toEqual(['architect-model-id'])

      // 2) With a fast route configured -> prefers fast slot
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:fast-slot',
        plaintext: 'sk-fast-slot',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'fast',
        provider: 'openai',
        label: 'Fast Route',
        baseUrl: stubUrl,
        modelName: 'fast-model-id',
        priority: 1,
        enabled: true,
        secretRef: 'route:fast-slot',
      })

      modelsCalled.length = 0
      const fastRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: artboards[0].id,
        loc: 'Hero.tsx:26:6',
        instruction: 'Use fast slot',
      })
      const d2 = Date.now() + 4000
      while (Date.now() < d2) {
        if (events.some((e) => e.runId === fastRun.runId && e.type === 'complete')) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(modelsCalled).toEqual(['fast-model-id'])
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('wires configurable pythonMirrorUrl preference into DesignFlowOrchestrator search_skill_knowledge without hanging offline', async () => {
    let mirrorManifestHits = 0
    const mirrorServer: Server = createServer((req, res) => {
      if (req.url === '/manifest.json') {
        mirrorManifestHits += 1
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Mirror offline in test' }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((r) => mirrorServer.listen(0, '127.0.0.1', () => r()))
    const mirrorAddr = mirrorServer.address() as { port: number }
    const mirrorBaseUrl = `http://127.0.0.1:${mirrorAddr.port}`

    let stage1Turn = 0
    const llmServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const hasToolReply = body.messages?.some((m) => m.role === 'tool')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (!hasToolReply) {
        stage1Turn += 1
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_search_${stage1Turn}`,
                      function: {
                        name: 'search_skill_knowledge',
                        arguments: JSON.stringify({ query: 'swiss editorial', limit: 2 }),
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
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: 'Mirror Check Brief',
                    titleEn: 'Mirror Check Brief',
                    accent: '#2563EB',
                    direction: 'editorial',
                    variantCount: 1,
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()))
    const llmAddr = llmServer.address() as { port: number }
    const llmUrl = `http://127.0.0.1:${llmAddr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:mirror-test',
        plaintext: 'sk-mirror-test',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Mirror Test Architect',
        baseUrl: llmUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:mirror-test',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Mirror Config Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      // 1) Unconfigured mirror -> autoInstallPython=false -> zero network hits, immediate TS BM25
      const r1 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Check unconfigured mirror',
        attachmentLabels: [],
        cdpAudit: false,
      })
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        if (events.some((e) => e.runId === r1.runId && e.type === 'brief')) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(mirrorManifestHits).toBe(0)

      // 2) Configured pythonMirrorUrl -> attempts autoInstallPython against mirror, falls back cleanly to TS BM25
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, {
        pythonMirrorUrl: mirrorBaseUrl,
      })
      const r2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Check configured mirror',
        attachmentLabels: [],
        cdpAudit: false,
      })
      let r2Brief: AgentStreamEvent | undefined
      const d2 = Date.now() + 4000
      while (Date.now() < d2) {
        r2Brief = events.find((e) => e.runId === r2.runId && e.type === 'brief')
        if (r2Brief) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(r2Brief).toBeDefined()
      expect(mirrorManifestHits).toBe(1)
    } finally {
      await new Promise<void>((r) => mirrorServer.close(() => r()))
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })
})
