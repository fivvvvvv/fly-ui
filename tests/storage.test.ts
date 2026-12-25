import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ERROR_CODES, MAX_PERSISTED_THINKING_BYTES } from '@shared/constants/workbench'
import { DEMO_PROJECT_ID } from '@main/demo/demoProject'
import {
  readDirectoryTreeMap,
  replaceDirectoryTree,
  writeBufferAtomicWithOps,
} from '@main/storage/casSnapshotStore'
import { AppDatabase } from '@main/storage/database'
import { ProjectWorkspaceStore } from '@main/storage/projectWorkspaceStore'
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

describe('AppDatabase, ProjectWorkspaceStore & Async SafeStorageSecretStore', () => {
  let tempDir: string
  let dbPath: string
  let db: AppDatabase
  let workspaceStore: ProjectWorkspaceStore

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-storage-'))
    dbPath = join(tempDir, 'app.db')
    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    workspaceStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
    })
    workspaceStore.bootstrap()
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // ignore if already closed
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('materializes built-in demo project to disk .fly-ui/ without builtin:// and seeds preferences', () => {
    const projects = workspaceStore.listRecentProjects()
    expect(projects.length).toBeGreaterThanOrEqual(1)
    const demo = projects.find((p) => p.id === DEMO_PROJECT_ID)!
    expect(demo).toBeDefined()
    expect(demo.activeSkillSlug).toBe('superdesign')
    expect(demo.tokens.schemaVersion).toBe(1)
    expect(demo.tokens.sourceSkillSlug).toBe('superdesign')
    expect(demo.tokens.accent).toBe('#2563EB')
    expect(demo.tokens.colors.accent).toBe('#2563EB')
    expect(demo.rootPath).toBe(join(tempDir, 'demo-workspace', 'demo-kino'))
    expect(demo.rootPath.startsWith('builtin://')).toBe(false)

    expect(existsSync(join(demo.rootPath, '.fly-ui', 'project.json'))).toBe(true)
    expect(existsSync(join(demo.rootPath, '.fly-ui', 'tokens.json'))).toBe(true)
    expect(existsSync(join(demo.rootPath, '.fly-ui', 'artboards.json'))).toBe(true)
    expect(existsSync(join(demo.rootPath, '.fly-ui', 'sessions', 'current.json'))).toBe(true)
    expect(existsSync(join(demo.rootPath, 'artboards', 'ab-v1', 'index.html'))).toBe(true)

    const artboards = workspaceStore.listArtboards(DEMO_PROJECT_ID)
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
    workspaceStore.updateTokens(DEMO_PROJECT_ID, { accent: '#0D9488', radius: 14 })
    workspaceStore.updateArtboardPosition(DEMO_PROJECT_ID, 'ab-v1', 120, 95)
    db.close()

    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    workspaceStore = new ProjectWorkspaceStore({ database: db, userDataPath: tempDir })
    workspaceStore.bootstrap()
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

    const proj = workspaceStore.getProjectMeta(DEMO_PROJECT_ID)
    expect(proj?.tokens.accent).toBe('#0D9488')
    expect(proj?.tokens.colors.accent).toBe('#0D9488')
    expect(proj?.tokens.radius).toBe(14)
    expect(proj?.tokens.radiusTokens.mdPx).toBe(14)

    const ab1 = workspaceStore.listArtboards(DEMO_PROJECT_ID).find((a) => a.artboard.id === 'ab-v1')
    expect(ab1?.artboard.x).toBe(120)
    expect(ab1?.artboard.y).toBe(95)
  })

  it('protects documentsPath when FLY_UI_USER_DATA_DIR is set and uses Documents/Fly-UI Projects otherwise', () => {
    const docsDir = join(tempDir, 'host-documents')
    const isolatedStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
      documentsPath: docsDir,
      env: { ...process.env, FLY_UI_USER_DATA_DIR: tempDir },
    })

    const isoProj = isolatedStore.createProject({
      name: 'Isolated Studio',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    expect(isoProj.rootPath.startsWith(join(tempDir, 'projects'))).toBe(true)
    expect(existsSync(docsDir)).toBe(false)

    const hostStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
      documentsPath: docsDir,
      env: {},
    })
    const hostProj = hostStore.createProject({
      name: 'Host Studio',
      mode: 'standalone',
      activeSkillSlug: 'ui-ux-pro-max',
    })
    expect(hostProj.rootPath.startsWith(join(docsDir, 'Fly-UI Projects'))).toBe(true)
    expect(existsSync(join(hostProj.rootPath, '.fly-ui', 'tokens.json'))).toBe(true)
  })

  it('migrates legacy Phase 1 SQLite builtin:// and fly-ui:// projects onto disk .fly-ui/', () => {
    db.close()
    const legacyDir = mkdtempSync(join(tmpdir(), 'fly-ui-legacy-'))
    const legacyDbPath = join(legacyDir, 'app.db')
    const raw = new Database(legacyDbPath)
    raw.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, mode TEXT NOT NULL, root_path TEXT NOT NULL,
        active_skill_slug TEXT NOT NULL, tokens_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE artboards (
        id TEXT NOT NULL, project_id TEXT NOT NULL, title TEXT NOT NULL, title_en TEXT NOT NULL,
        parent_id TEXT, variant_label TEXT, origin_label TEXT, origin_label_en TEXT,
        source_file TEXT NOT NULL, preview_path TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL,
        width REAL NOT NULL, height REAL NOT NULL, snapshots_json TEXT NOT NULL, active_snapshot_id TEXT NOT NULL,
        theme_mode TEXT NOT NULL, html_content TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(project_id, id)
      );
    `)
    const now = '2026-01-01T00:00:00.000Z'
    raw
      .prepare(
        `INSERT INTO projects (id, name, mode, root_path, active_skill_slug, tokens_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        DEMO_PROJECT_ID,
        'Kino Audio Studio',
        'standalone',
        `builtin://demo/${DEMO_PROJECT_ID}`,
        'superdesign',
        JSON.stringify({ accent: '#EA580C', radius: 16, fontFamily: 'Inter', paletteName: 'Signal' }),
        now,
        now,
      )
    raw
      .prepare(
        `INSERT INTO artboards (id, project_id, title, title_en, parent_id, variant_label, origin_label, origin_label_en, source_file, preview_path, x, y, width, height, snapshots_json, active_snapshot_id, theme_mode, html_content, sort_order)
         VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, 222, 333, 560, 520, '[]', 's1', 'light', ?, 0)`,
      )
      .run(
        'ab-v1',
        DEMO_PROJECT_ID,
        'Legacy Hero',
        'Legacy Hero',
        'src/components/Hero.tsx',
        `/artboard/${DEMO_PROJECT_ID}/ab-v1/`,
        '<html><body><h1 data-fly-loc="Hero.tsx:1:1"><span class="editable-text">Migrated Hero</span></h1></body></html>',
      )
    raw
      .prepare(
        `INSERT INTO projects (id, name, mode, root_path, active_skill_slug, tokens_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'proj-legacy1',
        'Legacy Custom',
        'standalone',
        'fly-ui://projects/proj-legacy1',
        'frontend-design',
        JSON.stringify({ accent: '#18181B', radius: 4, fontFamily: 'Georgia', paletteName: 'Mono' }),
        now,
        now,
      )
    raw.close()

    const migratedDb = new AppDatabase({ dbPath: legacyDbPath, defaultTheme: 'obsidian' })
    const migratedStore = new ProjectWorkspaceStore({
      database: migratedDb,
      userDataPath: legacyDir,
      env: { FLY_UI_USER_DATA_DIR: legacyDir },
    })
    migratedStore.bootstrap()

    const demoMeta = migratedStore.getProjectMeta(DEMO_PROJECT_ID)
    expect(demoMeta?.rootPath).toBe(join(legacyDir, 'demo-workspace', 'demo-kino'))
    expect(demoMeta?.tokens.schemaVersion).toBe(1)
    expect(demoMeta?.tokens.accent).toBe('#EA580C')
    expect(demoMeta?.tokens.radiusTokens.mdPx).toBe(16)

    const demoArtboards = migratedStore.listArtboards(DEMO_PROJECT_ID)
    expect(demoArtboards).toHaveLength(1)
    expect(demoArtboards[0].artboard.x).toBe(222)
    expect(demoArtboards[0].html).toContain('Migrated Hero')

    const customMeta = migratedStore.getProjectMeta('proj-legacy1')
    expect(customMeta?.rootPath.startsWith('fly-ui://')).toBe(false)
    expect(existsSync(join(customMeta!.rootPath, '.fly-ui', 'project.json'))).toBe(true)

    migratedDb.close()
    rmSync(legacyDir, { recursive: true, force: true })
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

  it('imports valid local images into mode-isolated assets/ directory and blocks traversal, oversized files, and symlink escapes', () => {
    const standalone = workspaceStore.createProject({
      name: 'Asset Standalone',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const repoDir = join(tempDir, 'mounted-repo-fixture')
    mkdirSync(repoDir, { recursive: true })
    const repoProj = workspaceStore.createProject({
      name: 'Asset Repo',
      mode: 'repo',
      rootPath: repoDir,
      activeSkillSlug: 'superdesign',
    })

    const srcDir = join(tempDir, 'image-sources')
    mkdirSync(srcDir, { recursive: true })
    const pngPath = join(srcDir, 'hero-banner.png')
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
    writeFileSync(pngPath, pngBytes)

    const importedStandalone = workspaceStore.importProjectAsset({
      projectId: standalone.id,
      sourcePath: pngPath,
    })
    expect(importedStandalone.fileName).toBe('hero-banner.png')
    expect(importedStandalone.relativePath).toBe('assets/hero-banner.png')
    expect(importedStandalone.previewUrl).toBe(`/assets/${standalone.id}/hero-banner.png`)
    expect(importedStandalone.mimeType).toBe('image/png')
    expect(existsSync(join(standalone.rootPath, 'assets', 'hero-banner.png'))).toBe(true)

    const importedRepo = workspaceStore.importProjectAsset({
      projectId: repoProj.id,
      sourcePath: pngPath,
    })
    expect(importedRepo.relativePath).toBe('.fly-ui/assets/hero-banner.png')
    expect(existsSync(join(repoDir, '.fly-ui', 'assets', 'hero-banner.png'))).toBe(true)
    expect(existsSync(join(repoDir, 'assets', 'hero-banner.png'))).toBe(false)

    // Listing reflects imported items
    expect(workspaceStore.listProjectAssets(standalone.id).map((a) => a.fileName)).toContain(
      'hero-banner.png',
    )

    // Reject unsupported extension (.html / .txt)
    const htmlPath = join(srcDir, 'evil.html')
    writeFileSync(htmlPath, '<script>alert(1)</script>')
    expect(() =>
      workspaceStore.importProjectAsset({ projectId: standalone.id, sourcePath: htmlPath }),
    ).toThrow(ERROR_CODES.INVALID_PAYLOAD)

    // Reject oversized file (> 10 MiB)
    const hugePath = join(srcDir, 'huge.png')
    writeFileSync(hugePath, Buffer.alloc(10 * 1024 * 1024 + 10))
    expect(() =>
      workspaceStore.importProjectAsset({ projectId: standalone.id, sourcePath: hugePath }),
    ).toThrow(ERROR_CODES.INVALID_PAYLOAD)

    // Reject .. path traversal in sourcePath or targetName
    expect(() =>
      workspaceStore.importProjectAsset({
        projectId: standalone.id,
        sourcePath: `${srcDir}/../image-sources/hero-banner.png`,
      }),
    ).toThrow()
    expect(() =>
      workspaceStore.importProjectAsset({
        projectId: standalone.id,
        sourcePath: pngPath,
        targetName: '../escape.png',
      }),
    ).toThrow()

    // Reject symlink escaping its directory
    const outsideDir = join(tempDir, 'outside-secret')
    mkdirSync(outsideDir, { recursive: true })
    const secretFile = join(outsideDir, 'secret.png')
    writeFileSync(secretFile, pngBytes)
    const escapingSymlink = join(srcDir, 'link-escape.png')
    symlinkSync(secretFile, escapingSymlink)
    expect(() =>
      workspaceStore.importProjectAsset({
        projectId: standalone.id,
        sourcePath: escapingSymlink,
      }),
    ).toThrow(ERROR_CODES.SECURITY_VIOLATION)
  })

  it('isolates multi-file Artboard trees and assets by project mode (standalone vs repo) and blocks traversal/symlink escapes', () => {
    const standaloneProj = workspaceStore.createProject({
      name: 'Standalone Multi',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const repoRoot = join(tempDir, 'external-user-repo')
    mkdirSync(join(repoRoot, 'src'), { recursive: true })
    writeFileSync(join(repoRoot, 'src', 'index.ts'), 'export const app = true\n', 'utf8')

    const repoProj = workspaceStore.createProject({
      name: 'Mounted Repo Project',
      mode: 'repo',
      rootPath: repoRoot,
      activeSkillSlug: 'superdesign',
    })

    expect(workspaceStore.getAssetsDir(standaloneProj.id)).toBe(
      join(standaloneProj.rootPath, 'assets'),
    )
    expect(workspaceStore.getArtboardDir(standaloneProj.id, 'ab-v1')).toBe(
      join(standaloneProj.rootPath, 'artboards', 'ab-v1'),
    )

    expect(workspaceStore.getAssetsDir(repoProj.id)).toBe(
      join(repoRoot, '.fly-ui', 'assets'),
    )
    expect(workspaceStore.getArtboardDir(repoProj.id, 'ab-v1')).toBe(
      join(repoRoot, '.fly-ui', 'artboards', 'ab-v1'),
    )
    // User repo src/ remains untouched and root artboards/ is never created in repo mode
    expect(existsSync(join(repoRoot, 'artboards'))).toBe(false)
    expect(readFileSync(join(repoRoot, 'src', 'index.ts'), 'utf8')).toBe(
      'export const app = true\n',
    )

    // Multi-file tree write & read (supports nested paths and binary buffers)
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    workspaceStore.writeArtboardFiles(
      repoProj.id,
      'ab-v1',
      {
        'index.html': '<!doctype html><html><body><div id="root"></div></body></html>',
        'src/App.tsx': 'export function App() { return <main>Repo Multi</main> }',
        'assets/logo.png': pngBytes,
      },
      { replace: true },
    )
    const repoFiles = workspaceStore.readArtboardFiles(repoProj.id, 'ab-v1')
    expect(Object.keys(repoFiles).sort()).toEqual([
      'assets/logo.png',
      'index.html',
      'src/App.tsx',
    ])
    expect(repoFiles['src/App.tsx'].toString('utf8')).toContain('Repo Multi')
    expect(repoFiles['assets/logo.png'].equals(pngBytes)).toBe(true)
    expect(
      existsSync(join(repoRoot, '.fly-ui', 'artboards', 'ab-v1', 'src', 'App.tsx')),
    ).toBe(true)

    // Path traversal rejection
    expect(() =>
      workspaceStore.writeArtboardFiles(repoProj.id, 'ab-v1', {
        '../escape.txt': 'bad',
      }),
    ).toThrow(ERROR_CODES.INVALID_PAYLOAD)
    expect(() =>
      workspaceStore.writeArtboardFiles(repoProj.id, 'ab-v1', {
        '/abs/escape.txt': 'bad',
      }),
    ).toThrow(ERROR_CODES.INVALID_PAYLOAD)

    // Symlink escape rejection
    const outsideSecret = join(tempDir, 'outside-secret.txt')
    writeFileSync(outsideSecret, 'TOP_SECRET', 'utf8')
    const abDir = workspaceStore.getArtboardDir(repoProj.id, 'ab-v1')
    symlinkSync(outsideSecret, join(abDir, 'leak.txt'))
    expect(() => workspaceStore.readArtboardFiles(repoProj.id, 'ab-v1')).toThrow(
      ERROR_CODES.SECURITY_VIOLATION,
    )
  })

  it('stores multi-file snapshots in SHA-256 CAS blobs, migrates Phase 2 snapshots, auto-saves pre-rollback protection, isolates siblings, and rolls back multi-file transactions', () => {
    const proj = workspaceStore.createProject({
      name: 'CAS Snapshot Studio',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const iconBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03, 0x04])
    const iconSha = createHash('sha256').update(iconBytes).digest('hex')

    // 1) Commit 2 multi-file artboards sharing identical binary iconBytes -> single CAS blob
    const gen1 = workspaceStore.commitGeneratedArtboards({
      projectId: proj.id,
      targetMode: 'new',
      items: [
        {
          title: '主方案',
          titleEn: 'Primary',
          themeMode: 'light',
          artifactTier: 'app-runtime',
          html: '<html><body>Primary v1</body></html>',
          files: {
            'index.html': '<html><body>Primary v1</body></html>',
            'src/App.tsx': 'export const v = 1',
            'assets/icon.png': iconBytes,
          },
        },
        {
          title: '对照 Variant',
          titleEn: 'Sibling Variant',
          themeMode: 'dark',
          artifactTier: 'app-runtime',
          html: '<html><body>Sibling v1</body></html>',
          files: {
            'index.html': '<html><body>Sibling v1</body></html>',
            'src/App.tsx': 'export const sibling = true',
            'assets/icon.png': iconBytes,
          },
        },
      ],
    })
    const primary = gen1.artboards.find((a) => a.titleEn === 'Primary')!
    const sibling = gen1.artboards.find((a) => a.titleEn === 'Sibling Variant')!
    const initialSnapId = primary.activeSnapshotId

    const snapshotsDir = join(proj.rootPath, '.fly-ui', 'snapshots')
    const indexPath = join(snapshotsDir, 'index.json')
    const blobsDir = join(snapshotsDir, 'blobs')
    expect(existsSync(indexPath)).toBe(true)
    expect(existsSync(join(blobsDir, iconSha))).toBe(true)
    const blobsWithIcon = readdirSync(blobsDir).filter((f) => f === iconSha)
    expect(blobsWithIcon).toHaveLength(1)

    // Iterate primary with unchanged iconBytes and updated src/App.tsx -> still 1 blob for iconSha
    const iter1 = workspaceStore.commitGeneratedArtboards({
      projectId: proj.id,
      targetMode: 'iterate',
      targetArtboardId: primary.id,
      items: [
        {
          title: '主方案',
          titleEn: 'Primary',
          themeMode: 'light',
          artifactTier: 'app-runtime',
          html: '<html><body>Primary v2</body></html>',
          files: {
            'index.html': '<html><body>Primary v2</body></html>',
            'src/App.tsx': 'export const v = 2',
            'assets/icon.png': iconBytes,
          },
        },
      ],
    })
    const updatedPrimary = iter1.artboards.find((a) => a.id === primary.id)!
    const blobCountAfterIter = readdirSync(blobsDir).length
    expect(readdirSync(blobsDir).filter((f) => f === iconSha)).toHaveLength(1)
    expect(blobCountAfterIter).toBeGreaterThanOrEqual(4)

    // 2) Mutate primary on disk (unsaved diff relative to activeSnapshotId) + keep sibling intact
    workspaceStore.writeArtboardFiles(
      proj.id,
      primary.id,
      {
        'index.html': '<html><body>Primary Unsaved</body></html>',
        'src/App.tsx': 'export const v = 999',
        'src/Unsaved.tsx': 'export const unsaved = true',
        'assets/icon.png': iconBytes,
      },
      { replace: true },
    )

    // Rollback primary to initialSnapId -> auto-saves Pre-rollback Snapshot first, removes src/Unsaved.tsx, leaves sibling untouched
    const rolled = workspaceStore.rollbackSnapshot(proj.id, primary.id, initialSnapId)
    expect(rolled.activeSnapshotId).toBe(initialSnapId)
    const protectSnap = rolled.snapshots.find((s) => s.reason === 'Pre-rollback Snapshot')
    expect(protectSnap).toBeDefined()

    const primaryFilesAfterRollback = workspaceStore.readArtboardFiles(proj.id, primary.id)
    expect(primaryFilesAfterRollback['src/App.tsx'].toString('utf8')).toBe('export const v = 1')
    expect(primaryFilesAfterRollback['src/Unsaved.tsx']).toBeUndefined()

    const siblingFilesAfterRollback = workspaceStore.readArtboardFiles(proj.id, sibling.id)
    expect(siblingFilesAfterRollback['src/App.tsx'].toString('utf8')).toBe(
      'export const sibling = true',
    )

    // Can even recover the unsaved state via the auto-created Pre-rollback Snapshot!
    const recovered = workspaceStore.rollbackSnapshot(proj.id, primary.id, protectSnap!.id)
    expect(recovered.activeSnapshotId).toBe(protectSnap!.id)
    const recoveredFiles = workspaceStore.readArtboardFiles(proj.id, primary.id)
    expect(recoveredFiles['src/Unsaved.tsx'].toString('utf8')).toBe(
      'export const unsaved = true',
    )

    // 3) Phase 2 legacy single-file HTML snapshot migration (<artboardId>/<snapshotId>.html) on DEMO_PROJECT_ID
    const demoMeta = workspaceStore.getProjectMeta(DEMO_PROJECT_ID)!
    const demoSnapshotsDir = join(demoMeta.rootPath, '.fly-ui', 'snapshots')
    const legacySnapFile = join(demoSnapshotsDir, 'ab-v1', 's2.html')
    mkdirSync(join(demoSnapshotsDir, 'ab-v1'), { recursive: true })
    writeFileSync(legacySnapFile, '<html><body>PHASE2_LEGACY_S2</body></html>', 'utf8')
    const rolledLegacy = workspaceStore.rollbackSnapshot(DEMO_PROJECT_ID, 'ab-v1', 's2')
    expect(rolledLegacy.activeSnapshotId).toBe('s2')
    expect(existsSync(legacySnapFile)).toBe(false)
    expect(
      workspaceStore.readArtboardFiles(DEMO_PROJECT_ID, 'ab-v1')['index.html'].toString('utf8'),
    ).toBe('<html><body>PHASE2_LEGACY_S2</body></html>')

    // 4) Full-directory atomic transaction rollback cleans partial files & restores original multi-file tree
    const tx = workspaceStore.beginWorkspaceTransaction(proj.id)
    tx.trackCreatedArtboardDir('ab-half-written')
    workspaceStore.writeArtboardFiles(
      proj.id,
      'ab-half-written',
      { 'index.html': '<html>partial</html>', 'src/Half.tsx': 'broken' },
      { replace: true },
    )
    workspaceStore.writeArtboardFiles(
      proj.id,
      primary.id,
      {
        'index.html': '<html>corrupted</html>',
        'src/Corrupted.tsx': 'should be removed on rollback',
      },
      { replace: true },
    )
    tx.rollback()

    expect(existsSync(workspaceStore.getArtboardDir(proj.id, 'ab-half-written'))).toBe(false)
    const primaryAfterTxRollback = workspaceStore.readArtboardFiles(proj.id, primary.id)
    expect(primaryAfterTxRollback['src/Corrupted.tsx']).toBeUndefined()
    expect(primaryAfterTxRollback['src/Unsaved.tsx'].toString('utf8')).toBe(
      'export const unsaved = true',
    )
    expect(updatedPrimary.snapshots.length).toBeGreaterThanOrEqual(3)

    // 5) Fork a multi-file Artboard from historical initialSnapId -> materializes v1 tree (not Unsaved.tsx!)
    const forkedFromV1 = workspaceStore.forkVariant(
      proj.id,
      primary.id,
      'Branch From Initial',
      initialSnapId,
    )
    expect(forkedFromV1.artboard.parentId).toBe(primary.id)
    expect(forkedFromV1.artboard.forkedFromSnapshotId).toBe(initialSnapId)
    const forkedFiles = workspaceStore.readArtboardFiles(proj.id, forkedFromV1.artboard.id)
    expect(forkedFiles['src/App.tsx'].toString('utf8')).toBe('export const v = 1')
    expect(forkedFiles['src/Unsaved.tsx']).toBeUndefined()
    expect(forkedFiles['assets/icon.png'].equals(iconBytes)).toBe(true)

    // 6) commitGeneratedArtboards with aborted AbortSignal rolls back cleanly without disk mutation
    const abortCtrl = new AbortController()
    abortCtrl.abort()
    expect(() =>
      workspaceStore.commitGeneratedArtboards({
        projectId: proj.id,
        targetMode: 'iterate',
        targetArtboardId: primary.id,
        signal: abortCtrl.signal,
        items: [
          {
            title: 'Should Rollback',
            titleEn: 'Should Rollback',
            themeMode: 'light',
            html: '<html>aborted</html>',
            files: { 'index.html': '<html>aborted</html>', 'src/Aborted.tsx': 'nope' },
          },
        ],
      }),
    ).toThrow()
    expect(workspaceStore.readArtboardFiles(proj.id, primary.id)['src/Aborted.tsx']).toBeUndefined()
  })

  it('includes imported project assets/ in CAS snapshots and restores them on rollback and historical fork without harming sibling Variants', () => {
    const proj = workspaceStore.createProject({
      name: 'Asset Snapshot Studio',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    const srcDir = join(tempDir, 'snap-asset-src')
    mkdirSync(srcDir, { recursive: true })
    const heroV1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xaa, 0xbb, 0xcc, 0x01])
    const logoV1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x11, 0x22, 0x33, 0x02])
    const siblingAsset = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x44, 0x55, 0x66, 0x03])

    const heroSrc = join(srcDir, 'hero.png')
    const logoSrc = join(srcDir, 'logo.png')
    const siblingSrc = join(srcDir, 'sibling-extra.png')
    writeFileSync(heroSrc, heroV1)
    writeFileSync(logoSrc, logoV1)
    writeFileSync(siblingSrc, siblingAsset)

    const importedHero = workspaceStore.importProjectAsset({
      projectId: proj.id,
      sourcePath: heroSrc,
    })
    const importedLogo = workspaceStore.importProjectAsset({
      projectId: proj.id,
      sourcePath: logoSrc,
    })

    const gen = workspaceStore.commitGeneratedArtboards({
      projectId: proj.id,
      targetMode: 'new',
      items: [
        {
          title: '主画板',
          titleEn: 'Primary Asset Board',
          themeMode: 'light',
          artifactTier: 'app-runtime',
          html: '<html><body>Primary</body></html>',
          files: {
            'index.html': '<html><body>Primary</body></html>',
            'src/App.tsx': `<img src="${importedHero.previewUrl}" />`,
            'assets/local-only.png': Buffer.from([0x01, 0x02, 0x03]),
          },
        },
        {
          title: '并排 Variant',
          titleEn: 'Parallel Variant',
          themeMode: 'dark',
          artifactTier: 'app-runtime',
          html: '<html><body>Sibling</body></html>',
          files: {
            'index.html': '<html><body>Sibling</body></html>',
            'src/Sibling.tsx': 'export const siblingKeep = true',
          },
        },
      ],
    })
    const primary = gen.artboards.find((a) => a.titleEn === 'Primary Asset Board')!
    const sibling = gen.artboards.find((a) => a.titleEn === 'Parallel Variant')!
    const snapV1Id = primary.activeSnapshotId

    const heroSha = createHash('sha256').update(heroV1).digest('hex')
    expect(existsSync(join(proj.rootPath, '.fly-ui', 'snapshots', 'blobs', heroSha))).toBe(true)

    // Import an extra asset for sibling and mutate/delete primary's snapshot assets
    const importedSibling = workspaceStore.importProjectAsset({
      projectId: proj.id,
      sourcePath: siblingSrc,
    })
    const assetsDir = workspaceStore.getProjectAssetsDir(proj.id)
    rmSync(join(assetsDir, importedHero.fileName), { force: true })
    writeFileSync(join(assetsDir, importedLogo.fileName), Buffer.from('CORRUPTED_LOGO'))

    // Rollback primary to snapV1Id -> restores deleted hero.png and mutated logo.png, preserves sibling files & sibling asset
    workspaceStore.rollbackSnapshot(proj.id, primary.id, snapV1Id)
    expect(readFileSync(join(assetsDir, importedHero.fileName)).equals(heroV1)).toBe(true)
    expect(readFileSync(join(assetsDir, importedLogo.fileName)).equals(logoV1)).toBe(true)
    expect(readFileSync(join(assetsDir, importedSibling.fileName)).equals(siblingAsset)).toBe(true)

    const siblingFiles = workspaceStore.readArtboardFiles(proj.id, sibling.id)
    expect(siblingFiles['src/Sibling.tsx'].toString('utf8')).toBe('export const siblingKeep = true')

    // Delete hero.png again, then fork from historical snapV1Id -> restores hero.png and keeps forked artboard tree clean
    rmSync(join(assetsDir, importedHero.fileName), { force: true })
    const forked = workspaceStore.forkVariant(proj.id, primary.id, 'Asset Fork', snapV1Id)
    expect(readFileSync(join(assetsDir, importedHero.fileName)).equals(heroV1)).toBe(true)
    const forkedFiles = workspaceStore.readArtboardFiles(proj.id, forked.artboard.id)
    expect(forkedFiles['assets/local-only.png']).toBeDefined()
    expect(Object.keys(forkedFiles).some((k) => k.includes('__fly_project_assets__'))).toBe(false)
  })

  it('starts newly created standalone projects completely empty without Demo Artboards or residual session history', () => {
    const fresh = workspaceStore.createProject({
      name: 'Clean New Standalone',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    expect(workspaceStore.listArtboards(fresh.id)).toEqual([])
    const freshSession = workspaceStore.getSession(fresh.id)
    expect(freshSession?.messages ?? []).toEqual([])
    expect(freshSession?.briefDraft ?? null).toBeNull()
    expect(existsSync(join(fresh.rootPath, 'artboards', 'ab-v1'))).toBe(false)
    // Built-in Demo project retains its 3 demo artboards
    expect(workspaceStore.listArtboards(DEMO_PROJECT_ID)).toHaveLength(3)
  })

  it('retries transient Windows EPERM/EBUSY locks in writeBufferAtomic, falls back to in-place write when rename stays locked, skips unchanged files in replaceDirectoryTree, and ignores orphan atomic temp files', () => {
    const targetDir = join(tempDir, 'atomic-win-resilience')
    mkdirSync(targetDir, { recursive: true })
    const targetFile = join(targetDir, 'HeroCard.tsx')
    writeFileSync(targetFile, 'export const v = 1\n', 'utf8')

    // 1) Transient EPERM on first 2 renameSync attempts recovers cleanly on attempt 3
    let renameCalls = 0
    writeBufferAtomicWithOps(targetFile, Buffer.from('export const v = 2\n', 'utf8'), {
      mkdirSync,
      writeFileSync,
      rmSync,
      sleepSync: () => {},
      platform: 'win32',
      renameSync: ((src: Parameters<typeof renameSync>[0], dst: Parameters<typeof renameSync>[1]) => {
        renameCalls += 1
        if (renameCalls <= 2) {
          const err = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
          throw err
        }
        renameSync(src, dst)
      }) as typeof renameSync,
    })
    expect(renameCalls).toBe(3)
    expect(readFileSync(targetFile, 'utf8')).toBe('export const v = 2\n')
    expect(readdirSync(targetDir).filter((f) => f.includes('.tmp-'))).toEqual([])

    // 2) Persistent EPERM on win32 renameSync (watcher holding handle without FILE_SHARE_DELETE)
    // falls back safely to in-place writeFileSync and removes the temp file
    writeBufferAtomicWithOps(targetFile, Buffer.from('export const v = 3\n', 'utf8'), {
      mkdirSync,
      writeFileSync,
      rmSync,
      sleepSync: () => {},
      platform: 'win32',
      renameSync: (() => {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }) as typeof renameSync,
    })
    expect(readFileSync(targetFile, 'utf8')).toBe('export const v = 3\n')
    expect(readdirSync(targetDir).filter((f) => f.includes('.tmp-'))).toEqual([])

    // 3) replaceDirectoryTree skips byte-identical files (preserves inode) and readDirectoryTreeMap ignores orphan .tmp-* files
    const treeDir = join(tempDir, 'tree-skip-unchanged')
    replaceDirectoryTree(treeDir, {
      'src/App.tsx': Buffer.from('export const app = 1\n', 'utf8'),
      'src/Footer.tsx': Buffer.from('export const footer = 1\n', 'utf8'),
    })
    const footerInoBefore = statSync(join(treeDir, 'src', 'Footer.tsx')).ino
    writeFileSync(join(treeDir, 'src', 'App.tsx.tmp-99999-abc123'), 'orphan', 'utf8')

    const treeMap = readDirectoryTreeMap(treeDir)
    expect(Object.keys(treeMap).sort()).toEqual(['src/App.tsx', 'src/Footer.tsx'])

    replaceDirectoryTree(treeDir, {
      'src/App.tsx': Buffer.from('export const app = 2\n', 'utf8'),
      'src/Footer.tsx': Buffer.from('export const footer = 1\n', 'utf8'),
    })
    expect(statSync(join(treeDir, 'src', 'Footer.tsx')).ino).toBe(footerInoBefore)
    expect(readFileSync(join(treeDir, 'src', 'App.tsx'), 'utf8')).toBe('export const app = 2\n')
  })

  it('ignores node_modules (including external symlink), dist, and .vite during snapshot tree read/replace', () => {
    const abDir = join(tempDir, 'artboard-with-runtime-artifacts')
    const externalPkgDir = join(tempDir, 'external-node-modules')
    mkdirSync(join(abDir, 'src'), { recursive: true })
    mkdirSync(join(abDir, 'dist', 'assets'), { recursive: true })
    mkdirSync(join(abDir, '.vite'), { recursive: true })
    mkdirSync(externalPkgDir, { recursive: true })
    writeFileSync(join(externalPkgDir, 'marker.txt'), 'keep-me', 'utf8')
    writeFileSync(join(abDir, 'src', 'App.tsx'), 'export default function App() { return null }\n')
    writeFileSync(join(abDir, 'dist', 'index.html'), '<html>built</html>', 'utf8')
    writeFileSync(join(abDir, '.vite', 'cache.json'), '{}', 'utf8')

    const linkedNodeModules = join(abDir, 'node_modules')
    symlinkSync(
      externalPkgDir,
      linkedNodeModules,
      process.platform === 'win32' ? 'junction' : 'dir',
    )

    try {
      const snapshotFiles = readDirectoryTreeMap(abDir)
      expect(Object.keys(snapshotFiles)).toEqual(['src/App.tsx'])

      replaceDirectoryTree(abDir, {
        'src/App.tsx': Buffer.from('export default function App() { return <div /> }\n', 'utf8'),
        'node_modules/evil/index.js': Buffer.from('pwned', 'utf8'),
        'dist/stale.js': Buffer.from('stale', 'utf8'),
        '.vite/deps.json': Buffer.from('{}', 'utf8'),
      })
      expect(readFileSync(join(abDir, 'node_modules', 'marker.txt'), 'utf8')).toBe('keep-me')
      expect(existsSync(join(abDir, 'node_modules', 'evil', 'index.js'))).toBe(false)
      expect(existsSync(join(abDir, 'dist', 'stale.js'))).toBe(false)
      expect(existsSync(join(abDir, '.vite', 'deps.json'))).toBe(false)
      expect(readFileSync(join(abDir, 'dist', 'index.html'), 'utf8')).toBe('<html>built</html>')
      expect(readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')).toContain('<div />')
    } finally {
      if (existsSync(linkedNodeModules) && lstatSync(linkedNodeModules).isSymbolicLink()) {
        try {
          unlinkSync(linkedNodeModules)
        } catch {
          rmdirSync(linkedNodeModules)
        }
      }
    }
  })
})

describe('Issue #23 Self-Contained Local Asset Sync to Artboard public/assets/', () => {
  const TINY_PNG = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf000002050102a729150d0000000049454e44ae426082',
    'hex',
  )

  it('syncs referenced ./assets/<file> images into app-runtime artboards/<id>/public/assets/<file> on generate, iterate, and repo mode without polluting source', () => {
    const root = mkdtempSync(join(tmpdir(), 'fly-ui-asset-sync-'))
    const db = new AppDatabase({ dbPath: join(root, 'app.db'), defaultTheme: 'obsidian' })
    const store = new ProjectWorkspaceStore({ database: db, userDataPath: root })
    try {
      store.bootstrap()
      const srcHero = join(root, 'hero-source.png')
      const srcBg = join(root, 'bg-source.png')
      const srcUnused = join(root, 'unused-source.png')
      writeFileSync(srcHero, TINY_PNG)
      writeFileSync(srcBg, Buffer.concat([TINY_PNG, Buffer.from('BG')]))
      writeFileSync(srcUnused, Buffer.concat([TINY_PNG, Buffer.from('UNUSED')]))

      const proj = store.createProject({
        name: 'Asset Sync Standalone',
        mode: 'standalone',
        activeSkillSlug: 'superdesign',
      })
      const heroAsset = store.importProjectAsset({
        projectId: proj.id,
        sourcePath: srcHero,
        targetName: 'hero.png',
      })
      const bgAsset = store.importProjectAsset({
        projectId: proj.id,
        sourcePath: srcBg,
        targetName: 'bg.png',
      })
      store.importProjectAsset({
        projectId: proj.id,
        sourcePath: srcUnused,
        targetName: 'unused.png',
      })

      const committed = store.commitGeneratedArtboards({
        projectId: proj.id,
        targetMode: 'new',
        items: [
          {
            title: '带图 React 画框',
            titleEn: 'Image React Artboard',
            themeMode: 'light',
            artifactTier: 'app-runtime',
            html: '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
            files: {
              'index.html':
                '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
              'src/main.tsx': "import App from './App'\nexport default App\n",
              'src/index.css': `@import "tailwindcss" source("../");\n.hero { background-image: url("./assets/${bgAsset.fileName}"); }\n`,
              'src/App.tsx': `export default function App() {\n  return <main><img src="./assets/${heroAsset.fileName}" alt="Hero" /><img src="../assets/escape.png" alt="Ignored" /></main>\n}\n`,
            },
          },
        ],
      })

      const abId = committed.activeArtboardId
      const abDir = store.getArtboardDir(proj.id, abId)
      const syncedHero = join(abDir, 'public', 'assets', heroAsset.fileName)
      const syncedBg = join(abDir, 'public', 'assets', bgAsset.fileName)
      const syncedUnused = join(abDir, 'public', 'assets', 'unused.png')

      expect(existsSync(syncedHero)).toBe(true)
      expect(readFileSync(syncedHero)).toEqual(TINY_PNG)
      expect(existsSync(syncedBg)).toBe(true)
      expect(readFileSync(syncedBg)).toEqual(Buffer.concat([TINY_PNG, Buffer.from('BG')]))
      expect(existsSync(syncedUnused)).toBe(false)

      // Disk source stays clean with ./assets/ and zero locator pollution
      const appSrc = readFileSync(join(abDir, 'src', 'App.tsx'), 'utf8')
      expect(appSrc).toContain(`./assets/${heroAsset.fileName}`)
      expect(appSrc).not.toContain('data-fly-loc')

      // Iterate mode preserves synced assets for newly referenced files
      store.commitGeneratedArtboards({
        projectId: proj.id,
        targetMode: 'iterate',
        targetArtboardId: abId,
        items: [
          {
            title: '带图 React 画框',
            titleEn: 'Image React Artboard',
            themeMode: 'light',
            artifactTier: 'app-runtime',
            html: '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
            files: {
              'index.html':
                '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
              'src/main.tsx': "import App from './App'\nexport default App\n",
              'src/index.css': '@import "tailwindcss" source("../");\n',
              'src/App.tsx': `export default function App() {\n  return <main><img src="./assets/${heroAsset.fileName}" alt="Updated" /></main>\n}\n`,
            },
          },
        ],
      })
      expect(existsSync(syncedHero)).toBe(true)
      expect(readFileSync(syncedHero)).toEqual(TINY_PNG)

      // Repo mode isolates artboards & assets under .fly-ui/ and still syncs public/assets/
      const repoDir = join(root, 'mounted-repo')
      mkdirSync(repoDir, { recursive: true })
      const repoProj = store.createProject({
        name: 'Asset Sync Repo',
        mode: 'repo',
        rootPath: repoDir,
        activeSkillSlug: 'superdesign',
      })
      const repoHero = store.importProjectAsset({
        projectId: repoProj.id,
        sourcePath: srcHero,
        targetName: 'repo-hero.png',
      })
      const repoCommitted = store.commitGeneratedArtboards({
        projectId: repoProj.id,
        targetMode: 'new',
        items: [
          {
            title: 'Repo App',
            titleEn: 'Repo App',
            themeMode: 'light',
            artifactTier: 'app-runtime',
            html: '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
            files: {
              'index.html':
                '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>',
              'src/App.tsx': `export default function App() { return <img src="./assets/${repoHero.fileName}" alt="Repo" /> }\n`,
            },
          },
        ],
      })
      const repoAbDir = store.getArtboardDir(repoProj.id, repoCommitted.activeArtboardId)
      expect(existsSync(join(repoAbDir, 'public', 'assets', repoHero.fileName))).toBe(true)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('Issue #22: Session Snapshot Run Trace Persistence & 16 KB Thinking Stream Trimming', () => {
  let tempDir: string
  let dbPath: string
  let db: AppDatabase
  let workspaceStore: ProjectWorkspaceStore

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-trace-storage-'))
    dbPath = join(tempDir, 'app.db')
    db = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    workspaceStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
    })
    workspaceStore.bootstrap()
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // ignore
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('persists successful and failed Run Traces, Design Brief capsules, and structured diagnostics while strictly trimming Thinking Stream to <= 16 KB UTF-8 without corrupting multi-byte characters', () => {
    const project = workspaceStore.createProject({
      name: 'Run Trace Persistence Project',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })

    // Generate > 24 KB of mixed CJK + emoji + ASCII thinking text
    const hugeThinking = '深度分析配色、排版层级与组件交互细节🚀—'.repeat(700)
    const rawByteLen = Buffer.byteLength(hugeThinking, 'utf8')
    expect(rawByteLen).toBeGreaterThan(MAX_PERSISTED_THINKING_BYTES)

    const now = new Date().toISOString()
    workspaceStore.appendSessionMessage(project.id, {
      runId: 'run-ok-1',
      role: 'phase',
      text: '已完成 Stage 2 生成',
      textEn: 'Stage 2 completed',
      badge: 'DONE',
      steps: [
        {
          id: 's1',
          title: '思考并写入组件',
          titleEn: 'Planned & wrote components',
          durationLabel: '1.2s',
          status: 'done',
          kind: 'tool',
        },
      ],
      runTrace: {
        runId: 'run-ok-1',
        status: 'complete',
        stage: 'stage2_generate',
        routeMeta: {
          routeId: 'route-oa-1',
          provider: 'openai',
          label: 'DeepSeek',
          modelName: 'deepseek-reasoner',
        },
        thinking: hugeThinking,
        thinkingBytes: rawByteLen,
        hasNativeThinking: true,
        steps: [
          {
            id: 's1',
            title: '思考并写入组件',
            titleEn: 'Planned & wrote components',
            durationLabel: '1.2s',
            status: 'done',
            kind: 'tool',
          },
        ],
        startedAt: now,
        finishedAt: now,
        durationMs: 1200,
      },
    })

    workspaceStore.appendSessionMessage(project.id, {
      runId: 'run-err-2',
      role: 'phase',
      text: 'Stage 2 生成失败：工具参数截断',
      textEn: 'Stage 2 failed: tool arguments truncated',
      badge: 'ERROR',
      errorCode: ERROR_CODES.TOOL_ARGS_TRUNCATED,
      diagnostics: {
        provider: 'anthropic',
        modelName: 'claude-sonnet-4-5',
        routeId: 'route-ant-1',
        stage: 'stage2_generate',
        errorCode: ERROR_CODES.TOOL_ARGS_TRUNCATED,
        finishReason: 'length',
        stepsExecuted: 2,
        toolCalls: ['write_artboard_files'],
        rawExcerpt: '{"artboards":[{"title":"Cut',
        summary: '模型输出达到长度上限导致工具参数被截断',
        summaryEn: 'Model output hit token length limit truncating tool arguments',
        retryable: true,
        occurredAt: now,
      },
      runTrace: {
        runId: 'run-err-2',
        status: 'error',
        stage: 'stage2_generate',
        thinking: hugeThinking,
        thinkingBytes: rawByteLen,
        hasNativeThinking: true,
        steps: [
          {
            id: 'err-step',
            title: '工具参数 JSON 解析失败',
            titleEn: 'Tool arguments JSON parse failed',
            durationLabel: 'ERR',
            status: 'error',
            kind: 'tool',
          },
        ],
        startedAt: now,
        finishedAt: now,
        diagnostics: {
          provider: 'anthropic',
          modelName: 'claude-sonnet-4-5',
          routeId: 'route-ant-1',
          stage: 'stage2_generate',
          errorCode: ERROR_CODES.TOOL_ARGS_TRUNCATED,
          finishReason: 'length',
          stepsExecuted: 2,
          toolCalls: ['write_artboard_files'],
          rawExcerpt: '{"artboards":[{"title":"Cut',
          summary: '模型输出达到长度上限导致工具参数被截断',
          summaryEn: 'Model output hit token length limit truncating tool arguments',
          retryable: true,
          occurredAt: now,
        },
      },
    })

    // Reload from a fresh store instance (simulating restart / project switch)
    const reloadedStore = new ProjectWorkspaceStore({
      database: db,
      userDataPath: tempDir,
    })
    const session = reloadedStore.getSession(project.id)
    expect(session).not.toBeNull()

    const okMsg = session!.messages.find((m) => m.runId === 'run-ok-1')
    expect(okMsg?.runTrace).toBeDefined()
    expect(okMsg?.runTrace?.status).toBe('complete')
    expect(okMsg?.runTrace?.thinkingTruncated).toBe(true)
    expect(okMsg?.runTrace?.thinkingBytes).toBe(rawByteLen)
    const persistedOkBytes = Buffer.byteLength(okMsg!.runTrace!.thinking, 'utf8')
    expect(persistedOkBytes).toBeLessThanOrEqual(MAX_PERSISTED_THINKING_BYTES)
    expect(persistedOkBytes).toBeGreaterThan(MAX_PERSISTED_THINKING_BYTES - 64)
    // Must not split UTF-8 multi-byte / surrogate codepoints
    expect(okMsg!.runTrace!.thinking.includes('\uFFFD')).toBe(false)

    const errMsg = session!.messages.find((m) => m.runId === 'run-err-2')
    expect(errMsg?.badge).toBe('ERROR')
    expect(errMsg?.errorCode).toBe(ERROR_CODES.TOOL_ARGS_TRUNCATED)
    expect(errMsg?.diagnostics?.finishReason).toBe('length')
    expect(errMsg?.diagnostics?.provider).toBe('anthropic')
    expect(errMsg?.runTrace?.status).toBe('error')
    expect(errMsg?.runTrace?.thinkingTruncated).toBe(true)
    expect(Buffer.byteLength(errMsg!.runTrace!.thinking, 'utf8')).toBeLessThanOrEqual(
      MAX_PERSISTED_THINKING_BYTES,
    )
    expect(errMsg!.runTrace!.thinking.includes('\uFFFD')).toBe(false)
  })

  it('persists cdpAuditMaxRounds preference with default 1 and clamps to 0..3 across restarts', () => {
    const initialPrefs = db.getPreferences()
    expect(initialPrefs.cdpAuditMaxRounds).toBe(1)

    const updated0 = db.updatePreferences({ cdpAuditMaxRounds: 0 })
    expect(updated0.cdpAuditMaxRounds).toBe(0)

    const updated3 = db.updatePreferences({ cdpAuditMaxRounds: 3 })
    expect(updated3.cdpAuditMaxRounds).toBe(3)

    // Out-of-bounds values passed programmatically are clamped to [0, 3]
    const clampedHigh = db.updatePreferences({ cdpAuditMaxRounds: 99 })
    expect(clampedHigh.cdpAuditMaxRounds).toBe(3)

    const clampedLow = db.updatePreferences({ cdpAuditMaxRounds: -5 })
    expect(clampedLow.cdpAuditMaxRounds).toBe(0)

    db.updatePreferences({ cdpAuditMaxRounds: 2 })
    db.close()

    const reopened = new AppDatabase({ dbPath, defaultTheme: 'obsidian' })
    try {
      expect(reopened.getPreferences().cdpAuditMaxRounds).toBe(2)
    } finally {
      reopened.close()
    }
  })

  it('strips any accidental dataBase64 payloads inside visualAudit summaries when persisting session JSON', () => {
    const project = workspaceStore.createProject({
      name: 'Visual Audit Session Hygiene',
      mode: 'standalone',
      activeSkillSlug: 'superdesign',
    })
    const now = new Date().toISOString()
    const fakeSummaryWithBase64 = {
      artboardId: 'ab-1',
      viewportPreset: 'desktop' as const,
      passed: true,
      status: 'passed' as const,
      mode: 'auto' as const,
      visionStatus: 'used' as const,
      maxRounds: 1,
      roundsExecuted: 1,
      rolledBack: false,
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
      rounds: [],
      summary: '视觉自检通过',
      summaryEn: 'Visual audit passed',
      auditedAt: now,
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8',
    }

    workspaceStore.upsertRunTraceMessage(project.id, {
      runId: 'run-va-1',
      role: 'phase',
      text: '视觉自检通过',
      textEn: 'Visual audit passed',
      badge: 'DONE',
      visualAudit: fakeSummaryWithBase64 as never,
      runTrace: {
        runId: 'run-va-1',
        status: 'complete',
        stage: 'visual_audit',
        thinking: '',
        thinkingBytes: 0,
        steps: [],
        startedAt: now,
        finishedAt: now,
        visualAudit: fakeSummaryWithBase64 as never,
      },
    })

    const rawSessionDisk = readFileSync(
      join(project.rootPath, '.fly-ui', 'sessions', 'current.json'),
      'utf8',
    )
    expect(rawSessionDisk).not.toContain('dataBase64')
    expect(rawSessionDisk).not.toContain('iVBORw0KGgo')
    const session = workspaceStore.getSession(project.id)
    const msg = session?.messages.find((m) => m.runId === 'run-va-1')
    expect(msg?.runTrace?.stage).toBe('visual_audit')
    expect(msg?.runTrace?.visualAudit?.passed).toBe(true)
  })
})
