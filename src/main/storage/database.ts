import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  DEFAULT_PROJECT_TOKENS,
  type AppTheme,
  type ModelProviderId,
  type ModelRoleSlot,
} from '@shared/constants/workbench'
import type {
  AppPreferences,
  McpServerSummary,
  ModelRouteConfig,
  ProjectMeta,
  ProjectTokens,
} from '@shared/types/domain'
import { DEMO_PROJECT_ID, DEMO_PROJECT_NAME } from '../demo/demoProject'

export interface AppDatabaseOptions {
  dbPath: string
  defaultTheme?: AppTheme
}

interface ProjectRow {
  id: string
  name: string
  mode: 'standalone' | 'repo'
  root_path: string
  active_skill_slug: string
  tokens_json: string
  created_at: string
  updated_at: string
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
        tokens_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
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
  }

  private seedDefaults(): void {
    const now = new Date().toISOString()

    this.db
      .prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (1, ?)')
      .run(now)

    // Seed offline demo project if projects table is empty
    const projCount = (this.db.prepare('SELECT COUNT(*) as c FROM projects').get() as { c: number }).c
    if (projCount === 0) {
      this.db
        .prepare(
          `INSERT INTO projects (id, name, mode, root_path, active_skill_slug, tokens_json, created_at, updated_at)
           VALUES (@id, @name, @mode, @rootPath, @activeSkillSlug, @tokensJson, @createdAt, @updatedAt)`,
        )
        .run({
          id: DEMO_PROJECT_ID,
          name: DEMO_PROJECT_NAME,
          mode: 'standalone',
          rootPath: `builtin://demo/${DEMO_PROJECT_ID}`,
          activeSkillSlug: 'superdesign',
          tokensJson: JSON.stringify(DEFAULT_PROJECT_TOKENS),
          createdAt: now,
          updatedAt: now,
        })
    }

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
        trustMode: false,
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

  getPreferences(): AppPreferences {
    const row = this.db
      .prepare('SELECT value_json FROM app_preferences WHERE key = ?')
      .get('preferences') as { value_json: string } | undefined
    const parsed = row ? (JSON.parse(row.value_json) as Partial<AppPreferences>) : {}
    return {
      theme: parsed.themeExplicit ? (parsed.theme ?? this.defaultTheme) : this.defaultTheme,
      themeExplicit: Boolean(parsed.themeExplicit),
      locale: parsed.locale ?? 'zh',
      layout: parsed.layout ?? 'dock',
      splitLeftWidth: parsed.splitLeftWidth ?? 388,
      companionVisible: parsed.companionVisible ?? true,
      companionSpecies: parsed.companionSpecies ?? 'swift',
      cdpAuditEnabled: parsed.cdpAuditEnabled ?? true,
      trustMode: parsed.trustMode ?? false,
    }
  }

  updatePreferences(patch: Partial<AppPreferences>): AppPreferences {
    const current = this.getPreferences()
    const next: AppPreferences = {
      ...current,
      ...patch,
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

  createProject(input: {
    id: string
    name: string
    mode: 'standalone' | 'repo'
    rootPath: string
    activeSkillSlug: string
    tokens?: Partial<ProjectTokens>
  }): ProjectMeta {
    const now = new Date().toISOString()
    const tokens: ProjectTokens = { ...DEFAULT_PROJECT_TOKENS, ...input.tokens }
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

  updateProjectTokens(projectId: string, patch: Partial<ProjectTokens>): ProjectMeta | null {
    const existing = this.getProject(projectId)
    if (!existing) return null
    const nextTokens: ProjectTokens = { ...existing.tokens, ...patch }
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

  listModelRoutes(): ModelRouteConfig[] {
    const rows = this.db
      .prepare(
        `SELECT mr.*, s.masked_hint
         FROM model_routes mr
         LEFT JOIN secrets s ON mr.secret_ref = s.key_id
         ORDER BY mr.role_slot ASC, mr.priority ASC`,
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
    return {
      id: row.id,
      name: row.name,
      mode: row.mode,
      rootPath: row.root_path,
      activeSkillSlug: row.active_skill_slug,
      tokens: JSON.parse(row.tokens_json) as ProjectTokens,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }
}
