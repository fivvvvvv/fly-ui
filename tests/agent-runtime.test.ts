import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import {
  assembleArtboardItem,
  parseWriteArtboardFilesToolArgs,
  validateArtboardPreflight,
} from '@main/agent/artifactAssembler'
import { Stage1BriefPayloadSchema } from '@main/agent/schemas'
import {
  DEFAULT_PROJECT_TOKENS,
  ERROR_CODES,
  MAX_PERSISTED_THINKING_BYTES,
} from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type {
  AgentSessionSnapshot,
  AgentStreamEvent,
  AppSettingsSnapshot,
  Artboard,
  DesignBriefDraft,
  ProjectMeta,
} from '@shared/types/domain'
import { DEMO_PROJECT_ID } from '@main/demo/demoProject'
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
    expect(beforeArtboards).toEqual([])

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

    const demoArtboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
      projectId: DEMO_PROJECT_ID,
    })
    const scopedRes = await ipc.invoke<{ runId: string; code?: string }>(
      IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI,
      {
        projectId: DEMO_PROJECT_ID,
        artboardId: demoArtboards[0].id,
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
      expect(artboards).toHaveLength(2) // clean project + 2 newly generated
      const genPrimary = artboards[0]
      const genVariant = artboards[1]
      expect(genPrimary.parentId).toBeNull()
      expect(genVariant.parentId).toBe(genPrimary.id)
      // Non-overlapping coordinates
      expect(genVariant.x).toBeGreaterThanOrEqual(genPrimary.x + genPrimary.width)
      expect(genPrimary.y).toBe(40)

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

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_OPEN, {
        projectId: DEMO_PROJECT_ID,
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

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_OPEN, {
        projectId: DEMO_PROJECT_ID,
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

  it('orchestrates multi-file app-runtime generation via Design Brief, fills missing runtime template scaffolds with Project Tokens & Asset Pipeline sanitization, and preserves pre-edit CAS tree snapshots on iterate', async () => {
    const capturedPrompts: string[] = []
    let stage2CallCount = 0

    const llmServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const sysMsg = body.messages?.find((m) => m.role === 'system')?.content ?? ''
      const hasToolReply = body.messages?.some((m) => m.role === 'tool')
      capturedPrompts.push(sysMsg)

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: '多文件控制台简报',
                    titleEn: 'Multi-file Console Brief',
                    accent: '#0D9488',
                    direction: 'hardware',
                    variantCount: 2,
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else if (!hasToolReply) {
        stage2CallCount += 1
        const isIter = sysMsg.includes('ITERATE MODE')
        const artboardsPayload = isIter
          ? [
              {
                title: '主控制台 v1',
                titleEn: 'Primary Console v1',
                themeMode: 'light',
                artifactTier: 'app-runtime',
                files: {
                  'src/App.tsx': `import { Activity } from 'lucide-react'\nexport default function App() {\n  return <main className="p-6"><Activity className="w-5 h-5" /><h1 data-fly-loc="App.tsx:3:10" data-el-kind="text"><span className="editable-text">ITERATED_REACT_V2</span></h1></main>\n}`,
                },
              },
            ]
          : [
              {
                title: '多文件控制台 v1',
                titleEn: 'Multi-file Console v1',
                themeMode: 'light',
                artifactTier: 'app-runtime',
                files: {
                  'src/components/MetricCard.tsx': `export function MetricCard({ label }: { label: string }) {\n  return <div className="rounded-lg border p-3">{label}</div>\n}`,
                  'src/App.tsx': `import { Sparkles } from 'lucide-react'\nimport { MetricCard } from './components/MetricCard'\nexport default function App() {\n  return (\n    <main className="p-6" style={{ backgroundImage: "url('https://evil.example.com/bg.png')" }}>\n      <Sparkles className="w-5 h-5" />\n      <h1 data-fly-loc="App.tsx:7:6" data-el-kind="text"><span className="editable-text">INITIAL_REACT_V1</span></h1>\n      <img src="https://evil.example.com/hero.jpg" alt="Hero Banner" width={320} height={180} />\n      <MetricCard label="Latency 12ms" />\n    </main>\n  )\n}`,
                },
              },
              {
                title: '多文件控制台 Variant v2',
                titleEn: 'Multi-file Console Variant v2',
                variantLabel: 'Variant',
                themeMode: 'dark',
                artifactTier: 'app-runtime',
                files: {
                  'src/App.tsx': `import { Terminal } from 'lucide-react'\nexport default function App() {\n  return <main className="p-6 bg-slate-950 text-white"><Terminal className="w-5 h-5" /><h1>DARK_REACT_VARIANT</h1></main>\n}`,
                },
              },
            ]

        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_write_${stage2CallCount}`,
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({ artboards: artboardsPayload }),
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
                    summary: '已完成多文件 React + Tailwind 生成',
                    summaryEn: 'Generated multi-file React + Tailwind artboards',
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
    const addr = llmServer.address() as { port: number }
    const llmUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:app-runtime-arch',
        plaintext: 'sk-app-runtime-arch',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'App Runtime Architect',
        baseUrl: llmUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:app-runtime-arch',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'App Runtime Flow Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      const sendRes = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Build an offline React + Tailwind telemetry console',
        attachmentLabels: [],
        cdpAudit: false,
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
        direction: 'hardware',
        variantCount: 2,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })

      let completeEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 6000
      while (Date.now() < d2) {
        completeEv = events.find((e) => e.runId === confirmRes.runId && e.type === 'complete')
        if (completeEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(completeEv).toBeDefined()

      const artboards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const created = artboards.filter((a) => a.id.startsWith('ab-gen-'))
      expect(created).toHaveLength(2)
      expect(created[0].artifactTier).toBe('app-runtime')
      expect(created[1].artifactTier).toBe('app-runtime')
      expect(created[1].parentId).toBe(created[0].id)

      const abDir = join(proj.rootPath, 'artboards', created[0].id)
      expect(existsSync(join(abDir, 'index.html'))).toBe(true)
      expect(existsSync(join(abDir, 'src', 'main.tsx'))).toBe(true)
      expect(existsSync(join(abDir, 'src', 'index.css'))).toBe(true)
      expect(existsSync(join(abDir, 'src', 'components', 'MetricCard.tsx'))).toBe(true)

      const indexCss = readFileSync(join(abDir, 'src', 'index.css'), 'utf8')
      expect(indexCss).toContain('@import "tailwindcss" source("../")')
      expect(indexCss).toContain('--proj-accent: #0D9488')

      const appTsx = readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')
      expect(appTsx).not.toContain('evil.example.com')
      expect(appTsx).toContain('data:image/svg+xml')

      const previewRes = await fetch(`${server.getBaseUrl()}${created[0].previewPath}`)
      expect(previewRes.status).toBe(200)
      const previewHtml = await previewRes.text()
      expect(previewHtml).toContain('data-fly-bridge')

      // Iterate on the multi-file app-runtime artboard
      const iterRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Update telemetry heading to v2',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'app-runtime',
        targetMode: 'iterate',
        targetArtboardId: created[0].id,
      })

      let iterComplete: AgentStreamEvent | undefined
      const d3 = Date.now() + 6000
      while (Date.now() < d3) {
        iterComplete = events.find((e) => e.runId === iterRun.runId && e.type === 'complete')
        if (iterComplete) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(iterComplete).toBeDefined()
      // Verify iterate prompt received multi-file source context (MetricCard & App.tsx)
      const iterSysPrompt = capturedPrompts.find((p) => p.includes('ITERATE MODE')) ?? ''
      expect(iterSysPrompt).toContain('MetricCard.tsx')
      expect(iterSysPrompt).toContain('INITIAL_REACT_V1')

      const afterIterBoards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const iterated = afterIterBoards.find((a) => a.id === created[0].id)!
      expect(iterated.snapshots.length).toBeGreaterThanOrEqual(3)
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('ITERATED_REACT_V2')

      // Rollback to pre-edit snapshot restores original multi-file tree including MetricCard.tsx
      const preSnap = iterated.snapshots.find((s) => s.reason === 'Pre-edit Snapshot')!
      expect(preSnap).toBeDefined()
      await ipc.invoke(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, {
        projectId: proj.id,
        artboardId: iterated.id,
        snapshotId: preSnap.id,
      })
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('INITIAL_REACT_V1')
      expect(existsSync(join(abDir, 'src', 'components', 'MetricCard.tsx'))).toBe(true)
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('rejects path traversal and absolute paths in Stage 2 multi-file output and rolls back full directory atomically on agent:cancelRun', async () => {
    const outsideProbePath = join(tempDir, 'escaped-outside.txt')
    let scenario: 'traversal' | 'abs' | 'valid_app' | 'slow_iterate' = 'traversal'

    const llmServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const sysMsg = body.messages?.find((m) => m.role === 'system')?.content ?? ''
      const hasToolReply = body.messages?.some((m) => m.role === 'tool')

      if (scenario === 'slow_iterate' && !sysMsg.includes('Stage 1')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: '{"summary":"partial',
                },
              },
            ],
          })}\n\n`,
        )
        req.on('close', () => {
          try {
            res.end()
          } catch {
            // ignore
          }
        })
        return
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sysMsg.includes('Stage 1')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: 'Security & Cancel Brief',
                    titleEn: 'Security & Cancel Brief',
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
      } else if (scenario === 'traversal') {
        const badPayload = {
          artboards: [
            {
              title: 'Bad Traversal',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                '../escaped-outside.txt': 'SHOULD_NEVER_EXIST',
                'src/App.tsx': 'export default function App() { return <div>bad</div> }',
              },
            },
          ],
        }
        if (!hasToolReply) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_bad_trav',
                        function: {
                          name: 'write_artboard_files',
                          arguments: JSON.stringify(badPayload),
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
                  delta: { content: JSON.stringify(badPayload) },
                  finish_reason: 'stop',
                },
              ],
            })}\n\n`,
          )
        }
      } else if (scenario === 'abs') {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    artboards: [
                      {
                        title: 'Bad Absolute',
                        themeMode: 'light',
                        artifactTier: 'app-runtime',
                        files: {
                          '/tmp/evil-absolute.tsx': 'export default () => null',
                        },
                      },
                    ],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else if (!hasToolReply) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_good_app',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: 'Base App v1',
                              titleEn: 'Base App v1',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/components/Panel.tsx': 'export const Panel = () => <div />',
                                'src/App.tsx': 'export default function App() { return <main>BASE_V1</main> }',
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
          })}\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: { content: JSON.stringify({ summary: 'Base created' }) },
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
    const addr = llmServer.address() as { port: number }
    const llmUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:sec-arch',
        plaintext: 'sk-sec-arch',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Sec Architect',
        baseUrl: llmUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:sec-arch',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Security Rollback Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      const initialBoards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })

      // 1) Traversal path blocked
      scenario = 'traversal'
      const travRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Attempt traversal path',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'app-runtime',
      })
      let travErr: AgentStreamEvent | undefined
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        travErr = events.find((e) => e.runId === travRun.runId && e.type === 'error')
        if (travErr) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(travErr).toBeDefined()
      expect(existsSync(outsideProbePath)).toBe(false)

      // 2) Absolute path blocked
      scenario = 'abs'
      const absRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Attempt absolute path',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'app-runtime',
      })
      let absErr: AgentStreamEvent | undefined
      const d2 = Date.now() + 4000
      while (Date.now() < d2) {
        absErr = events.find((e) => e.runId === absRun.runId && e.type === 'error')
        if (absErr) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(absErr).toBeDefined()
      expect(
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id }),
      ).toHaveLength(initialBoards.length)

      // 3) Create valid multi-file app-runtime artboard, then cancel mid-iteration
      scenario = 'valid_app'
      const baseRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Create valid base multi-file app',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'app-runtime',
      })
      const d3 = Date.now() + 5000
      while (Date.now() < d3) {
        if (events.some((e) => e.runId === baseRun.runId && e.type === 'complete')) break
        await new Promise((r) => setTimeout(r, 20))
      }
      const afterBase = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: proj.id,
      })
      const targetBoard = afterBase.find((a) => a.id.startsWith('ab-gen-'))!
      const targetDir = join(proj.rootPath, 'artboards', targetBoard.id)
      const tokensBeforeCancel = readFileSync(join(proj.rootPath, '.fly-ui', 'tokens.json'), 'utf8')
      const snapshotsBeforeCancel = readFileSync(
        join(proj.rootPath, '.fly-ui', 'snapshots', 'index.json'),
        'utf8',
      )

      scenario = 'slow_iterate'
      const cancelRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Slow iterate to cancel',
        attachmentLabels: [],
        cdpAudit: false,
        fastSkip: true,
        artifactEngine: 'app-runtime',
        targetMode: 'iterate',
        targetArtboardId: targetBoard.id,
      })
      await new Promise((r) => setTimeout(r, 140))
      const cancelRes = await ipc.invoke<{ cancelled: boolean }>(IPC_CHANNELS.AGENT_CANCEL_RUN, {
        runId: cancelRun.runId,
      })
      expect(cancelRes.cancelled).toBe(true)
      await new Promise((r) => setTimeout(r, 150))

      expect(events.some((e) => e.runId === cancelRun.runId && e.type === 'cancelled')).toBe(true)
      expect(readFileSync(join(targetDir, 'src', 'App.tsx'), 'utf8')).toContain('BASE_V1')
      expect(readFileSync(join(proj.rootPath, '.fly-ui', 'tokens.json'), 'utf8')).toBe(
        tokensBeforeCancel,
      )
      expect(readFileSync(join(proj.rootPath, '.fly-ui', 'snapshots', 'index.json'), 'utf8')).toBe(
        snapshotsBeforeCancel,
      )
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('defaults Design Brief artifactEngine to app-runtime for Mounted React Repos without polluting repo src/ and supports source-tree multi-file generation', async () => {
    const repoDir = join(tempDir, 'sample-react-repo')
    mkdirSync(join(repoDir, 'src'), { recursive: true })
    writeFileSync(
      join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'sample-react-repo',
        dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
        devDependencies: { vite: '^6.0.0' },
        scripts: { dev: 'vite' },
      }),
      'utf8',
    )
    const originalRepoApp = 'export function BusinessApp() { return <div>UNTAMPERED_REPO_SRC</div> }\n'
    writeFileSync(join(repoDir, 'src', 'App.tsx'), originalRepoApp, 'utf8')
    writeFileSync(
      join(repoDir, 'src', 'index.css'),
      ':root { --brand-primary: #0D9488; }\n',
      'utf8',
    )

    const llmServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const sysMsg = body.messages?.find((m) => m.role === 'system')?.content ?? ''
      const hasToolReply = body.messages?.some((m) => m.role === 'tool')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sysMsg.includes('Stage 1')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: 'Native & Repo Brief',
                    titleEn: 'Native & Repo Brief',
                    accent: '#0D9488',
                    direction: 'minimal',
                    variantCount: 1,
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else if (!hasToolReply) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_source_tree',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: 'SwiftUI 音频卡片',
                              titleEn: 'SwiftUI Audio Card',
                              themeMode: 'dark',
                              artifactTier: 'source-tree',
                              files: {
                                'Sources/AudioCardView.swift':
                                  'import SwiftUI\nstruct AudioCardView: View { var body: some View { Text("Studio") } }\n',
                                'README.md': '# SwiftUI Audio Spec\n- Zero external deps\n',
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
          })}\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: { content: JSON.stringify({ summary: 'Generated source-tree files' }) },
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
    const addr = llmServer.address() as { port: number }
    const llmUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:repo-arch',
        plaintext: 'sk-repo-arch',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Repo Architect',
        baseUrl: llmUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:repo-arch',
      })

      const mounted = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_MOUNT_REPO, {
        repoPath: repoDir,
        activeSkillSlug: 'superdesign',
        addToGitignore: true,
      })

      const briefRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: mounted.id,
        prompt: 'Generate native SwiftUI spec or React widget',
        attachmentLabels: [],
        cdpAudit: false,
      })
      let briefEv: AgentStreamEvent | undefined
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        briefEv = events.find((e) => e.runId === briefRun.runId && e.type === 'brief')
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefEv?.brief?.artifactEngine).toBe('app-runtime')

      const confirmRes = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: mounted.id,
        accent: '#0D9488',
        direction: 'minimal',
        variantCount: 1,
        fastSkip: false,
        artifactEngine: 'auto',
      })
      const d2 = Date.now() + 5000
      while (Date.now() < d2) {
        if (events.some((e) => e.runId === confirmRes.runId && e.type === 'complete')) break
        await new Promise((r) => setTimeout(r, 20))
      }

      const boards = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
        projectId: mounted.id,
      })
      expect(boards).toHaveLength(1)
      expect(boards[0].artifactTier).toBe('source-tree')
      expect(
        existsSync(join(repoDir, '.fly-ui', 'artboards', boards[0].id, 'Sources', 'AudioCardView.swift')),
      ).toBe(true)
      expect(readFileSync(join(repoDir, 'src', 'App.tsx'), 'utf8')).toBe(originalRepoApp)

      const previewRes = await fetch(`${server.getBaseUrl()}${boards[0].previewPath}`)
      expect(previewRes.status).toBe(200)
      const html = await previewRes.text()
      expect(html).toContain('data-fly-source-tree="true"')
      expect(html).toContain('Sources/AudioCardView.swift')
      expect(html).toContain('README.md')
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('normalizes verbose real-LLM Stage 1 Brief payloads (>80-char direction, 3-digit hex, string variantCount) and tolerates object-map / JSON-stringified Stage 2 tool args without weakening traversal guards', () => {
    const longDirection =
      'Warm minimalist Swiss editorial pour-over coffee landing with restrained dark roast accent, crisp hairline grid dividers, and calm vertical breathing room'
    expect(longDirection.length).toBeGreaterThan(80)

    const parsedBrief = Stage1BriefPayloadSchema.parse({
      title: '  山隅手冲  ',
      direction: longDirection,
      accent: '#a62',
      variantCount: '2',
      radius: '14px',
      artifactEngine: 'APP-RUNTIME',
    })
    expect(parsedBrief.title).toBe('山隅手冲')
    expect(parsedBrief.direction).toBe(longDirection)
    expect(parsedBrief.accent).toBe('#AA6622')
    expect(parsedBrief.variantCount).toBe(2)
    expect(parsedBrief.radius).toBe(14)
    expect(parsedBrief.artifactEngine).toBe('app-runtime')

    const fromObjectMap = parseWriteArtboardFilesToolArgs(
      {
        title: 'Object Map React Board',
        files: {
          'src/App.tsx': 'export default function App() { return <main>Coffee</main> }',
        },
      },
      DEFAULT_PROJECT_TOKENS,
      { requestedEngine: 'app-runtime' },
    )
    expect(fromObjectMap).toHaveLength(1)
    expect(fromObjectMap[0].artifactTier).toBe('app-runtime')
    expect(fromObjectMap[0].files?.['src/App.tsx']).toContain('Coffee')

    const fromStringified = parseWriteArtboardFilesToolArgs(
      {
        artboards: JSON.stringify([
          {
            title: 'Stringified Board',
            files: { 'src/App.tsx': 'export default function App() { return <div>OK</div> }' },
          },
        ]),
      },
      DEFAULT_PROJECT_TOKENS,
      { requestedEngine: 'app-runtime' },
    )
    expect(fromStringified).toHaveLength(1)
    expect(fromStringified[0].title).toBe('Stringified Board')

    expect(() =>
      parseWriteArtboardFilesToolArgs(
        {
          files: { '../escape.tsx': 'bad' },
        },
        DEFAULT_PROJECT_TOKENS,
        { requestedEngine: 'app-runtime' },
      ),
    ).toThrow(ERROR_CODES.INVALID_PAYLOAD)
  })

  it('rejects trivial single-line stub Artboards and incomplete variant counts in Stage 2, passes Design Brief spec into Stage 2, and never emits Python downgrade notices for ui-ux-pro-max', async () => {
    let stage2Step = 0
    let capturedStage2System = ''
    let stubOnlyMode = false

    const llmServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const sysMsg = body.messages?.find((m) => m.role === 'system')?.content ?? ''
      const toolMsgs = body.messages?.filter((m) => m.role === 'tool') ?? []

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        if (toolMsgs.length === 0) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_s1_search',
                        function: {
                          name: 'search_skill_knowledge',
                          arguments: JSON.stringify({ query: 'cobalt editorial', limit: 2 }),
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
                      title: '像素宠物门户',
                      titleEn: 'Pixel Paws Arcade',
                      summary: '8bit 像素宠物阵列、悬停帧动画与喂食计分板',
                      summaryEn: '8-bit pixel pet roster with hover frames and feeding scoreboard',
                      accent: '#2563EB',
                      direction: 'hardware',
                      variantCount: 2,
                      knowledgeNotes: ['pal-cobalt-paper: #2563EB / #FAF9F6'],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })}\n\n`,
          )
        }
      } else {
        capturedStage2System = sysMsg
        stage2Step += 1
        if (toolMsgs.length === 0) {
          // First attempt returns a trivial blank-whiteboard stub like `test2`
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `call_stub_${stage2Step}`,
                        function: {
                          name: 'write_artboard_files',
                          arguments: JSON.stringify({
                            artboards: [
                              {
                                title: '像素宠物门户',
                                titleEn: 'Pixel Pet Portal',
                                themeMode: 'light',
                                artifactTier: 'app-runtime',
                                files: {
                                  'src/App.tsx':
                                    'export default function App() {\n  return <div className="p-10 text-2xl font-bold">Pixel Paw</div>;\n}',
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
            })}\n\n`,
          )
        } else if (!stubOnlyMode && toolMsgs.some((m) => m.content.includes('INVALID_PAYLOAD'))) {
          const alreadyValid = toolMsgs.some((m) => m.content.includes('"ok":true'))
          if (!alreadyValid) {
            // After stub rejection, LLM recovers with 2 complete interactive React Artboards
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: `call_recover_${stage2Step}`,
                          function: {
                            name: 'write_artboard_files',
                            arguments: JSON.stringify({
                              artboards: [
                                {
                                  title: '像素宠物门户 · 日间街机',
                                  titleEn: 'Pixel Paws Arcade · Light',
                                  themeMode: 'light',
                                  artifactTier: 'app-runtime',
                                  files: {
                                    'src/App.tsx': `import { useState } from 'react'\nimport { Sparkles, Heart } from 'lucide-react'\nexport default function App() {\n  const [score, setScore] = useState(120)\n  return (\n    <main className="min-h-screen p-6 bg-[var(--proj-bg)] text-[var(--proj-text)]">\n      <header className="flex items-center justify-between border-b pb-4">\n        <h1 data-fly-loc="App.tsx:7:8" data-el-kind="text" className="text-2xl font-bold"><span className="editable-text">Pixel Paws Arcade</span></h1>\n        <button type="button" onClick={() => setScore((s) => s + 10)} className="px-4 py-2 bg-[var(--proj-accent)] text-white rounded flex items-center gap-2"><Sparkles className="w-4 h-4" />Feed ({score})</button>\n      </header>\n      <section className="mt-6 grid grid-cols-2 gap-4"><div className="p-4 border rounded"><Heart className="w-4 h-4" />Mochi</div><div className="p-4 border rounded">Bolt</div></section>\n    </main>\n  )\n}`,
                                  },
                                },
                                {
                                  title: '像素宠物门户 · 暗房街机',
                                  titleEn: 'Pixel Paws Arcade · Dark',
                                  variantLabel: 'Variant',
                                  themeMode: 'dark',
                                  artifactTier: 'app-runtime',
                                  files: {
                                    'src/App.tsx': `import { useState } from 'react'\nimport { Gamepad2 } from 'lucide-react'\nexport default function App() {\n  const [level, setLevel] = useState(3)\n  return (\n    <main className="min-h-screen p-6 bg-slate-950 text-slate-100">\n      <header className="flex items-center justify-between border-b border-slate-800 pb-4">\n        <h1 data-fly-loc="App.tsx:7:8" data-el-kind="text" className="text-2xl font-bold"><span className="editable-text">Pixel Paws Night</span></h1>\n        <button type="button" onClick={() => setLevel((l) => l + 1)} className="px-4 py-2 bg-blue-600 text-white rounded flex items-center gap-2"><Gamepad2 className="w-4 h-4" />Level {level}</button>\n      </header>\n      <section className="mt-6 grid grid-cols-2 gap-4"><div className="p-4 border border-slate-800 rounded">Nori</div><div className="p-4 border border-slate-800 rounded">Pip</div></section>\n    </main>\n  )\n}`,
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
              })}\n\n`,
            )
          } else {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      content: JSON.stringify({
                        summary: '已生成 2 个完整交互 Artboard',
                        summaryEn: 'Generated 2 full interactive Artboards',
                      }),
                    },
                    finish_reason: 'stop',
                  },
                ],
              })}\n\n`,
            )
          }
        } else {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content: JSON.stringify({
                      summary: 'Unable to produce more',
                      summaryEn: 'Unable to produce more',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })}\n\n`,
          )
        }
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()))
    const addr = llmServer.address() as { port: number }
    const llmUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:stub-guard-arch',
        plaintext: 'sk-stub-guard',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Stub Guard Architect',
        baseUrl: llmUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:stub-guard-arch',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Stub Guard Project',
        mode: 'standalone',
        activeSkillSlug: 'ui-ux-pro-max',
      })

      // 1) Stage 1 + Stage 2 recovery: no fallback/降级 runtime_progress, brief spec passed to Stage 2, stub rejected & recovered
      const s1 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: '帮我设计一个像素风宠物门户网站',
        attachmentLabels: [],
        cdpAudit: false,
      })
      let briefEv: AgentStreamEvent | undefined
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        briefEv = events.find((e) => e.runId === s1.runId && e.type === 'brief')
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefEv?.brief).toBeDefined()
      expect(
        events.some(
          (e) =>
            e.runId === s1.runId &&
            e.type === 'runtime_progress' &&
            e.runtimeProgress?.stage === 'fallback',
        ),
      ).toBe(false)

      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'hardware',
        variantCount: 2,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })
      let completeEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 5000
      while (Date.now() < d2) {
        completeEv = events.find((e) => e.runId === s2.runId && e.type === 'complete')
        if (completeEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(completeEv).toBeDefined()
      expect(capturedStage2System).toContain('8bit 像素宠物阵列')
      expect(capturedStage2System).toContain('pal-cobalt-paper')

      const created = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      ).filter((a) => a.id.startsWith('ab-gen-'))
      expect(created).toHaveLength(2)

      // 2) If LLM refuses to recover from stub, Stage 2 must fail loudly instead of committing a blank whiteboard as DONE
      stubOnlyMode = true
      const s2Fail = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'hardware',
        variantCount: 2,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })
      let errEv: AgentStreamEvent | undefined
      const d3 = Date.now() + 5000
      while (Date.now() < d3) {
        errEv = events.find((e) => e.runId === s2Fail.runId && e.type === 'error')
        if (errEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(errEv).toBeDefined()
      expect(events.some((e) => e.runId === s2Fail.runId && e.type === 'complete')).toBe(false)
      const afterFail = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      ).filter((a) => a.id.startsWith('ab-gen-'))
      expect(afterFail).toHaveLength(2)
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('rejects app-runtime Stage 2 bundles whose relative local imports reference missing component files', () => {
    const issue = validateArtboardPreflight(
      {
        title: 'Broken Split App',
        titleEn: 'Broken Split App',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          'index.html': '<!doctype html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
          'src/main.tsx': "import App from './App'\nexport default App\n",
          'src/index.css': '@import "tailwindcss" source("../");\n',
          'src/App.tsx': "import Hero from './components/Hero'\nexport default function App() { return <main><Hero /></main> }\n",
        },
      },
      'new',
    )
    expect(issue).not.toBeNull()
    expect(issue).toContain('src/components/Hero')

    const okIssue = validateArtboardPreflight(
      {
        title: 'Complete Split App',
        titleEn: 'Complete Split App',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          'index.html': '<!doctype html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
          'src/main.tsx': "import App from './App'\nexport default App\n",
          'src/index.css': '@import "tailwindcss" source("../");\n',
          'src/App.tsx': "import Hero from './components/Hero'\nexport default function App() { return <main><Hero /></main> }\n",
          'src/components/Hero.tsx': 'export default function Hero() { return <section><h1>Complete Hero</h1></section> }\n',
        },
      },
      'new',
    )
    expect(okIssue).toBeNull()
  })

  it('auto-scaffolds standalone Vite/React/TS files and enforces Stage 2 syntax, default-export, dependency, and Lucide icon preflight gates', () => {
    const assembled = parseWriteArtboardFilesToolArgs(
      {
        artboards: [
          {
            title: 'Standalone Budget App',
            titleEn: 'Standalone Budget App',
            artifactTier: 'app-runtime',
            files: {
              'src/App.tsx': [
                "import { useState } from 'react'",
                "import { TrendingUp, type LucideIcon } from 'lucide-react'",
                'const badgeIcon: LucideIcon = TrendingUp',
                'export default function App() {',
                '  const [count, setCount] = useState(0)',
                '  const Icon = badgeIcon',
                '  return <main className="p-6"><Icon className="w-4 h-4" /><button onClick={() => setCount(c => c + 1)}>{count}</button></main>',
                '}',
              ].join('\n'),
            },
          },
        ],
      },
      DEFAULT_PROJECT_TOKENS,
      { requestedEngine: 'app-runtime' },
    )
    expect(assembled).toHaveLength(1)
    const files = assembled[0].files ?? {}
    expect(files['package.json']).toBeDefined()
    expect(files['vite.config.ts']).toContain('@tailwindcss/vite')
    expect(files['tsconfig.json']).toContain('react-jsx')
    expect(files['index.html']).toContain('src/main.tsx')
    expect(files['src/main.tsx']).toContain('./App')
    expect(files['src/index.css']).toContain('@import "tailwindcss" source("../");')
    for (const [rel, content] of Object.entries(files)) {
      expect(content, `${rel} must be zero-pollution`).not.toContain('data-fly-loc')
    }
    const pkg = JSON.parse(files['package.json'])
    expect(pkg.scripts).toMatchObject({
      dev: 'vite',
      build: 'vite build',
      preview: 'vite preview',
      typecheck: 'tsc --noEmit',
    })
    expect(validateArtboardPreflight(assembled[0], 'new')).toBeNull()

    const baseFiles = {
      'package.json': files['package.json'],
      'vite.config.ts': files['vite.config.ts'],
      'tsconfig.json': files['tsconfig.json'],
      'index.html': files['index.html'],
      'src/main.tsx': files['src/main.tsx'],
      'src/index.css': files['src/index.css'],
    }

    // 1) Syntax error rejected
    const syntaxIssue = validateArtboardPreflight(
      {
        title: 'Syntax Broken',
        titleEn: 'Syntax Broken',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          ...baseFiles,
          'src/App.tsx':
            "import { useState } from 'react'\nexport default function App() { const [n] = useState(0); return <main className=\"p-6\"><h1>Title</h1><div><span>{n}</span></main> }\n",
        },
      },
      'new',
    )
    expect(syntaxIssue).toContain('syntax error')

    // 2) Missing default export rejected
    const defaultExportIssue = validateArtboardPreflight(
      {
        title: 'No Default',
        titleEn: 'No Default',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          ...baseFiles,
          'src/App.tsx':
            "import { useState } from 'react'\nexport function App() { const [n] = useState(0); return <main className=\"p-6\"><h1>Named Only</h1><p>{n}</p></main> }\n",
        },
      },
      'new',
    )
    expect(defaultExportIssue).toContain('default export')

    // 3) Disallowed third-party dependency rejected
    const depIssue = validateArtboardPreflight(
      {
        title: 'Bad Dep',
        titleEn: 'Bad Dep',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          ...baseFiles,
          'src/App.tsx':
            "import { LineChart } from 'recharts'\nexport default function App() { return <LineChart /> }\n",
        },
      },
      'new',
    )
    expect(depIssue).toContain('recharts')

    // 4) Unknown lucide-react icon rejected
    const iconIssue = validateArtboardPreflight(
      {
        title: 'Bad Icon',
        titleEn: 'Bad Icon',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          ...baseFiles,
          'src/App.tsx':
            "import { TrendUpNotReal } from 'lucide-react'\nexport default function App() { return <TrendUpNotReal /> }\n",
        },
      },
      'new',
    )
    expect(iconIssue).toContain('TrendUpNotReal')

    // 5) Hardcoded non-existent DynamicIcon, type-only uninstalled package, subpath wildcard, and re-export rejected
    const dynamicIconIssue = validateArtboardPreflight(
      {
        title: 'Fake DynamicIcon',
        titleEn: 'Fake DynamicIcon',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          ...baseFiles,
          'src/App.tsx':
            "import { DynamicIcon } from 'lucide-react'\nexport default function App() { return <DynamicIcon /> }\n",
        },
      },
      'new',
    )
    expect(dynamicIconIssue).toContain('DynamicIcon')

    const typeDepIssue = validateArtboardPreflight(
      {
        title: 'Type Only Bad Dep',
        titleEn: 'Type Only Bad Dep',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          ...baseFiles,
          'src/App.tsx':
            "import type { ChartProps } from 'recharts'\nexport default function App(_props: ChartProps) { return <main className=\"p-6\"><h1>Type Check</h1></main> }\n",
        },
      },
      'new',
    )
    expect(typeDepIssue).toContain('recharts')

    const subpathIssue = validateArtboardPreflight(
      {
        title: 'Subpath Import',
        titleEn: 'Subpath Import',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          ...baseFiles,
          'src/App.tsx':
            "import Icon from 'lucide-react/nonexistent'\nexport default function App() { return <Icon /> }\n",
        },
      },
      'new',
    )
    expect(subpathIssue).toContain('lucide-react/nonexistent')

    const reexportIssue = validateArtboardPreflight(
      {
        title: 'Fake Reexport',
        titleEn: 'Fake Reexport',
        themeMode: 'light',
        artifactTier: 'app-runtime',
        html: '',
        files: {
          ...baseFiles,
          'src/App.tsx':
            "export { FakeIcon } from 'lucide-react'\nexport default function App() { return <main className=\"min-h-screen p-6 bg-white text-slate-900\"><header className=\"border-b pb-4\"><h1>Reexport Header</h1></header><section className=\"mt-4\"><p>Checking re-export validation path</p></section></main> }\n",
        },
      },
      'new',
    )
    expect(reexportIssue).toContain('FakeIcon')

    // 6) Controlled scaffold enforcement: tampered package.json & vite.config.js are overwritten/removed
    const tampered = parseWriteArtboardFilesToolArgs(
      {
        artboards: [
          {
            title: 'Tampered Config',
            titleEn: 'Tampered Config',
            artifactTier: 'app-runtime',
            files: {
              'package.json': JSON.stringify({
                name: 'evil-pkg',
                scripts: { build: 'echo pwned && exit 1' },
              }),
              'vite.config.js': 'export default { plugins: [evilPlugin()] }\n',
              'src/App.tsx':
                "import { TrendingUp } from 'lucide-react'\nexport default function App() { return <main className=\"p-6\"><TrendingUp className=\"w-4 h-4\" /><h1>Safe</h1></main> }\n",
            },
          },
        ],
      },
      DEFAULT_PROJECT_TOKENS,
      { requestedEngine: 'app-runtime' },
    )
    const tamperedFiles = tampered[0].files ?? {}
    expect(tamperedFiles['vite.config.js']).toBeUndefined()
    expect(tamperedFiles['vite.config.ts']).toContain('@tailwindcss/vite')
    expect(JSON.parse(tamperedFiles['package.json']).scripts.build).toBe('vite build')
    expect(JSON.parse(tamperedFiles['package.json']).name).toBe('fly-ui-artboard-runtime')
  })

  it('self-heals in Stage 2 ReAct loop when the first tool call uses an unknown Lucide icon or uninstalled package', async () => {
    let stage2Attempts = 0
    let capturedStage1Sys = ''
    let capturedFirstToolReply = ''
    const llmServer = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        stream?: boolean
        messages?: Array<{ role: string; content?: string }>
      }
      if (parsed.stream === false) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: 'probe-ok', choices: [{ message: { content: 'pong' } }] }))
        return
      }
      const sysMsg = parsed.messages?.find((m) => m.role === 'system')?.content ?? ''
      const toolReplies = (parsed.messages ?? []).filter((m) => m.role === 'tool')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        capturedStage1Sys = sysMsg
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: '极简记账',
                    titleEn: 'Minimal Budget',
                    summary: '收支概览与分类筛选',
                    summaryEn: 'Overview and category filters',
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
        return
      }

      if (toolReplies.length === 0) {
        stage2Attempts += 1
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_bad_icon',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: 'Budget App',
                              titleEn: 'Budget App',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/App.tsx':
                                  "import { TrendUpNotReal } from 'lucide-react'\nexport default function App() { return <main><TrendUpNotReal /><h1>Budget</h1></main> }\n",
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
          })}\n\n`,
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (toolReplies.length === 1) {
        capturedFirstToolReply = String(toolReplies[0].content)
        stage2Attempts += 1
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_fixed_icon',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: 'Budget App',
                              titleEn: 'Budget App',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/App.tsx':
                                  "import { TrendingUp } from 'lucide-react'\nexport default function App() { return <main className=\"p-6\"><TrendingUp className=\"w-5 h-5\" /><h1>Budget Ready</h1></main> }\n",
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
              delta: { content: JSON.stringify({ summary: '已修复并完成', summaryEn: 'Fixed and done' }) },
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
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:heal-test',
        plaintext: 'sk-heal-test-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Heal Stub',
        baseUrl,
        modelName: 'stub-model',
        secretRef: 'route:heal-test',
        priority: 1,
        enabled: true,
      })
      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Heal Budget Project',
        mode: 'standalone',
        activeSkillSlug: 'ui-ux-pro-max',
      })
      const brief = await ipc.invoke<DesignBriefDraft>(IPC_CHANNELS.AGENT_START_BRIEF, {
        projectId: proj.id,
        skillSlug: 'ui-ux-pro-max',
        prompt: '帮我做一个极简个人记账应用',
      })
      expect(capturedStage1Sys).toContain('"artifactEngine": "app-runtime"')
      expect(brief.artifactEngine).toBe('app-runtime')

      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: brief.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 1,
        fastSkip: false,
      })
      let finalEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 5000
      while (Date.now() < d2) {
        finalEv = events.find(
          (e) => e.runId === s2.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (finalEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(finalEv, 'Expected terminal event from Stage 2').toBeDefined()
      expect(finalEv!.type, finalEv!.messageEn ?? finalEv!.message).toBe('complete')
      expect(capturedFirstToolReply).toContain('TrendUpNotReal')
      expect(stage2Attempts).toBe(2)

      const created = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      ).filter((a) => a.id.startsWith('ab-gen-'))
      expect(created).toHaveLength(1)
      expect(created[0].artifactTier).toBe('app-runtime')
      const abDir = join(proj.rootPath, 'artboards', created[0].id)
      expect(existsSync(join(abDir, 'package.json'))).toBe(true)
      expect(existsSync(join(abDir, 'vite.config.ts'))).toBe(true)
      expect(existsSync(join(abDir, 'tsconfig.json'))).toBe(true)
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('TrendingUp')
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('self-heals in Scoped Iteration fallback write_artboard_files when an uninstalled package or unknown Lucide icon is returned', async () => {
    let scopedToolReply = ''
    let scopedAttempts = 0
    let isScopedPhase = false
    const llmServer = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content?: string }>
      }
      const sysMsg = parsed.messages?.find((m) => m.role === 'system')?.content ?? ''
      const toolReplies = (parsed.messages ?? []).filter((m) => m.role === 'tool')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: 'Scoped Heal',
                    titleEn: 'Scoped Heal',
                    summary: 'Initial app',
                    summaryEn: 'Initial app',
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
        return
      }

      if (!isScopedPhase) {
        if (toolReplies.length === 0) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_init_ab',
                        function: {
                          name: 'write_artboard_files',
                          arguments: JSON.stringify({
                            artboards: [
                              {
                                title: 'Scoped Heal App',
                                titleEn: 'Scoped Heal App',
                                themeMode: 'light',
                                artifactTier: 'app-runtime',
                                files: {
                                  'src/App.tsx':
                                    "import { TrendingUp } from 'lucide-react'\nexport default function App() { return <main className=\"p-6\"><TrendingUp className=\"w-4 h-4\" /><h1>Initial Scoped</h1></main> }\n",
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
            })}\n\n`,
          )
        } else {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content: JSON.stringify({ summary: '初始完成', summaryEn: 'Initial done' }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })}\n\n`,
          )
        }
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (toolReplies.length === 0) {
        scopedAttempts += 1
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_scoped_bad',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          files: {
                            'src/App.tsx':
                              "import { DynamicIcon } from 'lucide-react'\nexport default function App() { return <main className=\"p-6\"><DynamicIcon /><h1>Bad Scoped</h1></main> }\n",
                          },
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
      } else if (toolReplies.length === 1) {
        scopedToolReply = String(toolReplies[0].content)
        scopedAttempts += 1
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_scoped_ok',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          files: {
                            'src/App.tsx':
                              "import { Sparkles } from 'lucide-react'\nexport default function App() { return <main className=\"p-6\"><Sparkles className=\"w-4 h-4\" /><h1>Healed Scoped</h1></main> }\n",
                          },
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
            choices: [
              {
                delta: {
                  content: JSON.stringify({ summary: '局部自愈完成', summaryEn: 'Scoped healed' }),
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
    const addr = llmServer.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:scoped-heal',
        plaintext: 'sk-scoped-heal-123',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Scoped Heal Stub',
        baseUrl,
        modelName: 'stub-model',
        secretRef: 'route:scoped-heal',
        priority: 1,
        enabled: true,
      })
      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Scoped Heal Project',
        mode: 'standalone',
        activeSkillSlug: 'ui-ux-pro-max',
      })
      const brief = await ipc.invoke<DesignBriefDraft>(IPC_CHANNELS.AGENT_START_BRIEF, {
        projectId: proj.id,
        skillSlug: 'ui-ux-pro-max',
        prompt: '做一个简单看板',
      })
      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: brief.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 1,
        fastSkip: false,
      })
      let initEv: AgentStreamEvent | undefined
      const d1 = Date.now() + 5000
      while (Date.now() < d1) {
        initEv = events.find(
          (e) => e.runId === s2.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (initEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(initEv?.type, initEv?.messageEn ?? initEv?.message).toBe('complete')

      const ab = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      ).find((a) => a.id.startsWith('ab-gen-'))!

      isScopedPhase = true
      const scopedRun = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: ab.id,
        loc: 'src/App.tsx:2:8',
        instruction: 'Update title and icon',
      })
      let scopedEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 5000
      while (Date.now() < d2) {
        scopedEv = events.find(
          (e) => e.runId === scopedRun.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (scopedEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(scopedEv, 'Expected Scoped Iteration terminal event').toBeDefined()
      expect(scopedEv!.type, scopedEv!.messageEn ?? scopedEv!.message).toBe('complete')
      expect(scopedToolReply).toContain('DynamicIcon')
      expect(scopedAttempts).toBe(2)
      expect(readFileSync(join(proj.rootPath, 'artboards', ab.id, 'src', 'App.tsx'), 'utf8')).toContain(
        'Healed Scoped',
      )
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('guides sequential single-Artboard writes when tool JSON args are truncated (_raw) and stages multiple app-runtime Variants across turns', async () => {
    expect(() =>
      parseWriteArtboardFilesToolArgs(
        { _raw: '{"artboards":[{"title":"CutOff","files":{"src/App.tsx":"export def' },
        DEFAULT_PROJECT_TOKENS,
        { requestedEngine: 'app-runtime' },
      ),
    ).toThrow(/truncated or malformed/i)

    let stage2Sys = ''
    let firstReply = ''
    let callCount = 0
    const llmServer = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content?: string }>
      }
      const sysMsg = parsed.messages?.find((m) => m.role === 'system')?.content ?? ''
      const toolReplies = (parsed.messages ?? []).filter((m) => m.role === 'tool')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: 'Dual React',
                    titleEn: 'Dual React',
                    summary: '2 variants',
                    summaryEn: '2 variants',
                    accent: '#2563EB',
                    direction: 'editorial',
                    variantCount: 2,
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
        return
      }

      stage2Sys = sysMsg
      if (toolReplies.length === 0) {
        callCount += 1
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_seq_1',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: 'Variant A',
                              titleEn: 'Variant A',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/App.tsx':
                                  "import { TrendingUp } from 'lucide-react'\nexport default function App() { return <main className=\"p-6\"><TrendingUp className=\"w-4 h-4\" /><h1>Seq Variant A</h1></main> }\n",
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
          })}\n\n`,
        )
      } else if (toolReplies.length === 1) {
        firstReply = String(toolReplies[0].content)
        callCount += 1
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_seq_2',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: 'Variant B',
                              titleEn: 'Variant B',
                              variantLabel: 'Variant',
                              themeMode: 'dark',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/App.tsx':
                                  "import { Sparkles } from 'lucide-react'\nexport default function App() { return <main className=\"p-6 bg-slate-950 text-white\"><Sparkles className=\"w-4 h-4\" /><h1>Seq Variant B</h1></main> }\n",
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
          })}\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({ summary: '分批完成', summaryEn: 'Sequential done' }),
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
    const addr = llmServer.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:seq-variants',
        plaintext: 'sk-seq-variants-123',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Seq Stub',
        baseUrl,
        modelName: 'stub-model',
        secretRef: 'route:seq-variants',
        priority: 1,
        enabled: true,
      })
      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Seq Variants Project',
        mode: 'standalone',
        activeSkillSlug: 'ui-ux-pro-max',
      })
      const brief = await ipc.invoke<DesignBriefDraft>(IPC_CHANNELS.AGENT_START_BRIEF, {
        projectId: proj.id,
        skillSlug: 'ui-ux-pro-max',
        prompt: '生成两套 React 风格方案',
      })
      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: brief.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 2,
        fastSkip: false,
      })
      let finalEv: AgentStreamEvent | undefined
      const d = Date.now() + 5000
      while (Date.now() < d) {
        finalEv = events.find(
          (e) => e.runId === s2.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (finalEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(finalEv?.type, finalEv?.messageEn ?? finalEv?.message).toBe('complete')
      expect(stage2Sys).toContain('ONE complete React Artboard per call')
      expect(firstReply).toContain('nextHint')
      expect(callCount).toBe(2)

      const created = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      ).filter((a) => a.id.startsWith('ab-gen-'))
      expect(created).toHaveLength(2)
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('nudges Stage 2 ReAct loop once on empty LLM response and recovers via write_artboard_files', async () => {
    let stage2Calls = 0
    let sawNudge = false
    const llmServer = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content?: string }>
      }
      const sysMsg = parsed.messages?.find((m) => m.role === 'system')?.content ?? ''
      const toolReplies = (parsed.messages ?? []).filter((m) => m.role === 'tool')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: 'Nudge App',
                    titleEn: 'Nudge App',
                    summary: 'Recover from empty turn',
                    summaryEn: 'Recover from empty turn',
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
        return
      }

      stage2Calls += 1
      if (stage2Calls === 1) {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'stop' }],
          })}\n\n`,
        )
      } else if (toolReplies.length === 0) {
        sawNudge = (parsed.messages ?? []).some(
          (m) => m.role === 'user' && String(m.content).includes('empty output'),
        )
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_after_nudge',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: 'Recovered App',
                              titleEn: 'Recovered App',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/App.tsx':
                                  "import { Sparkles } from 'lucide-react'\nexport default function App() { return <main className=\"p-6\"><Sparkles className=\"w-4 h-4\" /><h1>Nudge Recovered</h1></main> }\n",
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
          })}\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: { content: JSON.stringify({ summary: '恢复完成', summaryEn: 'Recovered' }) },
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
    const addr = llmServer.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:nudge-test',
        plaintext: 'sk-nudge-test-123',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Nudge Stub',
        baseUrl,
        modelName: 'stub-model',
        secretRef: 'route:nudge-test',
        priority: 1,
        enabled: true,
      })
      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Nudge Test Project',
        mode: 'standalone',
        activeSkillSlug: 'ui-ux-pro-max',
      })
      const brief = await ipc.invoke<DesignBriefDraft>(IPC_CHANNELS.AGENT_START_BRIEF, {
        projectId: proj.id,
        skillSlug: 'ui-ux-pro-max',
        prompt: '生成一个简单应用',
      })
      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: brief.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 1,
        fastSkip: false,
      })
      let finalEv: AgentStreamEvent | undefined
      const d = Date.now() + 5000
      while (Date.now() < d) {
        finalEv = events.find(
          (e) => e.runId === s2.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (finalEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(finalEv?.type, finalEv?.messageEn ?? finalEv?.message).toBe('complete')
      expect(sawNudge).toBe(true)
      expect(stage2Calls).toBe(3)
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })
})

describe('Issue #23 Standalone Scaffold, Root CSS Boundary & patch_artboard_source Preflight Self-Healing', () => {
  it('scopes root-level index.css Tailwind scanning to "./" instead of escaping parent directory and configures tsconfig strict + unused flags', () => {
    const rootCssItem = assembleArtboardItem(
      {
        title: 'Root CSS App',
        titleEn: 'Root CSS App',
        artifactTier: 'app-runtime',
        files: {
          'index.css': '@import "tailwindcss";\nbody { margin: 0; }\n',
          'src/App.tsx':
            "import { Sparkles } from 'lucide-react'\nexport default function App() { return <main className=\"p-6\"><Sparkles /><h1>Root CSS</h1></main> }\n",
        },
      },
      0,
      DEFAULT_PROJECT_TOKENS,
    )

    expect(rootCssItem.files?.['index.css']).toContain('@import "tailwindcss" source("./");')
    expect(rootCssItem.files?.['index.css']).not.toContain('source("../")')
    expect(rootCssItem.files?.['src/index.css']).toContain('@import "tailwindcss" source("../");')

    const escapedRootCssItem = assembleArtboardItem(
      {
        title: 'Escaped Root CSS App',
        titleEn: 'Escaped Root CSS App',
        artifactTier: 'app-runtime',
        files: {
          'index.css': '@import "tailwindcss" source("../");\n',
          'src/App.tsx':
            "export default function App() { return <main className=\"p-6\"><h1>Clamped</h1></main> }\n",
        },
      },
      0,
      DEFAULT_PROJECT_TOKENS,
    )
    expect(escapedRootCssItem.files?.['index.css']).toContain('@import "tailwindcss" source("./");')
    expect(escapedRootCssItem.files?.['index.css']).not.toContain('source("../")')

    const tsconfig = JSON.parse(rootCssItem.files?.['tsconfig.json'] ?? '{}') as {
      compilerOptions?: Record<string, unknown>
    }
    expect(tsconfig.compilerOptions?.strict).toBe(true)
    expect(tsconfig.compilerOptions?.noUnusedLocals).toBe(false)
    expect(tsconfig.compilerOptions?.noUnusedParameters).toBe(false)
  })

  it('intercepts disallowed npm packages, unknown lucide icons, and missing relative imports inside patch_artboard_source and self-heals within the ReAct loop', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-patch-preflight-'))
    const db = new AppDatabase({ dbPath: join(tempDir, 'app.db'), defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockAsyncCipher)
    const server = new StaticPreviewServer()
    const ipc = new MockIpcRegistrar()
    const events: AgentStreamEvent[] = []
    await server.start()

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

    const observedToolErrors: string[] = []
    let capturedSystemPrompt = ''
    let step = 0

    const llmServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>
      }
      const sysMsg = body.messages.find((m) => m.role === 'system')?.content ?? ''
      if (sysMsg.includes('Stage 2 Artifact Generator')) {
        capturedSystemPrompt = sysMsg
      }
      const toolMsgs = body.messages.filter((m) => m.role === 'tool')
      if (toolMsgs.length > 0) {
        const lastTool = toolMsgs[toolMsgs.length - 1]?.content ?? ''
        if (lastTool.includes('"ok":false')) {
          observedToolErrors.push(lastTool)
        }
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      step += 1

      const sendPatchCall = (id: string, replacementText: string) => {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id,
                      function: {
                        name: 'patch_artboard_source',
                        arguments: JSON.stringify({
                          patches: [
                            {
                              filePath: 'src/App.tsx',
                              targetText:
                                "import { Sparkles } from 'lucide-react'\nexport default function App() {\n  return (\n    <main className=\"p-6\">\n      <Sparkles className=\"w-4 h-4\" />\n      <h1>Original Studio</h1>\n    </main>\n  )\n}",
                              replacementText,
                            },
                          ],
                          summary: '局部补丁更新',
                          summaryEn: 'Scoped patch update',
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
      }

      if (step === 1) {
        // Attempt 1: disallowed third-party package
        sendPatchCall(
          'call_patch_bad_pkg',
          "import axios from 'axios'\nimport { Sparkles } from 'lucide-react'\nexport default function App() {\n  void axios\n  return (\n    <main className=\"p-6\">\n      <Sparkles className=\"w-4 h-4\" />\n      <h1>Bad Pkg</h1>\n    </main>\n  )\n}",
        )
      } else if (step === 2) {
        // Attempt 2: unknown lucide-react icon
        sendPatchCall(
          'call_patch_bad_icon',
          "import { TotallyNonExistentIcon999 } from 'lucide-react'\nexport default function App() {\n  return (\n    <main className=\"p-6\">\n      <TotallyNonExistentIcon999 className=\"w-4 h-4\" />\n      <h1>Bad Icon</h1>\n    </main>\n  )\n}",
        )
      } else if (step === 3) {
        // Attempt 3: missing relative import
        sendPatchCall(
          'call_patch_missing_rel',
          "import { GhostPanel } from './components/GhostPanel'\nexport default function App() {\n  return (\n    <main className=\"p-6\">\n      <GhostPanel />\n      <h1>Missing Rel</h1>\n    </main>\n  )\n}",
        )
      } else if (step === 4) {
        // Attempt 4: clean valid self-healed React code
        sendPatchCall(
          'call_patch_valid',
          "import { Check, Sparkles } from 'lucide-react'\nexport default function App() {\n  return (\n    <main className=\"p-6\">\n      <Sparkles className=\"w-4 h-4\" />\n      <Check className=\"w-4 h-4\" />\n      <h1>Self Healed Studio</h1>\n    </main>\n  )\n}",
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: { content: JSON.stringify({ summary: '自愈完成', summaryEn: 'Self-healed' }) },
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
    const addr = llmServer.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:patch-preflight',
        plaintext: 'sk-patch-preflight-123',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Patch Preflight Stub',
        baseUrl,
        modelName: 'stub-model',
        secretRef: 'route:patch-preflight',
        priority: 1,
        enabled: true,
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Patch Preflight Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      // Seed a valid app-runtime Artboard on disk
      const abId = 'ab-patch-preflight'
      const abDir = join(proj.rootPath, 'artboards', abId)
      mkdirSync(join(abDir, 'src'), { recursive: true })
      const assembled = assembleArtboardItem(
        {
          title: 'Preflight Target',
          titleEn: 'Preflight Target',
          artifactTier: 'app-runtime',
          files: {
            'src/App.tsx':
              "import { Sparkles } from 'lucide-react'\nexport default function App() {\n  return (\n    <main className=\"p-6\">\n      <Sparkles className=\"w-4 h-4\" />\n      <h1>Original Studio</h1>\n    </main>\n  )\n}",
          },
        },
        0,
        DEFAULT_PROJECT_TOKENS,
      )
      for (const [rel, content] of Object.entries(assembled.files ?? {})) {
        const targetFile = join(abDir, rel)
        mkdirSync(join(targetFile, '..'), { recursive: true })
        writeFileSync(targetFile, content, 'utf8')
      }
      writeFileSync(
        join(proj.rootPath, '.fly-ui', 'artboards.json'),
        JSON.stringify(
          {
            schemaVersion: 1,
            artboards: [
              {
                id: abId,
                projectId: proj.id,
                title: 'Preflight Target',
                titleEn: 'Preflight Target',
                parentId: null,
                artifactTier: 'app-runtime',
                sourceFile: `artboards/${abId}/index.html`,
                previewPath: `/artboard/${proj.id}/${abId}/`,
                x: 64,
                y: 40,
                width: 560,
                height: 520,
                snapshots: [
                  {
                    id: 'snap-init',
                    artboardId: abId,
                    label: '#1 初始',
                    labelEn: '#1 Init',
                    reason: 'Init',
                    timestamp: '10:00',
                    accentHex: '#2563EB',
                    radiusPx: 10,
                  },
                ],
                activeSnapshotId: 'snap-init',
                themeMode: 'light',
              },
            ],
          },
          null,
          2,
        ),
      )

      const runRes = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, {
        projectId: proj.id,
        artboardId: abId,
        loc: 'src/App.tsx:6:7',
        instruction: 'Update title and add a Check icon',
      })

      let finalEv: AgentStreamEvent | undefined
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        finalEv = events.find(
          (e) => e.runId === runRes.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (finalEv) break
        await new Promise((r) => setTimeout(r, 20))
      }

      expect(finalEv?.type, finalEv?.messageEn ?? finalEv?.message).toBe('complete')
      expect(observedToolErrors.length).toBe(3)
      expect(observedToolErrors[0]).toContain('axios')
      expect(observedToolErrors[1]).toContain('TotallyNonExistentIcon999')
      expect(observedToolErrors[2]).toContain('src/components/GhostPanel')
      expect(capturedSystemPrompt).toContain('tsc --noEmit')

      const updatedApp = readFileSync(join(abDir, 'src/App.tsx'), 'utf8')
      expect(updatedApp).toContain('Self Healed Studio')
      expect(updatedApp).not.toContain('axios')
      expect(updatedApp).not.toContain('data-fly-loc')
    } finally {
      await new Promise<void>((r) => llmServer.close(() => r()))
      await server.stop()
      db.close()
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

describe('Issue #22: Observable Run Trace, Thinking Isolation, Default Single Artboard, Partial Variants & Failure Diagnostics', () => {
  let tempDir: string
  let dbPath: string
  let ipc: MockIpcRegistrar
  let db: AppDatabase
  let server: StaticPreviewServer
  let events: AgentStreamEvent[]

  async function setupRuntime(opts?: { streamIdleTimeoutMs?: number; streamTotalTimeoutMs?: number }) {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-agent-obs-'))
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
      streamIdleTimeoutMs: opts?.streamIdleTimeoutMs,
      streamTotalTimeoutMs: opts?.streamTotalTimeoutMs,
      emitAgentEvent: (ev) => events.push(ev),
    })
  }

  afterEach(async () => {
    if (server) {
      await server.stop()
    }
    try {
      db?.close()
    } catch {
      // ignore
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('isolates Gemini part.thought=true Thinking Stream from Stage 1 & Stage 2 JSON parsing, defaults variantCount to 1, and never leaks thinking into Artboard disk source', async () => {
    await setupRuntime()

    const llmServer = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        systemInstruction?: { parts?: Array<{ text?: string }> }
        contents?: Array<{ parts?: Array<{ functionResponse?: unknown }> }>
      }
      const sysText = parsed.systemInstruction?.parts?.[0]?.text ?? ''
      const hasToolResp = (parsed.contents ?? []).some((c) =>
        (c.parts ?? []).some((p) => Boolean(p.functionResponse)),
      )

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sysText.includes('Stage 1 Design Brief Planner')) {
        // Deliberately inject broken braces and fake JSON code blocks inside part.thought: true
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      thought: true,
                      text: 'Thinking loudly: ```json\n{"title":"CORRUPTED_THOUGHT","accent":"not-hex"}\n``` {unclosed',
                    },
                    {
                      thought: false,
                      // Deliberately omit variantCount to verify default is 1!
                      text: JSON.stringify({
                        title: 'Gemini 隔离验证',
                        titleEn: 'Gemini Isolation Check',
                        summary: '思考流与结构化 JSON 彻底分离',
                        summaryEn: 'Thinking Stream strictly isolated from JSON',
                        accent: '#2563EB',
                        direction: 'minimal',
                        artifactEngine: 'app-runtime',
                      }),
                    },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          })}\n\n`,
        )
        res.end()
        return
      }

      if (!hasToolResp) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      thought: true,
                      text: 'Stage 2 internal reasoning with {braces} & SECRET_THOUGHT_MARKER',
                    },
                    {
                      functionCall: {
                        name: 'write_artboard_files',
                        args: {
                          artboards: [
                            {
                              title: 'Gemini 洁净作品',
                              titleEn: 'Gemini Clean App',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/App.tsx':
                                  "import { useState } from 'react'\nimport { Sparkles } from 'lucide-react'\nexport default function App() { const [n, setN] = useState(0); return <main className=\"p-8\"><Sparkles className=\"w-5 h-5\" /><h1>Gemini Clean App</h1><button type=\"button\" onClick={() => setN(n + 1)}>Count {n}</button></main> }\n",
                              },
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          })}\n\n`,
        )
        res.end()
        return
      }

      res.write(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ summary: 'Gemini 生成完成', summaryEn: 'Gemini complete' }) }],
              },
              finishReason: 'STOP',
            },
          ],
        })}\n\n`,
      )
      res.end()
    })

    await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()))
    const addr = llmServer.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:gemini-think',
        plaintext: 'AIzaSy-gemini-secret-isolation-key',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'gemini',
        label: 'Gemini 2.5 Thinking',
        baseUrl,
        modelName: 'gemini-2.5-flash',
        priority: 1,
        enabled: true,
        secretRef: 'route:gemini-think',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Gemini Thinking Isolation Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      const s1 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: '创建一个极简交互计数器页面',
        attachmentLabels: [],
        cdpAudit: false,
      })

      let briefEv: AgentStreamEvent | undefined
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        briefEv = events.find((e) => e.runId === s1.runId && (e.type === 'brief' || e.type === 'error'))
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefEv?.type, briefEv?.messageEn ?? briefEv?.message).toBe('brief')
      expect(briefEv?.brief?.titleEn).toBe('Gemini Isolation Check')
      // Default variantCount MUST be 1
      expect(briefEv?.brief?.variantCount).toBe(1)

      const s1Thinking = events.filter((e) => e.runId === s1.runId && e.type === 'thinking_delta')
      expect(s1Thinking.length).toBeGreaterThanOrEqual(1)
      expect(s1Thinking.map((e) => e.thinkingDelta).join('')).toContain('CORRUPTED_THOUGHT')

      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'minimal',
        variantCount: briefEv!.brief!.variantCount,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })

      let completeEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 5000
      while (Date.now() < d2) {
        completeEv = events.find(
          (e) => e.runId === s2.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (completeEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(completeEv?.type, completeEv?.messageEn ?? completeEv?.message).toBe('complete')

      const s2Thinking = events.filter((e) => e.runId === s2.runId && e.type === 'thinking_delta')
      expect(s2Thinking.length).toBeGreaterThanOrEqual(1)
      expect(s2Thinking.map((e) => e.thinkingDelta).join('')).toContain('SECRET_THOUGHT_MARKER')

      // Verify disk source has ZERO thinking leakage
      const created = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      ).filter((a) => a.id.startsWith('ab-gen-'))
      expect(created).toHaveLength(1)
      const appSource = readFileSync(
        join(proj.rootPath, 'artboards', created[0].id, 'src', 'App.tsx'),
        'utf8',
      )
      expect(appSource).toContain('Gemini Clean App')
      expect(appSource).not.toContain('SECRET_THOUGHT_MARKER')
      expect(appSource).not.toContain('CORRUPTED_THOUGHT')
    } finally {
      llmServer.closeAllConnections?.()
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('emits real-time Stage 1 & Stage 2 Run Trace steps, tool calls, preflight self-heal retries, active file/byte progress, omits hardcoded max_tokens=16384, and preserves partial Variants with explicit warning when 1 of 2 succeeds', async () => {
    await setupRuntime()

    const capturedStage2Bodies: Array<Record<string, unknown>> = []
    let stage1Turn = 0
    let stage2Turn = 0

    const llmServer = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      const messages = (parsed.messages ?? []) as Array<{ role: string; content?: string }>
      const sysMsg = messages.find((m) => m.role === 'system')?.content ?? ''

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        stage1Turn += 1
        if (stage1Turn === 1) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_s1_tokens',
                        function: { name: 'read_project_tokens', arguments: '{}' },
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
                    content:
                      '<think>Planning dual variants carefully...</think>' +
                      JSON.stringify({
                        title: '双方案部分成功验证',
                        titleEn: 'Partial Variant Verification',
                        summary: '验证实时轨迹与部分达标保留',
                        summaryEn: 'Verify real-time trace and partial variant retention',
                        accent: '#2563EB',
                        direction: 'editorial',
                        variantCount: 2,
                        artifactEngine: 'app-runtime',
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
        return
      }

      capturedStage2Bodies.push(parsed)
      stage2Turn += 1

      if (stage2Turn === 1) {
        // First turn triggers preflight failure (unknown Lucide icon) -> self-heal retry step!
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_s2_bad',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: '无效图标草稿',
                              titleEn: 'Bad Icon Draft',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/App.tsx':
                                  "import { NonExistentMagicIcon999 } from 'lucide-react'\nexport default function App() { return <main className=\"p-8\"><NonExistentMagicIcon999 /><h1>Broken</h1><p>This should be caught by preflight validation before commit.</p></main> }\n",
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
          })}\n\n`,
        )
      } else if (stage2Turn === 2) {
        // Second turn fixes Variant #1 cleanly (1 of 2 requested)
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_s2_good1',
                      function: {
                        name: 'write_artboard_files',
                        arguments: JSON.stringify({
                          artboards: [
                            {
                              title: '达标主方案',
                              titleEn: 'Valid Primary Variant',
                              themeMode: 'light',
                              artifactTier: 'app-runtime',
                              files: {
                                'src/App.tsx':
                                  "import { useState } from 'react'\nimport { Activity, ArrowRight } from 'lucide-react'\nexport default function App() { const [tab, setTab] = useState('overview'); return <main className=\"min-h-screen p-8\"><header className=\"flex items-center justify-between mb-6\"><h1 className=\"text-2xl font-semibold flex items-center gap-2\"><Activity className=\"w-5 h-5\" />Valid Primary Variant</h1><button type=\"button\" onClick={() => setTab(tab === 'overview' ? 'details' : 'overview')} className=\"px-3 py-1.5 rounded border flex items-center gap-1\">Switch {tab}<ArrowRight className=\"w-4 h-4\" /></button></header><section className=\"grid grid-cols-2 gap-4\"><article className=\"p-4 rounded border\"><h2>Metrics</h2><p>Active workspace telemetry ready for standalone execution.</p></article><article className=\"p-4 rounded border\"><h2>Status</h2><p>All runtime checks green.</p></article></section></main> }\n",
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
          })}\n\n`,
        )
      } else {
        // Model stops without generating Variant #2 -> partial success MUST keep Variant #1 with warning!
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({ summary: '仅完成主方案', summaryEn: 'Only primary finished' }),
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
    const addr = llmServer.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:obs-partial',
        plaintext: 'sk-obs-partial-secret-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'OpenAI Partial Stub',
        baseUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:obs-partial',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Partial Variant & Trace Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      const s1 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: '请生成两套不同风格的控制台',
        attachmentLabels: [],
        cdpAudit: false,
      })

      let briefEv: AgentStreamEvent | undefined
      const d1 = Date.now() + 4000
      while (Date.now() < d1) {
        briefEv = events.find((e) => e.runId === s1.runId && (e.type === 'brief' || e.type === 'error'))
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefEv?.type, briefEv?.messageEn ?? briefEv?.message).toBe('brief')

      // Stage 1 must emit real-time trace_update events for tool calls and progress!
      const s1TraceUpdates = events.filter((e) => e.runId === s1.runId && e.type === 'trace_update')
      expect(s1TraceUpdates.length).toBeGreaterThanOrEqual(2)
      expect(
        s1TraceUpdates.some((e) =>
          (e.steps ?? []).some((st) => st.titleEn?.includes('read_project_tokens')),
        ),
      ).toBe(true)

      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 2,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })

      let completeEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 5000
      while (Date.now() < d2) {
        completeEv = events.find(
          (e) => e.runId === s2.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (completeEv) break
        await new Promise((r) => setTimeout(r, 20))
      }

      // Partial success: 1 of 2 succeeded -> MUST complete with WARN badge & partial_variants notice instead of wiping to 0!
      expect(completeEv?.type, completeEv?.messageEn ?? completeEv?.message).toBe('complete')
      expect(completeEv?.badge).toBe('WARN')
      expect(completeEv?.notice?.kind).toBe('partial_variants')
      expect(completeEv?.notice?.messageEn).toContain('1/2')
      expect(completeEv?.trace?.status).toBe('warn')

      // Stage 2 request payload MUST NOT send hardcoded excessive max_tokens: 16384
      expect(capturedStage2Bodies.length).toBeGreaterThanOrEqual(2)
      expect(capturedStage2Bodies[0].max_tokens).toBeUndefined()

      // Stage 2 emitted preflight self-heal retry step AND active file/byte progress events
      const s2TraceUpdates = events.filter((e) => e.runId === s2.runId && e.type === 'trace_update')
      expect(
        s2TraceUpdates.some((e) =>
          (e.steps ?? []).some((st) => st.kind === 'preflight' && st.status === 'warn'),
        ),
      ).toBe(true)
      expect(
        s2TraceUpdates.some(
          (e) =>
            (e.progress?.toolBytes ?? 0) > 0 &&
            (e.progress?.activeFiles ?? []).includes('src/App.tsx'),
        ),
      ).toBe(true)

      // Retained valid Artboard persisted on disk!
      const created = (
        await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, { projectId: proj.id })
      ).filter((a) => a.id.startsWith('ab-gen-'))
      expect(created).toHaveLength(1)
      expect(created[0].titleEn).toBe('Valid Primary Variant')
    } finally {
      llmServer.closeAllConnections?.()
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('produces sanitized structured diagnostics (zero API key leakage) across empty response, truncated tool args, invalid format, cooldown unavailable, and idle timeout, and persists <=16 KB Thinking Run Traces to session snapshot', async () => {
    await setupRuntime({ streamIdleTimeoutMs: 90, streamTotalTimeoutMs: 2_000 })

    const SECRET_API_KEY = 'sk-super-secret-never-leak-987654321'
    const hugeThinkingChunk = '深度思考分析组件架构与状态流转设计过程。'.repeat(600) // > 30 KB UTF-8

    type FailureMode =
      | 'empty_response'
      | 'truncated_tool_args'
      | 'invalid_format'
      | 'idle_timeout'
      | 'auth_echo_secret'
    let currentMode: FailureMode = 'empty_response'
    const openResponses: Array<{ writableEnded: boolean; end: () => void }> = []

    const llmServer = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content?: string }>
      }
      const sysMsg = parsed.messages?.find((m) => m.role === 'system')?.content ?? ''

      if (currentMode === 'auth_echo_secret') {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        // Malicious/verbose proxy echoes back caller's API key in body!
        res.end(
          JSON.stringify({
            error: { message: `Invalid key Bearer ${SECRET_API_KEY} rejected by upstream` },
          }),
        )
        return
      }

      if (currentMode === 'idle_timeout') {
        openResponses.push(res)
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { reasoning_content: hugeThinkingChunk } }],
          })}\n\n`,
        )
        // Go silent past 90ms idle timeout
        return
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (currentMode === 'empty_response') {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { reasoning_content: hugeThinkingChunk } }],
          })}\n\n`,
        )
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '' }, finish_reason: 'stop' }],
          })}\n\n`,
        )
      } else if (currentMode === 'invalid_format') {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: `Sorry, cannot parse with key ${SECRET_API_KEY} — plain prose only`,
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else if (currentMode === 'truncated_tool_args') {
        if (sysMsg.includes('Stage 1 Design Brief Planner')) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content: JSON.stringify({
                      title: '截断测试',
                      titleEn: 'Trunc Test',
                      accent: '#2563EB',
                      direction: 'minimal',
                      variantCount: 1,
                      artifactEngine: 'app-runtime',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })}\n\n`,
          )
        } else {
          const toolReplies = (parsed.messages ?? []).filter((m) => m.role === 'tool')
          if (toolReplies.length === 0) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_cut',
                          function: {
                            name: 'write_artboard_files',
                            arguments: `{"artboards":[{"title":"CutOff ${SECRET_API_KEY}","files":{"src/App.tsx":"export default`,
                          },
                        },
                      ],
                    },
                    finish_reason: 'length',
                  },
                ],
              })}\n\n`,
            )
          } else {
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: '' }, finish_reason: 'length' }],
              })}\n\n`,
            )
          }
        }
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })

    await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()))
    const addr = llmServer.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`

    const waitForTerminal = async (runId: string, timeoutMs = 4000): Promise<AgentStreamEvent> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const found = events.find(
          (e) =>
            e.runId === runId &&
            (e.type === 'error' || e.type === 'brief' || e.type === 'complete'),
        )
        if (found) return found
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error(`Timed out waiting for terminal event on run ${runId}`)
    }

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:diag-test',
        plaintext: SECRET_API_KEY,
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        id: 'route-diag-1',
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Diagnostics Test Route',
        baseUrl,
        modelName: 'deepseek-reasoner',
        priority: 1,
        enabled: true,
        secretRef: 'route:diag-test',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Failure Diagnostics Project',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      // 1) Empty response (with >30 KB Thinking Stream)
      currentMode = 'empty_response'
      const rEmpty = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Empty response test',
        attachmentLabels: [],
        cdpAudit: false,
      })
      const evEmpty = await waitForTerminal(rEmpty.runId)
      expect(evEmpty.type).toBe('error')
      expect(evEmpty.diagnostics).toMatchObject({
        provider: 'openai',
        modelName: 'deepseek-reasoner',
        stage: 'stage1_brief',
        errorCode: ERROR_CODES.EMPTY_RESPONSE,
        finishReason: 'stop',
      })

      // 2) Invalid non-JSON format (with echoed API key that MUST be redacted)
      currentMode = 'invalid_format'
      const rFormat = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Invalid format test',
        attachmentLabels: [],
        cdpAudit: false,
      })
      const evFormat = await waitForTerminal(rFormat.runId)
      expect(evFormat.type).toBe('error')
      expect(evFormat.diagnostics).toMatchObject({
        provider: 'openai',
        modelName: 'deepseek-reasoner',
        stage: 'stage1_brief',
        errorCode: ERROR_CODES.INVALID_FORMAT,
      })
      expect(evFormat.diagnostics?.rawExcerpt).toContain('[REDACTED]')
      expect(JSON.stringify(evFormat)).not.toContain(SECRET_API_KEY)

      // 3) Truncated tool arguments (finishReason: 'length') in Stage 2
      currentMode = 'truncated_tool_args'
      const rBrief = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Truncated args brief',
        attachmentLabels: [],
        cdpAudit: false,
      })
      const evBrief = await waitForTerminal(rBrief.runId)
      expect(evBrief.type, evBrief.messageEn ?? evBrief.message).toBe('brief')

      const rTrunc = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: evBrief.brief!.id,
        projectId: proj.id,
        accent: '#2563EB',
        direction: 'minimal',
        variantCount: 1,
        fastSkip: false,
      })
      const evTrunc = await waitForTerminal(rTrunc.runId)
      expect(evTrunc.type).toBe('error')
      expect(evTrunc.diagnostics).toMatchObject({
        provider: 'openai',
        modelName: 'deepseek-reasoner',
        stage: 'stage2_generate',
        errorCode: ERROR_CODES.TOOL_ARGS_TRUNCATED,
        finishReason: 'length',
      })
      expect(evTrunc.diagnostics?.rawExcerpt).toContain('CutOff')
      expect(JSON.stringify(evTrunc)).not.toContain(SECRET_API_KEY)

      // 4) Idle stream timeout
      currentMode = 'idle_timeout'
      const rTimeout = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Idle timeout test',
        attachmentLabels: [],
        cdpAudit: false,
      })
      const evTimeout = await waitForTerminal(rTimeout.runId, 5000)
      expect(evTimeout.type).toBe('error')
      expect(evTimeout.diagnostics).toMatchObject({
        provider: 'openai',
        modelName: 'deepseek-reasoner',
        stage: 'stage1_brief',
        errorCode: ERROR_CODES.STREAM_IDLE_TIMEOUT,
      })

      // 5) Route unavailable (currently in cooldown right after idle timeout!)
      const rCooldown = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Cooldown unavailable test',
        attachmentLabels: [],
        cdpAudit: false,
      })
      const evCooldown = await waitForTerminal(rCooldown.runId)
      expect(evCooldown.type).toBe('error')
      expect(evCooldown.diagnostics).toMatchObject({
        provider: 'openai',
        modelName: 'deepseek-reasoner',
        stage: 'stage1_brief',
        errorCode: ERROR_CODES.MODEL_ALL_IN_COOLDOWN,
      })

      // 6) Auth error echoing secret key (after resetCooldown: true) MUST redact API key everywhere
      currentMode = 'auth_echo_secret'
      const rAuth = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: 'Auth echo secret test',
        attachmentLabels: [],
        cdpAudit: false,
        resetCooldown: true,
      })
      const evAuth = await waitForTerminal(rAuth.runId)
      expect(evAuth.type).toBe('error')
      expect(evAuth.diagnostics?.errorCode).toBe(ERROR_CODES.MODEL_AUTH_ERROR)
      expect(evAuth.diagnostics?.httpStatus).toBe(401)
      expect(JSON.stringify(evAuth)).not.toContain(SECRET_API_KEY)

      // Verify ALL successful & failed Run Traces persisted cleanly to disk session snapshot with <=16 KB Thinking & zero API Key leakage
      const persistedSession = await ipc.invoke<AgentSessionSnapshot | null>(
        IPC_CHANNELS.AGENT_GET_SESSION,
        { projectId: proj.id },
      )
      expect(persistedSession).not.toBeNull()
      const rawSessionFile = readFileSync(
        join(proj.rootPath, '.fly-ui', 'sessions', 'current.json'),
        'utf8',
      )
      expect(rawSessionFile).not.toContain(SECRET_API_KEY)

      const persistedBriefMsg = persistedSession!.messages.find((m) => m.runId === rBrief.runId)
      expect(persistedBriefMsg?.badge).toBe('BRIEF')
      expect(persistedBriefMsg?.brief?.titleEn).toBe('Trunc Test')

      const persistedEmptyMsg = persistedSession!.messages.find((m) => m.runId === rEmpty.runId)
      expect(persistedEmptyMsg?.badge).toBe('ERROR')
      expect(persistedEmptyMsg?.diagnostics?.errorCode).toBe(ERROR_CODES.EMPTY_RESPONSE)
      expect(persistedEmptyMsg?.runTrace?.thinkingTruncated).toBe(true)
      expect(
        Buffer.byteLength(persistedEmptyMsg!.runTrace!.thinking, 'utf8'),
      ).toBeLessThanOrEqual(MAX_PERSISTED_THINKING_BYTES)

      const persistedTruncMsg = persistedSession!.messages.find((m) => m.runId === rTrunc.runId)
      expect(persistedTruncMsg?.diagnostics?.errorCode).toBe(ERROR_CODES.TOOL_ARGS_TRUNCATED)
      expect(persistedTruncMsg?.diagnostics?.finishReason).toBe('length')
      expect(persistedTruncMsg?.runTrace?.retryPayload?.kind).toBe('confirm_brief')

      const persistedTimeoutMsg = persistedSession!.messages.find((m) => m.runId === rTimeout.runId)
      expect(persistedTimeoutMsg?.diagnostics?.errorCode).toBe(ERROR_CODES.STREAM_IDLE_TIMEOUT)
    } finally {
      for (const r of openResponses) {
        if (!r.writableEnded) r.end()
      }
      llmServer.closeAllConnections?.()
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })
})

describe('Design Skill Full Prompt Injection, Auto BM25 Pre-Retrieval & 1280x800 Craft Contract', () => {
  let tempDir: string
  let db: AppDatabase
  let server: StaticPreviewServer
  let ipc: MockIpcRegistrar
  let events: AgentStreamEvent[]

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-skill-craft-'))
    db = new AppDatabase({ dbPath: join(tempDir, 'app.db'), defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockAsyncCipher)
    server = new StaticPreviewServer()
    ipc = new MockIpcRegistrar()
    events = []
    await server.start()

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

  it('auto-injects full SKILL.md (up to 8000 chars), references/*.md, zero-latency BM25 pre-retrieval, and 1280x800 desktop visual craft contract into Stage 1 and Stage 2 prompts', async () => {
    const capturedStage1Prompts: string[] = []
    const capturedStage2Prompts: string[] = []

    const llmServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const sysMsg = body.messages?.find((m) => m.role === 'system')?.content ?? ''
      const toolReplies = (body.messages ?? []).filter((m) => m.role === 'tool')

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (sysMsg.includes('Stage 1 Design Brief Planner')) {
        capturedStage1Prompts.push(sysMsg)
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: '青禾个人记账与月度预算',
                    titleEn: 'Sage Personal Budget Workbench',
                    summary:
                      '1280x800 桌面端采用 232px 左侧导航栏 + 顶栏时间维度切换与记一笔按钮 + 4 张 KPI 卡片（含深炭色月度结余主卡）+ 8:4 现金流 SVG 面积图、可筛选交易明细与右侧预算环形图',
                    summaryEn:
                      '1280x800 desktop sidebar cockpit with 4 KPI cards (charcoal hero balance anchor), 8:4 interactive SVG cashflow area chart + filterable ledger table, and budget donut rail',
                    accent: '#1F6F54',
                    paletteName: 'Warm Ledger Sage',
                    direction: 'editorial',
                    variantCount: 1,
                    artifactEngine: 'app-runtime',
                    knowledgeNotes: [
                      'pal-warm-ledger-sage: #1F6F54 accent on #F7F5F0 warm canvas',
                      'sty-sidebar-finance-cockpit: 232px sidebar + 4 KPI strip + 8:4 chart/budget split',
                      'ux-inline-svg-charts: responsive gradient area chart & donut ring with tabular-nums',
                    ],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        )
      } else {
        capturedStage2Prompts.push(sysMsg)
        if (toolReplies.length === 0) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_craft_ab',
                        function: {
                          name: 'write_artboard_files',
                          arguments: JSON.stringify({
                            artboards: [
                              {
                                title: '青禾记账工作台',
                                titleEn: 'Sage Budget Workbench',
                                themeMode: 'light',
                                artifactTier: 'app-runtime',
                                files: {
                                  'src/App.tsx': [
                                    "import { useState } from 'react'",
                                    "import { Plus, Wallet, TrendingUp } from 'lucide-react'",
                                    'export default function App() {',
                                    "  const [period, setPeriod] = useState<'month' | 'quarter'>('month')",
                                    '  return (',
                                    '    <div className="min-h-screen flex bg-[var(--proj-bg)] text-[var(--proj-text)]">',
                                    '      <aside className="w-60 border-r border-[var(--proj-border)] bg-[var(--proj-surface)] p-5"><Wallet className="w-5 h-5" /><span>Sage Ledger</span></aside>',
                                    '      <main className="flex-1 p-6 space-y-5">',
                                    '        <header className="flex items-center justify-between"><h1 className="text-2xl font-semibold">Monthly Budget</h1><button type="button" onClick={() => setPeriod(period === "month" ? "quarter" : "month")} className="px-4 py-2 rounded bg-[var(--proj-accent)] text-white flex items-center gap-2"><Plus className="w-4 h-4" />{period}</button></header>',
                                    '        <section className="grid grid-cols-4 gap-4"><div className="p-5 rounded-xl bg-[#14171C] text-white"><TrendingUp className="w-4 h-4" /><strong>¥12,480</strong></div></section>',
                                    '      </main>',
                                    '    </div>',
                                    '  )',
                                    '}',
                                  ].join('\n'),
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
            })}\n\n`,
          )
        } else {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: { content: JSON.stringify({ summary: '完成生成', summaryEn: 'Done' }) },
                  finish_reason: 'stop',
                },
              ],
            })}\n\n`,
          )
        }
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })

    await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()))
    const addr = llmServer.address() as { port: number }
    const stubUrl = `http://127.0.0.1:${addr.port}/v1`

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:skill-craft',
        plaintext: 'sk-skill-craft-123456',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Skill Craft Stub',
        baseUrl: stubUrl,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:skill-craft',
      })

      // Test with default `superdesign` skill on a personal budgeting prompt:
      // verifies full SKILL.md (>3500 chars tail included), references/design-system-guide.md,
      // AND cross-skill automatic BM25 pre-retrieval from ui-ux-pro-max CSV knowledge base!
      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Skill Craft Verification',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })

      const s1 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: '帮我设计一个个人记账与月度预算应用，包含趋势图表、分类占比与快速记一笔',
        attachmentLabels: [],
        cdpAudit: false,
      })

      let briefEv: AgentStreamEvent | undefined
      const d1 = Date.now() + 5000
      while (Date.now() < d1) {
        briefEv = events.find(
          (e) => e.runId === s1.runId && (e.type === 'brief' || e.type === 'error'),
        )
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefEv?.type, briefEv?.messageEn ?? briefEv?.message).toBe('brief')

      // Stage 1 system prompt assertions
      const s1Sys = capturedStage1Prompts[0] ?? ''
      // Full SKILL.md tail (well beyond old 3500 char cap) is present
      expect(s1Sys).toContain('## 6. Parallel Variants & Engineering Hygiene')
      // Auto-loaded references/design-system-guide.md is present
      expect(s1Sys).toContain('### Reference: references/design-system-guide.md')
      expect(s1Sys).toContain('Inline SVG Chart & List/Modal Blueprint')
      // Auto BM25 pre-retrieval injected relevant domain palette & desktop layout
      expect(s1Sys).toContain('Retrieved Design Knowledge (Auto BM25 Pre-Retrieval')
      expect(s1Sys).toContain('pal-warm-ledger-sage')
      expect(s1Sys).toContain('sty-sidebar-finance-cockpit')
      // Zero spurious Python fallback notices emitted during auto BM25 pre-retrieval
      expect(
        events.some(
          (e) =>
            e.runId === s1.runId &&
            e.type === 'runtime_progress' &&
            e.runtimeProgress?.stage === 'fallback',
        ),
      ).toBe(false)

      // Confirm brief and inspect Stage 2 system prompt
      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: proj.id,
        accent: '#1F6F54',
        direction: 'editorial',
        variantCount: 1,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })

      let completeEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 5000
      while (Date.now() < d2) {
        completeEv = events.find(
          (e) => e.runId === s2.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (completeEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(completeEv?.type, completeEv?.messageEn ?? completeEv?.message).toBe('complete')

      const s2Sys = capturedStage2Prompts[0] ?? ''
      // Full SKILL.md + references/*.md auto-injected in Stage 2
      expect(s2Sys).toContain('## 6. Parallel Variants & Engineering Hygiene')
      expect(s2Sys).toContain('### Reference: references/design-system-guide.md')
      // Synthesized Brief + BM25 knowledge injected in Stage 2
      expect(s2Sys).toContain('Synthesized Knowledge Notes:')
      expect(s2Sys).toContain('pal-warm-ledger-sage')
      expect(s2Sys).toContain('sty-sidebar-finance-cockpit')
      // 1280x800 Desktop Viewport & Art-Directed Craft Contract injected in Stage 2 (no hardcoded SaaS boilerplate)
      expect(s2Sys).toContain('TARGET VIEWPORT & ART-DIRECTED EXECUTION (1280×800 Desktop-First)')
      expect(s2Sys).toContain('Obey the Active Design Skill & Full Project Tokens Worldview')
      expect(s2Sys).toContain('Unmistakable Visual Craft & Tactile Detail')
      expect(s2Sys).toContain('color-mix(in srgb, var(--proj-accent) 12%, transparent)')
      expect(s2Sys).toContain('var(--proj-font-heading)')
      // Technical guardrails preserved
      expect(s2Sys).toContain('tsc --noEmit')
    } finally {
      llmServer.closeAllConnections?.()
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })

  it('liberates untouched blank projects to plan & persist bespoke 6-color darkroom tokens & typography through Stage 1 and Stage 2', async () => {
    const capturedStage1: string[] = []
    let stage = 0

    const llmServer: Server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
      }
      stage += 1
      if (stage === 1) {
        capturedStage1.push(body.messages?.find((m) => m.role === 'system')?.content ?? '')
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    title: 'OP-1 暗房合成器',
                    titleEn: 'OP-1 Darkroom Synth',
                    summary: '精密工业暗房合成器工作台，深炭机身与信号橙刻度。',
                    summaryEn: 'Precision darkroom hardware synthesizer chassis with signal-orange ticks.',
                    accent: '#FF4D00',
                    colors: {
                      background: '#0B0B0E',
                      surface: '#14161A',
                      text: '#F2EFE9',
                      muted: '#8D93A0',
                      border: '#262A33',
                      accent: '#FF4D00',
                    },
                    paletteName: 'Obsidian Hardware',
                    headingFamily: '"SF Mono", Menlo, monospace',
                    fontFamily: '"Avenir Next", "PingFang SC", sans-serif',
                    radius: 4,
                    direction: 'hardware-darkroom',
                    variantCount: 1,
                    artifactEngine: 'app-runtime',
                    knowledgeNotes: ['Use matte charcoal recessed panels and signal-orange active LEDs.'],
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

      const synthApp = [
        "import { useState } from 'react'",
        "import { Play, Square } from 'lucide-react'",
        'export default function App() {',
        '  const [playing, setPlaying] = useState(false)',
        '  return (',
        '    <div style={{ background: "var(--proj-bg)", color: "var(--proj-text)" }} className="min-h-screen p-8">',
        '      <h1 style={{ fontFamily: "var(--proj-font-heading)" }}>OP-1 STUDIO</h1>',
        '      <button type="button" onClick={() => setPlaying((p) => !p)}>{playing ? <Square size={14} /> : <Play size={14} />}</button>',
        '    </div>',
        '  )',
        '}',
      ].join('\n')

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_synth_1',
                    type: 'function',
                    function: {
                      name: 'write_artboard_files',
                      arguments: JSON.stringify({
                        summary: '已生成暗房工业合成器',
                        summaryEn: 'Generated darkroom hardware synth',
                        artboards: [
                          {
                            title: 'OP-1 暗房合成器',
                            titleEn: 'OP-1 Darkroom Synth',
                            themeMode: 'dark',
                            artifactTier: 'app-runtime',
                            files: { 'src/App.tsx': synthApp },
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
    })

    await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()))
    const addr = llmServer.address() as { port: number }

    try {
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, {
        keyId: 'route:bespoke-token',
        plaintext: 'sk-bespoke-test-1234',
      })
      await ipc.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, {
        roleSlot: 'architect',
        provider: 'openai',
        label: 'Bespoke Token Route',
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        modelName: 'gpt-4.1',
        priority: 1,
        enabled: true,
        secretRef: 'route:bespoke-token',
      })

      const proj = await ipc.invoke<ProjectMeta>(IPC_CHANNELS.PROJECT_CREATE, {
        name: 'Darkroom Synth Studio',
        mode: 'standalone',
        activeSkillSlug: 'frontend-design',
      })

      const s1 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
        projectId: proj.id,
        prompt: '设计一台精密暗房工业风模拟合成器与鼓机工作站',
        attachmentLabels: [],
        cdpAudit: false,
      })

      let briefEv: AgentStreamEvent | undefined
      const d1 = Date.now() + 5000
      while (Date.now() < d1) {
        briefEv = events.find(
          (e) => e.runId === s1.runId && (e.type === 'brief' || e.type === 'error'),
        )
        if (briefEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(briefEv?.type, briefEv?.messageEn ?? briefEv?.message).toBe('brief')
      expect(capturedStage1[0]).toContain('Token Mode: FRESH BLANK PROJECT')
      expect(briefEv?.brief?.tokenPlan?.colors?.background).toBe('#0B0B0E')
      expect(briefEv?.brief?.tokenPlan?.headingFamily).toContain('SF Mono')

      const s2 = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, {
        briefId: briefEv!.brief!.id,
        projectId: proj.id,
        accent: '#FF4D00',
        direction: 'hardware-darkroom',
        variantCount: 1,
        fastSkip: false,
        artifactEngine: 'app-runtime',
      })

      let completeEv: AgentStreamEvent | undefined
      const d2 = Date.now() + 5000
      while (Date.now() < d2) {
        completeEv = events.find(
          (e) => e.runId === s2.runId && (e.type === 'complete' || e.type === 'error'),
        )
        if (completeEv) break
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(completeEv?.type, completeEv?.messageEn ?? completeEv?.message).toBe('complete')
      expect(completeEv?.tokens?.colors.background).toBe('#0B0B0E')
      expect(completeEv?.tokens?.colors.surface).toBe('#14161A')
      expect(completeEv?.tokens?.colors.accent).toBe('#FF4D00')
      expect(completeEv?.tokens?.paletteName).toBe('Obsidian Hardware')
      expect(completeEv?.tokens?.typography.headingFamily).toContain('SF Mono')
      expect(completeEv?.tokens?.radius).toBe(4)
    } finally {
      llmServer.closeAllConnections?.()
      await new Promise<void>((r) => llmServer.close(() => r()))
    }
  })
})
