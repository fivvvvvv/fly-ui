import type { RegionSelectionSummary, SelectedElementRect } from '../types/domain'

export interface MarqueeNodeCandidate {
  id: string
  loc: string
  endLine?: number
  rect: SelectedElementRect
  ancestorIds: string[]
}

export function rectsIntersect(a: SelectedElementRect, b: SelectedElementRect): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
    return false
  }
  const aRight = a.left + a.width
  const aBottom = a.top + a.height
  const bRight = b.left + b.width
  const bBottom = b.top + b.height
  return a.left <= bRight && aRight >= b.left && a.top <= bBottom && aBottom >= b.top
}

export function rectStrictlyEncloses(
  outer: SelectedElementRect,
  inner: SelectedElementRect,
  margin = 2,
): boolean {
  const outerRight = outer.left + outer.width
  const outerBottom = outer.top + outer.height
  const innerRight = inner.left + inner.width
  const innerBottom = inner.top + inner.height
  return (
    outer.left <= inner.left - margin &&
    outer.top <= inner.top - margin &&
    outerRight >= innerRight + margin &&
    outerBottom >= innerBottom + margin
  )
}

/**
 * Filter intersecting Source Locator nodes to the top-level matched set:
 * - Excludes enclosing layout ancestors that strictly wrap the entire marquee
 *   when smaller intersecting descendants exist inside the marquee.
 * - Drops any descendant whose matched ancestor is already in the selection.
 */
export function deduplicateTopLevelMarqueeNodes<T extends MarqueeNodeCandidate>(
  candidates: T[],
  marqueeRect: SelectedElementRect,
): T[] {
  const intersecting = candidates.filter((c) => rectsIntersect(c.rect, marqueeRect))
  if (intersecting.length <= 1) {
    return intersecting
  }

  const intersectingIds = new Set(intersecting.map((c) => c.id))
  const hasMatchedDescendant = new Set<string>()
  for (const node of intersecting) {
    for (const ancId of node.ancestorIds) {
      if (intersectingIds.has(ancId)) {
        hasMatchedDescendant.add(ancId)
      }
    }
  }

  const nonEnclosing = intersecting.filter(
    (node) => !(hasMatchedDescendant.has(node.id) && rectStrictlyEncloses(node.rect, marqueeRect)),
  )
  const activeSet = nonEnclosing.length > 0 ? nonEnclosing : intersecting
  const activeIds = new Set(activeSet.map((c) => c.id))

  return activeSet.filter((node) => !node.ancestorIds.some((ancId) => activeIds.has(ancId)))
}

function parseLocCoords(loc: string): { relPath: string; line: number } | null {
  const m = /^(.+):(\d+):(\d+)$/.exec(loc.trim())
  if (m) {
    return { relPath: m[1], line: Math.max(1, Number(m[2]) || 1) }
  }
  const lineOnly = /^(.+):(\d+)$/.exec(loc.trim())
  if (lineOnly) {
    return { relPath: lineOnly[1], line: Math.max(1, Number(lineOnly[2]) || 1) }
  }
  return null
}

export function summarizeSelectedLocs(
  locs: string[],
  endLines?: Array<number | undefined>,
): RegionSelectionSummary {
  const count = locs.length
  if (count === 0) {
    return { count: 0 }
  }
  const files = new Set<string>()
  let minLine = Infinity
  let maxLine = 0
  let singleRelPath: string | undefined

  for (let i = 0; i < locs.length; i += 1) {
    const parsed = parseLocCoords(locs[i])
    if (!parsed) continue
    files.add(parsed.relPath)
    if (!singleRelPath) {
      singleRelPath = parsed.relPath
    }
    minLine = Math.min(minLine, parsed.line)
    const endLn = endLines?.[i]
    maxLine = Math.max(maxLine, typeof endLn === 'number' && endLn >= parsed.line ? endLn : parsed.line)
  }

  if (files.size === 1 && singleRelPath && Number.isFinite(minLine) && maxLine > 0) {
    return {
      count,
      relPath: singleRelPath,
      startLine: minLine,
      endLine: maxLine,
    }
  }

  return { count }
}
