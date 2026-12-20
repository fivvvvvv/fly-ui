import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { probeModelConnection } from '@main/model/connectionProbe'
import { invokeModelAdapter, ModelAdapterError } from '@main/model/llmAdapter'
import { ModelRouter } from '@main/model/modelRouter'
import type { ModelFailoverEvent } from '@main/model/types'
import { AppDatabase } from '@main/storage/database'
import { SafeStorageSecretStore, type SecretCipher } from '@main/storage/secretStore'
import type { ModelRouteConfig } from '@shared/types/domain'

interface CapturedRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: unknown
}

function makeRoute(
  overrides: Partial<ModelRouteConfig> & Pick<ModelRouteConfig, 'provider' | 'baseUrl' | 'modelName'>,
): ModelRouteConfig {
  return {
    id: overrides.id ?? `route-${overrides.provider}`,
    roleSlot: overrides.roleSlot ?? 'architect',
    provider: overrides.provider,
    label: overrides.label ?? overrides.provider,
    baseUrl: overrides.baseUrl,
    modelName: overrides.modelName,
    priority: overrides.priority ?? 1,
    enabled: overrides.enabled ?? true,
    secretRef: overrides.secretRef ?? `route:${overrides.provider}`,
    hasSecret: overrides.hasSecret ?? true,
    maskedSecret: overrides.maskedSecret ?? 'sk-t••••123',
    updatedAt: overrides.updatedAt ?? new Date().toISOString(),
  }
}

describe('4-Protocol Native Fetch Adapter (Loopback HTTP Stub)', () => {
  let server: Server
  let baseUrl: string
  let captured: CapturedRequest[]
  let handler: (req: IncomingMessage, res: ServerResponse, bodyText: string) => void | Promise<void>

  beforeEach(async () => {
    captured = []
    handler = (_req, res) => {
      res.statusCode = 404
      res.end('Unhandled stub route')
    }
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const bodyText = Buffer.concat(chunks).toString('utf8')
      let parsedBody: unknown = bodyText
      try {
        parsedBody = bodyText ? JSON.parse(bodyText) : null
      } catch {
        // keep raw text
      }
      captured.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body: parsedBody,
      })
      await handler(req, res, bodyText)
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind stub server')
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('rejects non-http(s) baseUrl protocols before making any network request', async () => {
    const route = makeRoute({
      provider: 'openai',
      baseUrl: 'file:///etc/passwd',
      modelName: 'gpt-4.1',
    })

    await expect(
      invokeModelAdapter(route, 'sk-test-123456', {
        messages: [{ role: 'user', content: 'hello' }],
      }),
    ).rejects.toMatchObject({
      name: 'ModelAdapterError',
      kind: 'invalid_url',
      retryable: false,
    })
    expect(captured).toHaveLength(0)
  })

  it('adapts OpenAI-Compatible streaming SSE, tool calling, multimodal images, and custom subpaths', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello ' } }],
        })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                content: 'world',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'write_artboard', arguments: '{"title":' },
                  },
                ],
              },
            },
          ],
        })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '"Studio"}' } }],
              },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 8 },
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const deltas: string[] = []
    const route = makeRoute({
      provider: 'openai',
      baseUrl: `${baseUrl}/proxy/v1/`,
      modelName: 'gpt-4.1',
    })

    const result = await invokeModelAdapter(route, 'sk-openai-test-key', {
      systemPrompt: 'You are a UI architect.',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Inspect this wireframe' },
            { type: 'image', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' },
          ],
        },
      ],
      tools: [
        {
          name: 'write_artboard',
          description: 'Write an Artboard HTML file',
          inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
        },
      ],
      stream: true,
      onDelta: (d) => {
        if (d.type === 'text') deltas.push(d.text)
      },
    })

    expect(captured).toHaveLength(1)
    expect(captured[0].url).toBe('/proxy/v1/chat/completions')
    expect(captured[0].headers.authorization).toBe('Bearer sk-openai-test-key')

    const reqBody = captured[0].body as {
      model: string
      stream: boolean
      messages: Array<{ role: string; content: unknown }>
      tools: Array<{ type: string; function: { name: string } }>
    }
    expect(reqBody.model).toBe('gpt-4.1')
    expect(reqBody.stream).toBe(true)
    expect(reqBody.messages[0]).toEqual({ role: 'system', content: 'You are a UI architect.' })
    expect(reqBody.messages[1].content).toEqual([
      { type: 'text', text: 'Inspect this wireframe' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
    ])
    expect(reqBody.tools[0].function.name).toBe('write_artboard')

    expect(deltas.join('')).toBe('Hello world')
    expect(result.text).toBe('Hello world')
    expect(result.finishReason).toBe('tool_calls')
    expect(result.toolCalls).toEqual([
      {
        id: 'call_1',
        name: 'write_artboard',
        arguments: { title: 'Studio' },
        rawArguments: '{"title":"Studio"}',
      },
    ])
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 8 })
  })

  it('adapts Anthropic Messages streaming SSE, tool_use, and base64 multimodal images', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(
        `event: message_start\ndata: ${JSON.stringify({
          type: 'message_start',
          message: { usage: { input_tokens: 21 } },
        })}\n\n`,
      )
      res.write(
        `event: content_block_start\ndata: ${JSON.stringify({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })}\n\n`,
      )
      res.write(
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Designing Artboard' },
        })}\n\n`,
      )
      res.write(
        `event: content_block_start\ndata: ${JSON.stringify({
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'toolu_1', name: 'apply_tokens' },
        })}\n\n`,
      )
      res.write(
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json: '{"accent":"#2563EB"}' },
        })}\n\n`,
      )
      res.write(
        `event: message_delta\ndata: ${JSON.stringify({
          type: 'message_delta',
          delta: { stop_reason: 'tool_use' },
          usage: { output_tokens: 14 },
        })}\n\n`,
      )
      res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`)
      res.end()
    }

    const route = makeRoute({
      provider: 'anthropic',
      baseUrl,
      modelName: 'claude-sonnet-4-5',
    })

    const result = await invokeModelAdapter(route, 'sk-ant-test-key', {
      systemPrompt: 'System guidance',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Audit screenshot' },
            { type: 'image', mimeType: 'image/jpeg', dataBase64: '/9j/4AAQ' },
          ],
        },
      ],
      tools: [
        {
          name: 'apply_tokens',
          description: 'Apply Project Tokens',
          inputSchema: { type: 'object', properties: { accent: { type: 'string' } } },
        },
      ],
    })

    expect(captured[0].url).toBe('/v1/messages')
    expect(captured[0].headers['x-api-key']).toBe('sk-ant-test-key')
    expect(captured[0].headers['anthropic-version']).toBe('2023-06-01')

    const body = captured[0].body as {
      system: string
      messages: Array<{ content: unknown[] }>
      tools: Array<{ name: string; input_schema: unknown }>
    }
    expect(body.system).toBe('System guidance')
    expect(body.messages[0].content[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4AAQ' },
    })
    expect(body.tools[0].name).toBe('apply_tokens')

    expect(result.text).toBe('Designing Artboard')
    expect(result.finishReason).toBe('tool_calls')
    expect(result.toolCalls).toEqual([
      {
        id: 'toolu_1',
        name: 'apply_tokens',
        arguments: { accent: '#2563EB' },
        rawArguments: '{"accent":"#2563EB"}',
      },
    ])
    expect(result.usage).toEqual({ inputTokens: 21, outputTokens: 14 })
  })

  it('adapts Google Gemini streaming SSE, functionCall, and inlineData multimodal images', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'Checked contrast. ' },
                  { functionCall: { name: 'patch_element', args: { loc: 'hero:10:2' } } },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 11 },
        })}\n\n`,
      )
      res.end()
    }

    const route = makeRoute({
      provider: 'gemini',
      baseUrl,
      modelName: 'gemini-2.5-flash',
    })

    const result = await invokeModelAdapter(route, 'AIzaSy-test-key', {
      systemPrompt: 'Vision critic',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Check overflow' },
            { type: 'image', mimeType: 'image/png', dataBase64: 'AAAA' },
          ],
        },
      ],
      tools: [
        {
          name: 'patch_element',
          description: 'Patch element',
          inputSchema: { type: 'object' },
        },
      ],
    })

    expect(captured[0].url).toBe('/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
    expect(captured[0].headers['x-goog-api-key']).toBe('AIzaSy-test-key')
    const body = captured[0].body as {
      contents: Array<{ parts: unknown[] }>
    }
    expect(body.contents[0].parts[1]).toEqual({
      inlineData: { mimeType: 'image/png', data: 'AAAA' },
    })
    expect(result.text).toBe('Checked contrast. ')
    expect(result.toolCalls).toEqual([
      { id: 'gemini_0', name: 'patch_element', arguments: { loc: 'hero:10:2' } },
    ])
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 11 })
  })

  it('adapts Local Ollama NDJSON streaming, tool_calls, and multimodal images without requiring API key', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      res.write(`${JSON.stringify({ message: { role: 'assistant', content: 'Local ' }, done: false })}\n`)
      res.write(
        `${JSON.stringify({
          message: {
            role: 'assistant',
            content: 'reply',
            tool_calls: [{ function: { name: 'read_brief', arguments: { id: 'b1' } } }],
          },
          done: true,
          done_reason: 'stop',
          prompt_eval_count: 15,
          eval_count: 9,
        })}\n`,
      )
      res.end()
    }

    const route = makeRoute({
      provider: 'ollama',
      baseUrl,
      modelName: 'qwen2.5-coder:14b',
      hasSecret: false,
      maskedSecret: null,
    })

    const result = await invokeModelAdapter(route, null, {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Summarize UI' },
            { type: 'image', mimeType: 'image/png', dataBase64: 'BBBB' },
          ],
        },
      ],
    })

    expect(captured[0].url).toBe('/api/chat')
    expect(captured[0].headers.authorization).toBeUndefined()
    const body = captured[0].body as { messages: Array<{ images?: string[] }> }
    expect(body.messages[0].images).toEqual(['BBBB'])
    expect(result.text).toBe('Local reply')
    expect(result.toolCalls).toEqual([
      { id: 'ollama_0', name: 'read_brief', arguments: { id: 'b1' } },
    ])
    expect(result.usage).toEqual({ inputTokens: 15, outputTokens: 9 })
  })

  it('aborts an in-flight request immediately via AbortSignal and detects mid-stream SSE drop', async () => {
    const controller = new AbortController()
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`)
      setTimeout(() => controller.abort(), 20)
    }

    const route = makeRoute({ provider: 'openai', baseUrl, modelName: 'gpt-4.1' })

    await expect(
      invokeModelAdapter(route, 'sk-test', {
        messages: [{ role: 'user', content: 'hi' }],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ kind: 'aborted', retryable: false })

    // Mid-stream SSE drop (closes without [DONE] or finish_reason)
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'halfway' } }] })}\n\n`)
      res.end()
    }

    let caught: unknown
    try {
      await invokeModelAdapter(route, 'sk-test', {
        messages: [{ role: 'user', content: 'hi' }],
      })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ModelAdapterError)
    expect((caught as ModelAdapterError).kind).toBe('stream_dropped')
    expect((caught as ModelAdapterError).retryable).toBe(true)
  })
})

const testCipher: SecretCipher = {
  backendName: 'safeStorage',
  isEncryptionAvailableAsync: async () => true,
  encryptStringAsync: async (s) => Buffer.from(s, 'utf8'),
  decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: b.toString('utf8') }),
}

describe('ModelRouter Failover, Cooldown & Slot Fallback (Loopback HTTP Stub)', () => {
  let tempDir: string
  let db: AppDatabase
  let secretStore: SafeStorageSecretStore
  let server: Server
  let baseUrl: string
  let requestLog: Array<{ url: string; auth?: string; xApiKey?: string; model?: string }>
  let handler: (req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>) => void

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-router-'))
    db = new AppDatabase({ dbPath: join(tempDir, 'app.db'), defaultTheme: 'obsidian' })
    secretStore = new SafeStorageSecretStore(db.db, testCipher)
    requestLog = []
    handler = (_req, res) => {
      res.statusCode = 404
      res.end()
    }
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      let parsed: Record<string, unknown> = {}
      try {
        parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      } catch {
        // ignore
      }
      requestLog.push({
        url: req.url ?? '/',
        auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
        xApiKey: typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : undefined,
        model: typeof parsed.model === 'string' ? parsed.model : undefined,
      })
      handler(req, res, parsed)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No address')
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    db.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('retries once on 429/503/SSE-drop, trips 60s cooldown, fails over to same-provider backup key, and emits failover event + audit', async () => {
    await secretStore.setSecret('route:oa-1', 'sk-primary-111111')
    await secretStore.setSecret('route:oa-2', 'sk-backup-222222')

    db.saveModelRoute({
      id: 'route-oa-1',
      roleSlot: 'architect',
      provider: 'openai',
      label: 'OpenAI Primary',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1',
      priority: 1,
      enabled: true,
      secretRef: 'route:oa-1',
    })
    db.saveModelRoute({
      id: 'route-oa-2',
      roleSlot: 'architect',
      provider: 'openai',
      label: 'OpenAI Backup',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1-mini',
      priority: 2,
      enabled: true,
      secretRef: 'route:oa-2',
    })

    let primaryAttempts = 0
    handler = (req, res) => {
      if (req.headers.authorization === 'Bearer sk-primary-111111') {
        primaryAttempts++
        if (primaryAttempts === 1) {
          res.writeHead(429, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'rate limited' } }))
          return
        }
        // Second attempt drops SSE stream mid-flight
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'cut' } }] })}\n\n`)
        res.end()
        return
      }

      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Recovered on backup' }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    let fakeNow = 1_000_000
    const sleepDelays: number[] = []
    const failovers: ModelFailoverEvent[] = []
    const router = new ModelRouter({
      database: db,
      secretStore,
      cooldownMs: 60_000,
      retryDelayMs: 800,
      now: () => fakeNow,
      sleep: async (ms) => {
        sleepDelays.push(ms)
      },
      onFailover: (ev) => failovers.push(ev),
    })

    const res1 = await router.generate('architect', {
      messages: [{ role: 'user', content: 'Design hero' }],
    })

    expect(res1.text).toBe('Recovered on backup')
    expect(res1.routeId).toBe('route-oa-2')
    expect(primaryAttempts).toBe(2) // initial + 1 retry
    expect(sleepDelays).toEqual([800])
    expect(failovers).toHaveLength(1)
    expect(failovers[0]).toMatchObject({
      roleSlot: 'architect',
      fromRouteId: 'route-oa-1',
      toRouteId: 'route-oa-2',
      cooldownMs: 60_000,
    })

    const auditRows = db.db
      .prepare("SELECT * FROM audit_logs WHERE category = 'model-router'")
      .all() as Array<{ message: string }>
    expect(auditRows.length).toBeGreaterThanOrEqual(1)

    // Subsequent call within 60s skips cooled-down route-oa-1 completely
    requestLog = []
    fakeNow += 30_000
    const res2 = await router.generate('architect', {
      messages: [{ role: 'user', content: 'Second request' }],
    })
    expect(res2.routeId).toBe('route-oa-2')
    expect(requestLog).toHaveLength(1)
    expect(requestLog[0].auth).toBe('Bearer sk-backup-222222')

    // After 60s cooldown expires, primary is eligible again (and if healthy, serves request)
    fakeNow += 31_000
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Primary back online' }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }
    requestLog = []
    const res3 = await router.generate('architect', {
      messages: [{ role: 'user', content: 'Third request' }],
    })
    expect(res3.routeId).toBe('route-oa-1')
    expect(res3.text).toBe('Primary back online')
  })

  it('skips retry on 401/403 auth errors and fails over immediately', async () => {
    await secretStore.setSecret('route:ant-1', 'sk-ant-expired-key')
    await secretStore.setSecret('route:oa-2', 'sk-oa-healthy-key')

    db.saveModelRoute({
      id: 'route-ant-1',
      roleSlot: 'architect',
      provider: 'anthropic',
      label: 'Anthropic Primary',
      baseUrl,
      modelName: 'claude-sonnet-4-5',
      priority: 1,
      enabled: true,
      secretRef: 'route:ant-1',
    })
    db.saveModelRoute({
      id: 'route-oa-2',
      roleSlot: 'architect',
      provider: 'openai',
      label: 'OpenAI Backup',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1',
      priority: 2,
      enabled: true,
      secretRef: 'route:oa-2',
    })

    handler = (req, res) => {
      if (req.headers['x-api-key'] === 'sk-ant-expired-key') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Failover immediate' }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const sleepDelays: number[] = []
    const failovers: ModelFailoverEvent[] = []
    const router = new ModelRouter({
      database: db,
      secretStore,
      sleep: async (ms) => {
        sleepDelays.push(ms)
      },
      onFailover: (ev) => failovers.push(ev),
    })

    const res = await router.generate('architect', {
      messages: [{ role: 'user', content: 'Hello' }],
    })

    expect(res.text).toBe('Failover immediate')
    expect(res.routeId).toBe('route-oa-2')
    expect(sleepDelays).toEqual([]) // NO retry delay on 401!
    expect(requestLog.filter((r) => r.url === '/v1/messages')).toHaveLength(1)
    expect(failovers).toHaveLength(1)
    expect(failovers[0].statusCode).toBe(401)
  })

  it('falls back to architect routes when vision or fast slot has no enabled routes', async () => {
    await secretStore.setSecret('route:arch-1', 'sk-arch-key-12345')
    db.saveModelRoute({
      id: 'route-arch-1',
      roleSlot: 'architect',
      provider: 'openai',
      label: 'Architect Main',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1',
      priority: 1,
      enabled: true,
      secretRef: 'route:arch-1',
    })
    // Disabled vision route should NOT block fallback to architect
    db.saveModelRoute({
      id: 'route-vis-disabled',
      roleSlot: 'vision',
      provider: 'ollama',
      label: 'Disabled Vision',
      baseUrl,
      modelName: 'llava',
      priority: 1,
      enabled: false,
      secretRef: 'route:vis-disabled',
    })

    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Served by architect fallback' }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const router = new ModelRouter({ database: db, secretStore })
    const visionRes = await router.generate('vision', {
      messages: [{ role: 'user', content: 'Audit image' }],
    })
    const fastRes = await router.generate('fast', {
      messages: [{ role: 'user', content: 'Quick brief' }],
    })

    expect(visionRes.routeId).toBe('route-arch-1')
    expect(fastRes.routeId).toBe('route-arch-1')
  })

  it('retries once on 503 and timeout, then fails over to healthy backup route', async () => {
    await secretStore.setSecret('route:p1', 'sk-p1-111111')
    await secretStore.setSecret('route:p2', 'sk-p2-222222')

    db.saveModelRoute({
      id: 'route-p1',
      roleSlot: 'fast',
      provider: 'openai',
      label: 'Fast Primary',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1-mini',
      priority: 1,
      enabled: true,
      secretRef: 'route:p1',
    })
    db.saveModelRoute({
      id: 'route-p2',
      roleSlot: 'fast',
      provider: 'openai',
      label: 'Fast Backup',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1-nano',
      priority: 2,
      enabled: true,
      secretRef: 'route:p2',
    })

    let p1Hits = 0
    handler = (req, res) => {
      if (req.headers.authorization === 'Bearer sk-p1-111111') {
        p1Hits++
        if (p1Hits === 1) {
          res.writeHead(503, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'upstream unavailable' } }))
          return
        }
        // Second attempt stalls past timeoutMs
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Fast backup ok' }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const sleepDelays: number[] = []
    const router = new ModelRouter({
      database: db,
      secretStore,
      retryDelayMs: 100,
      sleep: async (ms) => {
        sleepDelays.push(ms)
      },
    })

    const res = await router.generate('fast', {
      messages: [{ role: 'user', content: 'Fast task' }],
      timeoutMs: 40,
    })

    expect(p1Hits).toBe(2)
    expect(sleepDelays).toEqual([100])
    expect(res.routeId).toBe('route-p2')
    expect(res.text).toBe('Fast backup ok')
  })

  it('falls back smoothly from fast to healthy architect route when fast routes are missing secrets or all in cooldown', async () => {
    await secretStore.setSecret('route:arch-healthy', 'sk-arch-healthy')

    db.saveModelRoute({
      id: 'route-arch-healthy',
      roleSlot: 'architect',
      provider: 'openai',
      label: 'Architect Healthy',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1',
      priority: 1,
      enabled: true,
      secretRef: 'route:arch-healthy',
    })
    // Enabled fast route WITHOUT secret in secretStore (hasSecret = false)
    db.saveModelRoute({
      id: 'route-fast-no-secret',
      roleSlot: 'fast',
      provider: 'openai',
      label: 'Fast No Secret',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1-mini',
      priority: 1,
      enabled: true,
      secretRef: 'route:fast-missing',
    })

    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Fallback architect served' }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const router = new ModelRouter({ database: db, secretStore })

    // 1) All fast routes missing secret -> smoothly falls back to healthy architect route
    const resMissing = await router.generate('fast', {
      messages: [{ role: 'user', content: 'Scoped edit' }],
    })
    expect(resMissing.routeId).toBe('route-arch-healthy')
    expect(resMissing.text).toBe('Fallback architect served')

    // 2) Fast route WITH secret fails with 401 -> enters cooldown -> subsequent fast calls use architect
    await secretStore.setSecret('route:fast-401', 'sk-fast-expired')
    db.saveModelRoute({
      id: 'route-fast-401',
      roleSlot: 'fast',
      provider: 'openai',
      label: 'Fast Expired',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'gpt-4.1-mini',
      priority: 2,
      enabled: true,
      secretRef: 'route:fast-401',
    })
    handler = (req, res) => {
      if (req.headers.authorization === 'Bearer sk-fast-expired') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'expired fast key' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Architect after fast cooldown' }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const resFailover = await router.generate('fast', {
      messages: [{ role: 'user', content: 'First fast call' }],
    })
    expect(resFailover.routeId).toBe('route-arch-healthy')

    requestLog = []
    const resCooldownFallback = await router.generate('fast', {
      messages: [{ role: 'user', content: 'Second fast call while in cooldown' }],
    })
    expect(resCooldownFallback.routeId).toBe('route-arch-healthy')
    expect(requestLog).toHaveLength(1)
    expect(requestLog[0].auth).toBe('Bearer sk-arch-healthy')
  })
})

describe('Issue #22: Full-Protocol Thinking Stream Isolation, Idle Timeout & Protocol Robustness', () => {
  let server: Server
  let baseUrl: string
  let captured: CapturedRequest[]
  let handler: (req: IncomingMessage, res: ServerResponse, bodyText: string) => void | Promise<void>

  beforeEach(async () => {
    captured = []
    handler = (_req, res) => {
      res.statusCode = 404
      res.end('Unhandled stub route')
    }
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const bodyText = Buffer.concat(chunks).toString('utf8')
      let parsedBody: unknown = bodyText
      try {
        parsedBody = bodyText ? JSON.parse(bodyText) : null
      } catch {
        // keep raw text
      }
      captured.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body: parsedBody,
      })
      await handler(req, res, bodyText)
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind stub server')
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterEach(async () => {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('extracts and isolates Thinking Stream across OpenAI-compatible (reasoning_content & reasoning), Anthropic (thinking_delta skipping signature_delta), Gemini (part.thought=true), Ollama (message.thinking), and chunk-split inline <think> tags without polluting JSON text', async () => {
    // 1) OpenAI-compatible: reasoning_content + reasoning + clean JSON text
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                reasoning_content: 'Drafting {"broken": true, ```code```} ',
              },
            },
          ],
        })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                reasoning: 'Check palette {invalid json}',
              },
            },
          ],
        })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: { content: '{"title":"OpenAI Clean","accent":"#2563EB"}' },
              finish_reason: 'stop',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const openAiReasoning: string[] = []
    const openAiText: string[] = []
    const openAiRes = await invokeModelAdapter(
      makeRoute({ provider: 'openai', baseUrl: `${baseUrl}/v1`, modelName: 'deepseek-reasoner' }),
      'sk-oa-think',
      {
        messages: [{ role: 'user', content: 'Plan brief' }],
        stream: true,
        onDelta: (d) => {
          if (d.type === 'reasoning') openAiReasoning.push(d.text)
          if (d.type === 'text') openAiText.push(d.text)
        },
      },
    )
    expect(openAiReasoning.join('')).toContain('Drafting {"broken": true')
    expect(openAiReasoning.join('')).toContain('Check palette {invalid json}')
    expect(openAiRes.reasoning).toBe(openAiReasoning.join(''))
    expect(openAiRes.hasNativeReasoning).toBe(true)
    expect(openAiText.join('')).toBe('{"title":"OpenAI Clean","accent":"#2563EB"}')
    expect(JSON.parse(openAiRes.text)).toEqual({ title: 'OpenAI Clean', accent: '#2563EB' })

    // 2) Anthropic: thinking block + thinking_delta + signature_delta (ignored) + text_delta
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(
        `event: content_block_start\ndata: ${JSON.stringify({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: 'Anthropic initial thought. ' },
        })}\n\n`,
      )
      res.write(
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'Considering {bad: json} layout.' },
        })}\n\n`,
      )
      res.write(
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'signature_delta', signature: 'sig_opaque_noise_123456' },
        })}\n\n`,
      )
      res.write(
        `event: content_block_start\ndata: ${JSON.stringify({
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text', text: '' },
        })}\n\n`,
      )
      res.write(
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: '{"title":"Anthropic Clean"}' },
        })}\n\n`,
      )
      res.write(
        `event: message_delta\ndata: ${JSON.stringify({
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
        })}\n\n`,
      )
      res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`)
      res.end()
    }

    const antReasoning: string[] = []
    const antRes = await invokeModelAdapter(
      makeRoute({ provider: 'anthropic', baseUrl, modelName: 'claude-sonnet-4-5' }),
      'sk-ant-think',
      {
        messages: [{ role: 'user', content: 'Plan brief' }],
        stream: true,
        onDelta: (d) => {
          if (d.type === 'reasoning') antReasoning.push(d.text)
        },
      },
    )
    expect(antReasoning.join('')).toBe('Anthropic initial thought. Considering {bad: json} layout.')
    expect(antReasoning.join('')).not.toContain('sig_opaque_noise')
    expect(antRes.text).toBe('{"title":"Anthropic Clean"}')
    expect(JSON.parse(antRes.text)).toEqual({ title: 'Anthropic Clean' })

    // 3) Gemini: part.thought === true strictly isolated from text (fixes JSON corruption bug)
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    thought: true,
                    text: 'Gemini thinking with {unclosed brace and ```json\n{"wrong":1}\n```',
                  },
                  {
                    thought: false,
                    text: '{"title":"Gemini Clean","variantCount":1}',
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        })}\n\n`,
      )
      res.end()
    }

    const geminiReasoning: string[] = []
    const geminiText: string[] = []
    const geminiRes = await invokeModelAdapter(
      makeRoute({ provider: 'gemini', baseUrl, modelName: 'gemini-2.5-flash' }),
      'AIzaSy-think',
      {
        messages: [{ role: 'user', content: 'Plan brief' }],
        stream: true,
        onDelta: (d) => {
          if (d.type === 'reasoning') geminiReasoning.push(d.text)
          if (d.type === 'text') geminiText.push(d.text)
        },
      },
    )
    expect(geminiReasoning.join('')).toContain('Gemini thinking with {unclosed brace')
    expect(geminiText.join('')).toBe('{"title":"Gemini Clean","variantCount":1}')
    expect(JSON.parse(geminiRes.text)).toEqual({ title: 'Gemini Clean', variantCount: 1 })

    // 4) Ollama: message.thinking isolated from message.content
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      res.write(
        `${JSON.stringify({
          message: { role: 'assistant', thinking: 'Ollama step 1 {noise} ', content: '' },
          done: false,
        })}\n`,
      )
      res.write(
        `${JSON.stringify({
          message: { role: 'assistant', thinking: 'step 2', content: '{"title":"Ollama Clean"}' },
          done: true,
          done_reason: 'stop',
        })}\n`,
      )
      res.end()
    }

    const ollamaReasoning: string[] = []
    const ollamaRes = await invokeModelAdapter(
      makeRoute({ provider: 'ollama', baseUrl, modelName: 'qwen3:14b', hasSecret: false }),
      null,
      {
        messages: [{ role: 'user', content: 'Plan brief' }],
        stream: true,
        onDelta: (d) => {
          if (d.type === 'reasoning') ollamaReasoning.push(d.text)
        },
      },
    )
    expect(ollamaReasoning.join('')).toBe('Ollama step 1 {noise} step 2')
    expect(ollamaRes.text).toBe('{"title":"Ollama Clean"}')
    expect(JSON.parse(ollamaRes.text)).toEqual({ title: 'Ollama Clean' })

    // 5) Inline <think>...</think> split across chunk boundaries (preserving non-think JSX tags like <div>)
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      const pieces = [
        '<thi',
        'nk>Reasoning {broken: json} ```tsx\n<div />\n```</thi',
        'nk>{"title":"Inline Strip","html":"<div>Ok</div>"}',
      ]
      for (const piece of pieces) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const inlineReasoning: string[] = []
    const inlineText: string[] = []
    const inlineRes = await invokeModelAdapter(
      makeRoute({ provider: 'openai', baseUrl: `${baseUrl}/v1`, modelName: 'qwen-qwq' }),
      'sk-inline',
      {
        messages: [{ role: 'user', content: 'Plan brief' }],
        stream: true,
        onDelta: (d) => {
          if (d.type === 'reasoning') inlineReasoning.push(d.text)
          if (d.type === 'text') inlineText.push(d.text)
        },
      },
    )
    expect(inlineReasoning.join('')).toContain('Reasoning {broken: json}')
    expect(inlineText.join('')).toBe('{"title":"Inline Strip","html":"<div>Ok</div>"}')
    expect(JSON.parse(inlineRes.text)).toEqual({
      title: 'Inline Strip',
      html: '<div>Ok</div>',
    })
  })

  it('resets idle stream timeout on every reasoning/text/tool chunk, fails on prolonged silence, and enforces total timeout ceiling', async () => {
    const route = makeRoute({ provider: 'openai', baseUrl: `${baseUrl}/v1`, modelName: 'deepseek-r1' })

    // 1) Continuous slow reasoning + text chunks exceed single idleTimeoutMs (90ms) in total (~220ms), yet succeed!
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      const chunks = [
        { delta: { reasoning_content: 'think-1 ' } },
        { delta: { reasoning_content: 'think-2 ' } },
        { delta: { reasoning_content: 'think-3 ' } },
        { delta: { content: 'final ' } },
        { delta: { content: 'answer' }, finish_reason: 'stop' },
      ]
      let i = 0
      const timer = setInterval(() => {
        if (i < chunks.length) {
          res.write(`data: ${JSON.stringify({ choices: [chunks[i]] })}\n\n`)
          i += 1
        } else {
          clearInterval(timer)
          res.write('data: [DONE]\n\n')
          res.end()
        }
      }, 45)
    }

    const slowRes = await invokeModelAdapter(route, 'sk-slow-ok', {
      messages: [{ role: 'user', content: 'Slow stream' }],
      stream: true,
      idleTimeoutMs: 110,
      totalTimeoutMs: 2_000,
    })
    expect(slowRes.reasoning).toBe('think-1 think-2 think-3 ')
    expect(slowRes.text).toBe('final answer')

    // 2) Silence exceeding idleTimeoutMs fails promptly with idle timeout diagnostic
    const openResponses: ServerResponse[] = []
    handler = (_req, res) => {
      openResponses.push(res)
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'started...' } }] })}\n\n`)
      // Stall indefinitely without sending another chunk
    }

    let idleErr: unknown
    try {
      await invokeModelAdapter(route, 'sk-idle-fail', {
        messages: [{ role: 'user', content: 'Stall mid-stream' }],
        stream: true,
        idleTimeoutMs: 80,
        totalTimeoutMs: 2_000,
      })
    } catch (err) {
      idleErr = err
    } finally {
      for (const r of openResponses) {
        if (!r.writableEnded) r.end()
      }
    }
    expect(idleErr).toBeInstanceOf(ModelAdapterError)
    expect((idleErr as ModelAdapterError).kind).toBe('timeout')
    expect((idleErr as ModelAdapterError).timeoutReason).toBe('idle')

    // 3) Endless dribbling exceeds totalTimeoutMs ceiling
    const dribbleTimers: ReturnType<typeof setInterval>[] = []
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      const timer = setInterval(() => {
        if (res.writableEnded) {
          clearInterval(timer)
          return
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'x' } }] })}\n\n`)
      }, 30)
      dribbleTimers.push(timer)
    }

    let totalErr: unknown
    try {
      await invokeModelAdapter(route, 'sk-total-fail', {
        messages: [{ role: 'user', content: 'Infinite dribble' }],
        stream: true,
        idleTimeoutMs: 120,
        totalTimeoutMs: 170,
      })
    } catch (err) {
      totalErr = err
    } finally {
      for (const t of dribbleTimers) clearInterval(t)
    }
    expect(totalErr).toBeInstanceOf(ModelAdapterError)
    expect((totalErr as ModelAdapterError).kind).toBe('timeout')
    expect((totalErr as ModelAdapterError).timeoutReason).toBe('total')
  })

  it('falls back to JSON parsing when streaming receives Content-Type: application/json, rejects HTTP 200 error payloads in both streaming and probeModelConnection, surfaces Gemini chunk.error/SAFETY, and preserves tool argument JSON parse diagnostics with finishReason', async () => {
    const oaRoute = makeRoute({
      provider: 'openai',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'relay-model',
    })

    // 1) Relay ignores stream:true and returns HTTP 200 application/json with reasoning_content + text
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                reasoning_content: 'Relay non-stream thought',
                content: '{"ok":true}',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 6 },
        }),
      )
    }

    const fallbackDeltas: Array<{ type: string; text?: string }> = []
    const fallbackRes = await invokeModelAdapter(oaRoute, 'sk-relay-ok', {
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      onDelta: (d) => {
        if (d.type === 'reasoning' || d.type === 'text') {
          fallbackDeltas.push({ type: d.type, text: d.text })
        }
      },
    })
    expect(fallbackRes.reasoning).toBe('Relay non-stream thought')
    expect(fallbackRes.text).toBe('{"ok":true}')
    expect(fallbackDeltas.some((d) => d.type === 'reasoning')).toBe(true)
    expect(fallbackDeltas.some((d) => d.type === 'text' && d.text === '{"ok":true}')).toBe(true)

    // 2) Streaming request receives HTTP 200 application/json containing data.error -> MUST reject
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'insufficient_quota on relay', code: 429 } }))
    }

    await expect(
      invokeModelAdapter(oaRoute, 'sk-relay-err', {
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      }),
    ).rejects.toMatchObject({
      name: 'ModelAdapterError',
      kind: 'rate_limit',
    })

    // 3) probeModelConnection MUST reject HTTP 200 with error payload instead of false green!
    const probeErrRes = await probeModelConnection({
      provider: 'openai',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'relay-model',
      apiKey: 'sk-relay-err',
    })
    expect(probeErrRes.ok).toBe(false)
    expect(probeErrRes.messageEn).toMatch(/rate|quota|failed|error/i)

    // 3b) probeModelConnection MUST reject HTTP 200 with empty/unrecognized payload
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: '' } }] }))
    }
    const probeEmptyRes = await probeModelConnection({
      provider: 'openai',
      baseUrl: `${baseUrl}/v1`,
      modelName: 'relay-model',
      apiKey: 'sk-relay-empty',
    })
    expect(probeEmptyRes.ok).toBe(false)

    // 4) Gemini chunk.error and finishReason: SAFETY explicitly report errors
    const gemRoute = makeRoute({ provider: 'gemini', baseUrl, modelName: 'gemini-2.5-flash' })
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          error: { code: 403, message: 'API key restricted', status: 'PERMISSION_DENIED' },
        })}\n\n`,
      )
      res.end()
    }
    await expect(
      invokeModelAdapter(gemRoute, 'AIzaSy-denied', {
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      }),
    ).rejects.toMatchObject({ name: 'ModelAdapterError', kind: 'auth', statusCode: 403 })

    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }],
        })}\n\n`,
      )
      res.end()
    }
    await expect(
      invokeModelAdapter(gemRoute, 'AIzaSy-safety', {
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      }),
    ).rejects.toMatchObject({ name: 'ModelAdapterError', kind: 'content_filter' })

    // 5) Truncated tool call JSON preserves argumentsParseError + rawArguments + finishReason='length'
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_trunc',
                    function: {
                      name: 'write_artboard_files',
                      arguments: '{"artboards":[{"title":"CutOff","files":{"src/App.tsx":"export default',
                    },
                  },
                ],
              },
              finish_reason: 'length',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }

    const truncRes = await invokeModelAdapter(oaRoute, 'sk-trunc', {
      messages: [{ role: 'user', content: 'build app' }],
      stream: true,
    })
    expect(truncRes.finishReason).toBe('length')
    expect(truncRes.toolCalls).toHaveLength(1)
    expect(truncRes.toolCalls[0].argumentsParseError).toBeTruthy()
    expect(truncRes.toolCalls[0].rawArguments).toContain('CutOff')
  })
})
