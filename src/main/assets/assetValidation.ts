import { lstatSync, realpathSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'

export const MAX_PROJECT_ASSET_BYTES = 10 * 1024 * 1024 // 10 MiB

export const ALLOWED_IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml; charset=utf-8',
}

export function getAllowedImageMimeType(filePathOrName: string): string | null {
  const ext = extname(filePathOrName).toLowerCase()
  return ALLOWED_IMAGE_MIME_TYPES[ext] ?? null
}

export function hasTraversalSegment(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0')) return true
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPath)
}

export function isRealPathWithin(
  candidateRealPath: string,
  baseRealDir: string,
  platform = process.platform,
): boolean {
  const normCandidate = platform === 'win32' ? candidateRealPath.toLowerCase() : candidateRealPath
  const normBase = platform === 'win32' ? baseRealDir.toLowerCase() : baseRealDir
  const prefix = normBase.endsWith(sep) ? normBase : `${normBase}${sep}`
  return normCandidate.startsWith(prefix)
}

/**
 * Verify that `candidatePath` resides strictly inside `baseDir` even after resolving
 * symlinks, returning the resolved real path or `null` if it does not exist or escapes.
 */
export function resolveConfinedAssetFile(
  baseDir: string,
  fileName: string,
): { ok: true; realPath: string; mimeType: string } | { ok: false; reason: 'forbidden' | 'not_found' } {
  if (!fileName || hasTraversalSegment(fileName) || fileName.includes('/') || fileName.includes('\\')) {
    return { ok: false, reason: 'forbidden' }
  }

  const mimeType = getAllowedImageMimeType(fileName)
  if (!mimeType) {
    return { ok: false, reason: 'forbidden' }
  }

  let realBase: string
  try {
    realBase = realpathSync(baseDir)
  } catch {
    return { ok: false, reason: 'not_found' }
  }

  const candidate = resolve(baseDir, fileName)
  let st: ReturnType<typeof lstatSync>
  try {
    st = lstatSync(candidate)
  } catch {
    return { ok: false, reason: 'not_found' }
  }

  let realCandidate: string
  try {
    realCandidate = realpathSync(candidate)
  } catch {
    return { ok: false, reason: 'forbidden' }
  }

  if (!isRealPathWithin(realCandidate, realBase)) {
    return { ok: false, reason: 'forbidden' }
  }

  if (st.isSymbolicLink()) {
    const targetMime = getAllowedImageMimeType(realCandidate)
    if (!targetMime) return { ok: false, reason: 'forbidden' }
  }

  return { ok: true, realPath: realCandidate, mimeType }
}
