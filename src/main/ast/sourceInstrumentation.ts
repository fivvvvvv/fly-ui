import { parse as parseBabel } from '@babel/parser'
import traverseImport, { type NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import MagicString from 'magic-string'
import { parse as parseHtml } from 'parse5'

const traverse = (
  typeof traverseImport === 'function'
    ? traverseImport
    : (traverseImport as unknown as { default: typeof traverseImport }).default
) as typeof traverseImport

const NON_VISUAL_HTML_TAGS = new Set([
  'html',
  'head',
  'body',
  'meta',
  'title',
  'link',
  'style',
  'script',
  'noscript',
  'template',
  'base',
])

export interface SourceNodeAnalysis {
  relPath: string
  startLine: number
  startCol: number
  endLine: number
  endCol: number
  textDynamic: boolean
  classDynamic: boolean
  srcDynamic: boolean
  inLoop: boolean
  textExpr?: string
  classExpr?: string
}

export function escapeAttrValue(raw: string, maxLen = 200): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

interface Parse5Attr {
  name: string
  value: string
}

interface Parse5Location {
  startLine: number
  startCol: number
  endLine: number
  endCol: number
  startOffset: number
  endOffset: number
  startTag?: {
    startLine: number
    startCol: number
    endLine: number
    endCol: number
    startOffset: number
    endOffset: number
  }
  endTag?: {
    startOffset: number
    endOffset: number
  }
}

interface Parse5NodeLike {
  nodeName?: string
  tagName?: string
  attrs?: Parse5Attr[]
  childNodes?: Parse5NodeLike[]
  sourceCodeLocation?: Parse5Location
}

function analyzeHtmlNode(
  node: Parse5NodeLike,
  relPath: string,
): { attrMap: Map<string, string>; analysis: SourceNodeAnalysis } | null {
  const loc = node.sourceCodeLocation
  const startTag = loc?.startTag
  if (!loc || !startTag || startTag.endOffset <= startTag.startOffset) {
    return null
  }
  const attrMap = new Map<string, string>()
  for (const attr of node.attrs ?? []) {
    attrMap.set(attr.name.toLowerCase(), attr.value)
  }
  const legacyDynamic = attrMap.get('data-el-kind') === 'dynamic'
  const textDynamic = attrMap.get('data-fly-text-dynamic') === 'true' || legacyDynamic
  const classDynamic = attrMap.get('data-fly-class-dynamic') === 'true'
  const srcDynamic = attrMap.get('data-fly-src-dynamic') === 'true'
  const inLoop = attrMap.get('data-fly-loop') === 'true'
  const textExpr = attrMap.get('data-fly-expr') ?? attrMap.get('data-expr')
  const classExpr = attrMap.get('data-fly-class-expr')

  return {
    attrMap,
    analysis: {
      relPath,
      startLine: startTag.startLine,
      startCol: startTag.startCol,
      endLine: loc.endLine,
      endCol: loc.endCol,
      textDynamic,
      classDynamic,
      srcDynamic,
      inLoop,
      textExpr: textExpr || undefined,
      classExpr: classExpr || undefined,
    },
  }
}

/**
 * In-memory zero-pollution HTML instrumentation via `parse5` + `magic-string`.
 * Injects `data-fly-loc="<relPath>:<line>:<col>"`, `data-fly-loc-end`, and
 * compatibility/dynamic attributes without touching disk source files.
 */
export function instrumentHtmlSource(html: string, relPath = 'index.html'): string {
  if (!html) return html

  let doc: Parse5NodeLike
  try {
    doc = parseHtml(html, { sourceCodeLocationInfo: true }) as unknown as Parse5NodeLike
  } catch {
    return html
  }

  const s = new MagicString(html)
  let mutated = false

  const visit = (node: Parse5NodeLike, insideSvg: boolean): void => {
    const tagName = (node.tagName ?? '').toLowerCase()
    const isSvgRoot = tagName === 'svg'

    if (tagName && !insideSvg && !NON_VISUAL_HTML_TAGS.has(tagName)) {
      const inspected = analyzeHtmlNode(node, relPath)
      const startTag = node.sourceCodeLocation?.startTag
      if (inspected && startTag) {
        const { attrMap, analysis } = inspected
        if (!attrMap.has('data-fly-bridge') && !attrMap.has('data-fly-bridge-style')) {
          const newAttrs: string[] = []
          if (!attrMap.has('data-fly-loc')) {
            const locStr = `${relPath}:${analysis.startLine}:${analysis.startCol}`
            newAttrs.push(`data-fly-loc="${escapeAttrValue(locStr, 300)}"`)
          }
          if (!attrMap.has('data-fly-loc-end')) {
            newAttrs.push(`data-fly-loc-end="${analysis.endLine}:${analysis.endCol}"`)
          }
          if (analysis.textDynamic && !attrMap.has('data-fly-text-dynamic')) {
            newAttrs.push('data-fly-text-dynamic="true"')
          }
          if (analysis.textExpr && !attrMap.has('data-fly-expr')) {
            newAttrs.push(`data-fly-expr="${escapeAttrValue(analysis.textExpr)}"`)
          }

          if (newAttrs.length > 0) {
            const endOffset = startTag.endOffset
            const isSelfClosing = html[endOffset - 2] === '/'
            const insertAt = isSelfClosing ? endOffset - 2 : endOffset - 1
            if (insertAt > startTag.startOffset) {
              const prevChar = html[insertAt - 1] ?? ''
              const needsLeadingSpace = !/\s/.test(prevChar)
              const needsTrailingSpace = isSelfClosing
              const insertion = `${needsLeadingSpace ? ' ' : ''}${newAttrs.join(' ')}${needsTrailingSpace ? ' ' : ''}`
              s.appendLeft(insertAt, insertion)
              mutated = true
            }
          }
        }
      }
    }

    const nextInsideSvg = insideSvg || isSvgRoot
    for (const child of node.childNodes ?? []) {
      visit(child, nextInsideSvg)
    }
  }

  visit(doc, false)
  return mutated ? s.toString() : html
}

function containsJsxNode(root: t.Node): boolean {
  let found = false
  t.traverseFast(root, (node) => {
    if (t.isJSXElement(node) || t.isJSXFragment(node)) {
      found = true
    }
  })
  return found
}

function isStaticExpression(expr: t.Expression | t.JSXEmptyExpression): boolean {
  if (t.isJSXEmptyExpression(expr)) return true
  if (t.isStringLiteral(expr) || t.isNumericLiteral(expr) || t.isBooleanLiteral(expr)) return true
  if (t.isTemplateLiteral(expr) && expr.expressions.length === 0) return true
  return false
}

function isInsideSvgJsx(path: NodePath<t.JSXElement>): boolean {
  let cur: NodePath | null = path.parentPath
  while (cur) {
    if (cur.isJSXElement()) {
      const name = cur.node.openingElement.name
      if (t.isJSXIdentifier(name) && name.name.toLowerCase() === 'svg') {
        return true
      }
    }
    cur = cur.parentPath
  }
  return false
}

function isInsideDotMapCallback(path: NodePath<t.JSXElement>): boolean {
  let childNode: t.Node = path.node
  let cur: NodePath | null = path.parentPath
  while (cur) {
    if (cur.isCallExpression()) {
      const callee = cur.node.callee
      const isMapCall =
        (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
        t.isIdentifier(callee.property, { name: 'map' })
      if (isMapCall && cur.node.arguments[0] === childNode) {
        return true
      }
    }
    childNode = cur.node
    cur = cur.parentPath
  }
  return false
}

function getJsxStaticStringValue(attr: t.JSXAttribute | undefined): string | undefined {
  if (!attr || !attr.value) return undefined
  if (t.isStringLiteral(attr.value)) return attr.value.value
  if (t.isJSXExpressionContainer(attr.value) && t.isStringLiteral(attr.value.expression)) {
    return attr.value.expression.value
  }
  return undefined
}

function analyzeJsxElement(
  path: NodePath<t.JSXElement>,
  code: string,
  relPath: string,
): { attrMap: Map<string, t.JSXAttribute>; analysis: SourceNodeAnalysis } | null {
  const opening = path.node.openingElement
  if (!t.isJSXIdentifier(opening.name) || !/^[a-z]/.test(opening.name.name)) {
    return null
  }
  if (isInsideSvgJsx(path)) {
    return null
  }
  const openLoc = opening.loc
  const nodeLoc = path.node.loc
  if (!openLoc || !nodeLoc) {
    return null
  }

  const attrMap = new Map<string, t.JSXAttribute>()
  for (const attr of opening.attributes) {
    if (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name)) {
      attrMap.set(attr.name.name, attr)
    }
  }

  let textDynamic = getJsxStaticStringValue(attrMap.get('data-el-kind')) === 'dynamic'
  let textExpr = getJsxStaticStringValue(attrMap.get('data-expr'))

  for (const child of path.node.children) {
    if (!t.isJSXExpressionContainer(child)) continue
    if (isStaticExpression(child.expression)) continue
    if (containsJsxNode(child.expression)) continue
    textDynamic = true
    if (!textExpr && child.start != null && child.end != null) {
      textExpr = code.slice(child.start, child.end)
    }
    break
  }

  let classDynamic = false
  let classExpr: string | undefined
  const classAttr = attrMap.get('className') ?? attrMap.get('class')
  if (classAttr && t.isJSXExpressionContainer(classAttr.value)) {
    if (!isStaticExpression(classAttr.value.expression)) {
      classDynamic = true
      if (classAttr.value.start != null && classAttr.value.end != null) {
        classExpr = code.slice(classAttr.value.start, classAttr.value.end)
      }
    }
  }

  let srcDynamic = false
  const srcAttr = attrMap.get('src')
  if (srcAttr && t.isJSXExpressionContainer(srcAttr.value)) {
    if (!isStaticExpression(srcAttr.value.expression)) {
      srcDynamic = true
    }
  }

  const inLoop = isInsideDotMapCallback(path)

  return {
    attrMap,
    analysis: {
      relPath,
      startLine: openLoc.start.line,
      startCol: openLoc.start.column + 1,
      endLine: nodeLoc.end.line,
      endCol: nodeLoc.end.column + 1,
      textDynamic,
      classDynamic,
      srcDynamic,
      inLoop,
      textExpr: textExpr || undefined,
      classExpr: classExpr || undefined,
    },
  }
}

/**
 * In-memory zero-pollution TSX/JSX instrumentation via `@babel/parser`,
 * `@babel/traverse`, and `magic-string`. Instruments intrinsic DOM JSX elements
 * with `<relPosixPath>:<line>:<col>` and AST-detected dynamic/loop metadata.
 */
export function instrumentJsxSource(code: string, relPosixPath: string): string {
  if (!code) return code

  let ast: t.File
  try {
    ast = parseBabel(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: false,
    })
  } catch {
    return code
  }

  const s = new MagicString(code)
  let mutated = false

  traverse(ast, {
    JSXElement(path) {
      const inspected = analyzeJsxElement(path, code, relPosixPath)
      if (!inspected) return

      const { attrMap, analysis } = inspected
      const opening = path.node.openingElement
      if (opening.start == null || opening.end == null) return

      const newAttrs: string[] = []
      if (!attrMap.has('data-fly-loc')) {
        const locStr = `${relPosixPath}:${analysis.startLine}:${analysis.startCol}`
        newAttrs.push(`data-fly-loc="${escapeAttrValue(locStr, 300)}"`)
      }
      if (!attrMap.has('data-fly-loc-end')) {
        newAttrs.push(`data-fly-loc-end="${analysis.endLine}:${analysis.endCol}"`)
      }
      if (analysis.textDynamic && !attrMap.has('data-fly-text-dynamic')) {
        newAttrs.push('data-fly-text-dynamic="true"')
      }
      if (analysis.textExpr && !attrMap.has('data-fly-expr')) {
        newAttrs.push(`data-fly-expr="${escapeAttrValue(analysis.textExpr)}"`)
      }
      if (analysis.classDynamic && !attrMap.has('data-fly-class-dynamic')) {
        newAttrs.push('data-fly-class-dynamic="true"')
      }
      if (analysis.classExpr && !attrMap.has('data-fly-class-expr')) {
        newAttrs.push(`data-fly-class-expr="${escapeAttrValue(analysis.classExpr)}"`)
      }
      if (analysis.srcDynamic && !attrMap.has('data-fly-src-dynamic')) {
        newAttrs.push('data-fly-src-dynamic="true"')
      }
      if (analysis.inLoop && !attrMap.has('data-fly-loop')) {
        newAttrs.push('data-fly-loop="true"')
      }

      if (newAttrs.length === 0) return

      const insertAt = opening.selfClosing ? opening.end - 2 : opening.end - 1
      if (insertAt > opening.start) {
        const prevChar = code[insertAt - 1] ?? ''
        const needsLeadingSpace = !/\s/.test(prevChar)
        const needsTrailingSpace = opening.selfClosing
        const insertion = `${needsLeadingSpace ? ' ' : ''}${newAttrs.join(' ')}${needsTrailingSpace ? ' ' : ''}`
        s.appendLeft(insertAt, insertion)
        mutated = true
      }
    },
  })

  return mutated ? s.toString() : code
}

/**
 * Inspect AST analysis for a target `(line, col)` inside an HTML or TSX/JSX source file.
 */
export function inspectSourceNodeAtLocation(params: {
  code: string
  relPath: string
  targetLine: number
  targetCol?: number
}): SourceNodeAnalysis | null {
  const { code, relPath, targetLine, targetCol } = params
  const lower = relPath.toLowerCase()

  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    let doc: Parse5NodeLike
    try {
      doc = parseHtml(code, { sourceCodeLocationInfo: true }) as unknown as Parse5NodeLike
    } catch {
      return null
    }
    let exactMatch: SourceNodeAnalysis | null = null
    let lineMatch: SourceNodeAnalysis | null = null
    const visit = (node: Parse5NodeLike, insideSvg: boolean): void => {
      const tagName = (node.tagName ?? '').toLowerCase()
      const isSvgRoot = tagName === 'svg'
      if (tagName && !insideSvg && !NON_VISUAL_HTML_TAGS.has(tagName)) {
        const inspected = analyzeHtmlNode(node, relPath)
        if (inspected) {
          const a = inspected.analysis
          if (a.startLine === targetLine) {
            if (targetCol !== undefined && a.startCol === targetCol) {
              exactMatch = a
            } else if (!lineMatch) {
              lineMatch = a
            }
          }
        }
      }
      if (exactMatch) return
      const nextInsideSvg = insideSvg || isSvgRoot
      for (const child of node.childNodes ?? []) {
        visit(child, nextInsideSvg)
        if (exactMatch) return
      }
    }
    visit(doc, false)
    return exactMatch ?? lineMatch
  }

  if (/\.(?:tsx|jsx|ts|js)$/i.test(lower)) {
    let ast: t.File
    try {
      ast = parseBabel(code, {
        sourceType: 'module',
        plugins: ['jsx', 'typescript'],
        errorRecovery: true,
      })
    } catch {
      return null
    }
    let exactMatch: SourceNodeAnalysis | null = null
    let lineMatch: SourceNodeAnalysis | null = null
    traverse(ast, {
      JSXElement(path) {
        if (exactMatch) return
        const inspected = analyzeJsxElement(path, code, relPath)
        if (!inspected) return
        const a = inspected.analysis
        if (a.startLine === targetLine) {
          if (
            targetCol !== undefined &&
            (a.startCol === targetCol || a.startCol - 1 === targetCol)
          ) {
            exactMatch = a
            path.stop()
          } else if (!lineMatch) {
            lineMatch = a
          }
        }
      },
    })
    return exactMatch ?? lineMatch
  }

  return null
}

/**
 * Locate the exact inner character span of an HTML element by `<relPath>:<line>:<col>`
 * using `parse5` sourceCodeLocationInfo (for clean static HTML without on-disk `data-fly-loc`).
 */
export function findHtmlElementInnerSpanByLoc(
  html: string,
  loc: string,
): {
  tagName: string
  innerStart: number
  innerEnd: number
  isDynamic: boolean
  hasElementChildren: boolean
} | null {
  const m = /^(.+):(\d+):(\d+)$/.exec(loc.trim())
  if (!m) return null
  const targetLine = Number(m[2])
  const targetCol = Number(m[3])

  let doc: Parse5NodeLike
  try {
    doc = parseHtml(html, { sourceCodeLocationInfo: true }) as unknown as Parse5NodeLike
  } catch {
    return null
  }

  let matchNode: Parse5NodeLike | null = null
  const visit = (node: Parse5NodeLike, insideSvg: boolean): void => {
    if (matchNode) return
    const tagName = (node.tagName ?? '').toLowerCase()
    const isSvgRoot = tagName === 'svg'
    if (tagName && !insideSvg && !NON_VISUAL_HTML_TAGS.has(tagName)) {
      const startTag = node.sourceCodeLocation?.startTag
      if (startTag && startTag.startLine === targetLine && startTag.startCol === targetCol) {
        matchNode = node
        return
      }
    }
    const nextInsideSvg = insideSvg || isSvgRoot
    for (const child of node.childNodes ?? []) {
      visit(child, nextInsideSvg)
      if (matchNode) return
    }
  }
  visit(doc, false)

  if (!matchNode) return null
  const matched = matchNode as Parse5NodeLike
  const startTag = matched.sourceCodeLocation?.startTag
  const endTag = matched.sourceCodeLocation?.endTag
  if (!startTag || !endTag) return null

  const attrs = new Map<string, string>()
  for (const attr of matched.attrs ?? []) {
    attrs.set(attr.name.toLowerCase(), attr.value)
  }
  const isDynamic =
    attrs.get('data-el-kind') === 'dynamic' || attrs.get('data-fly-text-dynamic') === 'true'
  const hasElementChildren = (matched.childNodes ?? []).some((c) => Boolean(c.tagName))

  return {
    tagName: (matched.tagName ?? '').toLowerCase(),
    innerStart: startTag.endOffset,
    innerEnd: endTag.startOffset,
    isDynamic,
    hasElementChildren,
  }
}
