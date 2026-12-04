import type Database from 'better-sqlite3'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { SecretStatusResult } from '@shared/ipc/api'

export interface SecretCipher {
  isEncryptionAvailableAsync(): Promise<boolean>
  encryptStringAsync(plaintext: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ shouldReEncrypt: boolean; result: string }>
  readonly backendName: 'safeStorage' | 'unavailable'
}

export interface ElectronSafeStorageLike {
  isAsyncEncryptionAvailable?: () => Promise<boolean>
  encryptStringAsync?: (plaintext: string) => Promise<Buffer>
  decryptStringAsync?: (encrypted: Buffer) => Promise<{ shouldReEncrypt: boolean; result: string }>
  isEncryptionAvailable?: () => boolean
  encryptString?: (plaintext: string) => Buffer
  decryptString?: (encrypted: Buffer) => string
}

/**
 * Adapt Electron `safeStorage` across runtimes: prefers Electron 45+ async APIs
 * (zero deprecation warnings) and falls back cleanly to legacy sync APIs.
 */
export async function createSafeStorageCipher(
  api: ElectronSafeStorageLike,
): Promise<{ cipher: SecretCipher; encryptionAvailable: boolean }> {
  const hasAsync =
    typeof api.isAsyncEncryptionAvailable === 'function' &&
    typeof api.encryptStringAsync === 'function' &&
    typeof api.decryptStringAsync === 'function'

  if (hasAsync) {
    const encryptionAvailable = await api.isAsyncEncryptionAvailable!()
    return {
      encryptionAvailable,
      cipher: {
        backendName: encryptionAvailable ? 'safeStorage' : 'unavailable',
        isEncryptionAvailableAsync: () => api.isAsyncEncryptionAvailable!(),
        encryptStringAsync: (plaintext: string) => api.encryptStringAsync!(plaintext),
        decryptStringAsync: (encrypted: Buffer) => api.decryptStringAsync!(encrypted),
      },
    }
  }

  const hasSync =
    typeof api.isEncryptionAvailable === 'function' &&
    typeof api.encryptString === 'function' &&
    typeof api.decryptString === 'function'

  if (hasSync) {
    const encryptionAvailable = api.isEncryptionAvailable!()
    return {
      encryptionAvailable,
      cipher: {
        backendName: encryptionAvailable ? 'safeStorage' : 'unavailable',
        isEncryptionAvailableAsync: async () => api.isEncryptionAvailable!(),
        encryptStringAsync: async (plaintext: string) => api.encryptString!(plaintext),
        decryptStringAsync: async (encrypted: Buffer) => ({
          shouldReEncrypt: false,
          result: api.decryptString!(encrypted),
        }),
      },
    }
  }

  return {
    encryptionAvailable: false,
    cipher: {
      backendName: 'unavailable',
      isEncryptionAvailableAsync: async () => false,
      encryptStringAsync: async () => {
        throw new Error('safeStorage unavailable')
      },
      decryptStringAsync: async () => {
        throw new Error('safeStorage unavailable')
      },
    },
  }
}

export class SecretStoreError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'SecretStoreError'
  }
}

export function maskSecret(plaintext: string): string {
  const trimmed = plaintext.trim()
  if (trimmed.length <= 6) {
    return '••••••'
  }
  const prefix = trimmed.slice(0, Math.min(4, Math.floor(trimmed.length / 4)))
  const suffix = trimmed.slice(-3)
  return `${prefix}••••${suffix}`
}

export class SafeStorageSecretStore {
  constructor(
    private readonly db: Database.Database,
    private readonly cipher: SecretCipher,
  ) {}

  async setSecret(keyId: string, plaintext: string): Promise<SecretStatusResult> {
    const trimmed = plaintext.trim()
    if (!trimmed) {
      throw new SecretStoreError(ERROR_CODES.INVALID_PAYLOAD, 'Secret plaintext cannot be empty.')
    }

    if (!(await this.cipher.isEncryptionAvailableAsync())) {
      throw new SecretStoreError(
        ERROR_CODES.ENCRYPTION_UNAVAILABLE,
        'System safeStorage encryption is unavailable on this machine; refusing to store plaintext secrets.',
      )
    }

    const encrypted = await this.cipher.encryptStringAsync(trimmed)
    const masked = maskSecret(trimmed)
    const now = new Date().toISOString()

    this.db
      .prepare(
        `INSERT INTO secrets (key_id, encrypted_blob, masked_hint, encryption_backend, updated_at)
         VALUES (@keyId, @encryptedBlob, @maskedHint, @backend, @updatedAt)
         ON CONFLICT(key_id) DO UPDATE SET
           encrypted_blob = excluded.encrypted_blob,
           masked_hint = excluded.masked_hint,
           encryption_backend = excluded.encryption_backend,
           updated_at = excluded.updated_at`,
      )
      .run({
        keyId,
        encryptedBlob: encrypted,
        maskedHint: masked,
        backend: this.cipher.backendName,
        updatedAt: now,
      })

    return {
      keyId,
      exists: true,
      masked,
      encryptionBackend: this.cipher.backendName,
    }
  }

  async hasSecret(keyId: string): Promise<SecretStatusResult> {
    const row = this.db
      .prepare(
        `SELECT key_id, masked_hint, encryption_backend
         FROM secrets
         WHERE key_id = ?`,
      )
      .get(keyId) as
      | { key_id: string; masked_hint: string; encryption_backend: 'safeStorage' | 'unavailable' }
      | undefined

    const available = await this.cipher.isEncryptionAvailableAsync()

    return {
      keyId,
      exists: Boolean(row),
      masked: row ? row.masked_hint : null,
      encryptionBackend: available ? this.cipher.backendName : 'unavailable',
    }
  }

  /**
   * Internal main-process decryption helper (never exposed directly over IPC).
   */
  async getSecretPlaintext(keyId: string): Promise<string | null> {
    const row = this.db
      .prepare(
        `SELECT encrypted_blob
         FROM secrets
         WHERE key_id = ?`,
      )
      .get(keyId) as { encrypted_blob: Buffer } | undefined

    if (!row) {
      return null
    }

    if (!(await this.cipher.isEncryptionAvailableAsync())) {
      throw new SecretStoreError(
        ERROR_CODES.ENCRYPTION_UNAVAILABLE,
        'System safeStorage decryption is unavailable.',
      )
    }

    const decrypted = await this.cipher.decryptStringAsync(Buffer.from(row.encrypted_blob))
    if (decrypted.shouldReEncrypt) {
      await this.setSecret(keyId, decrypted.result)
    }
    return decrypted.result
  }
}
