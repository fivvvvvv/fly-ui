import type { Artboard } from '@shared/types/domain'

export interface VariantTreeLink {
  id: string
  parentId: string
  childId: string
  d: string
  x1: number
  y1: number
  x2: number
  y2: number
  isHighlighted: boolean
}

export interface VariantTreeOrderItem {
  artboard: Artboard
  depth: number
}

/**
 * Compute smooth cubic Bezier curves for every `parentId -> childId` Variant relationship
 * on the Canvas Stage, marking links connected to the hovered or active Artboard.
 */
export function buildVariantTreeLinks(
  artboards: readonly Artboard[],
  viewportWidth: number,
  viewportHeight: number,
  focusArtboardId: string | null,
): VariantTreeLink[] {
  const byId = new Map(artboards.map((a) => [a.id, a]))
  const links: VariantTreeLink[] = []

  for (const child of artboards) {
    if (!child.parentId) continue
    const parent = byId.get(child.parentId)
    if (!parent) continue

    const isHighlighted = Boolean(
      focusArtboardId && (focusArtboardId === parent.id || focusArtboardId === child.id),
    )
    const sameRow = Math.abs(parent.y - child.y) < 140

    let x1: number
    let y1: number
    let x2: number
    let y2: number
    let d: string

    if (sameRow) {
      const anchorY = 180
      if (child.x >= parent.x) {
        x1 = parent.x + viewportWidth
        y1 = parent.y + anchorY
        x2 = child.x
        y2 = child.y + anchorY
      } else {
        x1 = parent.x
        y1 = parent.y + anchorY
        x2 = child.x + viewportWidth
        y2 = child.y + anchorY
      }
      const mx = (x1 + x2) / 2
      d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
    } else {
      const centerX1 = parent.x + viewportWidth / 2
      const centerX2 = child.x + viewportWidth / 2
      const cardBottomOffset = viewportHeight + 34
      if (child.y >= parent.y) {
        x1 = centerX1
        y1 = parent.y + cardBottomOffset
        x2 = centerX2
        y2 = child.y
      } else {
        x1 = centerX1
        y1 = parent.y
        x2 = centerX2
        y2 = child.y + cardBottomOffset
      }
      const my = (y1 + y2) / 2
      d = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`
    }

    links.push({
      id: `${parent.id}-${child.id}`,
      parentId: parent.id,
      childId: child.id,
      d,
      x1,
      y1,
      x2,
      y2,
      isHighlighted,
    })
  }

  return links
}

/**
 * Order Artboards in deterministic depth-first Variant Tree traversal so child Variants
 * always appear nested directly beneath their parent Artboard.
 */
export function buildVariantTreeOrder(artboards: readonly Artboard[]): VariantTreeOrderItem[] {
  const idSet = new Set(artboards.map((a) => a.id))
  const childrenMap = new Map<string, Artboard[]>()
  const roots: Artboard[] = []

  for (const ab of artboards) {
    if (ab.parentId && idSet.has(ab.parentId)) {
      const list = childrenMap.get(ab.parentId) ?? []
      list.push(ab)
      childrenMap.set(ab.parentId, list)
    } else {
      roots.push(ab)
    }
  }

  const ordered: VariantTreeOrderItem[] = []
  const visited = new Set<string>()

  const visit = (node: Artboard, depth: number): void => {
    if (visited.has(node.id)) return
    visited.add(node.id)
    ordered.push({ artboard: node, depth })
    const children = childrenMap.get(node.id) ?? []
    for (const child of children) {
      visit(child, depth + 1)
    }
  }

  for (const root of roots) {
    visit(root, 0)
  }
  for (const ab of artboards) {
    if (!visited.has(ab.id)) {
      visit(ab, 0)
    }
  }

  return ordered
}
