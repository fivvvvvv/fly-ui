import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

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

function toPosixRel(file) {
  return relative(REPO_ROOT, file).replace(/\\/g, '/')
}

function addViolation(file, line, rule, message) {
  violations.push(`${toPosixRel(file)}:${line} [${rule}] ${message}`)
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
  if (toPosixRel(file) === 'src/main/storage/secretStore.ts') return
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
const glossaryBanPattern =
  /变体|画布|输入坞|Input Dock|桌宠|挂件|聊天框|toggle-pet|cmdk_toggle_pet|局部重绘|区域重生成|内联聊天|行号标签|热补丁|动态锁定|日志卡|气泡记录|生成日志|推理原文|思考日志|思维链文本|状态徽章|进度弹窗|加载条/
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
const uiCodeFiles = walkFiles(join(REPO_ROOT, 'src/renderer'), ['.ts', '.tsx']).filter((f) => {
  const rel = toPosixRel(f)
  return rel.includes('/components/') || rel.includes('/features/')
})
const colorWhitelistFiles = new Set([
  'src/renderer/features/composer/StudioCompanion.tsx',
  'src/renderer/features/design-flow/LeftFlowPanel.tsx',
  'src/renderer/features/inspector/RightInspector.tsx',
])
scanLines(uiCodeFiles, (file, lineNo, text) => {
  const rel = toPosixRel(file)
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

// 6) Ban cross-origin iframe location/DOM manipulation (fails with SecurityError in file:// prod)
scanLines(srcFiles, (file, lineNo, text) => {
  const trimmed = text.trimStart()
  if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
  if (/\.(?:contentWindow\s*(?:\?\.)?\s*\.\s*(?:location|document)|contentDocument)\b/.test(text)) {
    addViolation(
      file,
      lineNo,
      'no-cross-origin-iframe-dom',
      'Never access iframe.contentWindow.location/document or contentDocument directly; use postMessage or ?v= revision URL reload.',
    )
  }
})

// 7) Ban hand-rolled role="tablist" in feature components (use StudioPrimitives SegmentedControl / Radix Tabs)
const featureFiles = walkFiles(join(REPO_ROOT, 'src/renderer/features'), ['.ts', '.tsx'])
scanLines(featureFiles, (file, lineNo, text) => {
  const trimmed = text.trimStart()
  if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
  if (/role\s*=\s*['"]tablist['"]/.test(text)) {
    addViolation(
      file,
      lineNo,
      'no-raw-tablist',
      'Do not hand-roll role="tablist" in features/; reuse SegmentedControl or Radix primitives in StudioPrimitives.tsx.',
    )
  }
})

// 8) Verify src/renderer/i18n/index.ts zh/en key parity & zero CJK characters in en translations
const i18nFile = join(REPO_ROOT, 'src/renderer/i18n/index.ts')
{
  const i18nSource = readFileSync(i18nFile, 'utf8')
  const sf = ts.createSourceFile(i18nFile, i18nSource, ts.ScriptTarget.Latest, true)
  const unwrapExpr = (expr) => {
    let cur = expr
    while (
      cur &&
      (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isParenthesizedExpression(cur))
    ) {
      cur = cur.expression
    }
    return cur
  }
  const propKeyName = (nameNode) => {
    if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) {
      return nameNode.text
    }
    return nameNode.getText(sf)
  }
  const getPropObj = (objLit, targetKey) => {
    if (!objLit || !ts.isObjectLiteralExpression(objLit)) return null
    for (const prop of objLit.properties) {
      if (ts.isPropertyAssignment(prop) && propKeyName(prop.name) === targetKey) {
        const val = unwrapExpr(prop.initializer)
        return ts.isObjectLiteralExpression(val) ? val : null
      }
    }
    return null
  }
  const collectTranslationMap = (objLit) => {
    const map = new Map()
    for (const prop of objLit.properties) {
      if (!ts.isPropertyAssignment(prop)) continue
      const key = propKeyName(prop.name)
      const valNode = unwrapExpr(prop.initializer)
      const text =
        valNode && (ts.isStringLiteralLike(valNode) || ts.isNoSubstitutionTemplateLiteral(valNode))
          ? valNode.text
          : (valNode?.getText(sf) ?? '')
      const lineNo = sf.getLineAndCharacterOfPosition(prop.getStart(sf)).line + 1
      map.set(key, { text, lineNo })
    }
    return map
  }

  let resourcesExpr = null
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === 'resources' && decl.initializer) {
        resourcesExpr = unwrapExpr(decl.initializer)
      }
    }
  }
  const zhTrans = getPropObj(getPropObj(resourcesExpr, 'zh'), 'translation')
  const enTrans = getPropObj(getPropObj(resourcesExpr, 'en'), 'translation')
  if (!zhTrans || !enTrans) {
    addViolation(
      i18nFile,
      1,
      'i18n-parity-and-clean-en',
      'Could not locate resources.zh.translation and resources.en.translation objects.',
    )
  } else {
    const zhMap = collectTranslationMap(zhTrans)
    const enMap = collectTranslationMap(enTrans)
    for (const [k, info] of zhMap) {
      if (!enMap.has(k)) {
        addViolation(i18nFile, info.lineNo, 'i18n-parity-and-clean-en', `Missing English i18n key "${k}".`)
      }
    }
    for (const [k, info] of enMap) {
      if (!zhMap.has(k)) {
        addViolation(i18nFile, info.lineNo, 'i18n-parity-and-clean-en', `Missing Chinese i18n key "${k}".`)
      }
      if (/[\u4e00-\u9fff]/.test(info.text)) {
        addViolation(
          i18nFile,
          info.lineNo,
          'i18n-parity-and-clean-en',
          `Chinese characters leaked into en.translation["${k}"].`,
        )
      }
    }
  }
}

// 9) Ban raw realpathSync(...) outside pathConfinement.ts (Windows 8.3 short paths break Vite fs.strict)
scanLines([...srcFiles, ...testFiles], (file, lineNo, text) => {
  if (toPosixRel(file) === 'src/main/utils/pathConfinement.ts') return
  const trimmed = text.trimStart()
  if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
  if (/\brealpathSync\s*\(/.test(text)) {
    addViolation(
      file,
      lineNo,
      'no-raw-realpath-sync',
      'Use realpathNativeSync() from src/main/utils/pathConfinement.ts instead of raw realpathSync() to expand Windows 8.3 short paths.',
    )
  }
})

// 10) Ban copying process.execPath in tests (Vitest runs under electron.exe which requires sibling DLLs on Windows)
scanLines(testFiles, (file, lineNo, text) => {
  const trimmed = text.trimStart()
  if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
  if (/\bcopyFileSync\s*\(\s*process\.execPath\b/.test(text)) {
    addViolation(
      file,
      lineNo,
      'no-copy-execpath',
      'Never copyFileSync(process.execPath, ...) in tests; resolve standalone node.exe on win32 so copied binaries do not fail with missing Electron DLLs.',
    )
  }
})

// 11) Require diagnostic message when asserting AgentStreamEvent type === 'complete' in tests
scanLines(testFiles, (file, lineNo, text) => {
  const trimmed = text.trimStart()
  if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
  if (/\bexpect\s*\(\s*[a-zA-Z0-9_$.]+\.type\s*\)\s*\.toBe\s*\(\s*['"]complete['"]\s*\)/.test(text)) {
    addViolation(
      file,
      lineNo,
      'require-event-complete-diagnostic',
      'Include event error message in expect(ev.type, ev.messageEn ?? ev.message).toBe("complete") so CI logs expose failure reasons immediately.',
    )
  }
})

// 12) Prevent static data-testid selector drift in E2E and live verification scripts
{
  const rendererFiles = walkFiles(join(REPO_ROOT, 'src/renderer'), ['.ts', '.tsx'])
  const rendererIds = new Set()
  const rendererPrefixes = new Set()

  for (const file of rendererFiles) {
    const content = readFileSync(file, 'utf8')
    for (const m of content.matchAll(
      /(?:data-testid|[a-zA-Z]*[Tt]estId)\s*=\s*['"]([a-zA-Z0-9_-]+)['"]/g,
    )) {
      rendererIds.add(m[1])
    }
    for (const m of content.matchAll(
      /(?:data-testid|[a-zA-Z]*[Tt]estId)\s*=\s*\{\s*`([a-zA-Z0-9_-]+-)\$\{/g,
    )) {
      rendererPrefixes.add(m[1])
    }
    for (const m of content.matchAll(/(?:data-testid|[a-zA-Z]*[Tt]estId)\s*=\s*\{([^}]+)\}/g)) {
      for (const lit of m[1].matchAll(/['"]([a-zA-Z0-9_-]+)['"]/g)) {
        rendererIds.add(lit[1])
      }
    }
  }

  const verificationScripts = [
    join(REPO_ROOT, 'tests/e2e/verify-electron.mjs'),
    join(REPO_ROOT, 'scripts/verify-live-smoke.mjs'),
  ]
  for (const scriptPath of verificationScripts) {
    const content = readFileSync(scriptPath, 'utf8')
    const fixtureIds = new Set()
    for (const m of content.matchAll(/\bdata-testid\\?=['"]([a-zA-Z0-9_-]+)\\?['"]/g)) {
      fixtureIds.add(m[1])
    }
    const lines = content.split(/\r?\n/)
    lines.forEach((lineText, idx) => {
      for (const m of lineText.matchAll(/\[data-testid=\\?["']([a-zA-Z0-9_-]+)\\?["']\]/g)) {
        const testId = m[1]
        if (rendererIds.has(testId) || fixtureIds.has(testId)) continue
        let matchedPrefix = false
        for (const prefix of rendererPrefixes) {
          if (testId.startsWith(prefix)) {
            matchedPrefix = true
            break
          }
        }
        if (!matchedPrefix) {
          addViolation(
            scriptPath,
            idx + 1,
            'e2e-testid-parity',
            `Unknown static selector [data-testid="${testId}"]; verify it exists in src/renderer/ or current script fixture.`,
          )
        }
      }
    })
  }
}

// 13) Keep preview-runtime template file lists identical across runtime, prepare script, and standalone verifier
{
  const extractArrayItems = (filePath, varName) => {
    const content = readFileSync(filePath, 'utf8')
    const re = new RegExp(`(?:export\\s+)?const\\s+${varName}\\s*=\\s*\\[([\\s\\S]*?)\\]`)
    const m = re.exec(content)
    if (!m) return null
    return [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]).sort()
  }

  const baseFile = join(REPO_ROOT, 'src/main/preview/previewRuntimeBase.ts')
  const prepareFile = join(REPO_ROOT, 'scripts/prepare-preview-runtime.mjs')
  const standaloneFile = join(REPO_ROOT, 'scripts/verify-standalone-react.mjs')

  const baseList = extractArrayItems(baseFile, 'PREVIEW_RUNTIME_TEMPLATE_FILES')
  const prepareList = extractArrayItems(prepareFile, 'REQUIRED_TEMPLATE_FILES')
  const standaloneList = extractArrayItems(standaloneFile, 'REQUIRED_SCAFFOLD_FILES')

  if (!baseList || !prepareList || !standaloneList) {
    addViolation(
      baseFile,
      1,
      'preview-runtime-template-parity',
      'Could not extract PREVIEW_RUNTIME_TEMPLATE_FILES / REQUIRED_TEMPLATE_FILES / REQUIRED_SCAFFOLD_FILES arrays.',
    )
  } else {
    const canonical = baseList.join(',')
    if (prepareList.join(',') !== canonical) {
      addViolation(
        prepareFile,
        1,
        'preview-runtime-template-parity',
        `REQUIRED_TEMPLATE_FILES (${prepareList.join(', ')}) differs from PREVIEW_RUNTIME_TEMPLATE_FILES (${baseList.join(', ')}).`,
      )
    }
    if (standaloneList.join(',') !== canonical) {
      addViolation(
        standaloneFile,
        1,
        'preview-runtime-template-parity',
        `REQUIRED_SCAFFOLD_FILES (${standaloneList.join(', ')}) differs from PREVIEW_RUNTIME_TEMPLATE_FILES (${baseList.join(', ')}).`,
      )
    }
  }
}

// 14) Ban tracked node_modules entries (e.g. accidental mode 120000 worktree symlinks)
try {
  const trackedNodeModules = execFileSync('git', ['ls-files', '--', 'node_modules', '**/node_modules'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  if (trackedNodeModules) {
    addViolation(
      join(REPO_ROOT, '.gitignore'),
      1,
      'no-tracked-node-modules',
      `Tracked node_modules entry detected in git index (${trackedNodeModules}); remove with "git rm --cached" and keep "node_modules" ignored.`,
    )
  }
} catch {
  // Outside a git checkout (e.g. source archive): skip git index check
}

// 15) Require detaching NTFS junctions/symlinks before recursive rmSync in scripts/ and tests/
const scriptFiles = walkFiles(join(REPO_ROOT, 'scripts'), ['.mjs', '.js', '.ts'])
for (const file of [...scriptFiles, ...testFiles]) {
  if (toPosixRel(file) === 'scripts/check-guardrails.mjs') continue
  const content = readFileSync(file, 'utf8')
  const createsJunction =
    /\bsymlinkSync\s*\([\s\S]{0,240}['"]junction['"]/.test(content) &&
    /\brmSync\s*\([\s\S]{0,160}recursive\s*:\s*true/.test(content)
  if (!createsJunction) continue
  const detachesSafely =
    /\blstatSync\s*\(/.test(content) && (/\bunlinkSync\s*\(/.test(content) || /\brmdirSync\s*\(/.test(content))
  if (!detachesSafely) {
    addViolation(
      file,
      1,
      'detach-junction-before-rm',
      'Detach symlink/junction via lstatSync() + unlinkSync()/rmdirSync() before recursive rmSync() so Windows never traverses a junction into host node_modules.',
    )
  }
}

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
