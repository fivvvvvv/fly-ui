import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import { parse as parseBabel } from '@babel/parser'
import { ERROR_CODES } from '@shared/constants/workbench'
import { parse as parseHtml } from 'parse5'
import { normalizeSafeRelativePath, readDirectoryTreeMap } from '../storage/casSnapshotStore'
import { assertWithinDirectory, checkSymlinkConfinement } from '../utils/pathConfinement'
import { parseSourceLocator, readArtboardSourceContext } from './sourceContextReader'

export interface ScopedSourceRange {
  loc: string
  startLine: number
  endLine: number
  textDynamic: boolean
  classDynamic: boolean
  inLoop: boolean
  textExpr?: string
  classExpr?: string
}

export interface ScopedSourceWindow {
  startLine: number
  endLine: number
  numberedLines: string
}

export interface ScopedMatchedFileContext {
  relPath: string
  ranges: ScopedSourceRange[]
  windows: ScopedSourceWindow[]
}

export interface ScopedIterationContext {
  artboardFiles: string[]
  matchedFiles: ScopedMatchedFileContext[]
  matchedRelPaths: string[]
  promptBlock: string
}

export interface ScopedSourcePatchItem {
  filePath: string
  targetText: string
  replacementText: string
}

const FATAL_HTML_PARSE_ERRORS = new Set([
  'eof-in-tag',
  'eof-before-tag-name',
  'eof-in-comment',
  'eof-in-script-html-comment-like-text',
  'abrupt-closing-of-empty-comment',
  'incorrectly-opened-comment',
  'incorrectly-closed-comment',
  'unexpected-null-character',
  'unexpected-character-in-attribute-name',
  'unexpected-question-mark-instead-of-tag-name',
])

export function validateArtboardSourceSyntax(
  relPath: string,
  content: string,
): { ok: boolean; error?: string } {
  const ext = extname(relPath).toLowerCase()
  if (ext === '.tsx' || ext === '.jsx') {
    try {
      parseBabel(content, {
        sourceType: 'module',
        plugins: ['jsx', 'typescript'],
        errorRecovery: false,
      })
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  if (ext === '.ts' || ext === '.mts' || ext === '.js' || ext === '.mjs') {
    try {
      parseBabel(content, {
        sourceType: 'module',
        plugins: ext === '.ts' || ext === '.mts' ? ['typescript'] : [],
        errorRecovery: false,
      })
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  if (ext === '.html' || ext === '.htm') {
    if (!content.trim()) {
      return { ok: false, error: 'HTML source is empty' }
    }
    const fatalErrors: string[] = []
    try {
      parseHtml(content, {
        sourceCodeLocationInfo: true,
        onParseError: (err) => {
          if (FATAL_HTML_PARSE_ERRORS.has(err.code)) {
            fatalErrors.push(`${err.code} at ${err.startLine}:${err.startCol}`)
          }
        },
      })
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
    if (fatalErrors.length > 0) {
      return {
        ok: false,
        error: `Malformed HTML (${fatalErrors.join('; ')})`,
      }
    }
    return { ok: true }
  }

  if (ext === '.json') {
    try {
      JSON.parse(content)
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  return { ok: true }
}

function mergeLineWindows(
  ranges: Array<{ startLine: number; endLine: number }>,
): Array<{ startLine: number; endLine: number }> {
  if (ranges.length === 0) return []
  const sorted = [...ranges].sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine)
  const merged: Array<{ startLine: number; endLine: number }> = [sorted[0]]
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i]
    const last = merged[merged.length - 1]
    if (cur.startLine <= last.endLine + 1) {
      last.endLine = Math.max(last.endLine, cur.endLine)
    } else {
      merged.push({ ...cur })
    }
  }
  return merged
}

export function extractScopedIterationContext(params: {
  artboardDir: string
  fallbackHtml?: string
  locs: string[]
  contextLines?: number
}): ScopedIterationContext {
  const contextLines = Math.max(1, Math.min(80, params.contextLines ?? 20))
  const diskMap = existsSync(params.artboardDir) ? readDirectoryTreeMap(params.artboardDir) : {}
  const fileContents = new Map<string, string>()
  for (const [rel, buf] of Object.entries(diskMap)) {
    fileContents.set(rel, buf.toString('utf8'))
  }
  if (fileContents.size === 0 && params.fallbackHtml) {
    fileContents.set('index.html', params.fallbackHtml)
  }

  const artboardFiles = [...fileContents.keys()].sort((a, b) => a.localeCompare(b))
  const uniqueLocs = [...new Set(params.locs.map((l) => l.trim()).filter(Boolean))]

  const grouped = new Map<
    string,
    {
      ranges: ScopedSourceRange[]
      windowBounds: Array<{ startLine: number; endLine: number }>
    }
  >()

  for (const loc of uniqueLocs) {
    const parsed = parseSourceLocator(loc)
    if (!parsed) continue

    const ctx = readArtboardSourceContext({
      artboardDir: params.artboardDir,
      fallbackHtml: params.fallbackHtml,
      loc,
      contextLines,
    })

    if (!ctx.ok) {
      continue
    }

    const bucket = grouped.get(ctx.relPath) ?? { ranges: [], windowBounds: [] }
    bucket.ranges.push({
      loc,
      startLine: ctx.startLine,
      endLine: ctx.endLine,
      textDynamic: ctx.textDynamic,
      classDynamic: ctx.classDynamic,
      inLoop: ctx.inLoop,
      textExpr: ctx.textExpr,
      classExpr: ctx.classExpr,
    })
    if (ctx.lines.length > 0) {
      bucket.windowBounds.push({
        startLine: ctx.lines[0].lineNumber,
        endLine: ctx.lines[ctx.lines.length - 1].lineNumber,
      })
    }
    grouped.set(ctx.relPath, bucket)
  }

  const matchedRelPaths = [...grouped.keys()].sort((a, b) => a.localeCompare(b))
  const matchedFiles: ScopedMatchedFileContext[] = []
  const promptSections: string[] = []

  for (const relPath of matchedRelPaths) {
    const bucket = grouped.get(relPath)!
    const sourceText = fileContents.get(relPath) ?? ''
    const allLines = sourceText.split(/\r?\n/)
    const mergedWindows = mergeLineWindows(bucket.windowBounds)
    const windows: ScopedSourceWindow[] = mergedWindows.map((w) => {
      const sliceLines: string[] = []
      for (let ln = w.startLine; ln <= w.endLine; ln += 1) {
        sliceLines.push(`${ln}: ${allLines[ln - 1] ?? ''}`)
      }
      return {
        startLine: w.startLine,
        endLine: w.endLine,
        numberedLines: sliceLines.join('\n'),
      }
    })

    matchedFiles.push({
      relPath,
      ranges: bucket.ranges,
      windows,
    })

    const rangeDesc = bucket.ranges
      .map((r) => {
        const flags = [
          r.textDynamic ? `textDynamic(${r.textExpr ?? 'expr'})` : '',
          r.classDynamic ? `classDynamic(${r.classExpr ?? 'expr'})` : '',
          r.inLoop ? 'inLoop' : '',
        ]
          .filter(Boolean)
          .join(', ')
        return `  - ${r.loc} (lines ${r.startLine}-${r.endLine}${flags ? `; ${flags}` : ''})`
      })
      .join('\n')

    const codeBlocks = windows
      .map((w) => `--- ${relPath} (lines ${w.startLine}-${w.endLine}) ---\n${w.numberedLines}`)
      .join('\n\n')

    promptSections.push(`Matched Targets in ${relPath}:\n${rangeDesc}\n${codeBlocks}`)
  }

  if (matchedFiles.length === 0 && artboardFiles.length > 0) {
    let budget = 16_000
    for (const relPath of artboardFiles) {
      if (budget <= 0) break
      const raw = fileContents.get(relPath) ?? ''
      const lines = raw.split(/\r?\n/)
      const numbered = lines
        .map((line, idx) => `${idx + 1}: ${line}`)
        .join('\n')
        .slice(0, budget)
      budget -= numbered.length
      promptSections.push(`--- ${relPath} ---\n${numbered}`)
    }
  }

  const promptBlock = [
    `Artboard Files (${artboardFiles.length}): ${artboardFiles.join(', ') || 'index.html'}`,
    ...promptSections,
  ]
    .filter(Boolean)
    .join('\n\n')

  return {
    artboardFiles,
    matchedFiles,
    matchedRelPaths,
    promptBlock,
  }
}

export function applyScopedSourcePatches(params: {
  currentFiles: Record<string, string>
  patches: ScopedSourcePatchItem[]
  artboardDir?: string
  allowedRelPaths?: Set<string>
}): {
  nextFiles: Record<string, string>
  touchedPaths: string[]
} {
  if (!Array.isArray(params.patches) || params.patches.length === 0) {
    throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: patch_artboard_source requires at least one patch`)
  }

  const nextFiles: Record<string, string> = { ...params.currentFiles }
  const touchedSet = new Set<string>()
  const touchedPaths: string[] = []

  for (const patch of params.patches) {
    const rawPath = typeof patch.filePath === 'string' ? patch.filePath.trim() : ''
    const relPath = normalizeSafeRelativePath(rawPath)

    if (params.artboardDir) {
      const fullPath = join(params.artboardDir, relPath)
      assertWithinDirectory(fullPath, params.artboardDir, 'Patch path escapes artboard directory')
      const sym = checkSymlinkConfinement(fullPath, params.artboardDir)
      if (sym.exists && !sym.safe) {
        throw new Error(`${ERROR_CODES.SECURITY_VIOLATION}: Patch symlink escapes artboard directory`)
      }
    }

    if (
      params.allowedRelPaths &&
      params.allowedRelPaths.size > 0 &&
      !params.allowedRelPaths.has(relPath)
    ) {
      throw new Error(
        `${ERROR_CODES.SECURITY_VIOLATION}: File "${relPath}" is not in the matched target files (${[...params.allowedRelPaths].join(', ')})`,
      )
    }

    const currentContent = nextFiles[relPath]
    if (typeof currentContent !== 'string') {
      throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: Target file "${relPath}" does not exist in Artboard`)
    }

    if (typeof patch.targetText !== 'string' || patch.targetText.length === 0) {
      throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: targetText must be a non-empty string for "${relPath}"`)
    }
    if (typeof patch.replacementText !== 'string') {
      throw new Error(`${ERROR_CODES.INVALID_PAYLOAD}: replacementText must be a string for "${relPath}"`)
    }

    const firstIdx = currentContent.indexOf(patch.targetText)
    if (firstIdx === -1) {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Target anchor text not found in "${relPath}". Provide exact source lines or use write_artboard_files for the matched file.`,
      )
    }
    const secondIdx = currentContent.indexOf(patch.targetText, firstIdx + patch.targetText.length)
    if (secondIdx !== -1) {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Target anchor text matched multiple times in "${relPath}". Provide more surrounding context.`,
      )
    }

    const updated =
      currentContent.slice(0, firstIdx) +
      patch.replacementText +
      currentContent.slice(firstIdx + patch.targetText.length)

    const syntax = validateArtboardSourceSyntax(relPath, updated)
    if (!syntax.ok) {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Syntax validation failed for "${relPath}": ${syntax.error ?? 'invalid syntax'}`,
      )
    }

    nextFiles[relPath] = updated
    if (!touchedSet.has(relPath)) {
      touchedSet.add(relPath)
      touchedPaths.push(relPath)
    }
  }

  return { nextFiles, touchedPaths }
}
