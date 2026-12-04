import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ERROR_CODES } from '@shared/constants/workbench'
import { DEMO_PROJECT_ID } from '@main/demo/demoProject'
import { AppDatabase } from '@main/storage/database'
import {
  createSafeStorageCipher,
  maskSecret,
  SafeStorageSecretStore,
  SecretStoreError,
  type SecretCipher,
} from '@main/storage/secretStore'

function createAsyncTestCipher(available = true, shouldReEncrypt = false): SecretCipher {
  const prefix = Buffer.from('ENCv2:')
  return {
    backendName: available ? 'safeStorage' : 'unavailable',
    isEncryptionAvailableAsync: async () => available,
    encryptStringAsync: async (plaintext: string) => {
      const raw = Buffer.from(plaintext, 'utf8')
      const obfuscated = Buffer.from(raw.map((b) => b ^ 0x5a))
      return Buffer.concat([prefix, obfuscated])
    },
    decryptStringAsync: async (encrypted: Buffer) => {
      const body = encrypted.subarray(prefix.length)
      return {
        shouldReEncrypt,
        result: Buffer.from(body.map((b) => b ^ 0x5a)).toString('utf8'),
      }
    },
  }
}

describe('AppDatabase & Async SafeStorageSecretStore', () => {
  let tempDir: string
  let dbPath: string
  let db: AppDatabase

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-storage-'))
    dbPath = join(tempDir, 'app.db')
    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // ignore if already closed
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('seeds built-in offline demo project, artboards and default preferences', () => {
    const projects = db.listProjects()
    expect(projects.length).toBeGreaterThanOrEqual(1)
    expect(projects[0].id).toBe(DEMO_PROJECT_ID)
    expect(projects[0].activeSkillSlug).toBe('superdesign')
    expect(projects[0].tokens.accent).toBe('#2563EB')

    const artboards = db.listArtboards(DEMO_PROJECT_ID)
    expect(artboards).toHaveLength(3)

    const prefs = db.getPreferences()
    expect(prefs.theme).toBe('obsidian')
    expect(prefs.locale).toBe('zh')
    expect(prefs.layout).toBe('dock')
    expect(prefs.companionVisible).toBe(true)
  })

  it('encrypts secrets asynchronously without leaving plaintext bytes in app.db or -wal', async () => {
    const store = new SafeStorageSecretStore(db.db, createAsyncTestCipher(true))
    const rawSecret = 'sk-ant-api03-super-secret-token-9xQ'

    const status = await store.setSecret('provider:anthropic:architect', rawSecret)
    expect(status.exists).toBe(true)
    expect(status.encryptionBackend).toBe('safeStorage')
    expect(status.masked).toBe(maskSecret(rawSecret))
    expect(status.masked).not.toContain('super-secret')

    // Verify async decryption works for main-process runtime
    expect(await store.getSecretPlaintext('provider:anthropic:architect')).toBe(rawSecret)

    // Inspect both active -wal (before close) and main app.db bytes
    const walPath = `${dbPath}-wal`
    if (existsSync(walPath)) {
      const walBytes = readFileSync(walPath)
      expect(walBytes.includes(Buffer.from(rawSecret, 'utf8'))).toBe(false)
    }

    db.db.pragma('wal_checkpoint(FULL)')
    db.close()

    const rawDbBytes = readFileSync(dbPath)
    expect(rawDbBytes.includes(Buffer.from(rawSecret, 'utf8'))).toBe(false)
    expect(rawDbBytes.includes(Buffer.from('super-secret', 'utf8'))).toBe(false)

    // Reopen database and verify re-encryption path + masked persistence
    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    const reopenedStore = new SafeStorageSecretStore(db.db, createAsyncTestCipher(true, true))
    expect((await reopenedStore.hasSecret('provider:anthropic:architect')).exists).toBe(true)
    expect(await reopenedStore.getSecretPlaintext('provider:anthropic:architect')).toBe(rawSecret)
  })

  it('refuses to persist plaintext secrets when async safeStorage encryption is unavailable', async () => {
    const store = new SafeStorageSecretStore(db.db, createAsyncTestCipher(false))
    await expect(
      store.setSecret('provider:openai:architect', 'sk-test-12345678'),
    ).rejects.toThrowError(SecretStoreError)

    try {
      await store.setSecret('provider:openai:architect', 'sk-test-12345678')
    } catch (err) {
      expect((err as SecretStoreError).code).toBe(ERROR_CODES.ENCRYPTION_UNAVAILABLE)
    }
  })

  it('persists model routes, app preferences, project tokens and artboards across restarts', async () => {
    const store = new SafeStorageSecretStore(db.db, createAsyncTestCipher(true))
    await store.setSecret('provider:anthropic:architect', 'sk-ant-key-abcdef999')

    db.saveModelRoute({
      id: 'route-architect-anthropic',
      roleSlot: 'architect',
      provider: 'anthropic',
      label: 'Anthropic Claude',
      baseUrl: 'https://api.anthropic.com',
      modelName: 'claude-sonnet-4-5',
      priority: 1,
      enabled: true,
      secretRef: 'provider:anthropic:architect',
    })

    db.updatePreferences({
      theme: 'alabaster',
      themeExplicit: true,
      locale: 'en',
      layout: 'split',
      splitLeftWidth: 420,
      companionSpecies: 'cat',
    })
    db.updateProjectTokens(DEMO_PROJECT_ID, { accent: '#0D9488', radius: 14 })
    db.updateArtboardPosition(DEMO_PROJECT_ID, 'ab-v1', 120, 95)
    db.close()

    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    const prefs = db.getPreferences()
    expect(prefs.theme).toBe('alabaster')
    expect(prefs.locale).toBe('en')
    expect(prefs.layout).toBe('split')
    expect(prefs.splitLeftWidth).toBe(420)
    expect(prefs.companionSpecies).toBe('cat')

    const routes = db.listModelRoutes()
    expect(routes).toHaveLength(1)
    expect(routes[0].hasSecret).toBe(true)
    expect(routes[0].maskedSecret).toBe(maskSecret('sk-ant-key-abcdef999'))

    const proj = db.getProject(DEMO_PROJECT_ID)
    expect(proj?.tokens.accent).toBe('#0D9488')
    expect(proj?.tokens.radius).toBe(14)

    const ab1 = db.getArtboard(DEMO_PROJECT_ID, 'ab-v1')
    expect(ab1?.artboard.x).toBe(120)
    expect(ab1?.artboard.y).toBe(95)
  })

  it('prefers async safeStorage API on Electron 45+ and falls back to sync API on older runtimes', async () => {
    let syncCalled = false
    const modernRuntime = await createSafeStorageCipher({
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (s) => Buffer.from(`async:${s}`),
      decryptStringAsync: async (b) => ({
        shouldReEncrypt: false,
        result: b.toString('utf8').replace(/^async:/, ''),
      }),
      isEncryptionAvailable: () => {
        syncCalled = true
        return true
      },
    })
    expect(modernRuntime.encryptionAvailable).toBe(true)
    const enc1 = await modernRuntime.cipher.encryptStringAsync('k1')
    expect(syncCalled).toBe(false)
    expect((await modernRuntime.cipher.decryptStringAsync(enc1)).result).toBe('k1')

    const legacyRuntime = await createSafeStorageCipher({
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`sync:${s}`),
      decryptString: (b) => b.toString('utf8').replace(/^sync:/, ''),
    })
    expect(legacyRuntime.encryptionAvailable).toBe(true)
    expect(legacyRuntime.cipher.backendName).toBe('safeStorage')
    const enc2 = await legacyRuntime.cipher.encryptStringAsync('k2')
    expect(await legacyRuntime.cipher.decryptStringAsync(enc2)).toEqual({
      shouldReEncrypt: false,
      result: 'k2',
    })
  })
})
