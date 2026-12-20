import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { ERROR_CODES } from '@shared/constants/workbench'
import {
  assertWithinDirectory,
  isPathWithin,
  realpathNativeSync,
  resolveRealOrNormalizedPath,
} from '../utils/pathConfinement'

export { assertWithinDirectory, isPathWithin, resolveRealOrNormalizedPath }

export interface CasSnapshotEntry {
  snapshotId: string
  artboardId: string
  createdAt: string
  files: Record<string, string>
}

export interface CasSnapshotIndex {
  schemaVersion: 2
  snapshots: Record<string, CasSnapshotEntry>
}

const ATOMIC_TEMP_FILE_RE = /\.tmp-\d+-[a-f0-9]{6}$/i
export const IGNORED_ARTBOARD_DIRS = new Set([
  'node_modules',
  'dist',
  '.vite',
  '.git',
  '.fly-ui',
  'out',
])
const WINDOWS_TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_RETRY_DELAYS_MS = [15, 30, 60, 100, 150]
const FALLBACK_WRITE_RETRY_DELAYS_MS = [20, 50, 100]

function isTransientFsLockError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null | undefined)?.code
  return typeof code === 'string' && WINDOWS_TRANSIENT_FS_CODES.has(code)
}

function sleepSync(ms: number): void {
  if (ms <= 0) return
  if (typeof SharedArrayBuffer === 'function' && typeof Atomics?.wait === 'function') {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    return
  }
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    // synchronous fallback wait
  }
}

export interface AtomicWriteFsOps {
  mkdirSync: typeof mkdirSync
  writeFileSync: typeof writeFileSync
  renameSync: typeof renameSync
  rmSync: typeof rmSync
  sleepSync?: (ms: number) => void
  platform?: string
}

export function writeBufferAtomicWithOps(
  targetPath: string,
  content: Buffer,
  ops: AtomicWriteFsOps,
): void {
  const wait = ops.sleepSync ?? sleepSync
  const platform = ops.platform ?? process.platform
  ops.mkdirSync(dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${randomUUID().slice(0, 6)}`
  let tempWritten = false

  const cleanupTemp = (): void => {
    if (!tempWritten) return
    try {
      ops.rmSync(tempPath, { force: true, maxRetries: 5, retryDelay: 25 })
    } catch {
      // ignore cleanup failure
    }
  }

  try {
    ops.writeFileSync(tempPath, content)
    tempWritten = true

    let lastRenameErr: unknown = null
    for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        ops.renameSync(tempPath, targetPath)
        tempWritten = false
        return
      } catch (err) {
        lastRenameErr = err
        if (!isTransientFsLockError(err)) {
          throw err
        }
        if (attempt < RENAME_RETRY_DELAYS_MS.length) {
          wait(RENAME_RETRY_DELAYS_MS[attempt])
        }
      }
    }

    // On Windows, a concurrent watcher (e.g. Vite chokidar) or AV scanner can briefly hold
    // targetPath open without FILE_SHARE_DELETE, causing MoveFileExW/renameSync to throw EPERM/EBUSY
    // while in-place writeFileSync succeeds.
    if (platform === 'win32' && isTransientFsLockError(lastRenameErr)) {
      let lastWriteErr: unknown = lastRenameErr
      for (let attempt = 0; attempt <= FALLBACK_WRITE_RETRY_DELAYS_MS.length; attempt += 1) {
        try {
          ops.writeFileSync(targetPath, content)
          cleanupTemp()
          tempWritten = false
          return
        } catch (writeErr) {
          lastWriteErr = writeErr
          if (!isTransientFsLockError(writeErr)) {
            throw writeErr
          }
          if (attempt < FALLBACK_WRITE_RETRY_DELAYS_MS.length) {
            wait(FALLBACK_WRITE_RETRY_DELAYS_MS[attempt])
          }
        }
      }
      throw lastWriteErr
    }

    throw lastRenameErr
  } catch (err) {
    cleanupTemp()
    throw err
  }
}

export function writeBufferAtomic(targetPath: string, content: Buffer): void {
  writeBufferAtomicWithOps(targetPath, content, {
    mkdirSync,
    writeFileSync,
    renameSync,
    rmSync,
  })
}

export function writeFileAtomic(targetPath: string, content: string): void {
  writeBufferAtomic(targetPath, Buffer.from(content, 'utf8'))
}

export function normalizeSafeRelativePath(rawPath: string): string {
  if (
    !rawPath ||
    rawPath.includes('\0') ||
    rawPath.startsWith('/') ||
    rawPath.startsWith('\\') ||
    /^[a-zA-Z]:/.test(rawPath) ||
    isAbsolute(rawPath)
  ) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Invalid relative path "${rawPath}"`)
  }
  const normalized = rawPath.replace(/\\/g, '/')
  const parts = normalized.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Unsafe path segment in "${rawPath}"`)
  }
  return parts.join('/')
}

export function readDirectoryTreeMap(baseDir: string): Record<string, Buffer> {
  if (!existsSync(baseDir)) return {}
  const realBase = resolveRealOrNormalizedPath(baseDir)
  const result: Record<string, Buffer> = {}

  const walk = (dir: string, relPrefix: string): void => {
    const entries = readdirSync(dir)
    for (const name of entries) {
      if (ATOMIC_TEMP_FILE_RE.test(name)) continue
      if (IGNORED_ARTBOARD_DIRS.has(name)) continue
      const full = join(dir, name)
      const lstat = lstatSync(full)
      const rel = relPrefix ? `${relPrefix}/${name}` : name
      if (lstat.isSymbolicLink()) {
        let linkReal: string
        try {
          linkReal = realpathNativeSync(full)
        } catch {
          throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Broken or escaping symlink "${rel}"`)
        }
        if (!isPathWithin(linkReal, realBase)) {
          throw new Error(
            `${ERROR_CODES.SECURITY_VIOLATION}: Symlink "${rel}" escapes directory boundary`,
          )
        }
        const targetStat = lstatSync(linkReal)
        if (targetStat.isDirectory()) {
          walk(linkReal, rel)
        } else if (targetStat.isFile()) {
          result[rel] = readFileSync(linkReal)
        }
        continue
      }
      if (lstat.isDirectory()) {
        walk(full, rel)
      } else if (lstat.isFile()) {
        result[rel] = readFileSync(full)
      }
    }
  }

  walk(baseDir, '')
  return result
}

export function replaceDirectoryTree(baseDir: string, files: Record<string, Buffer>): void {
  mkdirSync(baseDir, { recursive: true })
  const normalizedTargetKeys = new Set<string>()
  const entries: Array<{ rel: string; buf: Buffer }> = []
  for (const [rawKey, buf] of Object.entries(files)) {
    const rel = normalizeSafeRelativePath(rawKey)
    const topDir = rel.split('/')[0]
    if (IGNORED_ARTBOARD_DIRS.has(topDir)) {
      continue
    }
    normalizedTargetKeys.add(rel)
    entries.push({ rel, buf })
  }

  const existing = existsSync(baseDir) ? readDirectoryTreeMap(baseDir) : {}
  for (const existingRel of Object.keys(existing)) {
    if (!normalizedTargetKeys.has(existingRel)) {
      rmSync(join(baseDir, existingRel), { force: true, maxRetries: 5, retryDelay: 25 })
    }
  }

  for (const { rel, buf } of entries) {
    const prevBuf = existing[rel]
    if (prevBuf && prevBuf.equals(buf)) {
      continue
    }
    const full = join(baseDir, rel)
    assertWithinDirectory(full, baseDir)
    writeBufferAtomic(full, buf)
  }
}

export function computeSha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

export function computeTreeHashes(files: Record<string, Buffer>): Record<string, string> {
  const hashes: Record<string, string> = {}
  for (const [rel, buf] of Object.entries(files)) {
    hashes[normalizeSafeRelativePath(rel)] = computeSha256(buf)
  }
  return hashes
}

export function treesEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (a[key] !== b[key]) return false
  }
  return true
}

function assertSafeSha256(hash: string): void {
  if (!/^[a-f0-9]{64}$/i.test(hash)) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Invalid SHA-256 blob hash "${hash}"`)
  }
}

function snapshotCompositeKey(artboardId: string, snapshotId: string): string {
  return `${artboardId}:${snapshotId}`
}

export const PROJECT_ASSET_SNAPSHOT_PREFIX = '__fly_project_assets__/'

export function splitSnapshotTree(files: Record<string, Buffer>): {
  artboardFiles: Record<string, Buffer>
  projectAssets: Record<string, Buffer>
} {
  const artboardFiles: Record<string, Buffer> = {}
  const projectAssets: Record<string, Buffer> = {}
  for (const [rawRel, buf] of Object.entries(files)) {
    const rel = normalizeSafeRelativePath(rawRel)
    if (rel.startsWith(PROJECT_ASSET_SNAPSHOT_PREFIX)) {
      const assetRel = normalizeSafeRelativePath(rel.slice(PROJECT_ASSET_SNAPSHOT_PREFIX.length))
      projectAssets[assetRel] = buf
    } else {
      artboardFiles[rel] = buf
    }
  }
  return { artboardFiles, projectAssets }
}

export function combineSnapshotTree(
  artboardFiles: Record<string, Buffer>,
  projectAssets: Record<string, Buffer>,
): Record<string, Buffer> {
  const combined: Record<string, Buffer> = {}
  for (const [rawRel, buf] of Object.entries(artboardFiles)) {
    combined[normalizeSafeRelativePath(rawRel)] = buf
  }
  for (const [rawAssetRel, buf] of Object.entries(projectAssets)) {
    const assetRel = normalizeSafeRelativePath(rawAssetRel)
    combined[`${PROJECT_ASSET_SNAPSHOT_PREFIX}${assetRel}`] = buf
  }
  return combined
}

export function restoreProjectAssetsToDir(
  assetsDir: string,
  projectAssets: Record<string, Buffer>,
  options?: { overwrite?: boolean },
): void {
  const entries = Object.entries(projectAssets)
  if (entries.length === 0) return
  mkdirSync(assetsDir, { recursive: true })
  const overwrite = options?.overwrite !== false
  for (const [rawRel, buf] of entries) {
    const rel = normalizeSafeRelativePath(rawRel)
    const dest = join(assetsDir, rel)
    assertWithinDirectory(dest, assetsDir)
    if (overwrite || !existsSync(dest)) {
      writeBufferAtomic(dest, buf)
    }
  }
}

/**
 * Content-addressed directory tree Snapshot store (`.fly-ui/snapshots/index.json` + `blobs/<sha256>`).
 * Deduplicates identical text and binary files across Snapshots and migrates Phase 2 single-file HTML snapshots.
 */
export class CasSnapshotStore {
  public readonly snapshotsDir: string
  public readonly indexPath: string
  public readonly blobsDir: string

  constructor(projectRoot: string) {
    this.snapshotsDir = join(projectRoot, '.fly-ui', 'snapshots')
    this.indexPath = join(this.snapshotsDir, 'index.json')
    this.blobsDir = join(this.snapshotsDir, 'blobs')
  }

  readIndex(): CasSnapshotIndex {
    if (!existsSync(this.indexPath)) {
      return { schemaVersion: 2, snapshots: {} }
    }
    const raw = readFileSync(this.indexPath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<CasSnapshotIndex>
    return {
      schemaVersion: 2,
      snapshots: parsed.snapshots ?? {},
    }
  }

  writeIndex(index: CasSnapshotIndex): void {
    mkdirSync(this.blobsDir, { recursive: true })
    writeFileAtomic(this.indexPath, JSON.stringify(index, null, 2))
  }

  storeBlob(buf: Buffer): string {
    const hash = computeSha256(buf)
    const blobPath = join(this.blobsDir, hash)
    if (!existsSync(blobPath)) {
      writeBufferAtomic(blobPath, buf)
    }
    return hash
  }

  readBlob(hash: string): Buffer {
    assertSafeSha256(hash)
    const blobPath = join(this.blobsDir, hash)
    if (!existsSync(blobPath)) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Snapshot blob ${hash} missing`)
    }
    return readFileSync(blobPath)
  }

  storeTreeToBlobs(files: Record<string, Buffer>): Record<string, string> {
    const hashes: Record<string, string> = {}
    for (const [rawRel, buf] of Object.entries(files)) {
      const rel = normalizeSafeRelativePath(rawRel)
      hashes[rel] = this.storeBlob(buf)
    }
    return hashes
  }

  materializeTreeFromHashes(hashes: Record<string, string>): Record<string, Buffer> {
    const result: Record<string, Buffer> = {}
    for (const [rawRel, hash] of Object.entries(hashes)) {
      const rel = normalizeSafeRelativePath(rawRel)
      result[rel] = this.readBlob(hash)
    }
    return result
  }

  saveSnapshot(
    artboardId: string,
    snapshotId: string,
    files: Record<string, Buffer>,
  ): CasSnapshotEntry {
    const fileHashes = this.storeTreeToBlobs(files)
    const entry: CasSnapshotEntry = {
      snapshotId,
      artboardId,
      createdAt: new Date().toISOString(),
      files: fileHashes,
    }
    const index = this.readIndex()
    index.snapshots[snapshotCompositeKey(artboardId, snapshotId)] = entry
    this.writeIndex(index)
    return entry
  }

  getSnapshotEntry(artboardId: string, snapshotId: string): CasSnapshotEntry | null {
    const index = this.readIndex()
    return index.snapshots[snapshotCompositeKey(artboardId, snapshotId)] ?? null
  }

  restoreSnapshotToDir(
    artboardId: string,
    snapshotId: string,
    targetDir: string,
    options?: { projectAssetsDir?: string; overwriteExistingProjectAssets?: boolean },
  ): boolean {
    const entry = this.getSnapshotEntry(artboardId, snapshotId)
    if (!entry) return false
    const files = this.materializeTreeFromHashes(entry.files)
    const { artboardFiles, projectAssets } = splitSnapshotTree(files)
    replaceDirectoryTree(targetDir, artboardFiles)
    if (options?.projectAssetsDir) {
      restoreProjectAssetsToDir(options.projectAssetsDir, projectAssets, {
        overwrite: options.overwriteExistingProjectAssets,
      })
    }
    return true
  }

  /**
   * Migrates Phase 2 single-file `<artboardId>/<snapshotId>.html` snapshots into
   * `.fly-ui/snapshots/index.json` + `blobs/<sha256>` without losing history.
   */
  migrateLegacyPhase2Snapshots(): number {
    if (!existsSync(this.snapshotsDir)) return 0
    let migratedCount = 0
    const entries = readdirSync(this.snapshotsDir)
    const index = this.readIndex()
    let indexDirty = false

    for (const dirName of entries) {
      if (dirName === 'blobs' || dirName === 'index.json') continue
      const abSnapDir = join(this.snapshotsDir, dirName)
      let stat: ReturnType<typeof lstatSync>
      try {
        stat = lstatSync(abSnapDir)
      } catch {
        continue
      }
      if (!stat.isDirectory()) continue

      const files = readdirSync(abSnapDir)
      for (const fileName of files) {
        if (!fileName.endsWith('.html')) continue
        const snapshotId = fileName.slice(0, -'.html'.length)
        const fullHtmlPath = join(abSnapDir, fileName)
        const key = snapshotCompositeKey(dirName, snapshotId)
        if (!index.snapshots[key]) {
          const buf = readFileSync(fullHtmlPath)
          const hash = this.storeBlob(buf)
          index.snapshots[key] = {
            snapshotId,
            artboardId: dirName,
            createdAt: new Date().toISOString(),
            files: { 'index.html': hash },
          }
          indexDirty = true
        }
        rmSync(fullHtmlPath, { force: true })
        migratedCount += 1
      }

      if (readdirSync(abSnapDir).length === 0) {
        rmSync(abSnapDir, { recursive: true, force: true })
      }
    }

    if (indexDirty) {
      this.writeIndex(index)
    }
    return migratedCount
  }
}
