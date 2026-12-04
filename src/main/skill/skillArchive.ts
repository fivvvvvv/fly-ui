import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { SkillOperationResult } from '@shared/types/domain'
import {
  type InstalledSkillMetaFile,
  isBundledProtectedSlug,
  loadInstalledSkills,
  parsePresetManifest,
  parseSkillMarkdown,
} from './skillLoader'

const MAX_ZIP_ENTRIES = 500
const MAX_ENTRY_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_BYTES = 25 * 1024 * 1024

interface ZipEntry {
  rawName: string
  isDirectory: boolean
  isSymlink: boolean
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

class SkillSecurityError extends Error {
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

export function normalizeSafeSkillSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .replace(/\.{2,}/g, '-')
    .slice(0, 80)
}

function assertSafeRelativeArchivePath(rawPath: string): string[] {
  if (rawPath.includes('\0')) {
    throw new SkillSecurityError(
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
    throw new SkillSecurityError(
      ERROR_CODES.SECURITY_VIOLATION,
      `安全拦截：检测到绝对路径穿越 "${rawPath}"`,
      `Security blocked: absolute path traversal detected in "${rawPath}"`,
    )
  }

  const segments = normalized.split('/').filter((s) => s.length > 0 && s !== '.')
  if (segments.some((seg) => seg === '..')) {
    throw new SkillSecurityError(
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

function parseZipDirectory(buf: Buffer): ZipEntry[] {
  if (buf.length < 22) {
    throw new SkillSecurityError(
      ERROR_CODES.INVALID_SKILL,
      '无效的 .zip 压缩包文件（文件过小）',
      'Invalid .zip archive (buffer too small)',
    )
  }

  const eocdOffset = findEocdOffset(buf)
  if (eocdOffset < 0) {
    throw new SkillSecurityError(
      ERROR_CODES.INVALID_SKILL,
      '无效的 .zip 压缩包（缺少中央目录签名）',
      'Invalid .zip archive (missing End of Central Directory)',
    )
  }

  const entryCount = buf.readUInt16LE(eocdOffset + 10)
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12)
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16)

  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new SkillSecurityError(
      ERROR_CODES.SECURITY_VIOLATION,
      `安全拦截：压缩包文件数超过上限 (${MAX_ZIP_ENTRIES})`,
      `Security blocked: archive entry count exceeds limit (${MAX_ZIP_ENTRIES})`,
    )
  }

  if (centralDirOffset + centralDirSize > buf.length) {
    throw new SkillSecurityError(
      ERROR_CODES.INVALID_SKILL,
      '无效的 .zip 压缩包（中央目录越界）',
      'Invalid .zip archive (central directory out of bounds)',
    )
  }

  const entries: ZipEntry[] = []
  let cursor = centralDirOffset
  let totalUncompressed = 0

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new SkillSecurityError(
        ERROR_CODES.INVALID_SKILL,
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
      throw new SkillSecurityError(
        ERROR_CODES.INVALID_SKILL,
        '无效的 .zip 压缩包（文件名越界）',
        'Invalid .zip archive (filename out of bounds)',
      )
    }

    const useUtf8 = (flags & 0x0800) !== 0
    const rawName = buf.subarray(nameStart, nameEnd).toString(useUtf8 ? 'utf8' : 'latin1')
    cursor = nameEnd + extraLen + commentLen

    const hostOs = versionMadeBy >> 8
    const unixMode = (externalAttrs >>> 16) & 0o170000
    const isSymlink = (hostOs === 3 || hostOs === 19) && unixMode === 0o120000
    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\')

    if (uncompressedSize > MAX_ENTRY_BYTES) {
      throw new SkillSecurityError(
        ERROR_CODES.SECURITY_VIOLATION,
        `安全拦截：单个文件体积超过上限 (${rawName})`,
        `Security blocked: archive entry exceeds max file size (${rawName})`,
      )
    }
    totalUncompressed += uncompressedSize
    if (totalUncompressed > MAX_TOTAL_BYTES) {
      throw new SkillSecurityError(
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
    })
  }

  return entries
}

function readZipEntryPayload(buf: Buffer, entry: ZipEntry): Buffer {
  const loc = entry.localHeaderOffset
  if (loc + 30 > buf.length || buf.readUInt32LE(loc) !== 0x04034b50) {
    throw new SkillSecurityError(
      ERROR_CODES.INVALID_SKILL,
      `无效的 .zip 压缩包条目头 (${entry.rawName})`,
      `Invalid .zip local header for "${entry.rawName}"`,
    )
  }

  const nameLen = buf.readUInt16LE(loc + 26)
  const extraLen = buf.readUInt16LE(loc + 28)
  const dataStart = loc + 30 + nameLen + extraLen
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > buf.length) {
    throw new SkillSecurityError(
      ERROR_CODES.INVALID_SKILL,
      `无效的 .zip 压缩包数据越界 (${entry.rawName})`,
      `Invalid .zip entry data bounds for "${entry.rawName}"`,
    )
  }

  const slice = buf.subarray(dataStart, dataEnd)
  if (entry.compressionMethod === 0) {
    return Buffer.from(slice)
  }
  if (entry.compressionMethod === 8) {
    const inflated = inflateRawSync(slice, { maxOutputLength: MAX_ENTRY_BYTES })
    if (inflated.length > MAX_ENTRY_BYTES) {
      throw new SkillSecurityError(
        ERROR_CODES.SECURITY_VIOLATION,
        `安全拦截：解压体积超过上限 (${entry.rawName})`,
        `Security blocked: inflated entry exceeds size limit (${entry.rawName})`,
      )
    }
    return inflated
  }

  throw new SkillSecurityError(
    ERROR_CODES.INVALID_SKILL,
    `不支持的 .zip 压缩算法 (${entry.compressionMethod})`,
    `Unsupported .zip compression method (${entry.compressionMethod})`,
  )
}

function validateAndCommitStaging(options: {
  stagingDir: string
  userSkillsDir: string
  bundledSkillsDir?: string
  targetSlug?: string
  fallbackSlug?: string
  meta?: InstalledSkillMetaFile
}): SkillOperationResult {
  const skillMdPath = join(options.stagingDir, 'SKILL.md')
  if (!existsSync(skillMdPath)) {
    throw new SkillSecurityError(
      ERROR_CODES.INVALID_SKILL,
      '技能包校验失败：缺少必需的 SKILL.md 文件',
      'Invalid skill package: missing required SKILL.md file',
    )
  }

  const parsed = parseSkillMarkdown(readFileSync(skillMdPath, 'utf8'))
  const presetPath = join(options.stagingDir, 'preset.flyui.json')
  if (existsSync(presetPath)) {
    parsePresetManifest(readFileSync(presetPath, 'utf8'))
  }

  const slugCandidate =
    options.targetSlug ??
    normalizeSafeSkillSlug(parsed.frontmatter.name) ??
    options.fallbackSlug ??
    ''
  const slug = normalizeSafeSkillSlug(slugCandidate)
  if (!slug) {
    throw new SkillSecurityError(
      ERROR_CODES.INVALID_SKILL,
      '技能包校验失败：无法解析合法的技能标识（slug）',
      'Invalid skill package: could not derive a valid skill slug',
    )
  }

  const metaToWrite: InstalledSkillMetaFile = {
    source: options.meta?.source ?? 'local',
    version: options.meta?.version ?? parsed.frontmatter.version,
    summaryZh: options.meta?.summaryZh ?? parsed.frontmatter.description,
    summaryEn: options.meta?.summaryEn ?? parsed.frontmatter.description,
    registryBaseUrl: options.meta?.registryBaseUrl,
    downloadUrl: options.meta?.downloadUrl,
    installedAt: new Date().toISOString(),
  }
  writeFileSync(
    join(options.stagingDir, '.flyui-skill-meta.json'),
    JSON.stringify(metaToWrite, null, 2),
    'utf8',
  )

  mkdirSync(options.userSkillsDir, { recursive: true })
  const finalDir = join(options.userSkillsDir, slug)
  const backupDir = join(options.userSkillsDir, `.backup-${slug}-${randomUUID().slice(0, 6)}`)
  let hadExisting = false

  if (existsSync(finalDir)) {
    hadExisting = true
    renameSync(finalDir, backupDir)
  }

  try {
    renameSync(options.stagingDir, finalDir)
    if (hadExisting && existsSync(backupDir)) {
      rmSync(backupDir, { recursive: true, force: true })
    }
  } catch (err) {
    if (hadExisting && existsSync(backupDir) && !existsSync(finalDir)) {
      renameSync(backupDir, finalDir)
    }
    throw err
  }

  const installed = loadInstalledSkills({
    bundledSkillsDir: options.bundledSkillsDir,
    userSkillsDir: options.userSkillsDir,
  }).find((s) => s.slug === slug)

  return {
    ok: true,
    slug,
    skill: installed,
    message: `已安装 Design Skill「${installed?.name ?? slug}」`,
    messageEn: `Installed Design Skill "${installed?.name ?? slug}"`,
  }
}

function copyDirectorySafely(srcDir: string, dstDir: string): void {
  const rootResolved = resolve(srcDir)
  const walk = (currentSrc: string, currentDst: string) => {
    mkdirSync(currentDst, { recursive: true })
    for (const entryName of readdirSync(currentSrc)) {
      if (entryName === '.git' || entryName === 'node_modules') continue
      const srcPath = join(currentSrc, entryName)
      const stat = lstatSync(srcPath)
      if (stat.isSymbolicLink()) {
        throw new SkillSecurityError(
          ERROR_CODES.SECURITY_VIOLATION,
          `安全拦截：目录内包含危险符号链接 "${entryName}"`,
          `Security blocked: symbolic link detected inside skill directory ("${entryName}")`,
        )
      }
      const resolvedSrc = resolve(srcPath)
      if (!resolvedSrc.startsWith(`${rootResolved}${sep}`) && resolvedSrc !== rootResolved) {
        throw new SkillSecurityError(
          ERROR_CODES.SECURITY_VIOLATION,
          `安全拦截：检测到目录越界访问 "${entryName}"`,
          `Security blocked: directory escape detected for "${entryName}"`,
        )
      }
      const dstPath = join(currentDst, entryName)
      if (stat.isDirectory()) {
        walk(srcPath, dstPath)
      } else if (stat.isFile()) {
        copyFileSync(srcPath, dstPath)
      }
    }
  }
  walk(srcDir, dstDir)
}

function toFailureResult(err: unknown): SkillOperationResult {
  if (err instanceof SkillSecurityError) {
    return {
      ok: false,
      code: err.code,
      message: err.messageZh,
      messageEn: err.messageEn,
    }
  }
  const raw = err instanceof Error ? err.message : String(err)
  if (raw.startsWith(ERROR_CODES.INVALID_SKILL)) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_SKILL,
      message: `技能包校验失败：${raw.replace(`${ERROR_CODES.INVALID_SKILL}: `, '')}`,
      messageEn: raw.replace(`${ERROR_CODES.INVALID_SKILL}: `, ''),
    }
  }
  return {
    ok: false,
    code: ERROR_CODES.INVALID_SKILL,
    message: `导入 Design Skill 失败：${raw}`,
    messageEn: `Failed to import Design Skill: ${raw}`,
  }
}

export function installSkillFromZipBuffer(options: {
  zipBuffer: Buffer
  userSkillsDir: string
  bundledSkillsDir?: string
  targetSlug?: string
  fallbackSlug?: string
  meta?: InstalledSkillMetaFile
}): SkillOperationResult {
  mkdirSync(options.userSkillsDir, { recursive: true })
  const stagingDir = join(options.userSkillsDir, `.staging-${randomUUID().slice(0, 8)}`)
  mkdirSync(stagingDir, { recursive: true })

  try {
    const entries = parseZipDirectory(options.zipBuffer)
    if (entries.length === 0) {
      throw new SkillSecurityError(
        ERROR_CODES.INVALID_SKILL,
        '压缩包为空，未找到任何文件',
        'Archive is empty',
      )
    }

    const validatedEntries = entries.map((entry) => {
      if (entry.isSymlink) {
        throw new SkillSecurityError(
          ERROR_CODES.SECURITY_VIOLATION,
          `安全拦截：压缩包包含危险符号链接 "${entry.rawName}"`,
          `Security blocked: archive contains symlink entry "${entry.rawName}"`,
        )
      }
      const segments = assertSafeRelativeArchivePath(entry.rawName)
      return { entry, segments }
    })

    // Detect single root wrapper folder (common in GitHub repo archives) if SKILL.md isn't at root
    const hasRootSkillMd = validatedEntries.some(
      (item) =>
        !item.entry.isDirectory &&
        item.segments.length === 1 &&
        item.segments[0] === 'SKILL.md',
    )
    const firstSegmentSet = new Set(
      validatedEntries.map((item) => item.segments[0]).filter(Boolean),
    )
    const stripWrapperPrefix = !hasRootSkillMd && firstSegmentSet.size === 1

    const stagingRoot = resolve(stagingDir)
    for (const { entry, segments } of validatedEntries) {
      const effectiveSegments = stripWrapperPrefix ? segments.slice(1) : segments
      if (effectiveSegments.length === 0) continue

      // Ignore OS metadata noise
      if (effectiveSegments[0] === '__MACOSX') continue

      const destPath = resolve(stagingRoot, ...effectiveSegments)
      if (!destPath.startsWith(`${stagingRoot}${sep}`)) {
        throw new SkillSecurityError(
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
      const payload = readZipEntryPayload(options.zipBuffer, entry)
      writeFileSync(destPath, payload)
    }

    return validateAndCommitStaging({
      stagingDir,
      userSkillsDir: options.userSkillsDir,
      bundledSkillsDir: options.bundledSkillsDir,
      targetSlug: options.targetSlug,
      fallbackSlug: options.fallbackSlug,
      meta: options.meta,
    })
  } catch (err) {
    return toFailureResult(err)
  } finally {
    if (existsSync(stagingDir)) {
      rmSync(stagingDir, { recursive: true, force: true })
    }
  }
}

export function importLocalSkill(options: {
  sourcePath: string
  userSkillsDir: string
  bundledSkillsDir?: string
}): SkillOperationResult {
  const resolvedSource = resolve(options.sourcePath)
  if (!existsSync(resolvedSource)) {
    return {
      ok: false,
      code: ERROR_CODES.NOT_FOUND,
      message: `未找到指定路径：${options.sourcePath}`,
      messageEn: `Source path not found: ${options.sourcePath}`,
    }
  }

  const stat = lstatSync(resolvedSource)
  if (stat.isSymbolicLink()) {
    return {
      ok: false,
      code: ERROR_CODES.SECURITY_VIOLATION,
      message: '安全拦截：不允许直接导入符号链接路径',
      messageEn: 'Security blocked: direct symbolic link import is not allowed',
    }
  }

  if (stat.isFile()) {
    if (!resolvedSource.toLowerCase().endsWith('.zip')) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_SKILL,
        message: '仅支持导入文件夹或 .zip 技能压缩包',
        messageEn: 'Only skill directories or .zip archives are supported',
      }
    }
    const zipBuffer = readFileSync(resolvedSource)
    const fallbackSlug = normalizeSafeSkillSlug(basename(resolvedSource, '.zip'))
    return installSkillFromZipBuffer({
      zipBuffer,
      userSkillsDir: options.userSkillsDir,
      bundledSkillsDir: options.bundledSkillsDir,
      fallbackSlug,
      meta: { source: 'local' },
    })
  }

  if (!stat.isDirectory()) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_SKILL,
      message: '导入路径既不是目录也不是 .zip 压缩包',
      messageEn: 'Import path is neither a directory nor a .zip archive',
    }
  }

  mkdirSync(options.userSkillsDir, { recursive: true })
  const stagingDir = join(options.userSkillsDir, `.staging-${randomUUID().slice(0, 8)}`)

  try {
    copyDirectorySafely(resolvedSource, stagingDir)
    return validateAndCommitStaging({
      stagingDir,
      userSkillsDir: options.userSkillsDir,
      bundledSkillsDir: options.bundledSkillsDir,
      fallbackSlug: normalizeSafeSkillSlug(basename(resolvedSource)),
      meta: { source: 'local' },
    })
  } catch (err) {
    return toFailureResult(err)
  } finally {
    if (existsSync(stagingDir)) {
      rmSync(stagingDir, { recursive: true, force: true })
    }
  }
}

export function uninstallSkill(options: {
  slug: string
  userSkillsDir: string
  bundledSkillsDir?: string
}): SkillOperationResult {
  const safeSlug = normalizeSafeSkillSlug(options.slug)
  if (!safeSlug || safeSlug !== options.slug) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: `非法的技能标识：${options.slug}`,
      messageEn: `Invalid skill slug: ${options.slug}`,
    }
  }

  if (isBundledProtectedSlug(safeSlug, options.bundledSkillsDir)) {
    return {
      ok: false,
      code: ERROR_CODES.PROTECTED_SKILL,
      slug: safeSlug,
      message: `「${safeSlug}」属于应用内置预置受保护 Design Skill，不允许卸载。`,
      messageEn: `"${safeSlug}" is a bundled protected Design Skill and cannot be uninstalled.`,
    }
  }

  const targetDir = join(options.userSkillsDir, safeSlug)
  if (!existsSync(targetDir)) {
    return {
      ok: false,
      code: ERROR_CODES.NOT_FOUND,
      slug: safeSlug,
      message: `未找到已安装技能「${safeSlug}」`,
      messageEn: `Installed skill "${safeSlug}" not found`,
    }
  }

  rmSync(targetDir, { recursive: true, force: true })
  return {
    ok: true,
    slug: safeSlug,
    message: `已卸载 Design Skill「${safeSlug}」`,
    messageEn: `Uninstalled Design Skill "${safeSlug}"`,
  }
}
