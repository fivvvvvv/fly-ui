import { existsSync, readFileSync, statSync } from 'node:fs'
import { parse as parseBabel } from '@babel/parser'
import traverseImport, { type NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import type {
  ArtifactTier,
  BoxSideSpacing,
  ElementPatchValues,
  PatchElementResult,
} from '@shared/types/domain'
import MagicString from 'magic-string'
import { parse as parseHtml } from 'parse5'
import { getAllowedImageMimeType, hasTraversalSegment } from '../assets/assetValidation'
import { writeFileAtomic } from '../storage/casSnapshotStore'
import { escapeHtml, escapeHtmlText } from '../utils/cssTokenStyles'
import { parseSourceLocator, resolveConfinedArtboardSourceFile } from './sourceContextReader'
import {
  hasTailwindUtilityClasses,
  mergeTailwindClasses,
  SHADOW_PRESET_CSS,
} from './tailwindMerger'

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

interface Parse5AttrLocation {
  startLine: number
  startCol: number
  endLine: number
  endCol: number
  startOffset: number
  endOffset: number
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
    attrs?: Record<string, Parse5AttrLocation>
  }
  endTag?: {
    startOffset: number
    endOffset: number
  }
}

interface Parse5NodeLike {
  nodeName?: string
  tagName?: string
  value?: string
  attrs?: Array<{ name: string; value: string }>
  childNodes?: Parse5NodeLike[]
  sourceCodeLocation?: Parse5Location
}

export interface DirectPatchParams {
  artboardDir: string
  fallbackHtml?: string
  artifactTier: ArtifactTier
  loc: string
  patch: ElementPatchValues
  writeToDisk?: boolean
}

function hasStylePatch(patch: ElementPatchValues): boolean {
  return (
    patch.color !== undefined ||
    patch.backgroundColor !== undefined ||
    patch.fontFamily !== undefined ||
    patch.fontWeight !== undefined ||
    patch.fontSize !== undefined ||
    patch.padding !== undefined ||
    patch.margin !== undefined ||
    patch.borderRadius !== undefined ||
    patch.boxShadow !== undefined ||
    patch.borderWidth !== undefined ||
    patch.borderColor !== undefined
  )
}

/**
 * Normalize and validate an image source patch to a clean `./assets/<fileName>` path.
 */
export function normalizeRelativeImageAssetSrc(rawSrc: string): string | null {
  const trimmed = rawSrc.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\') || hasTraversalSegment(trimmed)) {
    return null
  }
  const stripped = trimmed.replace(/^\.\//, '')
  if (!stripped.startsWith('assets/')) {
    return null
  }
  const fileName = stripped.slice('assets/'.length)
  if (!fileName || fileName.includes('/') || !getAllowedImageMimeType(fileName)) {
    return null
  }
  return `./assets/${fileName}`
}

function sanitizeInlineCssValue(raw: string): string {
  return raw.replace(/[<>{};\\\r\n\0]/g, '').trim()
}

function applyBoxSideInlineStyle(
  styleMap: Map<string, string>,
  prop: 'padding' | 'margin',
  value: number | BoxSideSpacing,
): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const px = `${Math.max(0, Math.round(value))}px`
    styleMap.delete(`${prop}-top`)
    styleMap.delete(`${prop}-right`)
    styleMap.delete(`${prop}-bottom`)
    styleMap.delete(`${prop}-left`)
    styleMap.set(prop, px)
    return
  }
  if (typeof value === 'object' && value !== null) {
    if (typeof value.top === 'number' && Number.isFinite(value.top)) {
      styleMap.set(`${prop}-top`, `${Math.max(0, Math.round(value.top))}px`)
    }
    if (typeof value.right === 'number' && Number.isFinite(value.right)) {
      styleMap.set(`${prop}-right`, `${Math.max(0, Math.round(value.right))}px`)
    }
    if (typeof value.bottom === 'number' && Number.isFinite(value.bottom)) {
      styleMap.set(`${prop}-bottom`, `${Math.max(0, Math.round(value.bottom))}px`)
    }
    if (typeof value.left === 'number' && Number.isFinite(value.left)) {
      styleMap.set(`${prop}-left`, `${Math.max(0, Math.round(value.left))}px`)
    }
  }
}

export function mergeInlineStyleDeclarations(
  existingStyle: string,
  patch: ElementPatchValues,
): string {
  const styleMap = new Map<string, string>()
  for (const decl of existingStyle.split(';')) {
    const colonIdx = decl.indexOf(':')
    if (colonIdx === -1) continue
    const key = decl.slice(0, colonIdx).trim().toLowerCase()
    const val = decl.slice(colonIdx + 1).trim()
    if (key && val) {
      styleMap.set(key, val)
    }
  }

  if (patch.color !== undefined) {
    const safe = sanitizeInlineCssValue(patch.color)
    if (safe) styleMap.set('color', safe)
  }
  if (patch.backgroundColor !== undefined) {
    const safe = sanitizeInlineCssValue(patch.backgroundColor)
    if (safe) styleMap.set('background-color', safe)
  }
  if (patch.fontFamily !== undefined) {
    const safe = sanitizeInlineCssValue(patch.fontFamily)
    if (safe) styleMap.set('font-family', safe)
  }
  if (patch.fontWeight !== undefined) {
    const safe = sanitizeInlineCssValue(String(patch.fontWeight))
    if (safe) styleMap.set('font-weight', safe)
  }
  if (typeof patch.fontSize === 'number' && Number.isFinite(patch.fontSize)) {
    styleMap.set('font-size', `${Math.max(8, Math.round(patch.fontSize))}px`)
  }
  if (patch.padding !== undefined) {
    applyBoxSideInlineStyle(styleMap, 'padding', patch.padding)
  }
  if (patch.margin !== undefined) {
    applyBoxSideInlineStyle(styleMap, 'margin', patch.margin)
  }
  if (typeof patch.borderRadius === 'number' && Number.isFinite(patch.borderRadius)) {
    styleMap.set('border-radius', `${Math.max(0, Math.round(patch.borderRadius))}px`)
  }
  if (patch.boxShadow !== undefined) {
    const lower = patch.boxShadow.trim().toLowerCase()
    if (lower === 'none' || lower === 'sm' || lower === 'md' || lower === 'lg') {
      styleMap.set('box-shadow', SHADOW_PRESET_CSS[lower])
    } else {
      const safe = sanitizeInlineCssValue(patch.boxShadow)
      if (safe) styleMap.set('box-shadow', safe)
    }
  }
  if (typeof patch.borderWidth === 'number' && Number.isFinite(patch.borderWidth)) {
    const px = Math.max(0, Math.round(patch.borderWidth))
    styleMap.set('border-width', `${px}px`)
    if (px > 0 && !styleMap.has('border-style')) {
      styleMap.set('border-style', 'solid')
    } else if (px === 0) {
      styleMap.set('border-style', 'none')
    }
  }
  if (patch.borderColor !== undefined) {
    const safe = sanitizeInlineCssValue(patch.borderColor)
    if (safe) {
      styleMap.set('border-color', safe)
      if (!styleMap.has('border-style')) {
        styleMap.set('border-style', 'solid')
      }
    }
  }

  return [...styleMap.entries()].map(([k, v]) => `${k}: ${v}`).join('; ')
}

function getHtmlAttrMap(node: Parse5NodeLike): Map<string, string> {
  const map = new Map<string, string>()
  for (const attr of node.attrs ?? []) {
    map.set(attr.name.toLowerCase(), attr.value)
  }
  return map
}

function findEditableTextSpanChild(node: Parse5NodeLike): Parse5NodeLike | null {
  for (const child of node.childNodes ?? []) {
    if (!child.tagName) continue
    const cls = getHtmlAttrMap(child).get('class') ?? ''
    if (child.tagName.toLowerCase() === 'span' && /\beditable-text\b/.test(cls)) {
      return child
    }
  }
  return null
}

function findHtmlVisualNodeByLocOrIndex(
  doc: Parse5NodeLike,
  opts: {
    targetLine?: number
    targetCol?: number
    legacyLoc?: string
    targetOrdinal?: number
  },
): { node: Parse5NodeLike; ordinal: number } | null {
  let ordinal = 0
  let exactLocMatch: { node: Parse5NodeLike; ordinal: number } | null = null
  let lineFallbackMatch: { node: Parse5NodeLike; ordinal: number } | null = null

  const visit = (node: Parse5NodeLike, insideSvg: boolean): void => {
    const tagName = (node.tagName ?? '').toLowerCase()
    const isSvgRoot = tagName === 'svg'
    if (tagName && !insideSvg && !NON_VISUAL_HTML_TAGS.has(tagName)) {
      const currentOrdinal = ordinal
      ordinal += 1
      const attrMap = getHtmlAttrMap(node)
      if (!attrMap.has('data-fly-bridge') && !attrMap.has('data-fly-bridge-style')) {
        if (opts.targetOrdinal !== undefined && currentOrdinal === opts.targetOrdinal) {
          exactLocMatch = { node, ordinal: currentOrdinal }
          return
        }
        if (opts.legacyLoc && attrMap.get('data-fly-loc') === opts.legacyLoc) {
          exactLocMatch = { node, ordinal: currentOrdinal }
          return
        }
        const startTag = node.sourceCodeLocation?.startTag
        if (startTag && opts.targetLine !== undefined && startTag.startLine === opts.targetLine) {
          if (opts.targetCol === undefined) {
            if (!lineFallbackMatch) {
              lineFallbackMatch = { node, ordinal: currentOrdinal }
            }
          } else if (startTag.startCol === opts.targetCol) {
            exactLocMatch = { node, ordinal: currentOrdinal }
            return
          }
        }
      }
    }
    if (exactLocMatch) return
    const nextInsideSvg = insideSvg || isSvgRoot
    for (const child of node.childNodes ?? []) {
      visit(child, nextInsideSvg)
      if (exactLocMatch) return
    }
  }

  visit(doc, false)
  return exactLocMatch ?? lineFallbackMatch
}

/**
 * Apply a format-preserving AST patch to an HTML string in memory (also used by `PreviewEngine`).
 */
export function patchHtmlSourceString(params: {
  html: string
  relPath: string
  loc: string
  patch: ElementPatchValues
}): PatchElementResult {
  const { html, relPath, loc, patch } = params
  const parsedLoc = parseSourceLocator(loc)

  let doc: Parse5NodeLike
  try {
    doc = parseHtml(html, { sourceCodeLocationInfo: true }) as unknown as Parse5NodeLike
  } catch {
    return {
      ok: false,
      relPath,
      beforeContent: html,
      afterContent: html,
      blockedReason: 'Failed to parse HTML source',
      code: 'PARSE_ERROR',
    }
  }

  const found = findHtmlVisualNodeByLocOrIndex(doc, {
    targetLine: parsedLoc?.line,
    targetCol: parsedLoc?.col,
    legacyLoc: loc,
  })
  if (!found) {
    return {
      ok: false,
      relPath,
      beforeContent: html,
      afterContent: html,
      blockedReason: 'Target element not found in HTML source',
      code: 'NOT_FOUND',
    }
  }

  const { node, ordinal } = found
  const startTag = node.sourceCodeLocation?.startTag
  if (!startTag) {
    return {
      ok: false,
      relPath,
      beforeContent: html,
      afterContent: html,
      blockedReason: 'Missing source location for target HTML node',
      code: 'NOT_FOUND',
    }
  }

  const attrs = getHtmlAttrMap(node)
  const tagName = (node.tagName ?? '').toLowerCase()
  const isTextDynamic =
    attrs.get('data-el-kind') === 'dynamic' || attrs.get('data-fly-text-dynamic') === 'true'
  const isClassDynamic = attrs.get('data-fly-class-dynamic') === 'true'
  const isSrcDynamic = attrs.get('data-fly-src-dynamic') === 'true'

  if (patch.text !== undefined && isTextDynamic) {
    return {
      ok: false,
      relPath,
      beforeContent: html,
      afterContent: html,
      blockedReason: 'Dynamic text node is protected by Dynamic Guard',
      code: 'DYNAMIC_GUARD_TEXT',
    }
  }
  if (hasStylePatch(patch) && isClassDynamic) {
    return {
      ok: false,
      relPath,
      beforeContent: html,
      afterContent: html,
      blockedReason: 'Dynamic class expression is protected by Dynamic Guard',
      code: 'DYNAMIC_GUARD_CLASS',
    }
  }
  if (patch.imageSrc !== undefined && isSrcDynamic) {
    return {
      ok: false,
      relPath,
      beforeContent: html,
      afterContent: html,
      blockedReason: 'Dynamic image source is protected by Dynamic Guard',
      code: 'DYNAMIC_GUARD_SRC',
    }
  }

  let normalizedImgSrc: string | undefined
  if (patch.imageSrc !== undefined) {
    if (tagName !== 'img') {
      return {
        ok: false,
        relPath,
        beforeContent: html,
        afterContent: html,
        blockedReason: 'imageSrc can only be applied to <img> elements',
        code: 'INVALID_TARGET_TAG',
      }
    }
    const clean = normalizeRelativeImageAssetSrc(patch.imageSrc)
    if (!clean) {
      return {
        ok: false,
        relPath,
        beforeContent: html,
        afterContent: html,
        blockedReason: 'Image path must resolve to a valid ./assets/<fileName> image',
        code: 'INVALID_ASSET_SRC',
      }
    }
    normalizedImgSrc = clean
  }

  const s = new MagicString(html)
  const newStartTagAttrs: string[] = []
  const attrLocs = startTag.attrs ?? {}

  if (hasStylePatch(patch)) {
    const currentClass = attrs.get('class') ?? ''
    if (hasTailwindUtilityClasses(currentClass)) {
      const mergedClass = mergeTailwindClasses(currentClass, patch)
      const classLoc = attrLocs.class
      if (classLoc) {
        s.overwrite(classLoc.startOffset, classLoc.endOffset, `class="${escapeHtml(mergedClass)}"`)
      } else {
        newStartTagAttrs.push(`class="${escapeHtml(mergedClass)}"`)
      }
    } else {
      const existingStyle = attrs.get('style') ?? ''
      const mergedStyle = mergeInlineStyleDeclarations(existingStyle, patch)
      if (mergedStyle) {
        const styleLoc = attrLocs.style
        if (styleLoc) {
          s.overwrite(styleLoc.startOffset, styleLoc.endOffset, `style="${escapeHtml(mergedStyle)}"`)
        } else {
          newStartTagAttrs.push(`style="${escapeHtml(mergedStyle)}"`)
        }
      }
    }
  }

  if (normalizedImgSrc !== undefined) {
    const srcLoc = attrLocs.src
    if (srcLoc) {
      s.overwrite(srcLoc.startOffset, srcLoc.endOffset, `src="${escapeHtml(normalizedImgSrc)}"`)
    } else {
      newStartTagAttrs.push(`src="${escapeHtml(normalizedImgSrc)}"`)
    }
  }

  if (newStartTagAttrs.length > 0) {
    const isSelfClosing = html[startTag.endOffset - 2] === '/'
    const insertAt = isSelfClosing ? startTag.endOffset - 2 : startTag.endOffset - 1
    const prevChar = html[insertAt - 1] ?? ''
    const needsLeadingSpace = !/\s/.test(prevChar)
    const needsTrailingSpace = isSelfClosing
    s.appendLeft(
      insertAt,
      `${needsLeadingSpace ? ' ' : ''}${newStartTagAttrs.join(' ')}${needsTrailingSpace ? ' ' : ''}`,
    )
  }

  if (patch.text !== undefined) {
    const escaped = escapeHtmlText(patch.text)
    const editableChild = findEditableTextSpanChild(node)
    if (editableChild?.sourceCodeLocation?.startTag && editableChild.sourceCodeLocation.endTag) {
      s.overwrite(
        editableChild.sourceCodeLocation.startTag.endOffset,
        editableChild.sourceCodeLocation.endTag.startOffset,
        escaped,
      )
    } else {
      const endTag = node.sourceCodeLocation?.endTag
      if (!endTag) {
        return {
          ok: false,
          relPath,
          beforeContent: html,
          afterContent: html,
          blockedReason: 'Void element cannot contain text',
          code: 'NON_TEXT_CONTAINER',
        }
      }
      const elementChildren = (node.childNodes ?? []).filter((c) => Boolean(c.tagName))
      if (elementChildren.length === 0) {
        s.overwrite(startTag.endOffset, endTag.startOffset, escaped)
      } else {
        const textChildren = (node.childNodes ?? []).filter(
          (c) =>
            c.nodeName === '#text' &&
            typeof c.value === 'string' &&
            c.value.trim().length > 0 &&
            c.sourceCodeLocation !== undefined,
        )
        if (textChildren.length === 1 && textChildren[0].sourceCodeLocation) {
          const textNode = textChildren[0]
          const rawVal = textNode.value ?? ''
          const leadingSpace = /^\s/.test(rawVal) ? ' ' : ''
          const trailingSpace = /\s$/.test(rawVal) ? ' ' : ''
          s.overwrite(
            textNode.sourceCodeLocation!.startOffset,
            textNode.sourceCodeLocation!.endOffset,
            `${leadingSpace}${escaped}${trailingSpace}`,
          )
        } else {
          return {
            ok: false,
            relPath,
            beforeContent: html,
            afterContent: html,
            blockedReason: 'Container element has nested child elements',
            code: 'NON_TEXT_CONTAINER',
          }
        }
      }
    }
  }

  const afterContent = s.toString()
  let nextLoc = loc
  try {
    const reparsed = parseHtml(afterContent, { sourceCodeLocationInfo: true }) as unknown as Parse5NodeLike
    const reFound = findHtmlVisualNodeByLocOrIndex(reparsed, { targetOrdinal: ordinal })
    const reStart = reFound?.node.sourceCodeLocation?.startTag
    if (reStart && !attrs.has('data-fly-loc')) {
      nextLoc = `${relPath}:${reStart.startLine}:${reStart.startCol}`
    } else if (reFound && attrs.has('data-fly-loc')) {
      nextLoc = getHtmlAttrMap(reFound.node).get('data-fly-loc') ?? loc
    }
  } catch {
    nextLoc = loc
  }

  return {
    ok: true,
    nextLoc,
    relPath,
    beforeContent: html,
    afterContent,
  }
}

function isStaticJsxExpression(expr: t.Expression | t.JSXEmptyExpression): boolean {
  if (t.isJSXEmptyExpression(expr)) return true
  if (t.isStringLiteral(expr) || t.isNumericLiteral(expr) || t.isBooleanLiteral(expr)) return true
  if (t.isTemplateLiteral(expr) && expr.expressions.length === 0) return true
  return false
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

function getJsxAttrMap(opening: t.JSXOpeningElement): Map<string, t.JSXAttribute> {
  const map = new Map<string, t.JSXAttribute>()
  for (const attr of opening.attributes) {
    if (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name)) {
      map.set(attr.name.name, attr)
    }
  }
  return map
}

function getJsxStaticAttrString(attr: t.JSXAttribute | undefined): {
  value?: string
  isDynamic: boolean
} {
  if (!attr || !attr.value) return { value: undefined, isDynamic: false }
  if (t.isStringLiteral(attr.value)) return { value: attr.value.value, isDynamic: false }
  if (t.isJSXExpressionContainer(attr.value)) {
    const expr = attr.value.expression
    if (t.isStringLiteral(expr)) return { value: expr.value, isDynamic: false }
    if (t.isTemplateLiteral(expr) && expr.expressions.length === 0) {
      return { value: expr.quasis.map((q) => q.value.cooked ?? '').join(''), isDynamic: false }
    }
    if (isStaticJsxExpression(expr)) {
      return { value: undefined, isDynamic: false }
    }
    return { value: undefined, isDynamic: true }
  }
  return { value: undefined, isDynamic: true }
}

function findEditableTextSpanJsxChild(el: t.JSXElement): t.JSXElement | null {
  for (const child of el.children) {
    if (!t.isJSXElement(child)) continue
    const name = child.openingElement.name
    if (!t.isJSXIdentifier(name) || name.name !== 'span') continue
    const cls = getJsxStaticAttrString(getJsxAttrMap(child.openingElement).get('className')).value ?? ''
    if (/\beditable-text\b/.test(cls)) {
      return child
    }
  }
  return null
}

function findJsxElementByLocOrOrdinal(
  ast: t.File,
  opts: { targetLine?: number; targetCol?: number; targetOrdinal?: number },
): { path: NodePath<t.JSXElement>; ordinal: number } | null {
  let ordinal = 0
  let exactMatch: { path: NodePath<t.JSXElement>; ordinal: number } | null = null
  let lineFallback: { path: NodePath<t.JSXElement>; ordinal: number } | null = null

  traverse(ast, {
    JSXElement(path) {
      if (exactMatch) {
        path.stop()
        return
      }
      const opening = path.node.openingElement
      if (!t.isJSXIdentifier(opening.name) || !/^[a-z]/.test(opening.name.name)) {
        return
      }
      if (isInsideSvgJsx(path)) {
        return
      }
      const openLoc = opening.loc
      if (!openLoc) return

      const currentOrdinal = ordinal
      ordinal += 1

      if (opts.targetOrdinal !== undefined && currentOrdinal === opts.targetOrdinal) {
        exactMatch = { path, ordinal: currentOrdinal }
        path.stop()
        return
      }

      const startLine = openLoc.start.line
      const startCol = openLoc.start.column + 1
      if (opts.targetLine !== undefined && startLine === opts.targetLine) {
        if (opts.targetCol === undefined) {
          if (!lineFallback) {
            lineFallback = { path, ordinal: currentOrdinal }
          }
        } else if (startCol === opts.targetCol || startCol - 1 === opts.targetCol) {
          exactMatch = { path, ordinal: currentOrdinal }
          path.stop()
          return
        }
      }
    },
  })

  return exactMatch ?? lineFallback
}

function formatJsxTextReplacement(text: string): string {
  if (/[{}<>]/.test(text)) {
    return `{${JSON.stringify(text)}}`
  }
  return text
}

/**
 * Apply a format-preserving AST patch to a TSX/JSX source string in memory.
 */
export function patchJsxSourceString(params: {
  code: string
  relPath: string
  loc: string
  patch: ElementPatchValues
}): PatchElementResult {
  const { code, relPath, loc, patch } = params
  const parsedLoc = parseSourceLocator(loc)
  if (!parsedLoc) {
    return {
      ok: false,
      relPath,
      beforeContent: code,
      afterContent: code,
      blockedReason: 'Invalid Source Locator format',
      code: 'INVALID_LOC',
    }
  }

  let ast: t.File
  try {
    ast = parseBabel(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: false,
    })
  } catch {
    return {
      ok: false,
      relPath,
      beforeContent: code,
      afterContent: code,
      blockedReason: 'Failed to parse TSX/JSX source',
      code: 'PARSE_ERROR',
    }
  }

  const found = findJsxElementByLocOrOrdinal(ast, {
    targetLine: parsedLoc.line,
    targetCol: parsedLoc.col,
  })
  if (!found) {
    return {
      ok: false,
      relPath,
      beforeContent: code,
      afterContent: code,
      blockedReason: 'Target JSX element not found at locator',
      code: 'NOT_FOUND',
    }
  }

  const { path, ordinal } = found
  const opening = path.node.openingElement
  const tagName = t.isJSXIdentifier(opening.name) ? opening.name.name.toLowerCase() : ''
  const attrMap = getJsxAttrMap(opening)

  const legacyTextDyn = getJsxStaticAttrString(attrMap.get('data-el-kind')).value === 'dynamic'
  let textDynamic = legacyTextDyn
  for (const child of path.node.children) {
    if (!t.isJSXExpressionContainer(child)) continue
    if (isStaticJsxExpression(child.expression)) continue
    if (containsJsxNode(child.expression)) continue
    textDynamic = true
    break
  }

  const classAttr = attrMap.get('className') ?? attrMap.get('class')
  const classParsed = getJsxStaticAttrString(classAttr)
  const srcAttr = attrMap.get('src')
  const srcParsed = getJsxStaticAttrString(srcAttr)

  if (patch.text !== undefined && textDynamic) {
    return {
      ok: false,
      relPath,
      beforeContent: code,
      afterContent: code,
      blockedReason: 'Dynamic JSX text expression is protected by Dynamic Guard',
      code: 'DYNAMIC_GUARD_TEXT',
    }
  }
  if (hasStylePatch(patch) && classParsed.isDynamic) {
    return {
      ok: false,
      relPath,
      beforeContent: code,
      afterContent: code,
      blockedReason: 'Dynamic JSX className expression is protected by Dynamic Guard',
      code: 'DYNAMIC_GUARD_CLASS',
    }
  }
  if (patch.imageSrc !== undefined && srcParsed.isDynamic) {
    return {
      ok: false,
      relPath,
      beforeContent: code,
      afterContent: code,
      blockedReason: 'Dynamic JSX image src expression is protected by Dynamic Guard',
      code: 'DYNAMIC_GUARD_SRC',
    }
  }

  let normalizedImgSrc: string | undefined
  if (patch.imageSrc !== undefined) {
    if (tagName !== 'img') {
      return {
        ok: false,
        relPath,
        beforeContent: code,
        afterContent: code,
        blockedReason: 'imageSrc can only be applied to <img> elements',
        code: 'INVALID_TARGET_TAG',
      }
    }
    const clean = normalizeRelativeImageAssetSrc(patch.imageSrc)
    if (!clean) {
      return {
        ok: false,
        relPath,
        beforeContent: code,
        afterContent: code,
        blockedReason: 'Image path must resolve to a valid ./assets/<fileName> image',
        code: 'INVALID_ASSET_SRC',
      }
    }
    normalizedImgSrc = clean
  }

  const s = new MagicString(code)
  const newOpeningAttrs: string[] = []

  if (hasStylePatch(patch)) {
    const currentClass = classParsed.value ?? ''
    const mergedClass = mergeTailwindClasses(currentClass, patch)
    if (classAttr?.value && classAttr.value.start != null && classAttr.value.end != null) {
      s.overwrite(classAttr.value.start, classAttr.value.end, JSON.stringify(mergedClass))
    } else if (classAttr && classAttr.start != null && classAttr.end != null) {
      s.overwrite(classAttr.start, classAttr.end, `className=${JSON.stringify(mergedClass)}`)
    } else {
      newOpeningAttrs.push(`className=${JSON.stringify(mergedClass)}`)
    }
  }

  if (normalizedImgSrc !== undefined) {
    if (srcAttr?.value && srcAttr.value.start != null && srcAttr.value.end != null) {
      s.overwrite(srcAttr.value.start, srcAttr.value.end, JSON.stringify(normalizedImgSrc))
    } else if (srcAttr && srcAttr.start != null && srcAttr.end != null) {
      s.overwrite(srcAttr.start, srcAttr.end, `src=${JSON.stringify(normalizedImgSrc)}`)
    } else {
      newOpeningAttrs.push(`src=${JSON.stringify(normalizedImgSrc)}`)
    }
  }

  if (newOpeningAttrs.length > 0 && opening.start != null && opening.end != null) {
    const insertAt = opening.selfClosing ? opening.end - 2 : opening.end - 1
    const prevChar = code[insertAt - 1] ?? ''
    const needsLeadingSpace = !/\s/.test(prevChar)
    const needsTrailingSpace = opening.selfClosing
    s.appendLeft(
      insertAt,
      `${needsLeadingSpace ? ' ' : ''}${newOpeningAttrs.join(' ')}${needsTrailingSpace ? ' ' : ''}`,
    )
  }

  if (patch.text !== undefined) {
    const replacement = formatJsxTextReplacement(patch.text)
    const editableChild = findEditableTextSpanJsxChild(path.node)
    const targetNode = editableChild ?? path.node
    const targetOpen = targetNode.openingElement
    const targetClose = targetNode.closingElement

    if (!targetClose || targetOpen.end == null || targetClose.start == null) {
      return {
        ok: false,
        relPath,
        beforeContent: code,
        afterContent: code,
        blockedReason: 'Self-closing JSX element cannot contain text',
        code: 'NON_TEXT_CONTAINER',
      }
    }

    const jsxChildren = targetNode.children.filter(
      (c) => t.isJSXElement(c) || t.isJSXFragment(c),
    )
    if (jsxChildren.length === 0) {
      s.overwrite(targetOpen.end, targetClose.start, replacement)
    } else {
      const nonEmptyTextChildren = targetNode.children.filter(
        (c): c is t.JSXText =>
          t.isJSXText(c) && c.value.trim().length > 0 && c.start != null && c.end != null,
      )
      if (nonEmptyTextChildren.length === 1) {
        const textNode = nonEmptyTextChildren[0]
        const leading = /^\s/.test(textNode.value) ? ' ' : ''
        const trailing = /\s$/.test(textNode.value) ? ' ' : ''
        s.overwrite(textNode.start!, textNode.end!, `${leading}${replacement}${trailing}`)
      } else {
        return {
          ok: false,
          relPath,
          beforeContent: code,
          afterContent: code,
          blockedReason: 'Container element has nested JSX child elements',
          code: 'NON_TEXT_CONTAINER',
        }
      }
    }
  }

  const afterContent = s.toString()
  let nextLoc = loc
  try {
    const reparsed = parseBabel(afterContent, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: false,
    })
    const reFound = findJsxElementByLocOrOrdinal(reparsed, { targetOrdinal: ordinal })
    const reOpenLoc = reFound?.path.node.openingElement.loc
    if (reOpenLoc) {
      nextLoc = `${relPath}:${reOpenLoc.start.line}:${reOpenLoc.start.column + 1}`
    }
  } catch {
    return {
      ok: false,
      relPath,
      beforeContent: code,
      afterContent: code,
      blockedReason: 'Patched JSX failed syntax verification',
      code: 'SYNTAX_VERIFICATION_FAILED',
    }
  }

  return {
    ok: true,
    nextLoc,
    relPath,
    beforeContent: code,
    afterContent,
  }
}

/**
 * Apply a format-preserving direct AST patch to disk (and return `nextLoc` +
 * byte-level `beforeContent`/`afterContent` for lossless Undo/Redo).
 */
export function applyDirectSourcePatch(params: DirectPatchParams): PatchElementResult {
  if (params.artifactTier === 'source-tree') {
    return {
      ok: false,
      blockedReason: 'Read-only source-tree artboards cannot be directly patched',
      code: 'READ_ONLY_TIER',
    }
  }

  const parsedLoc = parseSourceLocator(params.loc)
  if (!parsedLoc) {
    return {
      ok: false,
      blockedReason: 'Invalid Source Locator format',
      code: 'INVALID_LOC',
    }
  }

  // Legacy static HTML artboards may carry virtual loc prefixes like Hero.tsx:26:6 inside index.html
  const candidateRelPath =
    params.artifactTier === 'static' &&
    !parsedLoc.relPath.toLowerCase().endsWith('.html') &&
    !parsedLoc.relPath.toLowerCase().endsWith('.htm')
      ? 'index.html'
      : parsedLoc.relPath

  const { relPath, filePath } = resolveConfinedArtboardSourceFile(
    params.artboardDir,
    candidateRelPath,
  )

  let beforeContent: string | null = null
  if (existsSync(filePath) && statSync(filePath).isFile()) {
    beforeContent = readFileSync(filePath, 'utf8')
  } else if (relPath === 'index.html' && params.fallbackHtml) {
    beforeContent = params.fallbackHtml
  }

  if (beforeContent === null) {
    return {
      ok: false,
      relPath,
      blockedReason: 'Target source file not found',
      code: 'NOT_FOUND',
    }
  }

  const lower = relPath.toLowerCase()
  let result: PatchElementResult
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    result = patchHtmlSourceString({
      html: beforeContent,
      relPath,
      loc: params.loc,
      patch: params.patch,
    })
  } else if (/\.(?:tsx|jsx)$/i.test(lower)) {
    result = patchJsxSourceString({
      code: beforeContent,
      relPath,
      loc: params.loc,
      patch: params.patch,
    })
  } else {
    return {
      ok: false,
      relPath,
      beforeContent,
      afterContent: beforeContent,
      blockedReason: `Unsupported source file extension for direct patch: ${relPath}`,
      code: 'UNSUPPORTED_FILE',
    }
  }

  if (result.ok && result.afterContent !== undefined && params.writeToDisk !== false) {
    writeFileAtomic(filePath, result.afterContent)
  }

  return result
}

/**
 * Verify that source content being restored via `canvas:restoreSource` parses cleanly
 * for `.tsx`/`.jsx` or `.html`/`.htm` files before writing atomically to disk.
 */
export function verifySourceContentSyntax(relPath: string, content: string): boolean {
  const lower = relPath.toLowerCase()
  if (/\.(?:tsx|jsx)$/i.test(lower)) {
    try {
      parseBabel(content, {
        sourceType: 'module',
        plugins: ['jsx', 'typescript'],
        errorRecovery: false,
      })
      return true
    } catch {
      return false
    }
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    try {
      parseHtml(content)
      return true
    } catch {
      return false
    }
  }
  return true
}
