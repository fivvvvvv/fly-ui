import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { ERROR_CODES } from '@shared/constants/workbench'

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

export function writeBufferAtomic(targetPath: string, content: Buffer): void {
  mkdirSync(dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${randomUUID().slice(0, 6)}`
  try {
    writeFileSync(tempPath, content)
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

export function resolveRealOrNormalizedPath(targetPath: string): string {
  const abs = resolve(targetPath)
  const trailing: string[] = []
  let probe = abs
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) break
    trailing.unshift(probe.slice(parent.length).replace(/^[/\\]+/, ''))
    probe = parent
  }
  let base = probe
  try {
    base = realpathSync(probe)
  } catch {
    base = resolve(probe)
  }
  return trailing.length > 0 ? join(base, ...trailing) : base
}

export function isPathWithin(baseDir: string, candidatePath: string): boolean {
  const normBase = process.platform === 'win32' ? baseDir.toLowerCase() : baseDir
  const normCand = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath
  return (
    normCand === normBase ||
    normCand.startsWith(normBase.endsWith(sep) ? normBase : `${normBase}${sep}`)
  )
}

export function assertWithinDirectory(baseDir: string, targetPath: string): void {
  const realBase = resolveRealOrNormalizedPath(baseDir)
  const realTarget = resolveRealOrNormalizedPath(targetPath)
  if (!isPathWithin(realBase, realTarget)) {
    throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Path escapes workspace boundary`)
  }
}

export function readDirectoryTreeMap(baseDir: string): Record<string, Buffer> {
  if (!existsSync(baseDir)) return {}
  const realBase = resolveRealOrNormalizedPath(baseDir)
  const result: Record<string, Buffer> = {}

  const walk = (dir: string, relPrefix: string): void => {
    const entries = readdirSync(dir)
    for (const name of entries) {
      const full = join(dir, name)
      const lstat = lstatSync(full)
      const rel = relPrefix ? `${relPrefix}/${name}` : name
      if (lstat.isSymbolicLink()) {
        let linkReal: string
        try {
          linkReal = realpathSync(full)
        } catch {
          throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Broken or escaping symlink "${rel}"`)
        }
        if (!isPathWithin(realBase, linkReal)) {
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
    normalizedTargetKeys.add(rel)
    entries.push({ rel, buf })
  }

  if (existsSync(baseDir)) {
    const existing = readDirectoryTreeMap(baseDir)
    for (const existingRel of Object.keys(existing)) {
      if (!normalizedTargetKeys.has(existingRel)) {
        rmSync(join(baseDir, existingRel), { force: true })
      }
    }
  }

  for (const { rel, buf } of entries) {
    const full = join(baseDir, rel)
    assertWithinDirectory(baseDir, full)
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

  restoreSnapshotToDir(artboardId: string, snapshotId: string, targetDir: string): boolean {
    const entry = this.getSnapshotEntry(artboardId, snapshotId)
    if (!entry) return false
    const files = this.materializeTreeFromHashes(entry.files)
    replaceDirectoryTree(targetDir, files)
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
