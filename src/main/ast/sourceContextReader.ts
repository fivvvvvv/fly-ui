import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, posix, resolve } from 'node:path'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { SourceContextLine, SourceContextResult } from '@shared/types/domain'
import { hasTraversalSegment } from '../assets/assetValidation'
import { assertWithinDirectory, checkSymlinkConfinement } from '../utils/pathConfinement'
import { inspectSourceNodeAtLocation } from './sourceInstrumentation'

export interface ParsedSourceLocator {
  relPath: string
  line: number
  col: number
}

export function parseSourceLocator(loc: string): ParsedSourceLocator | null {
  const trimmed = loc.trim()
  const fullMatch = /^(.+):(\d+):(\d+)$/.exec(trimmed)
  if (fullMatch) {
    return {
      relPath: fullMatch[1],
      line: Math.max(1, Number(fullMatch[2]) || 1),
      col: Math.max(1, Number(fullMatch[3]) || 1),
    }
  }
  const lineOnlyMatch = /^(.+):(\d+)$/.exec(trimmed)
  if (lineOnlyMatch) {
    return {
      relPath: lineOnlyMatch[1],
      line: Math.max(1, Number(lineOnlyMatch[2]) || 1),
      col: 1,
    }
  }
  return null
}

export function validateSafeArtboardRelativePath(rawRelPath: string): string {
  if (
    !rawRelPath ||
    rawRelPath.includes('\0') ||
    rawRelPath.includes('\\') ||
    rawRelPath.startsWith('/') ||
    /^[a-zA-Z]:/.test(rawRelPath) ||
    isAbsolute(rawRelPath) ||
    hasTraversalSegment(rawRelPath)
  ) {
    throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Invalid source path "${rawRelPath}"`)
  }
  const normalized = posix.normalize(rawRelPath).replace(/^\.\//, '')
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    posix.isAbsolute(normalized)
  ) {
    throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Invalid source path "${rawRelPath}"`)
  }
  return normalized
}

export function resolveConfinedArtboardSourceFile(
  artboardDir: string,
  rawRelPath: string,
): { relPath: string; filePath: string } {
  const relPath = validateSafeArtboardRelativePath(rawRelPath)
  const candidatePath = resolve(artboardDir, relPath)
  assertWithinDirectory(candidatePath, artboardDir, 'Source path escapes artboard directory')
  const sym = checkSymlinkConfinement(candidatePath, artboardDir)
  if (sym.exists && !sym.safe) {
    throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Source symlink escapes artboard directory`)
  }
  return { relPath, filePath: candidatePath }
}

export function readArtboardSourceContext(params: {
  artboardDir: string
  fallbackHtml?: string
  loc: string
  contextLines?: number
}): SourceContextResult {
  const parsed = parseSourceLocator(params.loc)
  if (!parsed) {
    return {
      ok: false,
      relPath: '',
      startLine: 1,
      startCol: 1,
      endLine: 1,
      endCol: 1,
      lines: [],
      snippet: '',
      textDynamic: false,
      classDynamic: false,
      srcDynamic: false,
      inLoop: false,
      error: 'Invalid Source Locator format',
    }
  }

  const { relPath, filePath: candidatePath } = resolveConfinedArtboardSourceFile(
    params.artboardDir,
    parsed.relPath,
  )

  let code: string | null = null
  if (existsSync(candidatePath)) {
    const st = statSync(candidatePath)
    if (st.isFile()) {
      code = readFileSync(candidatePath, 'utf8')
    }
  } else if (relPath === 'index.html' && params.fallbackHtml) {
    code = params.fallbackHtml
  }

  if (code === null) {
    return {
      ok: false,
      relPath,
      startLine: parsed.line,
      startCol: parsed.col,
      endLine: parsed.line,
      endCol: parsed.col,
      lines: [],
      snippet: '',
      textDynamic: false,
      classDynamic: false,
      srcDynamic: false,
      inLoop: false,
      error: 'Source file not found',
    }
  }

  const allLines = code.split(/\r?\n/)
  const maxLine = Math.max(1, allLines.length)
  const analysis = inspectSourceNodeAtLocation({
    code,
    relPath,
    targetLine: parsed.line,
    targetCol: parsed.col,
  })

  const startLine = Math.min(maxLine, Math.max(1, analysis?.startLine ?? parsed.line))
  const endLine = Math.min(maxLine, Math.max(startLine, analysis?.endLine ?? startLine))
  const startCol = analysis?.startCol ?? parsed.col
  const endCol = analysis?.endCol ?? startCol

  const contextLines = Math.max(0, Math.min(100, params.contextLines ?? 12))
  const windowStart = Math.max(1, startLine - contextLines)
  const windowEnd = Math.min(maxLine, endLine + contextLines)

  const lines: SourceContextLine[] = []
  for (let ln = windowStart; ln <= windowEnd; ln += 1) {
    lines.push({
      lineNumber: ln,
      text: allLines[ln - 1] ?? '',
      highlighted: ln >= startLine && ln <= endLine,
    })
  }
  const snippet = allLines.slice(startLine - 1, endLine).join('\n')

  return {
    ok: true,
    relPath,
    startLine,
    startCol,
    endLine,
    endCol,
    lines,
    snippet,
    textDynamic: analysis?.textDynamic ?? false,
    classDynamic: analysis?.classDynamic ?? false,
    srcDynamic: analysis?.srcDynamic ?? false,
    inLoop: analysis?.inLoop ?? false,
    textExpr: analysis?.textExpr,
    classExpr: analysis?.classExpr,
  }
}
