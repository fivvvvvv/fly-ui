import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { DEFAULT_PROJECT_TOKENS, ERROR_CODES } from '@shared/constants/workbench'
import type {
  AgentSessionMessage,
  AgentSessionSnapshot,
  Artboard,
  ProjectAssetItem,
  ProjectMeta,
  ProjectTokens,
  ProjectTokensPatch,
  Snapshot,
} from '@shared/types/domain'
import { mergeProjectTokens } from '@shared/utils/workbenchMath'
import {
  getAllowedImageMimeType,
  hasTraversalSegment,
  isRealPathWithin,
  MAX_PROJECT_ASSET_BYTES,
  resolveConfinedAssetFile,
} from '../assets/assetValidation'
import { createDemoArtboards, DEMO_PROJECT_ID, DEMO_PROJECT_NAME } from '../demo/demoProject'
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

function writeFileAtomic(targetPath: string, content: string | Buffer): void {
  mkdirSync(dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${randomUUID().slice(0, 6)}`
  try {
    if (typeof content === 'string') {
      writeFileSync(tempPath, content, 'utf8')
    } else {
      writeFileSync(tempPath, content)
    }
    renameSync(tempPath, targetPath)
  } catch (err) {
    try {
      rmSync(tempPath, { force: true })
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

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
        const bundles = legacyBundles.length > 0 ? legacyBundles : createDemoArtboards(proj.id)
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

    const bundles = createDemoArtboards(id)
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
    return this.database.upsertProjectIndex(updated)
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

  listArtboards(projectId: string): Array<{ artboard: Artboard; html: string }> {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }

    const diskMeta = readJsonFile<DiskArtboardsJson>(this.artboardsJsonPath(meta.rootPath))
    if (!diskMeta) {
      const legacy = this.database.readLegacyArtboards(projectId)
      const bundles = legacy.length > 0 ? legacy : createDemoArtboards(projectId)
      this.materializeArtboards(meta.rootPath, bundles)
      return bundles
    }

    return diskMeta.artboards.map((ab) => {
      const htmlPath = this.artboardHtmlPath(meta.rootPath, ab.id)
      const html = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : ''
      return { artboard: ab, html }
    })
  }

  forkVariant(
    projectId: string,
    sourceArtboardId: string,
    label?: string,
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
    const forkIndex = items.filter((item) => item.artboard.parentId !== null).length
    const newId = `ab-fork-${forkIndex + 1}-${randomUUID().slice(0, 4)}`
    const forked: Artboard = {
      ...source,
      id: newId,
      parentId: source.id,
      variantLabel: 'Variant',
      originLabel: `↳ 来自 ${source.title.split(' ')[0]}`,
      originLabelEn: `↳ From ${source.titleEn.split(' ')[0]}`,
      title: label ?? `Fork Variant #${forkIndex + 1}`,
      titleEn: label ?? `Fork Variant #${forkIndex + 1}`,
      sourceFile: `artboards/${newId}/index.html`,
      previewPath: `/artboard/${projectId}/${newId}/`,
      x: 64 + Math.max(0, forkIndex - 1) * 642,
      y: 624,
      snapshots: [
        {
          id: `snap-${randomUUID().slice(0, 6)}`,
          artboardId: newId,
          label: `#1 Fork 自 ${source.title}`,
          labelEn: `#1 Forked from ${source.titleEn}`,
          reason: 'Variant Fork',
          timestamp: new Date().toTimeString().slice(0, 5),
          accentHex: source.snapshots[0]?.accentHex ?? meta.tokens.accent,
          radiusPx: source.snapshots[0]?.radiusPx ?? meta.tokens.radius,
        },
      ],
    }
    forked.activeSnapshotId = forked.snapshots[0].id

    writeFileAtomic(this.artboardHtmlPath(meta.rootPath, newId), sourceEntry.html)
    const nextList = [...items.map((item) => item.artboard), forked]
    this.writeArtboardsJson(meta.rootPath, nextList)
    this.touchUpdatedAt(meta)

    return { artboard: forked, html: sourceEntry.html }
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

    const snapHtmlPath = this.snapshotHtmlPath(meta.rootPath, artboardId, snapshotId)
    if (existsSync(snapHtmlPath)) {
      const restoredHtml = readFileSync(snapHtmlPath, 'utf8')
      writeFileAtomic(this.artboardHtmlPath(meta.rootPath, artboardId), restoredHtml)
    }

    const updatedArtboard: Artboard = {
      ...target.artboard,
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
    const projPath = this.projectJsonPath(meta.rootPath)
    const tokensPath = this.tokensJsonPath(meta.rootPath)
    const artboardsPath = this.artboardsJsonPath(meta.rootPath)

    const prevProjectRaw = existsSync(projPath) ? readFileSync(projPath, 'utf8') : null
    const prevTokensRaw = existsSync(tokensPath) ? readFileSync(tokensPath, 'utf8') : null
    const prevArtboardsRaw = existsSync(artboardsPath) ? readFileSync(artboardsPath, 'utf8') : null
    const prevArtboardHtml = new Map<string, string>()
    for (const entry of this.listArtboards(projectId)) {
      prevArtboardHtml.set(entry.artboard.id, entry.html)
    }

    const createdArtboardDirs = new Set<string>()
    const createdSnapshotFiles = new Set<string>()
    let finished = false

    return {
      trackCreatedArtboardDir: (artboardId: string) => {
        createdArtboardDirs.add(join(meta.rootPath, 'artboards', artboardId))
      },
      trackCreatedSnapshotFile: (artboardId: string, snapshotId: string) => {
        createdSnapshotFiles.add(this.snapshotHtmlPath(meta.rootPath, artboardId, snapshotId))
      },
      commit: () => {
        finished = true
      },
      rollback: () => {
        if (finished) return
        finished = true
        for (const snapPath of createdSnapshotFiles) {
          try {
            rmSync(snapPath, { force: true })
          } catch {
            // ignore
          }
        }
        for (const dir of createdArtboardDirs) {
          try {
            rmSync(dir, { recursive: true, force: true })
          } catch {
            // ignore
          }
        }
        for (const [abId, html] of prevArtboardHtml) {
          writeFileAtomic(this.artboardHtmlPath(meta.rootPath, abId), html)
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
      html: string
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

        if (input.signal?.aborted) throw new Error('Aborted before writing snapshot')
        tx.trackCreatedSnapshotFile(targetAb.id, preSnapId)
        writeFileAtomic(this.snapshotHtmlPath(meta.rootPath, targetAb.id, preSnapId), targetEntry.html)

        tx.trackCreatedSnapshotFile(targetAb.id, postSnapId)
        writeFileAtomic(this.snapshotHtmlPath(meta.rootPath, targetAb.id, postSnapId), item.html)

        if (input.signal?.aborted) throw new Error('Aborted before writing artboard HTML')
        writeFileAtomic(this.artboardHtmlPath(meta.rootPath, targetAb.id), item.html)

        const updatedAb: Artboard = {
          ...targetAb,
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
        const baseY =
          existingArtboards.length === 0
            ? 40
            : Math.max(...existingArtboards.map((a) => a.y + a.height + 96))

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
            sourceFile: `artboards/${newId}/index.html`,
            previewPath: `/artboard/${input.projectId}/${newId}/`,
            x: 64 + idx * 642,
            y: baseY,
            width: 560,
            height: 520,
            snapshots: [snap],
            activeSnapshotId: snapId,
            themeMode: item.themeMode,
          }

          tx.trackCreatedArtboardDir(newId)
          tx.trackCreatedSnapshotFile(newId, snapId)
          writeFileAtomic(this.artboardHtmlPath(meta.rootPath, newId), item.html)
          writeFileAtomic(this.snapshotHtmlPath(meta.rootPath, newId, snapId), item.html)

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
    const htmlPath = this.artboardHtmlPath(meta.rootPath, artboardId)
    writeFileAtomic(htmlPath, html)
    this.touchUpdatedAt(meta)
    return true
  }

  getProjectAssetsDir(projectId: string): string {
    const meta = this.getProjectMeta(projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${projectId} not found`)
    }
    return this.resolveAssetsDirForMeta(meta)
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
      realSource = realpathSync(resolvedSource)
    } catch {
      throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Unresolvable asset path`)
    }

    if (sourceLstat.isSymbolicLink()) {
      const parentRealDir = realpathSync(dirname(resolvedSource))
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

    const assetsDir = this.resolveAssetsDirForMeta(meta)
    mkdirSync(assetsDir, { recursive: true })
    const realAssetsDir = realpathSync(assetsDir)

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
    writeFileAtomic(destPath, bytes)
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
    const assetsDir = this.resolveAssetsDirForMeta(meta)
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

  private resolveAssetsDirForMeta(meta: Pick<ProjectMeta, 'mode' | 'rootPath'>): string {
    return meta.mode === 'repo'
      ? join(this.flyUiDir(meta.rootPath), 'assets')
      : join(meta.rootPath, 'assets')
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

  private saveSession(projectRoot: string, session: DiskSessionJson): void {
    writeFileAtomic(this.sessionJsonPath(projectRoot), JSON.stringify(session, null, 2))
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

  private artboardHtmlPath(projectRoot: string, artboardId: string): string {
    assertSafePathSegment(artboardId, 'artboardId')
    return join(projectRoot, 'artboards', artboardId, 'index.html')
  }

  private snapshotHtmlPath(projectRoot: string, artboardId: string, snapshotId: string): string {
    assertSafePathSegment(artboardId, 'artboardId')
    assertSafePathSegment(snapshotId, 'snapshotId')
    return join(this.flyUiDir(projectRoot), 'snapshots', artboardId, `${snapshotId}.html`)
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

  private materializeArtboards(
    projectRoot: string,
    bundles: Array<{ artboard: Artboard; html: string }>,
  ): void {
    for (const bundle of bundles) {
      writeFileAtomic(this.artboardHtmlPath(projectRoot, bundle.artboard.id), bundle.html)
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
    this.materializeArtboards(meta.rootPath, bundles)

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
