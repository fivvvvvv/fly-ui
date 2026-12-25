import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  type AppTheme,
  CDP_AUDIT_DEFAULT_MAX_ROUNDS,
  CDP_AUDIT_MAX_ROUNDS_LIMIT,
  type ModelProviderId,
  type ModelRoleSlot,
} from '@shared/constants/workbench'
import type {
  AppPreferences,
  Artboard,
  McpServerSummary,
  ModelRouteConfig,
  ProjectMeta,
  ProjectTokensPatch,
  Snapshot,
} from '@shared/types/domain'
import { mergeProjectTokens } from '@shared/utils/workbenchMath'

export interface AppDatabaseOptions {
  dbPath: string
  defaultTheme?: AppTheme
}

function clampCdpAuditMaxRounds(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return CDP_AUDIT_DEFAULT_MAX_ROUNDS
  }
  const rounded = Math.round(raw)
  return Math.max(0, Math.min(CDP_AUDIT_MAX_ROUNDS_LIMIT, rounded))
}

interface ProjectRow {
  id: string
  name: string
  mode: 'standalone' | 'repo'
  root_path: string
  active_skill_slug: string
  pending_token_reset?: number
  tokens_json: string
  created_at: string
  updated_at: string
}

interface ArtboardRow {
  id: string
  project_id: string
  title: string
  title_en: string
  parent_id: string | null
  variant_label: string | null
  origin_label: string | null
  origin_label_en: string | null
  source_file: string
  preview_path: string
  x: number
  y: number
  width: number
  height: number
  snapshots_json: string
  active_snapshot_id: string
  theme_mode: 'light' | 'dark'
  html_content: string
  sort_order: number
}

interface ModelRouteRow {
  id: string
  role_slot: ModelRoleSlot
  provider: ModelProviderId
  label: string
  base_url: string
  model_name: string
  priority: number
  enabled: number
  secret_ref: string
  updated_at: string
  masked_hint: string | null
}

interface McpServerRow {
  id: string
  name: string
  transport: 'streamable-http' | 'stdio'
  endpoint: string
  connected: number
  quota_used: number | null
  quota_limit: number | null
}

export class AppDatabase {
  public readonly db: Database.Database
  private readonly defaultTheme: AppTheme

  constructor(options: AppDatabaseOptions) {
    if (options.dbPath !== ':memory:') {
      mkdirSync(dirname(options.dbPath), { recursive: true })
    }
    this.defaultTheme = options.defaultTheme ?? 'obsidian'
    this.db = new Database(options.dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.initSchema()
    this.seedDefaults()
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('standalone', 'repo')),
        root_path TEXT NOT NULL,
        active_skill_slug TEXT NOT NULL,
        pending_token_reset INTEGER NOT NULL DEFAULT 0,
        tokens_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artboards (
        id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        title_en TEXT NOT NULL,
        parent_id TEXT,
        variant_label TEXT,
        origin_label TEXT,
        origin_label_en TEXT,
        source_file TEXT NOT NULL,
        preview_path TEXT NOT NULL,
        x REAL NOT NULL,
        y REAL NOT NULL,
        width REAL NOT NULL,
        height REAL NOT NULL,
        snapshots_json TEXT NOT NULL,
        active_snapshot_id TEXT NOT NULL,
        theme_mode TEXT NOT NULL CHECK(theme_mode IN ('light', 'dark')),
        html_content TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(project_id, id),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS secrets (
        key_id TEXT PRIMARY KEY,
        encrypted_blob BLOB NOT NULL,
        masked_hint TEXT NOT NULL,
        encryption_backend TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS model_routes (
        id TEXT PRIMARY KEY,
        role_slot TEXT NOT NULL CHECK(role_slot IN ('architect', 'vision', 'fast')),
        provider TEXT NOT NULL,
        label TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model_name TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        secret_ref TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_preferences (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL CHECK(transport IN ('streamable-http', 'stdio')),
        endpoint TEXT NOT NULL,
        connected INTEGER NOT NULL DEFAULT 0,
        quota_used INTEGER,
        quota_limit INTEGER
      );

      CREATE TABLE IF NOT EXISTS skill_registry_cache (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        source TEXT NOT NULL,
        bundled INTEGER NOT NULL DEFAULT 0,
        installed INTEGER NOT NULL DEFAULT 0,
        has_preset INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `)

    const projCols = this.db.prepare("PRAGMA table_info('projects')").all() as Array<{ name: string }>
    if (!projCols.some((c) => c.name === 'pending_token_reset')) {
      this.db.exec('ALTER TABLE projects ADD COLUMN pending_token_reset INTEGER NOT NULL DEFAULT 0')
    }
  }

  private seedDefaults(): void {
    const now = new Date().toISOString()

    this.db
      .prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (3, ?)')
      .run(now)

    // Seed default preferences
    const existingPrefs = this.db
      .prepare('SELECT value_json FROM app_preferences WHERE key = ?')
      .get('preferences') as { value_json: string } | undefined

    if (!existingPrefs) {
      const defaults: AppPreferences = {
        theme: this.defaultTheme,
        themeExplicit: false,
        locale: 'zh',
        layout: 'dock',
        splitLeftWidth: 388,
        companionVisible: true,
        companionSpecies: 'swift',
        cdpAuditEnabled: true,
        cdpAuditMaxRounds: CDP_AUDIT_DEFAULT_MAX_ROUNDS,
        trustMode: false,
        fastSkip: false,
      }
      this.db
        .prepare('INSERT INTO app_preferences (key, value_json) VALUES (?, ?)')
        .run('preferences', JSON.stringify(defaults))
    }

    // Seed default Figma Official MCP entry
    const mcpCount = (this.db.prepare('SELECT COUNT(*) as c FROM mcp_servers').get() as { c: number }).c
    if (mcpCount === 0) {
      this.db
        .prepare(
          `INSERT INTO mcp_servers (id, name, transport, endpoint, connected, quota_used, quota_limit)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'figma-official',
          'Figma Official MCP (Starter)',
          'streamable-http',
          'https://mcp.figma.com/mcp',
          0,
          6,
          20,
        )
    }
  }

  getPreferences(systemDefaultTheme?: AppTheme): AppPreferences {
    const row = this.db
      .prepare('SELECT value_json FROM app_preferences WHERE key = ?')
      .get('preferences') as { value_json: string } | undefined
    const parsed = row ? (JSON.parse(row.value_json) as Partial<AppPreferences>) : {}
    const fallbackTheme = systemDefaultTheme ?? this.defaultTheme
    const trimmedMirror = parsed.pythonMirrorUrl?.trim()
    return {
      theme: parsed.themeExplicit ? (parsed.theme ?? fallbackTheme) : fallbackTheme,
      themeExplicit: Boolean(parsed.themeExplicit),
      locale: parsed.locale ?? 'zh',
      layout: parsed.layout ?? 'dock',
      splitLeftWidth: parsed.splitLeftWidth ?? 388,
      companionVisible: parsed.companionVisible ?? true,
      companionSpecies: parsed.companionSpecies ?? 'swift',
      cdpAuditEnabled: parsed.cdpAuditEnabled ?? true,
      cdpAuditMaxRounds: clampCdpAuditMaxRounds(parsed.cdpAuditMaxRounds),
      trustMode: parsed.trustMode ?? false,
      fastSkip: parsed.fastSkip ?? false,
      ...(trimmedMirror ? { pythonMirrorUrl: trimmedMirror } : {}),
    }
  }

  updatePreferences(patch: Partial<AppPreferences>): AppPreferences {
    const current = this.getPreferences()
    const next: AppPreferences = {
      ...current,
      ...patch,
      cdpAuditMaxRounds: clampCdpAuditMaxRounds(
        patch.cdpAuditMaxRounds !== undefined
          ? patch.cdpAuditMaxRounds
          : current.cdpAuditMaxRounds,
      ),
    }
    if (patch.pythonMirrorUrl !== undefined) {
      const trimmedMirror = patch.pythonMirrorUrl.trim()
      if (trimmedMirror) {
        next.pythonMirrorUrl = trimmedMirror
      } else {
        delete next.pythonMirrorUrl
      }
    }
    this.db
      .prepare(
        `INSERT INTO app_preferences (key, value_json) VALUES ('preferences', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(JSON.stringify(next))
    return next
  }

  listProjects(): ProjectMeta[] {
    const rows = this.db
      .prepare('SELECT * FROM projects ORDER BY updated_at DESC')
      .all() as ProjectRow[]
    return rows.map((row) => this.mapProjectRow(row))
  }

  getProject(id: string): ProjectMeta | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as
      | ProjectRow
      | undefined
    return row ? this.mapProjectRow(row) : null
  }

  upsertProjectIndex(meta: ProjectMeta): ProjectMeta {
    this.db
      .prepare(
        `INSERT INTO projects (id, name, mode, root_path, active_skill_slug, pending_token_reset, tokens_json, created_at, updated_at)
         VALUES (@id, @name, @mode, @rootPath, @activeSkillSlug, @pendingTokenReset, @tokensJson, @createdAt, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           mode = excluded.mode,
           root_path = excluded.root_path,
           active_skill_slug = excluded.active_skill_slug,
           pending_token_reset = excluded.pending_token_reset,
           tokens_json = excluded.tokens_json,
           updated_at = excluded.updated_at`,
      )
      .run({
        id: meta.id,
        name: meta.name,
        mode: meta.mode,
        rootPath: meta.rootPath,
        activeSkillSlug: meta.activeSkillSlug,
        pendingTokenReset: meta.pendingTokenReset ? 1 : 0,
        tokensJson: JSON.stringify(meta.tokens),
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      })

    return this.getProject(meta.id)!
  }

  readLegacyArtboards(projectId: string): Array<{ artboard: Artboard; html: string }> {
    return this.listArtboards(projectId)
  }

  clearLegacyArtboards(projectId: string): void {
    this.db.prepare('DELETE FROM artboards WHERE project_id = ?').run(projectId)
  }

  createProject(input: {
    id: string
    name: string
    mode: 'standalone' | 'repo'
    rootPath: string
    activeSkillSlug: string
    tokens?: ProjectTokensPatch
  }): ProjectMeta {
    const now = new Date().toISOString()
    const tokens = mergeProjectTokens(input.tokens, undefined, input.activeSkillSlug)
    this.db
      .prepare(
        `INSERT INTO projects (id, name, mode, root_path, active_skill_slug, tokens_json, created_at, updated_at)
         VALUES (@id, @name, @mode, @rootPath, @activeSkillSlug, @tokensJson, @createdAt, @updatedAt)`,
      )
      .run({
        id: input.id,
        name: input.name,
        mode: input.mode,
        rootPath: input.rootPath,
        activeSkillSlug: input.activeSkillSlug,
        tokensJson: JSON.stringify(tokens),
        createdAt: now,
        updatedAt: now,
      })

    return this.getProject(input.id)!
  }

  updateProjectTokens(projectId: string, patch: ProjectTokensPatch): ProjectMeta | null {
    const existing = this.getProject(projectId)
    if (!existing) return null
    const nextTokens = mergeProjectTokens(existing.tokens, patch, existing.activeSkillSlug)
    const now = new Date().toISOString()
    this.db
      .prepare('UPDATE projects SET tokens_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(nextTokens), now, projectId)
    return this.getProject(projectId)
  }

  updateProjectSkill(projectId: string, skillSlug: string): ProjectMeta | null {
    const existing = this.getProject(projectId)
    if (!existing) return null
    const now = new Date().toISOString()
    this.db
      .prepare('UPDATE projects SET active_skill_slug = ?, updated_at = ? WHERE id = ?')
      .run(skillSlug, now, projectId)
    return this.getProject(projectId)
  }

  listArtboards(projectId: string): Array<{ artboard: Artboard; html: string }> {
    const rows = this.db
      .prepare('SELECT * FROM artboards WHERE project_id = ? ORDER BY sort_order ASC, rowid ASC')
      .all(projectId) as ArtboardRow[]
    return rows.map((row) => ({
      artboard: this.mapArtboardRow(row),
      html: row.html_content,
    }))
  }

  listAllArtboardsForPreview(): Array<{ projectId: string; artboardId: string; html: string }> {
    const rows = this.db
      .prepare('SELECT id, project_id, html_content FROM artboards')
      .all() as Array<{ id: string; project_id: string; html_content: string }>
    return rows.map((r) => ({
      projectId: r.project_id,
      artboardId: r.id,
      html: r.html_content,
    }))
  }

  getArtboard(projectId: string, artboardId: string): { artboard: Artboard; html: string } | null {
    const row = this.db
      .prepare('SELECT * FROM artboards WHERE project_id = ? AND id = ?')
      .get(projectId, artboardId) as ArtboardRow | undefined
    if (!row) return null
    return {
      artboard: this.mapArtboardRow(row),
      html: row.html_content,
    }
  }

  saveArtboard(artboard: Artboard, htmlContent: string, sortOrder?: number): void {
    const order =
      sortOrder ??
      (
        this.db
          .prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 as nextOrder FROM artboards WHERE project_id = ?')
          .get(artboard.projectId) as { nextOrder: number }
      ).nextOrder

    this.db
      .prepare(
        `INSERT INTO artboards (
          id, project_id, title, title_en, parent_id, variant_label, origin_label, origin_label_en,
          source_file, preview_path, x, y, width, height, snapshots_json, active_snapshot_id,
          theme_mode, html_content, sort_order
        ) VALUES (
          @id, @projectId, @title, @titleEn, @parentId, @variantLabel, @originLabel, @originLabelEn,
          @sourceFile, @previewPath, @x, @y, @width, @height, @snapshotsJson, @activeSnapshotId,
          @themeMode, @htmlContent, @sortOrder
        )
        ON CONFLICT(project_id, id) DO UPDATE SET
          title = excluded.title,
          title_en = excluded.title_en,
          parent_id = excluded.parent_id,
          variant_label = excluded.variant_label,
          origin_label = excluded.origin_label,
          origin_label_en = excluded.origin_label_en,
          x = excluded.x,
          y = excluded.y,
          width = excluded.width,
          height = excluded.height,
          snapshots_json = excluded.snapshots_json,
          active_snapshot_id = excluded.active_snapshot_id,
          html_content = excluded.html_content`,
      )
      .run({
        id: artboard.id,
        projectId: artboard.projectId,
        title: artboard.title,
        titleEn: artboard.titleEn,
        parentId: artboard.parentId,
        variantLabel: artboard.variantLabel ?? null,
        originLabel: artboard.originLabel ?? null,
        originLabelEn: artboard.originLabelEn ?? null,
        sourceFile: artboard.sourceFile,
        previewPath: artboard.previewPath,
        x: artboard.x,
        y: artboard.y,
        width: artboard.width,
        height: artboard.height,
        snapshotsJson: JSON.stringify(artboard.snapshots),
        activeSnapshotId: artboard.activeSnapshotId,
        themeMode: artboard.themeMode,
        htmlContent,
        sortOrder: order,
      })
  }

  updateArtboardPosition(projectId: string, artboardId: string, x: number, y: number): boolean {
    const info = this.db
      .prepare('UPDATE artboards SET x = ?, y = ? WHERE project_id = ? AND id = ?')
      .run(x, y, projectId, artboardId)
    return info.changes > 0
  }

  updateArtboardSnapshot(
    projectId: string,
    artboardId: string,
    activeSnapshotId: string,
  ): Artboard | null {
    const info = this.db
      .prepare('UPDATE artboards SET active_snapshot_id = ? WHERE project_id = ? AND id = ?')
      .run(activeSnapshotId, projectId, artboardId)
    if (info.changes === 0) return null
    return this.getArtboard(projectId, artboardId)?.artboard ?? null
  }

  updateArtboardHtml(projectId: string, artboardId: string, html: string): boolean {
    const info = this.db
      .prepare('UPDATE artboards SET html_content = ? WHERE project_id = ? AND id = ?')
      .run(html, projectId, artboardId)
    return info.changes > 0
  }

  listModelRoutes(): ModelRouteConfig[] {
    const rows = this.db
      .prepare(
        `SELECT mr.*, s.masked_hint
         FROM model_routes mr
         LEFT JOIN secrets s ON mr.secret_ref = s.key_id
         ORDER BY mr.role_slot ASC, mr.priority ASC, mr.updated_at ASC, mr.id ASC`,
      )
      .all() as ModelRouteRow[]

    return rows.map((row) => ({
      id: row.id,
      roleSlot: row.role_slot,
      provider: row.provider,
      label: row.label,
      baseUrl: row.base_url,
      modelName: row.model_name,
      priority: row.priority,
      enabled: Boolean(row.enabled),
      secretRef: row.secret_ref,
      hasSecret: Boolean(row.masked_hint),
      maskedSecret: row.masked_hint ?? null,
      updatedAt: row.updated_at,
    }))
  }

  saveModelRoute(input: {
    id: string
    roleSlot: ModelRoleSlot
    provider: ModelProviderId
    label: string
    baseUrl: string
    modelName: string
    priority: number
    enabled: boolean
    secretRef: string
  }): ModelRouteConfig {
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO model_routes (id, role_slot, provider, label, base_url, model_name, priority, enabled, secret_ref, updated_at)
         VALUES (@id, @roleSlot, @provider, @label, @baseUrl, @modelName, @priority, @enabled, @secretRef, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           role_slot = excluded.role_slot,
           provider = excluded.provider,
           label = excluded.label,
           base_url = excluded.base_url,
           model_name = excluded.model_name,
           priority = excluded.priority,
           enabled = excluded.enabled,
           secret_ref = excluded.secret_ref,
           updated_at = excluded.updated_at`,
      )
      .run({
        id: input.id,
        roleSlot: input.roleSlot,
        provider: input.provider,
        label: input.label,
        baseUrl: input.baseUrl,
        modelName: input.modelName,
        priority: input.priority,
        enabled: input.enabled ? 1 : 0,
        secretRef: input.secretRef,
        updatedAt: now,
      })

    return this.listModelRoutes().find((r) => r.id === input.id)!
  }

  deleteModelRoute(id: string): boolean {
    const info = this.db.prepare('DELETE FROM model_routes WHERE id = ?').run(id)
    return info.changes > 0
  }

  listMcpServers(): McpServerSummary[] {
    const rows = this.db.prepare('SELECT * FROM mcp_servers').all() as McpServerRow[]
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      transport: row.transport,
      endpoint: row.endpoint,
      connected: Boolean(row.connected),
      quotaUsed: row.quota_used ?? undefined,
      quotaLimit: row.quota_limit ?? undefined,
    }))
  }

  addMcpServer(server: McpServerSummary): McpServerSummary {
    this.db
      .prepare(
        `INSERT INTO mcp_servers (id, name, transport, endpoint, connected, quota_used, quota_limit)
         VALUES (@id, @name, @transport, @endpoint, @connected, @quotaUsed, @quotaLimit)`,
      )
      .run({
        id: server.id,
        name: server.name,
        transport: server.transport,
        endpoint: server.endpoint,
        connected: server.connected ? 1 : 0,
        quotaUsed: server.quotaUsed ?? null,
        quotaLimit: server.quotaLimit ?? null,
      })
    return server
  }

  logAudit(category: string, message: string): void {
    this.db
      .prepare('INSERT INTO audit_logs (id, category, message, created_at) VALUES (?, ?, ?, ?)')
      .run(crypto.randomUUID(), category, message, new Date().toISOString())
  }

  close(): void {
    this.db.close()
  }

  private mapProjectRow(row: ProjectRow): ProjectMeta {
    const parsedTokens = JSON.parse(row.tokens_json) as ProjectTokensPatch
    return {
      id: row.id,
      name: row.name,
      mode: row.mode,
      rootPath: row.root_path,
      activeSkillSlug: row.active_skill_slug,
      pendingTokenReset: Boolean(row.pending_token_reset),
      tokens: mergeProjectTokens(parsedTokens, undefined, row.active_skill_slug),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  private mapArtboardRow(row: ArtboardRow): Artboard {
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      titleEn: row.title_en,
      parentId: row.parent_id,
      variantLabel: row.variant_label ?? undefined,
      originLabel: row.origin_label ?? undefined,
      originLabelEn: row.origin_label_en ?? undefined,
      sourceFile: row.source_file,
      previewPath: row.preview_path,
      x: row.x,
      y: row.y,
      width: row.width,
      height: row.height,
      snapshots: JSON.parse(row.snapshots_json) as Snapshot[],
      activeSnapshotId: row.active_snapshot_id,
      themeMode: row.theme_mode,
    }
  }
}
