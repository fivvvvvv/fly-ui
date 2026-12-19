import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ERROR_CODES } from '@shared/constants/workbench'

export interface PathWithinOptions {
  platform?: string
  strict?: boolean
}

/**
 * Resolve symlinks and expand Windows 8.3 short paths (`RUNNER~1` -> `runneradmin`)
 * via `realpathSync.native` when available so Vite's `fs.strict` short-name guard never rejects temp dirs.
 */
export function realpathNativeSync(targetPath: string): string {
  return typeof realpathSync.native === 'function'
    ? realpathSync.native(targetPath)
    : realpathSync(targetPath)
}

/**
 * Resolve symlinks safely even when the target leaf file or directory does not exist yet.
 */
export function resolveRealOrNormalizedPath(rawPath: string): string {
  const abs = resolve(rawPath)
  const pendingSegments: string[] = []
  let current = abs

  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) {
      return abs
    }
    pendingSegments.unshift(basename(current))
    current = parent
  }

  let realBase: string
  try {
    realBase = realpathNativeSync(current)
  } catch {
    realBase = current
  }
  return pendingSegments.length > 0 ? join(realBase, ...pendingSegments) : realBase
}

/**
 * Check whether `candidatePath` resides within `baseDir` after symlink resolution.
 * Parameter order is always `(candidatePath, baseDir)`.
 */
export function isPathWithin(
  candidatePath: string,
  baseDir: string,
  optionsOrPlatform: string | PathWithinOptions = process.platform,
): boolean {
  const platform =
    typeof optionsOrPlatform === 'string'
      ? optionsOrPlatform
      : (optionsOrPlatform.platform ?? process.platform)
  const strict = typeof optionsOrPlatform === 'object' ? Boolean(optionsOrPlatform.strict) : false

  const resolvedCandidate = resolveRealOrNormalizedPath(candidatePath)
  const resolvedBase = resolveRealOrNormalizedPath(baseDir)
  const cmpCandidate = platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate
  const cmpBase = platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase
  const rel = relative(cmpBase, cmpCandidate)
  if (rel === '') {
    return !strict
  }
  return !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * Assert that `candidatePath` resides within `baseDir`, throwing `SECURITY_VIOLATION` otherwise.
 */
export function assertWithinDirectory(
  candidatePath: string,
  baseDir: string,
  message = 'Path escapes workspace boundary',
): void {
  if (!isPathWithin(candidatePath, baseDir)) {
    throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: ${message}`)
  }
}

/**
 * Inspect whether `targetPath` is a symlink and whether its real target stays inside `baseDir`.
 */
export function checkSymlinkConfinement(
  targetPath: string,
  baseDir: string,
): { exists: boolean; isSymlink: boolean; safe: boolean; realPath?: string } {
  let lstat: ReturnType<typeof lstatSync>
  try {
    lstat = lstatSync(targetPath)
  } catch {
    return { exists: false, isSymlink: false, safe: true }
  }

  const isSymlink = lstat.isSymbolicLink()
  try {
    const realPath = realpathNativeSync(targetPath)
    const safe = isPathWithin(realPath, baseDir)
    return { exists: true, isSymlink, safe, realPath }
  } catch {
    return { exists: true, isSymlink, safe: false }
  }
}
