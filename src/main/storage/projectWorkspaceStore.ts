import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import {
  DEFAULT_PROJECT_TOKENS,
  ERROR_CODES,
  MAX_PERSISTED_THINKING_BYTES,
  VIEWPORT_SPECS,
} from '@shared/constants/workbench'
import type {
  AgentRunTrace,
  AgentSessionMessage,
  AgentSessionSnapshot,
  Artboard,
  ArtifactTier,
  ProjectAssetItem,
  ProjectMeta,
  ProjectTokens,
  ProjectTokensPatch,
  Snapshot,
} from '@shared/types/domain'
import { computeNonOverlappingVariantPosition, mergeProjectTokens } from '@shared/utils/workbenchMath'
import {
  getAllowedImageMimeType,
  hasTraversalSegment,
  isRealPathWithin,
  MAX_PROJECT_ASSET_BYTES,
  resolveConfinedAssetFile,
} from '../assets/assetValidation'
import { createDemoArtboards, DEMO_PROJECT_ID, DEMO_PROJECT_NAME } from '../demo/demoProject'
import { collectArtboardRelativeFiles, detectArtifactTier } from '../preview/artifactDetector'
import {
  assertWithinDirectory,
  CasSnapshotStore,
  combineSnapshotTree,
  computeTreeHashes,
  normalizeSafeRelativePath,
  readDirectoryTreeMap,
  replaceDirectoryTree,
  restoreProjectAssetsToDir,
  splitSnapshotTree,
  treesEqual,
  writeBufferAtomic,
  writeFileAtomic,
} from './casSnapshotStore'
import { replaceProjectTokenCssDeclarations } from '../utils/cssTokenStyles'
import { realpathNativeSync } from '../utils/pathConfinement'
import type { AppDatabase } from './database'

export interface ProjectWorkspaceStoreOptions {
  database: AppDatabase
  userDataPath: string
  documentsPath?: string
  env?: NodeJS.ProcessEnv
}

interface DiskProjectJson {
  schemaVersion: 1
  id: string
  name: string
  mode: 'standalone' | 'repo'
  activeSkillSlug: string
  pendingTokenReset?: boolean
  createdAt: string
  updatedAt: string
}

interface DiskArtboardsJson {
  schemaVersion: 1
  artboards: Artboard[]
}

export type DiskSessionMessage = AgentSessionMessage
export type DiskSessionJson = AgentSessionSnapshot

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null
  const raw = readFileSync(filePath, 'utf8')
  return JSON.parse(raw) as T
}

function assertSafePathSegment(segment: string, label: string): void {
  if (!segment || segment.includes('..') || segment.includes('/') || segment.includes('\\')) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Invalid ${label} "${segment}"`)
  }
}

const LOCAL_ASSET_SCAN_EXT_RE = /\.(?:tsx|ts|jsx|js|mts|mjs|css|html|htm|json|svg)$/i
const LOCAL_ASSET_REF_RE =
  /(?:^|[\s"'`(=:])(?:\.\/|\/)?assets\/([a-zA-Z0-9._-]+\.(?:png|jpe?g|webp|gif|svg))(?=[?#"'`\s),;]|$)/gi

export function extractReferencedLocalAssetNames(
  files: Record<string, string | Buffer>,
): string[] {
  const names = new Set<string>()
  for (const [relPath, content] of Object.entries(files)) {
    const normalizedRel = relPath.replace(/\\/g, '/')
    if (normalizedRel.startsWith('public/assets/')) continue
    if (!LOCAL_ASSET_SCAN_EXT_RE.test(normalizedRel)) continue
    const text = typeof content === 'string' ? content : content.toString('utf8')
    LOCAL_ASSET_REF_RE.lastIndex = 0
    for (let m = LOCAL_ASSET_REF_RE.exec(text); m !== null; m = LOCAL_ASSET_REF_RE.exec(text)) {
      const fileName = m[1]
      if (fileName && !hasTraversalSegment(fileName) && getAllowedImageMimeType(fileName)) {
        names.add(fileName)
      }
    }
  }
  return [...names]
}

function normalizeInputFiles(
  files: Record<string, string | Buffer> | undefined,
  fallbackHtml: string,
): Record<string, Buffer> {
  if (!files || Object.keys(files).length === 0) {
    return { 'index.html': Buffer.from(fallbackHtml, 'utf8') }
  }
  const normalized: Record<string, Buffer> = {}
  for (const [rawRel, content] of Object.entries(files)) {
    const rel = normalizeSafeRelativePath(rawRel)
    normalized[rel] = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
  }
  return normalized
}

function isVirtualScheme(rawPath: string): boolean {
  return /^(?:builtin|fly-ui):\/\//i.test(rawPath.trim())
}

function slugifyProjectName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return ascii || 'fly-project'
}

export function resolveDefaultProjectsBaseDir(opts: {
  userDataPath: string
  documentsPath?: string
  env?: NodeJS.ProcessEnv
}): string {
  const env = opts.env ?? process.env
  if (env.FLY_UI_USER_DATA_DIR && env.FLY_UI_USER_DATA_DIR.trim().length > 0) {
    return join(opts.userDataPath, 'projects')
  }
  if (opts.documentsPath && opts.documentsPath.trim().length > 0) {
    return join(opts.documentsPath, 'Fly-UI Projects')
  }
  return join(opts.userDataPath, 'projects')
}

export function truncateUtf8ToMaxBytes(
  text: string,
  maxBytes = MAX_PERSISTED_THINKING_BYTES,
): { text: string; truncated: boolean; byteLength: number } {
  const totalBytes = Buffer.byteLength(text, 'utf8')
  if (totalBytes <= maxBytes) {
    return { text, truncated: false, byteLength: totalBytes }
  }
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    let end = mid
    if (end > 0 && end < text.length) {
      const code = text.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) {
        end -= 1
      }
    }
    if (Buffer.byteLength(text.slice(0, end), 'utf8') <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  let finalEnd = lo
  if (finalEnd > 0 && finalEnd < text.length) {
    const code = text.charCodeAt(finalEnd - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      finalEnd -= 1
    }
  }
  while (finalEnd > 0 && Buffer.byteLength(text.slice(0, finalEnd), 'utf8') > maxBytes) {
    finalEnd -= 1
    if (finalEnd > 0) {
      const code = text.charCodeAt(finalEnd - 1)
      if (code >= 0xd800 && code <= 0xdbff) {
        finalEnd -= 1
      }
    }
  }
  const sliced = text.slice(0, finalEnd)
  return {
    text: sliced,
    truncated: true,
    byteLength: Buffer.byteLength(sliced, 'utf8'),
  }
}

export function stripBase64FieldsDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripBase64FieldsDeep(item)) as unknown as T
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'dataBase64' || k === 'screenshotBase64') continue
      out[k] = stripBase64FieldsDeep(v)
    }
    return out as T
  }
  return value
}

function sanitizeRunTraceForPersistence(trace: AgentRunTrace): AgentRunTrace {
  const rawThinking = typeof trace.thinking === 'string' ? trace.thinking : ''
  const rawBytes = Math.max(trace.thinkingBytes ?? 0, Buffer.byteLength(rawThinking, 'utf8'))
  const trimmed = truncateUtf8ToMaxBytes(rawThinking, MAX_PERSISTED_THINKING_BYTES)
  return {
    ...trace,
    thinking: trimmed.text,
    thinkingBytes: rawBytes,
    ...(trimmed.truncated || trace.thinkingTruncated ? { thinkingTruncated: true } : {}),
    ...(trace.visualAudit ? { visualAudit: stripBase64FieldsDeep(trace.visualAudit) } : {}),
    ...(trace.visualAudits ? { visualAudits: stripBase64FieldsDeep(trace.visualAudits) } : {}),
  }
}

function sanitizeSessionForPersistence(session: DiskSessionJson): DiskSessionJson {
  return {
    ...session,
    messages: session.messages.map((msg) => ({
      ...msg,
      ...(msg.runTrace ? { runTrace: sanitizeRunTraceForPersistence(msg.runTrace) } : {}),
      ...(msg.visualAudit ? { visualAudit: stripBase64FieldsDeep(msg.visualAudit) } : {}),
      ...(msg.visualAudits ? { visualAudits: stripBase64FieldsDeep(msg.visualAudits) } : {}),
    })),
  }
}

export class ProjectWorkspaceStore {
  private readonly database: AppDatabase
  private readonly userDataPath: string
  private readonly documentsPath?: string
  private readonly env: NodeJS.ProcessEnv
  private bootstrapped = false

  constructor(options: ProjectWorkspaceStoreOptions) {
    this.database = options.database
    this.userDataPath = resolve(options.userDataPath)
    this.documentsPath = options.documentsPath ? resolve(options.documentsPath) : undefined
    this.env = options.env ?? process.env
  }

  getDemoRootPath(): string {
    return join(this.userDataPath, 'demo-workspace', 'demo-kino')
  }

  getDefaultProjectsBaseDir(): string {
    return resolveDefaultProjectsBaseDir({
      userDataPath: this.userDataPath,
      documentsPath: this.documentsPath,
      env: this.env,
    })
  }

  bootstrap(): void {
    if (this.bootstrapped) return
    this.bootstrapped = true

    const demoRoot = this.getDemoRootPath()
    const existingDemoIndex = this.database.getProject(DEMO_PROJECT_ID)

    if (!this.hasDiskMetadata(demoRoot)) {
      const legacyBundles = existingDemoIndex
        ? this.database.readLegacyArtboards(DEMO_PROJECT_ID)
        : []
      const bundles = legacyBundles.length > 0 ? legacyBundles : createDemoArtboards(DEMO_PROJECT_ID)
      const now = new Date().toISOString()
      const skillSlug = existingDemoIndex?.activeSkillSlug ?? 'superdesign'
      const tokens = mergeProjectTokens(
        existingDemoIndex?.tokens ?? DEFAULT_PROJECT_TOKENS,
        undefined,
        skillSlug,
      )
      const meta: ProjectMeta = {
        id: DEMO_PROJECT_ID,
        name: existingDemoIndex?.name ?? DEMO_PROJECT_NAME,
        mode: existingDemoIndex?.mode ?? 'standalone',
        rootPath: demoRoot,
        activeSkillSlug: skillSlug,
        tokens,
        createdAt: existingDemoIndex?.createdAt ?? now,
        updatedAt: existingDemoIndex?.updatedAt ?? now,
      }
      this.materializeWorkspace(meta, bundles)
      if (existingDemoIndex) {
        this.database.clearLegacyArtboards(DEMO_PROJECT_ID)
      }
      this.database.upsertProjectIndex(meta)
    } else {
      const synced = this.syncIndexFromDisk(demoRoot, existingDemoIndex ?? undefined)
      if (existingDemoIndex) {
        this.database.clearLegacyArtboards(DEMO_PROJECT_ID)
      }
      if (synced) {
        this.database.upsertProjectIndex(synced)
      }
    }

    // Migrate or sync any remaining SQLite projects
    for (const proj of this.database.listProjects()) {
      if (proj.id === DEMO_PROJECT_ID) continue

      if (isVirtualScheme(proj.rootPath)) {
        const targetDir = this.allocateProjectDirectory(proj.name, proj.id)
        const legacyBundles = this.database.readLegacyArtboards(proj.id)
        const bundles = legacyBundles.length > 0 ? legacyBundles : []
        const migratedMeta: ProjectMeta = {
          ...proj,
          rootPath: targetDir,
          tokens: mergeProjectTokens(proj.tokens, undefined, proj.activeSkillSlug),
        }
        this.materializeWorkspace(migratedMeta, bundles)
        this.database.clearLegacyArtboards(proj.id)
        this.database.upsertProjectIndex(migratedMeta)
        continue
      }

      if (this.hasDiskMetadata(proj.rootPath)) {
        const synced = this.syncIndexFromDisk(proj.rootPath, proj)
        if (synced) {
          this.database.upsertProjectIndex(synced)
        }
      }
    }
  }

  listRecentProjects(): ProjectMeta[] {
    this.bootstrap()
    return this.database.listProjects().map((proj) => {
      if (this.hasDiskMetadata(proj.rootPath)) {
        return this.syncIndexFromDisk(proj.rootPath, proj) ?? proj
      }
      return proj
    })
  }

  getProjectMeta(projectId: string): ProjectMeta | null {
    this.bootstrap()
    const indexed = this.database.getProject(projectId)
    if (!indexed) return null
    if (this.hasDiskMetadata(indexed.rootPath)) {
      const synced = this.syncIndexFromDisk(indexed.rootPath, indexed)
      if (synced) {
        return this.database.upsertProjectIndex(synced)
      }
    }
    return indexed
  }

  openProject(projectId: string): ProjectMeta {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const now = new Date().toISOString()
    const updated: ProjectMeta = { ...meta, updatedAt: now }
    this.writeProjectJson(updated)
    return this.database.upsertProjectIndex(updated)
  }

  createProject(input: {
    name: string
    mode: 'standalone' | 'repo'
    rootPath?: string
    activeSkillSlug: string
    tokens?: ProjectTokensPatch
  }): ProjectMeta {
    this.bootstrap()
    const id = `${input.mode === 'repo' ? 'repo' : 'proj'}-${randomUUID().slice(0, 8)}`
    const targetRoot = input.rootPath
      ? this.validateExplicitRootPath(input.rootPath)
      : this.allocateProjectDirectory(input.name, id)

    if (this.hasDiskMetadata(targetRoot)) {
      const existing = this.syncIndexFromDisk(targetRoot)
      if (existing) {
        return this.database.upsertProjectIndex(existing)
      }
    }

    const now = new Date().toISOString()
    const tokens = mergeProjectTokens(
      input.tokens ?? DEFAULT_PROJECT_TOKENS,
      { sourceSkillSlug: input.activeSkillSlug },
      input.activeSkillSlug,
    )
    const meta: ProjectMeta = {
      id,
      name: input.name.trim(),
      mode: input.mode,
      rootPath: targetRoot,
      activeSkillSlug: input.activeSkillSlug,
      tokens,
      createdAt: now,
      updatedAt: now,
    }

    const bundles: Array<{ artboard: Artboard; html: string }> = []
    this.materializeWorkspace(meta, bundles)
    return this.database.upsertProjectIndex(meta)
  }

  updateTokens(projectId: string, patch: ProjectTokensPatch): ProjectMeta {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const currentTokens = this.readTokensFromDisk(meta.rootPath, meta.activeSkillSlug, meta.tokens)
    const nextTokens = mergeProjectTokens(currentTokens, patch, meta.activeSkillSlug)
    const now = new Date().toISOString()
    const updated: ProjectMeta = {
      ...meta,
      pendingTokenReset: false,
      tokens: nextTokens,
      updatedAt: now,
    }

    this.writeTokensJson(meta.rootPath, nextTokens)
    this.writeProjectJson(updated)
    this.syncAppRuntimeEntryCssTokens(updated, nextTokens)
    return this.database.upsertProjectIndex(updated)
  }

  private resolveAppRuntimeEntryCssPath(artboardDir: string): string | null {
    let realAbDir: string
    try {
      realAbDir = realpathNativeSync(artboardDir)
    } catch {
      return null
    }

    const resolveConfinedCss = (relCandidate: string): string | null => {
      const candidatePath = resolve(artboardDir, relCandidate)
      try {
        const realCandidate = realpathNativeSync(candidatePath)
        if (!isRealPathWithin(realCandidate, realAbDir)) return null
        return statSync(realCandidate).isFile() ? realCandidate : null
      } catch {
        return null
      }
    }

    for (const candidate of [
      'src/index.css',
      'index.css',
      'src/styles.css',
      'src/app.css',
      'styles.css',
    ]) {
      const resolved = resolveConfinedCss(candidate)
      if (resolved) return resolved
    }

    for (const mainRel of ['src/main.tsx', 'src/main.jsx', 'main.tsx', 'main.jsx']) {
      const mainPath = resolveConfinedCss(mainRel)
      if (!mainPath) continue
      try {
        const content = readFileSync(mainPath, 'utf8')
        const importMatch = /import\s+(?:[^'"]+\s+from\s+)?['"](\.[^'"]+\.css)['"]/i.exec(content)
        if (importMatch) {
          const cssRelFromMain = join(dirname(mainRel), importMatch[1])
          const resolved = resolveConfinedCss(cssRelFromMain)
          if (resolved) return resolved
        }
      } catch {
        // ignore unreadable entry file
      }
    }

    return null
  }

  private syncAppRuntimeEntryCssTokens(meta: ProjectMeta, tokens: ProjectTokens): void {
    const items = this.listArtboards(meta.id)
    for (const item of items) {
      if (item.artboard.artifactTier !== 'app-runtime') continue
      const abDir =
        item.artboardDir ?? this.artboardDirPath(meta.rootPath, meta.mode, item.artboard.id)
      const entryCssPath = this.resolveAppRuntimeEntryCssPath(abDir)
      if (!entryCssPath) continue
      const existingCss = readFileSync(entryCssPath, 'utf8')
      const nextCss = replaceProjectTokenCssDeclarations(existingCss, tokens)
      if (nextCss !== existingCss) {
        writeFileAtomic(entryCssPath, nextCss)
      }
    }
  }

  updateActiveSkill(projectId: string, skillSlug: string, inheritTokens = true): ProjectMeta {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const currentTokens = this.readTokensFromDisk(meta.rootPath, meta.activeSkillSlug, meta.tokens)
    const now = new Date().toISOString()

    // When inheritTokens is true, carry forward .fly-ui/tokens.json and clear pending reset.
    // When inheritTokens is false, keep existing .fly-ui/tokens.json & Artboards untouched
    // and mark pendingTokenReset so the NEXT Design Brief applies the new skill's default tokens.
    const nextTokens = inheritTokens
      ? mergeProjectTokens(currentTokens, { sourceSkillSlug: skillSlug }, skillSlug)
      : currentTokens

    const updated: ProjectMeta = {
      ...meta,
      activeSkillSlug: skillSlug,
      pendingTokenReset: !inheritTokens,
      tokens: nextTokens,
      updatedAt: now,
    }

    if (inheritTokens) {
      this.writeTokensJson(meta.rootPath, nextTokens)
    }
    this.writeProjectJson(updated)

    const session = this.getSession(projectId)
    if (session) {
      this.saveSession(meta.rootPath, {
        ...session,
        activeSkillSlug: skillSlug,
        updatedAt: now,
      })
    }

    return this.database.upsertProjectIndex(updated)
  }

  getAssetsDir(projectId: string): string {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    return this.assetsBaseDir(meta.rootPath, meta.mode)
  }

  getArtboardDir(projectId: string, artboardId: string): string {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    return this.artboardDirPath(meta.rootPath, meta.mode, artboardId)
  }

  readArtboardFiles(projectId: string, artboardId: string): Record<string, Buffer> {
    const dir = this.getArtboardDir(projectId, artboardId)
    return readDirectoryTreeMap(dir)
  }

  writeArtboardFiles(
    projectId: string,
    artboardId: string,
    files: Record<string, string | Buffer>,
    opts?: { replace?: boolean },
  ): void {
    const dir = this.getArtboardDir(projectId, artboardId)
    const normalized: Record<string, Buffer> = {}
    for (const [rawRel, content] of Object.entries(files)) {
      const rel = normalizeSafeRelativePath(rawRel)
      const full = join(dir, rel)
      assertWithinDirectory(full, dir)
      normalized[rel] = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
    }
    if (opts?.replace) {
      replaceDirectoryTree(dir, normalized)
    } else {
      mkdirSync(dir, { recursive: true })
      for (const [rel, buf] of Object.entries(normalized)) {
        const full = join(dir, rel)
        assertWithinDirectory(full, dir)
        writeBufferAtomic(full, buf)
      }
    }
    this.syncReferencedAssetsToArtboard(projectId, artboardId)
  }

  syncReferencedAssetsToArtboard(projectId: string, artboardId: string): string[] {
    const meta = this.getProjectMeta(projectId)
    if (!meta) return []
    const abDir = this.artboardDirPath(meta.rootPath, meta.mode, artboardId)
    if (!existsSync(abDir)) return []
    if (detectArtifactTier(abDir) !== 'app-runtime') return []

    const assetsDir = this.assetsBaseDir(meta.rootPath, meta.mode)
    if (!existsSync(assetsDir)) return []

    const tree = readDirectoryTreeMap(abDir)
    const referenced = extractReferencedLocalAssetNames(tree)
    if (referenced.length === 0) return []

    const realAbDir = realpathNativeSync(abDir)
    const publicAssetsDir = join(realAbDir, 'public', 'assets')
    const synced: string[] = []

    for (const fileName of referenced) {
      const checked = resolveConfinedAssetFile(assetsDir, fileName)
      if (!checked.ok) continue
      const sourceBytes = readFileSync(checked.realPath)
      const destPath = resolve(publicAssetsDir, fileName)
      if (!isRealPathWithin(destPath, realAbDir)) continue
      assertWithinDirectory(destPath, realAbDir)
      if (existsSync(destPath)) {
        try {
          const existingBytes = readFileSync(destPath)
          if (existingBytes.equals(sourceBytes)) {
            synced.push(fileName)
            continue
          }
        } catch {
          // overwrite unreadable existing copy
        }
      }
      writeBufferAtomic(destPath, sourceBytes)
      synced.push(fileName)
    }
    return synced
  }

  private attachReferencedAssetsToTree(
    meta: Pick<ProjectMeta, 'rootPath' | 'mode'>,
    tree: Record<string, Buffer>,
    artifactTier: ArtifactTier | undefined,
  ): Record<string, Buffer> {
    if (artifactTier !== 'app-runtime') return tree
    const assetsDir = this.assetsBaseDir(meta.rootPath, meta.mode)
    if (!existsSync(assetsDir)) return tree
    const referenced = extractReferencedLocalAssetNames(tree)
    if (referenced.length === 0) return tree

    const next: Record<string, Buffer> = { ...tree }
    for (const fileName of referenced) {
      const checked = resolveConfinedAssetFile(assetsDir, fileName)
      if (!checked.ok) continue
      const relTarget = normalizeSafeRelativePath(`public/assets/${fileName}`)
      next[relTarget] = readFileSync(checked.realPath)
    }
    return next
  }

  listArtboards(projectId: string): Array<{ artboard: Artboard; html: string; artboardDir?: string }> {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }

    const cas = new CasSnapshotStore(meta.rootPath)
    cas.migrateLegacyPhase2Snapshots()

    const diskMeta = readJsonFile<DiskArtboardsJson>(this.artboardsJsonPath(meta.rootPath))
    if (!diskMeta) {
      if (meta.mode === 'repo') {
        this.writeArtboardsJson(meta.rootPath, [])
        return []
      }
      const legacy = this.database.readLegacyArtboards(projectId)
      const bundles =
        legacy.length > 0
          ? legacy
          : projectId === DEMO_PROJECT_ID
            ? createDemoArtboards(projectId)
            : []
      this.materializeArtboards(meta.rootPath, meta.mode, bundles)
      return bundles.map((b) => {
        const abDir = this.artboardDirPath(meta.rootPath, meta.mode, b.artboard.id)
        return {
          artboard: {
            ...b.artboard,
            artifactTier: b.artboard.artifactTier ?? 'static',
          },
          html: b.html,
          artboardDir: abDir,
        }
      })
    }

    let tierDirty = false
    const syncedArtboards: Artboard[] = []
    const result = diskMeta.artboards.map((ab) => {
      const abDir = this.artboardDirPath(meta.rootPath, meta.mode, ab.id)
      const htmlPath = this.artboardHtmlPath(meta.rootPath, meta.mode, ab.id)
      const html = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : ''
      const hasDiskFiles = collectArtboardRelativeFiles(abDir).length > 0
      const resolvedTier = hasDiskFiles ? detectArtifactTier(abDir) : (ab.artifactTier ?? 'static')
      if (ab.artifactTier !== resolvedTier) {
        tierDirty = true
      }
      const nextAb: Artboard = {
        ...ab,
        artifactTier: resolvedTier,
      }
      syncedArtboards.push(nextAb)
      return {
        artboard: nextAb,
        html,
        artboardDir: abDir,
      }
    })

    if (tierDirty) {
      this.writeArtboardsJson(meta.rootPath, syncedArtboards)
    }

    return result
  }

  forkVariant(
    projectId: string,
    sourceArtboardId: string,
    label?: string,
    snapshotId?: string,
  ): { artboard: Artboard; html: string } {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }

    const items = this.listArtboards(projectId)
    const sourceEntry = items.find((item) => item.artboard.id === sourceArtboardId)
    if (!sourceEntry) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${sourceArtboardId} not found`)
    }

    const source = sourceEntry.artboard
    const cas = new CasSnapshotStore(meta.rootPath)
    cas.migrateLegacyPhase2Snapshots()

    let sourceSnap: Snapshot | undefined
    let forkFiles: Record<string, Buffer>
    const sourceDir = this.artboardDirPath(meta.rootPath, meta.mode, source.id)
    const assetsDir = this.assetsBaseDir(meta.rootPath, meta.mode)

    if (snapshotId) {
      sourceSnap = source.snapshots.find((s) => s.id === snapshotId)
      if (!sourceSnap) {
        throw new Error(`${ERROR_CODES.NOT_FOUND}: Snapshot ${snapshotId} not found`)
      }
      const casEntry = cas.getSnapshotEntry(source.id, snapshotId)
      if (casEntry) {
        const materialized = cas.materializeTreeFromHashes(casEntry.files)
        const split = splitSnapshotTree(materialized)
        forkFiles = split.artboardFiles
        restoreProjectAssetsToDir(assetsDir, split.projectAssets, { overwrite: false })
      } else {
        const diskFiles = readDirectoryTreeMap(sourceDir)
        forkFiles =
          Object.keys(diskFiles).length > 0
            ? diskFiles
            : { 'index.html': Buffer.from(sourceEntry.html, 'utf8') }
      }
    } else {
      sourceSnap = source.snapshots.find((s) => s.id === source.activeSnapshotId)
      const diskFiles = readDirectoryTreeMap(sourceDir)
      forkFiles =
        Object.keys(diskFiles).length > 0
          ? diskFiles
          : { 'index.html': Buffer.from(sourceEntry.html, 'utf8') }
    }

    const forkIndex = items.filter((item) => item.artboard.parentId !== null).length
    const newId = `ab-fork-${forkIndex + 1}-${randomUUID().slice(0, 4)}`
    const forkSnapId = `snap-${randomUUID().slice(0, 6)}`
    const { x, y } = computeNonOverlappingVariantPosition(
      items.map((item) => item.artboard),
      source,
    )

    const srcShortZh = source.title.split(' ')[0]
    const srcShortEn = source.titleEn.split(' ')[0]
    const originLabel =
      snapshotId && sourceSnap
        ? `↳ 来自 ${srcShortZh} · ${sourceSnap.label}`
        : `↳ 来自 ${srcShortZh}`
    const originLabelEn =
      snapshotId && sourceSnap
        ? `↳ From ${srcShortEn} · ${sourceSnap.labelEn ?? sourceSnap.label}`
        : `↳ From ${srcShortEn}`

    const forked: Artboard = {
      ...source,
      id: newId,
      parentId: source.id,
      variantLabel: 'Variant',
      originLabel,
      originLabelEn,
      ...(snapshotId ? { forkedFromSnapshotId: snapshotId } : {}),
      artifactTier: source.artifactTier ?? 'static',
      title: label ?? `Fork Variant #${forkIndex + 1}`,
      titleEn: label ?? `Fork Variant #${forkIndex + 1}`,
      sourceFile: this.artboardSourceFile(meta.mode, newId),
      previewPath: `/artboard/${projectId}/${newId}/`,
      x,
      y,
      snapshots: [
        {
          id: forkSnapId,
          artboardId: newId,
          label:
            snapshotId && sourceSnap
              ? `#1 Fork 自 ${source.title} (${sourceSnap.label})`
              : `#1 Fork 自 ${source.title}`,
          labelEn:
            snapshotId && sourceSnap
              ? `#1 Forked from ${source.titleEn} (${sourceSnap.labelEn ?? sourceSnap.label})`
              : `#1 Forked from ${source.titleEn}`,
          reason: 'Variant Fork',
          timestamp: new Date().toTimeString().slice(0, 5),
          accentHex: sourceSnap?.accentHex ?? meta.tokens.accent,
          radiusPx: sourceSnap?.radiusPx ?? meta.tokens.radius,
        },
      ],
      activeSnapshotId: forkSnapId,
    }

    const newAbDir = this.artboardDirPath(meta.rootPath, meta.mode, newId)
    const finalizedForkFiles = this.attachReferencedAssetsToTree(meta, forkFiles, forked.artifactTier)
    replaceDirectoryTree(newAbDir, finalizedForkFiles)
    cas.saveSnapshot(
      newId,
      forkSnapId,
      combineSnapshotTree(finalizedForkFiles, this.readProjectAssetsTreeMap(meta)),
    )

    const nextList = [...items.map((item) => item.artboard), forked]
    this.writeArtboardsJson(meta.rootPath, nextList)
    this.touchUpdatedAt(meta)

    const html = forkFiles['index.html'] ? forkFiles['index.html'].toString('utf8') : ''
    return { artboard: forked, html }
  }

  updateArtboardPosition(
    projectId: string,
    artboardId: string,
    x: number,
    y: number,
  ): boolean {
    const meta = this.getProjectMeta(projectId)
    if (!meta) return false
    const items = this.listArtboards(projectId)
    let found = false
    const next = items.map((item) => {
      if (item.artboard.id === artboardId) {
        found = true
        return { ...item.artboard, x, y }
      }
      return item.artboard
    })
    if (!found) return false

    this.writeArtboardsJson(meta.rootPath, next)
    this.touchUpdatedAt(meta)
    return true
  }

  createSnapshot(
    projectId: string,
    artboardId: string,
    options?: { label?: string; labelEn?: string; reason?: string },
  ): Snapshot {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const items = this.listArtboards(projectId)
    const target = items.find((item) => item.artboard.id === artboardId)
    if (!target) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${artboardId} not found`)
    }

    const cas = new CasSnapshotStore(meta.rootPath)
    cas.migrateLegacyPhase2Snapshots()

    const abDir = this.artboardDirPath(meta.rootPath, meta.mode, artboardId)
    const abTree = readDirectoryTreeMap(abDir)
    const snapshotTree = combineSnapshotTree(
      Object.keys(abTree).length > 0 ? abTree : { 'index.html': Buffer.from(target.html, 'utf8') },
      this.readProjectAssetsTreeMap(meta),
    )

    const snapId = `snap-${randomUUID().slice(0, 6)}`
    const idxNum = target.artboard.snapshots.length + 1
    const snap: Snapshot = {
      id: snapId,
      artboardId,
      label: options?.label ?? `#${idxNum} 手动存档`,
      labelEn: options?.labelEn ?? `#${idxNum} Snapshot`,
      reason: options?.reason ?? 'Manual Snapshot',
      timestamp: new Date().toTimeString().slice(0, 5),
      accentHex: meta.tokens.accent,
      radiusPx: meta.tokens.radius,
    }

    cas.saveSnapshot(artboardId, snapId, snapshotTree)
    const updatedArtboard: Artboard = {
      ...target.artboard,
      snapshots: [...target.artboard.snapshots, snap],
      activeSnapshotId: snapId,
    }
    const next = items.map((item) =>
      item.artboard.id === artboardId ? updatedArtboard : item.artboard,
    )
    this.writeArtboardsJson(meta.rootPath, next)
    this.touchUpdatedAt(meta)
    return snap
  }

  rollbackSnapshot(projectId: string, artboardId: string, snapshotId: string): Artboard {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const items = this.listArtboards(projectId)
    const target = items.find((item) => item.artboard.id === artboardId)
    if (!target) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Artboard ${artboardId} not found`)
    }
    const snap = target.artboard.snapshots.find((s) => s.id === snapshotId)
    if (!snap) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Snapshot ${snapshotId} not found`)
    }

    const cas = new CasSnapshotStore(meta.rootPath)
    cas.migrateLegacyPhase2Snapshots()

    const abDir = this.artboardDirPath(meta.rootPath, meta.mode, artboardId)
    const assetsDir = this.assetsBaseDir(meta.rootPath, meta.mode)
    const currentAbTree = readDirectoryTreeMap(abDir)
    const currentTree = combineSnapshotTree(currentAbTree, this.readProjectAssetsTreeMap(meta))
    const currentHashes = computeTreeHashes(currentTree)
    const activeEntry = cas.getSnapshotEntry(artboardId, target.artboard.activeSnapshotId)
    const targetEntry = cas.getSnapshotEntry(artboardId, snapshotId)

    let nextSnapshots = [...target.artboard.snapshots]
    const hasUnsavedDiff =
      activeEntry !== null
        ? !treesEqual(currentHashes, activeEntry.files)
        : targetEntry !== null &&
          Object.keys(currentTree).length > 0 &&
          !treesEqual(currentHashes, targetEntry.files)

    if (hasUnsavedDiff && Object.keys(currentTree).length > 0) {
      const protectId = `snap-protect-${randomUUID().slice(0, 6)}`
      cas.saveSnapshot(artboardId, protectId, currentTree)
      nextSnapshots = [
        ...nextSnapshots,
        {
          id: protectId,
          artboardId,
          label: '回滚前保护存档',
          labelEn: 'Pre-rollback Protection',
          reason: 'Pre-rollback Snapshot',
          timestamp: new Date().toTimeString().slice(0, 5),
          accentHex: meta.tokens.accent,
          radiusPx: meta.tokens.radius,
        },
      ]
    }

    if (targetEntry) {
      cas.restoreSnapshotToDir(artboardId, snapshotId, abDir, {
        projectAssetsDir: assetsDir,
        overwriteExistingProjectAssets: true,
      })
      this.syncReferencedAssetsToArtboard(projectId, artboardId)
    }

    const updatedArtboard: Artboard = {
      ...target.artboard,
      snapshots: nextSnapshots,
      activeSnapshotId: snap.id,
    }
    const next = items.map((item) =>
      item.artboard.id === artboardId ? updatedArtboard : item.artboard,
    )
    this.writeArtboardsJson(meta.rootPath, next)
    this.touchUpdatedAt(meta)
    return updatedArtboard
  }

  beginWorkspaceTransaction(projectId: string): {
    commit: () => void
    rollback: () => void
    trackCreatedArtboardDir: (artboardId: string) => void
    trackCreatedSnapshotFile: (artboardId: string, snapshotId: string) => void
  } {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const cas = new CasSnapshotStore(meta.rootPath)
    cas.migrateLegacyPhase2Snapshots()

    const projPath = this.projectJsonPath(meta.rootPath)
    const tokensPath = this.tokensJsonPath(meta.rootPath)
    const artboardsPath = this.artboardsJsonPath(meta.rootPath)
    const snapshotsIndexPath = cas.indexPath

    const prevProjectRaw = existsSync(projPath) ? readFileSync(projPath, 'utf8') : null
    const prevTokensRaw = existsSync(tokensPath) ? readFileSync(tokensPath, 'utf8') : null
    const prevArtboardsRaw = existsSync(artboardsPath) ? readFileSync(artboardsPath, 'utf8') : null
    const prevSnapshotsIndexRaw = existsSync(snapshotsIndexPath)
      ? readFileSync(snapshotsIndexPath, 'utf8')
      : null

    const prevArtboardTrees = new Map<string, Record<string, string>>()
    for (const entry of this.listArtboards(projectId)) {
      const abDir = this.artboardDirPath(meta.rootPath, meta.mode, entry.artboard.id)
      const files = readDirectoryTreeMap(abDir)
      prevArtboardTrees.set(entry.artboard.id, cas.storeTreeToBlobs(files))
    }

    const assetsDir = this.assetsBaseDir(meta.rootPath, meta.mode)
    const assetsExisted = existsSync(assetsDir)
    const prevAssetsTree = assetsExisted ? cas.storeTreeToBlobs(readDirectoryTreeMap(assetsDir)) : null

    const createdArtboardDirs = new Set<string>()
    let finished = false

    return {
      trackCreatedArtboardDir: (artboardId: string) => {
        createdArtboardDirs.add(this.artboardDirPath(meta.rootPath, meta.mode, artboardId))
      },
      trackCreatedSnapshotFile: (_artboardId: string, _snapshotId: string) => {
        // Snapshots index restoration handles removing uncommitted snapshot metadata
      },
      commit: () => {
        finished = true
      },
      rollback: () => {
        if (finished) return
        finished = true

        for (const dir of createdArtboardDirs) {
          try {
            rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
          } catch {
            // ignore
          }
        }
        for (const [abId, fileHashes] of prevArtboardTrees) {
          const abDir = this.artboardDirPath(meta.rootPath, meta.mode, abId)
          const restoredFiles = cas.materializeTreeFromHashes(fileHashes)
          replaceDirectoryTree(abDir, restoredFiles)
        }
        if (prevAssetsTree !== null) {
          replaceDirectoryTree(assetsDir, cas.materializeTreeFromHashes(prevAssetsTree))
        } else if (!assetsExisted && existsSync(assetsDir)) {
          rmSync(assetsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
        }

        if (prevSnapshotsIndexRaw !== null) {
          writeFileAtomic(snapshotsIndexPath, prevSnapshotsIndexRaw)
        } else if (existsSync(snapshotsIndexPath)) {
          rmSync(snapshotsIndexPath, { force: true, maxRetries: 5, retryDelay: 25 })
        }
        if (prevArtboardsRaw !== null) writeFileAtomic(artboardsPath, prevArtboardsRaw)
        if (prevTokensRaw !== null) writeFileAtomic(tokensPath, prevTokensRaw)
        if (prevProjectRaw !== null) writeFileAtomic(projPath, prevProjectRaw)
        const synced = this.syncIndexFromDisk(meta.rootPath, meta)
        if (synced) {
          this.database.upsertProjectIndex(synced)
        }
      },
    }
  }

  commitGeneratedArtboards(input: {
    projectId: string
    targetMode: 'new' | 'iterate'
    targetArtboardId?: string
    tokensPatch?: ProjectTokensPatch
    clearPendingTokenReset?: boolean
    items: Array<{
      title: string
      titleEn: string
      variantLabel?: string
      themeMode: 'light' | 'dark'
      artifactTier?: ArtifactTier
      html: string
      files?: Record<string, string | Buffer>
    }>
    signal?: AbortSignal
  }): {
    meta: ProjectMeta
    artboards: Artboard[]
    activeArtboardId: string
    iteratedArtboardId?: string
    bundles: Array<{ artboard: Artboard; html: string }>
  } {
    const meta = this.getProjectMeta(input.projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    }
    const tx = this.beginWorkspaceTransaction(input.projectId)
    const cas = new CasSnapshotStore(meta.rootPath)

    try {
      if (input.signal?.aborted) {
        throw new Error('Aborted before commit')
      }

      const currentTokens = this.readTokensFromDisk(meta.rootPath, meta.activeSkillSlug, meta.tokens)
      const nextTokens = input.tokensPatch
        ? mergeProjectTokens(currentTokens, input.tokensPatch, meta.activeSkillSlug)
        : currentTokens
      const nowIso = new Date().toISOString()
      const timeLabel = nowIso.slice(11, 16)

      const updatedMeta: ProjectMeta = {
        ...meta,
        pendingTokenReset: input.clearPendingTokenReset ? false : meta.pendingTokenReset,
        tokens: nextTokens,
        updatedAt: nowIso,
      }

      const existingBundles = this.listArtboards(input.projectId)
      const existingArtboards = existingBundles.map((b) => b.artboard)
      let nextArtboards: Artboard[] = [...existingArtboards]
      const updatedBundles: Array<{ artboard: Artboard; html: string }> = [...existingBundles]
      let activeArtboardId = existingArtboards[0]?.id ?? ''
      let iteratedArtboardId: string | undefined

      if (input.targetMode === 'iterate' && existingArtboards.length > 0) {
        const targetEntry =
          existingBundles.find((b) => b.artboard.id === input.targetArtboardId) ?? existingBundles[0]
        const targetAb = targetEntry.artboard
        const item = input.items[0]

        const preSnapId = `snap-pre-${randomUUID().slice(0, 6)}`
        const postSnapId = `snap-iter-${randomUUID().slice(0, 6)}`
        const preSnap: Snapshot = {
          id: preSnapId,
          artboardId: targetAb.id,
          label: '迭代前留存',
          labelEn: 'Pre-edit Snapshot',
          reason: 'Pre-edit Snapshot',
          timestamp: timeLabel,
          accentHex: meta.tokens.accent,
          radiusPx: meta.tokens.radius,
        }
        const postSnap: Snapshot = {
          id: postSnapId,
          artboardId: targetAb.id,
          label: `#${targetAb.snapshots.length + 2} AI 迭代`,
          labelEn: `#${targetAb.snapshots.length + 2} AI Iteration`,
          reason: 'AI Iteration',
          timestamp: timeLabel,
          accentHex: nextTokens.accent,
          radiusPx: nextTokens.radius,
        }

        const abDir = this.artboardDirPath(meta.rootPath, meta.mode, targetAb.id)
        const prevDirFiles = readDirectoryTreeMap(abDir)
        const preTree =
          Object.keys(prevDirFiles).length > 0
            ? prevDirFiles
            : { 'index.html': Buffer.from(targetEntry.html, 'utf8') }
        const resolvedIterTier = item.artifactTier ?? targetAb.artifactTier ?? 'static'
        const nextTree = this.attachReferencedAssetsToTree(
          meta,
          normalizeInputFiles(item.files, item.html),
          resolvedIterTier,
        )
        const projectAssets = this.readProjectAssetsTreeMap(meta)

        if (input.signal?.aborted) throw new Error('Aborted before writing snapshot')
        cas.saveSnapshot(targetAb.id, preSnapId, combineSnapshotTree(preTree, projectAssets))
        cas.saveSnapshot(targetAb.id, postSnapId, combineSnapshotTree(nextTree, projectAssets))

        if (input.signal?.aborted) throw new Error('Aborted before writing artboard files')
        replaceDirectoryTree(abDir, nextTree)

        const updatedAb: Artboard = {
          ...targetAb,
          artifactTier: item.artifactTier ?? targetAb.artifactTier ?? 'static',
          themeMode: item.themeMode,
          snapshots: [...targetAb.snapshots, preSnap, postSnap],
          activeSnapshotId: postSnapId,
        }
        nextArtboards = existingArtboards.map((a) => (a.id === targetAb.id ? updatedAb : a))
        for (let i = 0; i < updatedBundles.length; i += 1) {
          if (updatedBundles[i].artboard.id === targetAb.id) {
            updatedBundles[i] = { artboard: updatedAb, html: item.html }
          }
        }
        activeArtboardId = targetAb.id
        iteratedArtboardId = targetAb.id
      } else {
        const defaultWidth = VIEWPORT_SPECS.desktop.width
        const defaultHeight = VIEWPORT_SPECS.desktop.height
        const stepX = defaultWidth + 82
        const baseY =
          existingArtboards.length === 0
            ? 40
            : Math.max(...existingArtboards.map((a) => a.y + (a.height || defaultHeight))) + 110

        let primaryId: string | null = null
        const created: Artboard[] = []

        for (let idx = 0; idx < input.items.length; idx += 1) {
          if (input.signal?.aborted) throw new Error('Aborted during new artboard write')
          const item = input.items[idx]
          const newId = `ab-gen-${randomUUID().slice(0, 6)}`
          if (idx === 0) primaryId = newId
          const snapId = `snap-${randomUUID().slice(0, 6)}`
          const snap: Snapshot = {
            id: snapId,
            artboardId: newId,
            label: idx === 0 ? '#1 初始生成' : `#1 Variant #${idx + 1}`,
            labelEn: idx === 0 ? '#1 Initial Generation' : `#1 Variant #${idx + 1}`,
            reason: 'AI Generation',
            timestamp: timeLabel,
            accentHex: nextTokens.accent,
            radiusPx: nextTokens.radius,
          }

          const newAb: Artboard = {
            id: newId,
            projectId: input.projectId,
            title: item.title,
            titleEn: item.titleEn,
            parentId: idx === 0 ? null : primaryId,
            ...(idx > 0
              ? {
                  variantLabel: item.variantLabel ?? 'Variant',
                  originLabel: `↳ Variant #${idx + 1}`,
                  originLabelEn: `↳ Variant #${idx + 1}`,
                }
              : {}),
            artifactTier: item.artifactTier ?? 'static',
            sourceFile: this.artboardSourceFile(meta.mode, newId),
            previewPath: `/artboard/${input.projectId}/${newId}/`,
            x: 64 + idx * stepX,
            y: baseY,
            width: defaultWidth,
            height: defaultHeight,
            snapshots: [snap],
            activeSnapshotId: snapId,
            themeMode: item.themeMode,
          }

          const itemFiles = this.attachReferencedAssetsToTree(
            meta,
            normalizeInputFiles(item.files, item.html),
            item.artifactTier ?? 'static',
          )
          const abDir = this.artboardDirPath(meta.rootPath, meta.mode, newId)
          tx.trackCreatedArtboardDir(newId)
          replaceDirectoryTree(abDir, itemFiles)
          cas.saveSnapshot(
            newId,
            snapId,
            combineSnapshotTree(itemFiles, this.readProjectAssetsTreeMap(meta)),
          )

          created.push(newAb)
          updatedBundles.push({ artboard: newAb, html: item.html })
        }

        nextArtboards = [...existingArtboards, ...created]
        activeArtboardId = created[0]?.id ?? activeArtboardId
      }

      if (input.signal?.aborted) throw new Error('Aborted before metadata commit')
      if (input.tokensPatch || input.clearPendingTokenReset) {
        this.writeTokensJson(meta.rootPath, nextTokens)
      }
      this.writeArtboardsJson(meta.rootPath, nextArtboards)
      this.writeProjectJson(updatedMeta)
      this.database.upsertProjectIndex(updatedMeta)
      tx.commit()

      return {
        meta: updatedMeta,
        artboards: nextArtboards,
        activeArtboardId,
        iteratedArtboardId,
        bundles: updatedBundles,
      }
    } catch (err) {
      tx.rollback()
      throw err
    }
  }

  patchArtboardHtml(projectId: string, artboardId: string, html: string): boolean {
    const meta = this.getProjectMeta(projectId)
    if (!meta) return false
    assertSafePathSegment(artboardId, 'artboardId')
    const htmlPath = this.artboardHtmlPath(meta.rootPath, meta.mode, artboardId)
    writeFileAtomic(htmlPath, html)
    this.touchUpdatedAt(meta)
    return true
  }

  getProjectAssetsDir(projectId: string): string {
    return this.getAssetsDir(projectId)
  }

  importProjectAsset(input: {
    projectId: string
    sourcePath: string
    targetName?: string
  }): ProjectAssetItem {
    const meta = this.getProjectMeta(input.projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    }

    const rawSource = input.sourcePath.trim()
    if (!rawSource || isVirtualScheme(rawSource) || hasTraversalSegment(rawSource)) {
      throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Invalid asset source path`)
    }

    if (input.targetName !== undefined) {
      assertSafePathSegment(input.targetName, 'targetName')
    }

    const resolvedSource = resolve(rawSource)
    let sourceLstat: ReturnType<typeof lstatSync>
    try {
      sourceLstat = lstatSync(resolvedSource)
    } catch {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Source image file does not exist`)
    }

    let realSource: string
    try {
      realSource = realpathNativeSync(resolvedSource)
    } catch {
      throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Unresolvable asset path`)
    }

    if (sourceLstat.isSymbolicLink()) {
      const parentRealDir = realpathNativeSync(dirname(resolvedSource))
      if (!isRealPathWithin(realSource, parentRealDir)) {
        throw new Error(
          `${ERROR_CODES.SECURITY_VIOLATION}: Symlink asset source escapes containing directory`,
        )
      }
    }

    const sourceStat = statSync(realSource)
    if (!sourceStat.isFile()) {
      throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Asset source must be a regular file`)
    }

    const sourceMime = getAllowedImageMimeType(resolvedSource)
    const realMime = getAllowedImageMimeType(realSource)
    if (!sourceMime || !realMime) {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Unsupported image format (allowed: png, jpg, jpeg, webp, gif, svg)`,
      )
    }

    if (sourceStat.size > MAX_PROJECT_ASSET_BYTES) {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Image exceeds ${MAX_PROJECT_ASSET_BYTES} bytes limit`,
      )
    }

    const assetsDir = this.assetsBaseDir(meta.rootPath, meta.mode)
    mkdirSync(assetsDir, { recursive: true })
    const realAssetsDir = realpathNativeSync(assetsDir)

    const sourceExt = extname(realSource).toLowerCase()
    const baseInput = input.targetName ? input.targetName.trim() : basename(resolvedSource)
    const rawExt = extname(baseInput).toLowerCase()
    const rawStem = rawExt ? baseInput.slice(0, -rawExt.length) : baseInput
    const safeStem =
      rawStem
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64) || 'asset'
    const finalExt = getAllowedImageMimeType(`a${rawExt}`) ? rawExt : sourceExt
    let fileName = `${safeStem}${finalExt}`
    if (existsSync(join(assetsDir, fileName))) {
      fileName = `${safeStem}-${randomUUID().slice(0, 4)}${finalExt}`
    }
    assertSafePathSegment(fileName, 'asset fileName')

    const destPath = join(assetsDir, fileName)
    if (!isRealPathWithin(resolve(realAssetsDir, fileName), realAssetsDir)) {
      throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Destination path escapes assets directory`)
    }

    const bytes = readFileSync(realSource)
    writeBufferAtomic(destPath, bytes)
    this.touchUpdatedAt(meta)

    const relPrefix = meta.mode === 'repo' ? '.fly-ui/assets' : 'assets'
    return {
      fileName,
      relativePath: `${relPrefix}/${fileName}`,
      previewUrl: `/assets/${meta.id}/${fileName}`,
      mimeType: realMime,
      sizeBytes: bytes.byteLength,
      createdAt: new Date().toISOString(),
    }
  }

  listProjectAssets(projectId: string): ProjectAssetItem[] {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    const assetsDir = this.assetsBaseDir(meta.rootPath, meta.mode)
    if (!existsSync(assetsDir)) return []

    const relPrefix = meta.mode === 'repo' ? '.fly-ui/assets' : 'assets'
    const entries = readdirSync(assetsDir)
    const items: ProjectAssetItem[] = []

    for (const name of entries) {
      const checked = resolveConfinedAssetFile(assetsDir, name)
      if (!checked.ok) continue
      try {
        const st = statSync(checked.realPath)
        if (!st.isFile()) continue
        items.push({
          fileName: name,
          relativePath: `${relPrefix}/${name}`,
          previewUrl: `/assets/${meta.id}/${name}`,
          mimeType: checked.mimeType,
          sizeBytes: st.size,
          createdAt: st.mtime.toISOString(),
        })
      } catch {
        // skip unreadable entries
      }
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  getSession(projectId: string): DiskSessionJson | null {
    const meta = this.getProjectMeta(projectId)
    if (!meta) return null
    return readJsonFile<DiskSessionJson>(this.sessionJsonPath(meta.rootPath))
  }

  updateSession(
    projectId: string,
    updater: (current: DiskSessionJson, meta: ProjectMeta) => DiskSessionJson,
  ): DiskSessionJson | null {
    const meta = this.getProjectMeta(projectId)
    if (!meta) return null
    const now = new Date().toISOString()
    const current: DiskSessionJson =
      this.getSession(projectId) ?? {
        schemaVersion: 1 as const,
        projectId,
        activeSkillSlug: meta.activeSkillSlug,
        messages: [],
        briefDraft: null,
        updatedAt: now,
      }
    const next = updater(current, meta)
    const finalized: DiskSessionJson = {
      ...next,
      schemaVersion: 1,
      projectId,
      activeSkillSlug: meta.activeSkillSlug,
      updatedAt: now,
    }
    this.saveSession(meta.rootPath, finalized)
    return finalized
  }

  appendSessionMessage(projectId: string, message: Omit<DiskSessionMessage, 'id' | 'createdAt'>): void {
    const now = new Date().toISOString()
    this.updateSession(projectId, (current) => ({
      ...current,
      messages: [
        ...current.messages,
        {
          ...message,
          id: `msg-${randomUUID().slice(0, 8)}`,
          createdAt: now,
        },
      ],
    }))
  }

  upsertRunTraceMessage(
    projectId: string,
    message: Omit<DiskSessionMessage, 'id' | 'createdAt'> & { id?: string; runId: string },
  ): void {
    const now = new Date().toISOString()
    this.updateSession(projectId, (current) => {
      const existingIdx = current.messages.findIndex(
        (m) => m.runId === message.runId && m.role === 'phase',
      )
      const nextMsg: DiskSessionMessage = {
        ...message,
        id:
          message.id ??
          (existingIdx >= 0 ? current.messages[existingIdx].id : `trace-${message.runId}`),
        createdAt: existingIdx >= 0 ? current.messages[existingIdx].createdAt : now,
      }
      if (existingIdx >= 0) {
        const nextMessages = [...current.messages]
        nextMessages[existingIdx] = nextMsg
        return { ...current, messages: nextMessages }
      }
      return {
        ...current,
        messages: [...current.messages, nextMsg],
      }
    })
  }

  private saveSession(projectRoot: string, session: DiskSessionJson): void {
    const sanitized = sanitizeSessionForPersistence(session)
    writeFileAtomic(this.sessionJsonPath(projectRoot), JSON.stringify(sanitized, null, 2))
  }

  private validateExplicitRootPath(rawPath: string): string {
    if (isVirtualScheme(rawPath)) {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Virtual URI paths are not supported; choose a local directory.`,
      )
    }
    return resolve(rawPath)
  }

  private allocateProjectDirectory(name: string, fallbackId: string): string {
    const baseDir = this.getDefaultProjectsBaseDir()
    const baseSlug = slugifyProjectName(name)
    const primary = join(baseDir, baseSlug)
    if (!existsSync(primary)) {
      return primary
    }
    for (let i = 2; i <= 50; i += 1) {
      const candidate = join(baseDir, `${baseSlug}-${i}`)
      if (!existsSync(candidate)) {
        return candidate
      }
    }
    return join(baseDir, `${baseSlug}-${fallbackId.slice(-4)}`)
  }

  private flyUiDir(projectRoot: string): string {
    return join(projectRoot, '.fly-ui')
  }

  private projectJsonPath(projectRoot: string): string {
    return join(this.flyUiDir(projectRoot), 'project.json')
  }

  private tokensJsonPath(projectRoot: string): string {
    return join(this.flyUiDir(projectRoot), 'tokens.json')
  }

  private artboardsJsonPath(projectRoot: string): string {
    return join(this.flyUiDir(projectRoot), 'artboards.json')
  }

  private sessionJsonPath(projectRoot: string): string {
    return join(this.flyUiDir(projectRoot), 'sessions', 'current.json')
  }

  private artboardsBaseDir(projectRoot: string, mode: 'standalone' | 'repo'): string {
    return mode === 'repo' ? join(this.flyUiDir(projectRoot), 'artboards') : join(projectRoot, 'artboards')
  }

  private assetsBaseDir(projectRoot: string, mode: 'standalone' | 'repo'): string {
    return mode === 'repo' ? join(this.flyUiDir(projectRoot), 'assets') : join(projectRoot, 'assets')
  }

  private artboardDirPath(
    projectRoot: string,
    mode: 'standalone' | 'repo',
    artboardId: string,
  ): string {
    assertSafePathSegment(artboardId, 'artboardId')
    return join(this.artboardsBaseDir(projectRoot, mode), artboardId)
  }

  private artboardSourceFile(
    mode: 'standalone' | 'repo',
    artboardId: string,
    relEntry = 'index.html',
  ): string {
    return mode === 'repo'
      ? `.fly-ui/artboards/${artboardId}/${relEntry}`
      : `artboards/${artboardId}/${relEntry}`
  }

  private artboardHtmlPath(
    projectRoot: string,
    mode: 'standalone' | 'repo',
    artboardId: string,
  ): string {
    return join(this.artboardDirPath(projectRoot, mode, artboardId), 'index.html')
  }

  private hasDiskMetadata(projectRoot: string): boolean {
    if (!projectRoot || isVirtualScheme(projectRoot)) return false
    return existsSync(this.projectJsonPath(projectRoot))
  }

  private writeProjectJson(meta: ProjectMeta): void {
    const payload: DiskProjectJson = {
      schemaVersion: 1,
      id: meta.id,
      name: meta.name,
      mode: meta.mode,
      activeSkillSlug: meta.activeSkillSlug,
      pendingTokenReset: Boolean(meta.pendingTokenReset),
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
    }
    writeFileAtomic(this.projectJsonPath(meta.rootPath), JSON.stringify(payload, null, 2))
  }

  private writeTokensJson(projectRoot: string, tokens: ProjectTokens): void {
    writeFileAtomic(this.tokensJsonPath(projectRoot), JSON.stringify(tokens, null, 2))
  }

  private writeArtboardsJson(projectRoot: string, artboards: Artboard[]): void {
    const payload: DiskArtboardsJson = {
      schemaVersion: 1,
      artboards,
    }
    writeFileAtomic(this.artboardsJsonPath(projectRoot), JSON.stringify(payload, null, 2))
  }

  private readTokensFromDisk(
    projectRoot: string,
    skillSlug: string,
    fallback?: ProjectTokensPatch,
  ): ProjectTokens {
    const parsed = readJsonFile<ProjectTokensPatch>(this.tokensJsonPath(projectRoot))
    return mergeProjectTokens(parsed ?? fallback, undefined, skillSlug)
  }

  private readProjectAssetsTreeMap(meta: Pick<ProjectMeta, 'rootPath' | 'mode'>): Record<string, Buffer> {
    const assetsDir = this.assetsBaseDir(meta.rootPath, meta.mode)
    if (!existsSync(assetsDir)) return {}
    const out: Record<string, Buffer> = {}
    for (const name of readdirSync(assetsDir)) {
      const checked = resolveConfinedAssetFile(assetsDir, name)
      if (!checked.ok) continue
      try {
        if (statSync(checked.realPath).isFile()) {
          out[name] = readFileSync(checked.realPath)
        }
      } catch {
        // skip unreadable asset entry
      }
    }
    return out
  }

  private materializeArtboards(
    projectRoot: string,
    mode: 'standalone' | 'repo',
    bundles: Array<{ artboard: Artboard; html: string }>,
  ): void {
    const cas = new CasSnapshotStore(projectRoot)
    const projectAssets = this.readProjectAssetsTreeMap({ rootPath: projectRoot, mode })
    for (const bundle of bundles) {
      writeFileAtomic(this.artboardHtmlPath(projectRoot, mode, bundle.artboard.id), bundle.html)
      if (bundle.artboard.activeSnapshotId) {
        cas.saveSnapshot(
          bundle.artboard.id,
          bundle.artboard.activeSnapshotId,
          combineSnapshotTree(
            { 'index.html': Buffer.from(bundle.html, 'utf8') },
            projectAssets,
          ),
        )
      }
    }
    this.writeArtboardsJson(
      projectRoot,
      bundles.map((b) => b.artboard),
    )
  }

  private materializeWorkspace(
    meta: ProjectMeta,
    bundles: Array<{ artboard: Artboard; html: string }>,
  ): void {
    mkdirSync(meta.rootPath, { recursive: true })
    this.writeProjectJson(meta)
    this.writeTokensJson(meta.rootPath, meta.tokens)
    this.materializeArtboards(meta.rootPath, meta.mode, bundles)

    const sessionPath = this.sessionJsonPath(meta.rootPath)
    if (!existsSync(sessionPath)) {
      const initialMessages: DiskSessionMessage[] =
        meta.id === DEMO_PROJECT_ID
          ? [
              {
                id: 'init-user-1',
                role: 'user',
                text: '帮我设计一款面向播客创作者的音频工作站界面作品，要克制高级、避免廉价渐变，同时给一个深色 Variant 对比。',
                textEn:
                  'Design a restrained, high-craft audio studio landing Artboard with a darkroom Variant for comparison.',
                createdAt: meta.createdAt,
              },
            ]
          : []
      this.saveSession(meta.rootPath, {
        schemaVersion: 1,
        projectId: meta.id,
        activeSkillSlug: meta.activeSkillSlug,
        messages: initialMessages,
        briefDraft: null,
        updatedAt: meta.updatedAt,
      })
    }
  }

  private syncIndexFromDisk(projectRoot: string, fallback?: ProjectMeta): ProjectMeta | null {
    const diskProj = readJsonFile<DiskProjectJson>(this.projectJsonPath(projectRoot))
    if (!diskProj) return fallback ?? null
    const tokens = this.readTokensFromDisk(projectRoot, diskProj.activeSkillSlug, fallback?.tokens)
    return {
      id: diskProj.id,
      name: diskProj.name,
      mode: diskProj.mode,
      rootPath: projectRoot,
      activeSkillSlug: diskProj.activeSkillSlug,
      pendingTokenReset: Boolean(diskProj.pendingTokenReset),
      tokens,
      createdAt: diskProj.createdAt,
      updatedAt: diskProj.updatedAt,
    }
  }

  private touchUpdatedAt(meta: ProjectMeta): void {
    const now = new Date().toISOString()
    const next: ProjectMeta = { ...meta, updatedAt: now }
    this.writeProjectJson(next)
    this.database.upsertProjectIndex(next)
  }
}
