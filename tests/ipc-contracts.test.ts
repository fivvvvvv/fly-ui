import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type { AgentStreamEvent, AppSettingsSnapshot, Artboard } from '@shared/types/domain'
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

const mockCipher: SecretCipher = {
  backendName: 'safeStorage',
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s.split('').reverse().join(''), 'utf8'),
  decryptString: (b: Buffer) => b.toString('utf8').split('').reverse().join(''),
}

describe('IPC Contracts (8 Namespaces + Zod Validation)', () => {
  let ipc: MockIpcRegistrar
  let db: AppDatabase
  let server: StaticPreviewServer
  let events: AgentStreamEvent[]

  beforeEach(async () => {
    ipc = new MockIpcRegistrar()
    db = new AppDatabase({ dbPath: ':memory:', defaultTheme: 'obsidian' })
    const secretStore = new SafeStorageSecretStore(db.db, mockCipher)
    server = new StaticPreviewServer()
    await server.start()
    events = []

    registerIpcHandlers({
      ipcMain: ipc,
      database: db,
      secretStore,
      previewServer: server,
      platform: 'darwin',
      userDataPath: '/tmp/fly-ui-test',
      encryptionAvailable: true,
      emitAgentEvent: (ev) => events.push(ev),
    })
  })

  afterEach(async () => {
    await server.stop()
    db.close()
  })

  it('registers all 8 IPC namespaces from ARCHITECTURE.md Sec 2.3', () => {
    const expectedChannels = Object.values(IPC_CHANNELS).filter(
      (ch) => ch !== IPC_CHANNELS.AGENT_STREAM_EVENT,
    )
    for (const ch of expectedChannels) {
      expect(ipc.handlers.has(ch)).toBe(true)
    }
  })

  it('validates payloads via Zod and rejects malformed arguments', async () => {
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
      ipc.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, { keyId: 'k1', plaintext: '' }),
    ).rejects.toThrow(ERROR_CODES.INVALID_PAYLOAD)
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

  it('supports Artboard listing, Variant forking with preview server registration, and snapshot rollback', async () => {
    const initial = await ipc.invoke<Artboard[]>(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, {
      projectId: DEMO_PROJECT_ID,
    })
    expect(initial).toHaveLength(3)

    const forked = await ipc.invoke<Artboard>(IPC_CHANNELS.CANVAS_FORK_VARIANT, {
      projectId: DEMO_PROJECT_ID,
      sourceArtboardId: 'ab-v1',
    })
    expect(forked.parentId).toBe('ab-v1')

    // Forked variant must be immediately reachable on local static preview server
    const res = await fetch(`${server.getBaseUrl()}${forked.previewPath}`)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('Kino Studio')
    expect(html).toContain('data-fly-bridge="true"')

    const rolledBack = await ipc.invoke<Artboard>(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, {
      projectId: DEMO_PROJECT_ID,
      artboardId: 'ab-v1',
      snapshotId: 's2',
    })
    expect(rolledBack.activeSnapshotId).toBe('s2')
  })

  it('handles Phase 1 mock Agent & Skill/CDP/MCP/Export typed contracts cleanly', async () => {
    const skills = await ipc.invoke(IPC_CHANNELS.SKILL_LIST_INSTALLED)
    expect(Array.isArray(skills)).toBe(true)

    const { runId } = await ipc.invoke<{ runId: string }>(IPC_CHANNELS.AGENT_SEND_PROMPT, {
      projectId: DEMO_PROJECT_ID,
      prompt: 'Refine hero contrast',
      attachmentLabels: [],
      cdpAudit: true,
    })
    expect(runId).toMatch(/^run-/)
    expect(events.some((e) => e.runId === runId && e.type === 'phase')).toBe(true)

    const cancel = await ipc.invoke<{ cancelled: boolean }>(IPC_CHANNELS.AGENT_CANCEL_RUN, {
      runId,
    })
    expect(cancel.cancelled).toBe(true)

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
})
