import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const violations = []

function walkFiles(dir, exts) {
  const results = []
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return results
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === 'out' || name === 'dist' || name.startsWith('.')) {
      continue
    }
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      results.push(...walkFiles(full, exts))
    } else if (exts.some((ext) => name.endsWith(ext))) {
      results.push(full)
    }
  }
  return results
}

function addViolation(file, line, rule, message) {
  violations.push(`${relative(REPO_ROOT, file)}:${line} [${rule}] ${message}`)
}

function scanLines(files, callback) {
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    const lines = content.split(/\r?\n/)
    lines.forEach((lineText, idx) => {
      callback(file, idx + 1, lineText, content)
    })
  }
}

const srcFiles = walkFiles(join(REPO_ROOT, 'src'), ['.ts', '.tsx'])
const testFiles = walkFiles(join(REPO_ROOT, 'tests'), ['.ts', '.tsx', '.mjs'])

// 1) Ban deprecated sync safeStorage API outside secretStore.ts compatibility adapter
scanLines(srcFiles, (file, lineNo, text) => {
  if (file.endsWith('src/main/storage/secretStore.ts')) return
  if (text.trimStart().startsWith('//') || text.trimStart().startsWith('*')) return
  if (/\bsafeStorage\.(isEncryptionAvailable|encryptString|decryptString)\s*\(/.test(text)) {
    addViolation(
      file,
      lineNo,
      'no-sync-safestorage',
      'Use async createSafeStorageCipher / safeStorage.*Async instead of deprecated sync API.',
    )
  }
})

// 2) Ban wildcard postMessage(..., '*') in application source code
for (const file of srcFiles) {
  const content = readFileSync(file, 'utf8')
  const wildcardPostMessage = /\.postMessage\s*\([\s\S]{0,400}?,\s*['"]\*['"]\s*\)/g
  let match = wildcardPostMessage.exec(content)
  while (match !== null) {
    const lineNo = content.slice(0, match.index).split(/\r?\n/).length
    addViolation(
      file,
      lineNo,
      'no-wildcard-postmessage',
      'Never use wildcard targetOrigin "*" in postMessage; bind an exact previewOrigin.',
    )
    match = wildcardPostMessage.exec(content)
  }
}

// 3) GLOSSARY.md _Avoid_ term detector across src/ and tests/
const glossaryBanPattern = /变体|画布|输入坞|Input Dock|桌宠|挂件|聊天框|toggle-pet|cmdk_toggle_pet/
scanLines([...srcFiles, ...testFiles], (file, lineNo, text) => {
  const m = glossaryBanPattern.exec(text)
  if (m) {
    addViolation(
      file,
      lineNo,
      'glossary-avoid-term',
      `Forbidden GLOSSARY _Avoid_ term "${m[0]}"; use official GLOSSARY.md term instead.`,
    )
  }
})

// 4) Hardcoded color detector in UI components and workbench.css
const uiCodeFiles = walkFiles(join(REPO_ROOT, 'src/renderer'), ['.ts', '.tsx']).filter(
  (f) => f.includes('/components/') || f.includes('/features/'),
)
const colorWhitelistFiles = new Set([
  'src/renderer/features/composer/StudioCompanion.tsx',
  'src/renderer/features/design-flow/LeftFlowPanel.tsx',
  'src/renderer/features/inspector/RightInspector.tsx',
])
scanLines(uiCodeFiles, (file, lineNo, text) => {
  const rel = relative(REPO_ROOT, file)
  if (colorWhitelistFiles.has(rel)) return
  if (/\bbg-white\b|#[0-9A-Fa-f]{3,8}\b/.test(text)) {
    addViolation(
      file,
      lineNo,
      'design-semantic-token',
      'Consume semantic CSS tokens from tokens.css instead of hardcoded colors in UI components.',
    )
  }
})

const workbenchCss = join(REPO_ROOT, 'src/renderer/styles/workbench.css')
let inAlphaMaskExpr = false
scanLines([workbenchCss], (file, lineNo, text) => {
  const trimmed = text.trim()
  if (!trimmed || trimmed.startsWith('/*') || trimmed.startsWith('*')) return
  if (/(?:-webkit-)?mask-image\s*:/.test(trimmed)) {
    inAlphaMaskExpr = !trimmed.endsWith(';')
    return
  }
  if (inAlphaMaskExpr) {
    if (trimmed.endsWith(';')) inAlphaMaskExpr = false
    return
  }
  if (/#[0-9A-Fa-f]{3,8}\b|rgb\(|rgba\(|linear-gradient\(/.test(trimmed)) {
    if (/conic-gradient\(|radial-gradient\(/.test(trimmed)) return
    addViolation(
      file,
      lineNo,
      'design-semantic-token',
      `Use CSS custom properties from tokens.css instead of hardcoded color/gradient: ${trimmed}`,
    )
  }
})

// 5) Keep src/shared/ strictly pure TypeScript (zero Node/Electron/DOM dependencies)
const sharedFiles = walkFiles(join(REPO_ROOT, 'src/shared'), ['.ts'])
scanLines(sharedFiles, (file, lineNo, text) => {
  if (/from\s+['"](?:electron|node:[^'"]+)['"]|\b(window|document)\./.test(text)) {
    addViolation(
      file,
      lineNo,
      'shared-pure-boundary',
      'src/shared/ must stay pure TypeScript with zero Node, Electron, or DOM dependencies.',
    )
  }
})

if (violations.length > 0) {
  console.error(`Guardrails failed (${violations.length} violation(s)):`)
  for (const v of violations) {
    console.error(`  - ${v}`)
  }
  process.exit(1)
}

console.log(
  `Guardrails passed (${srcFiles.length} src files, ${testFiles.length} test files checked).`,
)
