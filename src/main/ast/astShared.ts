import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'

/** HTML tags that do not render visual layout boxes on the canvas. */
export const NON_VISUAL_HTML_TAGS = new Set([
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

/** Returns true when an AST subtree contains any nested JSX element or fragment. */
export function containsJsxNode(root: t.Node): boolean {
  let found = false
  t.traverseFast(root, (node) => {
    if (t.isJSXElement(node) || t.isJSXFragment(node)) {
      found = true
    }
  })
  return found
}

/** Returns true when a JSX expression container evaluates to a static literal. */
export function isStaticJsxExpression(expr: t.Expression | t.JSXEmptyExpression): boolean {
  if (t.isJSXEmptyExpression(expr)) return true
  if (t.isStringLiteral(expr) || t.isNumericLiteral(expr) || t.isBooleanLiteral(expr)) return true
  if (t.isTemplateLiteral(expr) && expr.expressions.length === 0) return true
  return false
}

/** Returns true when a JSX element sits inside an `<svg>` ancestor. */
export function isInsideSvgJsx(path: NodePath<t.JSXElement>): boolean {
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
