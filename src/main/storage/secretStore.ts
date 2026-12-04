import type Database from 'better-sqlite3'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { SecretStatusResult } from '@shared/ipc/api'

export interface SecretCipher {
  isEncryptionAvailable(): boolean
  encryptString(plaintext: string): Buffer
  decryptString(encrypted: Buffer): string
  readonly backendName: 'safeStorage' | 'unavailable'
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

  setSecret(keyId: string, plaintext: string): SecretStatusResult {
    if (!this.cipher.isEncryptionAvailable()) {
      throw new SecretStoreError(
        ERROR_CODES.ENCRYPTION_UNAVAILABLE,
        'System safeStorage encryption is unavailable on this machine; refusing to store plaintext secrets.',
      )
    }

    const encrypted = this.cipher.encryptString(plaintext)
    const masked = maskSecret(plaintext)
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

  hasSecret(keyId: string): SecretStatusResult {
    const row = this.db
      .prepare(
        `SELECT key_id, masked_hint, encryption_backend
         FROM secrets
         WHERE key_id = ?`,
      )
      .get(keyId) as
      | { key_id: string; masked_hint: string; encryption_backend: 'safeStorage' | 'unavailable' }
      | undefined

    return {
      keyId,
      exists: Boolean(row),
      masked: row ? row.masked_hint : null,
      encryptionBackend: this.cipher.isEncryptionAvailable() ? this.cipher.backendName : 'unavailable',
    }
  }

  /**
   * Internal main-process decryption helper (never exposed directly over IPC).
   */
  getSecretPlaintext(keyId: string): string | null {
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

    if (!this.cipher.isEncryptionAvailable()) {
      throw new SecretStoreError(
        ERROR_CODES.ENCRYPTION_UNAVAILABLE,
        'System safeStorage decryption is unavailable.',
      )
    }

    return this.cipher.decryptString(Buffer.from(row.encrypted_blob))
  }

  deleteSecret(keyId: string): boolean {
    const info = this.db.prepare('DELETE FROM secrets WHERE key_id = ?').run(keyId)
    return info.changes > 0
  }
}
