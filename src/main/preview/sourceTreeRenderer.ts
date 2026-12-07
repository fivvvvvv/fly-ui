import { readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { PlaceholderTokensInput } from '../assets/vectorPlaceholder'
import { collectArtboardRelativeFiles } from './artifactDetector'
import { injectPreviewBridge } from './flyPreviewBridge'

const MAX_FILE_PREVIEW_BYTES = 128 * 1024

const CODE_KEYWORDS = new Set([
  'import',
  'export',
  'from',
  'struct',
  'class',
  'enum',
  'protocol',
  'extension',
  'func',
  'fun',
  'fn',
  'def',
  'void',
  'var',
  'let',
  'const',
  'val',
  'final',
  'static',
  'public',
  'private',
  'internal',
  'override',
  'async',
  'await',
  'return',
  'if',
  'else',
  'for',
  'while',
  'switch',
  'case',
  'break',
  'some',
  'true',
  'false',
  'null',
  'nil',
])

interface RenderedSourceFile {
  relPath: string
  ext: string
  sizeBytes: number
  isMarkdown: boolean
  highlightedHtml: string
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function highlightCodeLine(rawLine: string): string {
  const tokenRegex =
    /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
  let out = ''
  let lastIndex = 0
  for (let m = tokenRegex.exec(rawLine); m !== null; m = tokenRegex.exec(rawLine)) {
    if (m.index > lastIndex) {
      out += escapeHtml(rawLine.slice(lastIndex, m.index))
    }
    const tok = m[0]
    if (tok.startsWith('//') || tok.startsWith('#')) {
      out += `<span class="tok-comment">${escapeHtml(tok)}</span>`
    } else if (tok.startsWith('"') || tok.startsWith("'")) {
      out += `<span class="tok-string">${escapeHtml(tok)}</span>`
    } else if (/^\d/.test(tok)) {
      out += `<span class="tok-number">${escapeHtml(tok)}</span>`
    } else if (CODE_KEYWORDS.has(tok)) {
      out += `<span class="tok-keyword">${escapeHtml(tok)}</span>`
    } else if (/^[A-Z]/.test(tok)) {
      out += `<span class="tok-type">${escapeHtml(tok)}</span>`
    } else {
      out += escapeHtml(tok)
    }
    lastIndex = m.index + tok.length
  }
  if (lastIndex < rawLine.length) {
    out += escapeHtml(rawLine.slice(lastIndex))
  }
  return out || ' '
}

function renderCodeLinesHtml(source: string): string {
  const lines = source.split(/\r?\n/)
  const rows = lines.map((line, idx) => {
    const num = idx + 1
    return `<div class="code-line"><span class="line-no">${num}</span><span class="line-code">${highlightCodeLine(line)}</span></div>`
  })
  return `<div class="code-block">${rows.join('')}</div>`
}

function renderInlineMarkdown(text: string): string {
  const escaped = escapeHtml(text)
  return escaped
    .replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
}

function renderMarkdownHtml(source: string): string {
  const lines = source.split(/\r?\n/)
  const blocks: string[] = []
  let inCodeFence = false
  let fenceLines: string[] = []

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCodeFence) {
        blocks.push(renderCodeLinesHtml(fenceLines.join('\n')))
        fenceLines = []
        inCodeFence = false
      } else {
        inCodeFence = true
      }
      continue
    }
    if (inCodeFence) {
      fenceLines.push(line)
      continue
    }
    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(line)
    if (headingMatch) {
      const level = headingMatch[1].length
      blocks.push(`<h${level} class="md-h">${renderInlineMarkdown(headingMatch[2])}</h${level}>`)
      continue
    }
    if (/^[-*]\s+/.test(line)) {
      blocks.push(`<div class="md-li">• ${renderInlineMarkdown(line.replace(/^[-*]\s+/, ''))}</div>`)
      continue
    }
    if (/^>\s+/.test(line)) {
      blocks.push(`<blockquote class="md-quote">${renderInlineMarkdown(line.replace(/^>\s+/, ''))}</blockquote>`)
      continue
    }
    if (!line.trim()) {
      blocks.push('<div class="md-spacer"></div>')
      continue
    }
    blocks.push(`<p class="md-p">${renderInlineMarkdown(line)}</p>`)
  }

  if (inCodeFence && fenceLines.length > 0) {
    blocks.push(renderCodeLinesHtml(fenceLines.join('\n')))
  }
  return `<div class="md-doc">${blocks.join('')}</div>`
}

function readSourceFiles(artboardDir?: string): RenderedSourceFile[] {
  if (!artboardDir) return []
  const relFiles = collectArtboardRelativeFiles(artboardDir)
  return relFiles.map((relPath) => {
    const fullPath = join(artboardDir, relPath)
    const sizeBytes = statSync(fullPath).size
    const ext = extname(relPath).toLowerCase()
    const isMarkdown = ext === '.md' || ext === '.mdx'

    let rawText: string
    if (sizeBytes > MAX_FILE_PREVIEW_BYTES) {
      rawText = `// File truncated for preview (${sizeBytes} bytes > ${MAX_FILE_PREVIEW_BYTES} bytes)\n`
    } else {
      const buf = readFileSync(fullPath)
      const hasNull = buf.includes(0)
      rawText = hasNull ? `// Binary file (${sizeBytes} bytes)` : buf.toString('utf8')
    }

    const highlightedHtml = isMarkdown ? renderMarkdownHtml(rawText) : renderCodeLinesHtml(rawText)
    return {
      relPath,
      ext: ext || 'file',
      sizeBytes,
      isMarkdown,
      highlightedHtml,
    }
  })
}

export function renderSourceTreeHtml(params: {
  artboardId: string
  artboardDir?: string
  tokens: PlaceholderTokensInput
}): string {
  const files = readSourceFiles(params.artboardDir)
  const treeItems =
    files.length > 0
      ? files
          .map(
            (f, idx) =>
              `<button type="button" class="tree-item${idx === 0 ? ' active' : ''}" data-fly-interactive="true" data-file-idx="${idx}" title="${escapeHtml(f.relPath)}"><span class="tree-path">${escapeHtml(f.relPath)}</span><span class="tree-size">${f.sizeBytes}B</span></button>`,
          )
          .join('')
      : '<div class="tree-empty">No files</div>'

  const panels =
    files.length > 0
      ? files
          .map(
            (f, idx) =>
              `<section class="file-panel${idx === 0 ? ' active' : ''}" data-panel-idx="${idx}"><div class="panel-head"><span class="panel-path">${escapeHtml(f.relPath)}</span><span class="panel-ext">${escapeHtml(f.ext)}</span></div><div class="panel-body">${f.highlightedHtml}</div></section>`,
          )
          .join('')
      : '<section class="file-panel active"><div class="panel-body"><p class="md-p">Empty source tree</p></div></section>'

  const doc = `<!DOCTYPE html>
<html lang="en" data-fly-source-tree="true">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Source Tree Preview</title>
  <style>
    :root {
      --proj-accent: ${params.tokens.accent};
      --proj-radius: ${params.tokens.radius}px;
      --proj-font: ${params.tokens.fontFamily};
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; background: #0d1117; color: #e6edf3; font-family: var(--proj-font), -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 12px; }
    .shell { display: grid; grid-template-columns: 168px 1fr; height: 100%; overflow: hidden; }
    .sidebar { border-right: 1px solid rgba(255,255,255,0.08); background: #0a0e13; padding: 10px 8px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
    .sidebar-title { font-size: 10px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: #7d8590; padding: 2px 6px 6px; }
    .tree-item { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; text-align: left; border: 1px solid transparent; background: transparent; color: #c9d1d9; border-radius: 6px; padding: 6px 8px; cursor: pointer; font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .tree-item:hover { background: rgba(255,255,255,0.05); }
    .tree-item.active { background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.12); color: #ffffff; }
    .tree-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tree-size { font-size: 10px; color: #7d8590; flex-shrink: 0; }
    .viewer { overflow: hidden; display: flex; flex-direction: column; min-width: 0; }
    .file-panel { display: none; flex-direction: column; height: 100%; }
    .file-panel.active { display: flex; }
    .panel-head { display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid rgba(255,255,255,0.08); background: #10151c; font-family: ui-monospace, Menlo, monospace; font-size: 11px; }
    .panel-path { color: #e6edf3; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .panel-ext { font-size: 10px; padding: 2px 6px; border-radius: 4px; background: rgba(255,255,255,0.06); color: #9ca3af; }
    .panel-body { flex: 1; overflow: auto; padding: 10px 12px; }
    .code-block { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 1.55; }
    .code-line { display: flex; gap: 10px; white-space: pre; }
    .line-no { width: 28px; text-align: right; color: #525866; user-select: none; flex-shrink: 0; }
    .line-code { color: #e6edf3; }
    .tok-keyword { color: #ff7b72; font-weight: 500; }
    .tok-string { color: #a5d6ff; }
    .tok-comment { color: #8b949e; font-style: italic; }
    .tok-number { color: #79c0ff; }
    .tok-type { color: #ffa657; }
    .md-doc { line-height: 1.6; color: #e6edf3; }
    .md-h { margin: 8px 0 6px; font-weight: 600; color: #ffffff; }
    .md-p { margin: 4px 0; color: #c9d1d9; }
    .md-li { margin: 3px 0 3px 8px; color: #c9d1d9; }
    .md-quote { margin: 6px 0; padding: 4px 10px; border-left: 2px solid var(--proj-accent); color: #9ca3af; background: rgba(255,255,255,0.03); }
    .md-inline-code { font-family: ui-monospace, Menlo, monospace; font-size: 11px; padding: 1px 5px; border-radius: 4px; background: rgba(255,255,255,0.08); color: #a5d6ff; }
    .md-spacer { height: 6px; }
  </style>
</head>
<body>
  <div class="shell">
    <aside class="sidebar">
      <div class="sidebar-title">Files (${files.length})</div>
      ${treeItems}
    </aside>
    <main class="viewer">${panels}</main>
  </div>
  <script>
    (function () {
      var buttons = document.querySelectorAll('[data-file-idx]');
      var panels = document.querySelectorAll('[data-panel-idx]');
      buttons.forEach(function (btn) {
        btn.addEventListener('click', function () {
          var idx = btn.getAttribute('data-file-idx');
          buttons.forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-file-idx') === idx); });
          panels.forEach(function (p) { p.classList.toggle('active', p.getAttribute('data-panel-idx') === idx); });
        });
      });
    })();
  </script>
</body>
</html>`
  return injectPreviewBridge(doc, params.artboardId)
}
