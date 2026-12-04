import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ERROR_CODES } from '@shared/constants/workbench'
import { DEMO_PROJECT_ID } from '@main/demo/demoProject'
import { AppDatabase } from '@main/storage/database'
import {
  maskSecret,
  SafeStorageSecretStore,
  SecretStoreError,
  type SecretCipher,
} from '@main/storage/secretStore'

function createTestCipher(available = true): SecretCipher {
  const prefix = Buffer.from('ENCv1:')
  return {
    backendName: available ? 'safeStorage' : 'unavailable',
    isEncryptionAvailable: () => available,
    encryptString: (plaintext: string) => {
      // Deterministic reversible XOR cipher for unit test verification (ensures raw bytes != plaintext)
      const raw = Buffer.from(plaintext, 'utf8')
      const obfuscated = Buffer.from(raw.map((b) => b ^ 0x5a))
      return Buffer.concat([prefix, obfuscated])
    },
    decryptString: (encrypted: Buffer) => {
      const body = encrypted.subarray(prefix.length)
      return Buffer.from(body.map((b) => b ^ 0x5a)).toString('utf8')
    },
  }
}

describe('AppDatabase & SafeStorageSecretStore', () => {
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
      // ignore if already closed in persistence test
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('seeds built-in offline demo project and default preferences', () => {
    const projects = db.listProjects()
    expect(projects.length).toBeGreaterThanOrEqual(1)
    expect(projects[0].id).toBe(DEMO_PROJECT_ID)
    expect(projects[0].activeSkillSlug).toBe('superdesign')
    expect(projects[0].tokens.accent).toBe('#2563EB')

    const prefs = db.getPreferences()
    expect(prefs.theme).toBe('obsidian')
    expect(prefs.locale).toBe('zh')
    expect(prefs.layout).toBe('dock')
    expect(prefs.companionVisible).toBe(true)
  })

  it('encrypts secrets without leaving any plaintext bytes in SQLite file', () => {
    const store = new SafeStorageSecretStore(db.db, createTestCipher(true))
    const rawSecret = 'sk-ant-api03-super-secret-token-9xQ'

    const status = store.setSecret('provider:anthropic:architect', rawSecret)
    expect(status.exists).toBe(true)
    expect(status.encryptionBackend).toBe('safeStorage')
    expect(status.masked).toBe(maskSecret(rawSecret))
    expect(status.masked).not.toContain('super-secret')

    // Verify plaintext decryption works for main-process runtime
    expect(store.getSecretPlaintext('provider:anthropic:architect')).toBe(rawSecret)

    // Force WAL checkpoint and inspect raw SQLite file bytes on disk
    db.db.pragma('wal_checkpoint(FULL)')
    db.close()

    const rawDbBytes = readFileSync(dbPath)
    expect(rawDbBytes.includes(Buffer.from(rawSecret, 'utf8'))).toBe(false)
    expect(rawDbBytes.includes(Buffer.from('super-secret', 'utf8'))).toBe(false)

    // Reopen database and confirm masked status persists
    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    const reopenedStore = new SafeStorageSecretStore(db.db, createTestCipher(true))
    expect(reopenedStore.hasSecret('provider:anthropic:architect').exists).toBe(true)
    expect(reopenedStore.getSecretPlaintext('provider:anthropic:architect')).toBe(rawSecret)
  })

  it('refuses to persist plaintext secrets when safeStorage encryption is unavailable', () => {
    const store = new SafeStorageSecretStore(db.db, createTestCipher(false))
    expect(() => store.setSecret('provider:openai:architect', 'sk-test-12345678')).toThrowError(
      SecretStoreError,
    )
    try {
      store.setSecret('provider:openai:architect', 'sk-test-12345678')
    } catch (err) {
      expect((err as SecretStoreError).code).toBe(ERROR_CODES.ENCRYPTION_UNAVAILABLE)
    }
  })

  it('persists model routes, app preferences and project tokens across restarts', () => {
    const store = new SafeStorageSecretStore(db.db, createTestCipher(true))
    store.setSecret('provider:anthropic:architect', 'sk-ant-key-abcdef999')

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
  })
})
