import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { ERROR_CODES } from '@shared/constants/workbench'

const DEFAULT_INVALID_ARCHIVE_CODE = 'INVALID_ARCHIVE'

export interface ZipEntryMeta {
  rawName: string
  isDirectory: boolean
  isSymlink: boolean
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  unixMode: number
}

export class ZipSecurityError extends Error {
  public readonly code: string
  public readonly messageZh: string
  public readonly messageEn: string

  constructor(code: string, messageZh: string, messageEn: string) {
    super(`${code}: ${messageEn}`)
    this.code = code
    this.messageZh = messageZh
    this.messageEn = messageEn
  }
}

export interface SafeZipExtractOptions {
  maxEntries?: number
  maxEntryBytes?: number
  maxTotalBytes?: number
  invalidArchiveCode?: string
  detectRootWrapper?: (entries: Array<{ entry: ZipEntryMeta; segments: string[] }>) => boolean
  ignoreTopLevelDirs?: string[]
  preserveExecutableBits?: boolean
}

export function assertSafeRelativeArchivePath(rawPath: string): string[] {
  if (rawPath.includes('\0')) {
    throw new ZipSecurityError(
      ERROR_CODES.SECURITY_VIOLATION,
      `安全拦截：压缩包路径包含非法空字节 "${rawPath}"`,
      `Security blocked: archive entry contains null byte "${rawPath}"`,
    )
  }

  const normalized = rawPath.replace(/\\/g, '/')
  if (
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.startsWith('//')
  ) {
    throw new ZipSecurityError(
      ERROR_CODES.SECURITY_VIOLATION,
      `安全拦截：检测到绝对路径穿越 "${rawPath}"`,
      `Security blocked: absolute path traversal detected in "${rawPath}"`,
    )
  }

  const segments = normalized.split('/').filter((s) => s.length > 0 && s !== '.')
  if (segments.some((seg) => seg === '..')) {
    throw new ZipSecurityError(
      ERROR_CODES.SECURITY_VIOLATION,
      `安全拦截：检测到 Zip Slip 目录穿越 "${rawPath}"`,
      `Security blocked: Zip Slip path traversal detected in "${rawPath}"`,
    )
  }

  return segments
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      return i
    }
  }
  return -1
}

export function parseZipDirectory(
  buf: Buffer,
  limits?: {
    maxEntries?: number
    maxEntryBytes?: number
    maxTotalBytes?: number
    invalidArchiveCode?: string
  },
): ZipEntryMeta[] {
  const maxEntries = limits?.maxEntries ?? 2000
  const maxEntryBytes = limits?.maxEntryBytes ?? 64 * 1024 * 1024
  const maxTotalBytes = limits?.maxTotalBytes ?? 256 * 1024 * 1024
  const invalidCode = limits?.invalidArchiveCode ?? DEFAULT_INVALID_ARCHIVE_CODE

  if (buf.length < 22) {
    throw new ZipSecurityError(
      invalidCode,
      '无效的 .zip 压缩包文件（文件过小）',
      'Invalid .zip archive (buffer too small)',
    )
  }

  const eocdOffset = findEocdOffset(buf)
  if (eocdOffset < 0) {
    throw new ZipSecurityError(
      invalidCode,
      '无效的 .zip 压缩包（缺少中央目录签名）',
      'Invalid .zip archive (missing End of Central Directory)',
    )
  }

  const entryCount = buf.readUInt16LE(eocdOffset + 10)
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12)
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16)

  if (entryCount > maxEntries) {
    throw new ZipSecurityError(
      ERROR_CODES.SECURITY_VIOLATION,
      `安全拦截：压缩包文件数超过上限 (${maxEntries})`,
      `Security blocked: archive entry count exceeds limit (${maxEntries})`,
    )
  }

  if (centralDirOffset + centralDirSize > buf.length) {
    throw new ZipSecurityError(
      invalidCode,
      '无效的 .zip 压缩包（中央目录越界）',
      'Invalid .zip archive (central directory out of bounds)',
    )
  }

  const entries: ZipEntryMeta[] = []
  let cursor = centralDirOffset
  let totalUncompressed = 0

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ZipSecurityError(
        invalidCode,
        '无效的 .zip 压缩包（中央目录头损坏）',
        'Invalid .zip archive (corrupt central directory header)',
      )
    }

    const versionMadeBy = buf.readUInt16LE(cursor + 4)
    const flags = buf.readUInt16LE(cursor + 8)
    const compressionMethod = buf.readUInt16LE(cursor + 10)
    const compressedSize = buf.readUInt32LE(cursor + 20)
    const uncompressedSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const externalAttrs = buf.readUInt32LE(cursor + 38)
    const localHeaderOffset = buf.readUInt32LE(cursor + 42)

    const nameStart = cursor + 46
    const nameEnd = nameStart + nameLen
    if (nameEnd > buf.length) {
      throw new ZipSecurityError(
        invalidCode,
        '无效的 .zip 压缩包（文件名越界）',
        'Invalid .zip archive (filename out of bounds)',
      )
    }

    const useUtf8 = (flags & 0x0800) !== 0
    const rawName = buf.subarray(nameStart, nameEnd).toString(useUtf8 ? 'utf8' : 'latin1')
    cursor = nameEnd + extraLen + commentLen

    const hostOs = versionMadeBy >> 8
    const unixFileType = (externalAttrs >>> 16) & 0o170000
    const unixMode = (externalAttrs >>> 16) & 0o777
    const isSymlink = (hostOs === 3 || hostOs === 19) && unixFileType === 0o120000
    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\')

    if (uncompressedSize > maxEntryBytes) {
      throw new ZipSecurityError(
        ERROR_CODES.SECURITY_VIOLATION,
        `安全拦截：单个文件体积超过上限 (${rawName})`,
        `Security blocked: archive entry exceeds max file size (${rawName})`,
      )
    }
    totalUncompressed += uncompressedSize
    if (totalUncompressed > maxTotalBytes) {
      throw new ZipSecurityError(
        ERROR_CODES.SECURITY_VIOLATION,
        '安全拦截：压缩包解压总大小超过安全上限',
        'Security blocked: total uncompressed archive size exceeds safety limit',
      )
    }

    entries.push({
      rawName,
      isDirectory,
      isSymlink,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      unixMode,
    })
  }

  return entries
}

function readZipEntryPayload(
  buf: Buffer,
  entry: ZipEntryMeta,
  maxEntryBytes: number,
  invalidCode: string,
): Buffer {
  const loc = entry.localHeaderOffset
  if (loc + 30 > buf.length || buf.readUInt32LE(loc) !== 0x04034b50) {
    throw new ZipSecurityError(
      invalidCode,
      `无效的 .zip 压缩包条目头 (${entry.rawName})`,
      `Invalid .zip local header for "${entry.rawName}"`,
    )
  }

  const nameLen = buf.readUInt16LE(loc + 26)
  const extraLen = buf.readUInt16LE(loc + 28)
  const dataStart = loc + 30 + nameLen + extraLen
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > buf.length) {
    throw new ZipSecurityError(
      invalidCode,
      `无效的 .zip 压缩包数据越界 (${entry.rawName})`,
      `Invalid .zip entry data bounds for "${entry.rawName}"`,
    )
  }

  const slice = buf.subarray(dataStart, dataEnd)
  if (entry.compressionMethod === 0) {
    return Buffer.from(slice)
  }
  if (entry.compressionMethod === 8) {
    const inflated = inflateRawSync(slice, { maxOutputLength: maxEntryBytes })
    if (inflated.length > maxEntryBytes) {
      throw new ZipSecurityError(
        ERROR_CODES.SECURITY_VIOLATION,
        `安全拦截：解压体积超过上限 (${entry.rawName})`,
        `Security blocked: inflated entry exceeds size limit (${entry.rawName})`,
      )
    }
    return inflated
  }

  throw new ZipSecurityError(
    invalidCode,
    `不支持的 .zip 压缩算法 (${entry.compressionMethod})`,
    `Unsupported .zip compression method (${entry.compressionMethod})`,
  )
}

export function extractZipBufferSafe(
  zipBuffer: Buffer,
  targetDir: string,
  options?: SafeZipExtractOptions,
): void {
  const maxEntries = options?.maxEntries ?? 2000
  const maxEntryBytes = options?.maxEntryBytes ?? 64 * 1024 * 1024
  const maxTotalBytes = options?.maxTotalBytes ?? 256 * 1024 * 1024
  const invalidCode = options?.invalidArchiveCode ?? DEFAULT_INVALID_ARCHIVE_CODE
  const ignoreTopLevel = new Set(options?.ignoreTopLevelDirs ?? ['__MACOSX'])

  const entries = parseZipDirectory(zipBuffer, {
    maxEntries,
    maxEntryBytes,
    maxTotalBytes,
    invalidArchiveCode: invalidCode,
  })
  if (entries.length === 0) {
    throw new ZipSecurityError(
      invalidCode,
      '压缩包为空，未找到任何文件',
      'Archive is empty',
    )
  }

  const validatedEntries = entries.map((entry) => {
    if (entry.isSymlink) {
      throw new ZipSecurityError(
        ERROR_CODES.SECURITY_VIOLATION,
        `安全拦截：压缩包包含危险符号链接 "${entry.rawName}"`,
        `Security blocked: archive contains symlink entry "${entry.rawName}"`,
      )
    }
    const segments = assertSafeRelativeArchivePath(entry.rawName)
    return { entry, segments }
  })

  const stripWrapperPrefix = options?.detectRootWrapper
    ? options.detectRootWrapper(validatedEntries)
    : false

  const targetRoot = resolve(targetDir)
  mkdirSync(targetRoot, { recursive: true })

  for (const { entry, segments } of validatedEntries) {
    const effectiveSegments = stripWrapperPrefix ? segments.slice(1) : segments
    if (effectiveSegments.length === 0) continue
    if (ignoreTopLevel.has(effectiveSegments[0])) continue

    const destPath = resolve(targetRoot, ...effectiveSegments)
    if (!destPath.startsWith(`${targetRoot}${sep}`)) {
      throw new ZipSecurityError(
        ERROR_CODES.SECURITY_VIOLATION,
        `安全拦截：压缩包路径越界 "${entry.rawName}"`,
        `Security blocked: target path escapes staging root for "${entry.rawName}"`,
      )
    }

    if (entry.isDirectory) {
      mkdirSync(destPath, { recursive: true })
      continue
    }

    mkdirSync(dirname(destPath), { recursive: true })
    const payload = readZipEntryPayload(zipBuffer, entry, maxEntryBytes, invalidCode)
    writeFileSync(destPath, payload)
    if (options?.preserveExecutableBits && process.platform !== 'win32' && (entry.unixMode & 0o111) !== 0) {
      chmodSync(destPath, 0o755)
    }
  }
}
