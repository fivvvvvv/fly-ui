import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const REQUIRED_SCAFFOLD_FILES = [
  'package.json',
  'vite.config.ts',
  'tsconfig.json',
  'index.html',
  'src/main.tsx',
  'src/index.css',
  'src/App.tsx',
]

const TEXT_EXT_RE = /\.(?:tsx|ts|jsx|js|mjs|mts|css|html|htm|json|md|svg)$/i
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.vite', '.git', '.fly-ui', 'out'])
const LOCAL_ASSET_REF_RE =
  /(?:^|[\s"'`(=:])(?:\.\/|\/)?assets\/([a-zA-Z0-9._-]+\.(?:png|jpe?g|webp|gif|svg))(?=[?#"'`\s),;]|$)/gi

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function allocateFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', rejectPort)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
  })
}

function collectTextFiles(dir, prefix = '') {
  const results = []
  for (const name of readdirSync(dir)) {
    if (IGNORED_DIRS.has(name)) continue
    const full = join(dir, name)
    const st = statSync(full)
    const rel = prefix ? `${prefix}/${name}` : name
    if (st.isDirectory()) {
      results.push(...collectTextFiles(full, rel))
    } else if (st.isFile() && TEXT_EXT_RE.test(name)) {
      results.push({ full, rel })
    }
  }
  return results
}

function extractReferencedLocalAssets(textFiles) {
  const names = new Set()
  for (const file of textFiles) {
    if (file.rel.startsWith('public/assets/')) continue
    const content = readFileSync(file.full, 'utf8')
    LOCAL_ASSET_REF_RE.lastIndex = 0
    for (let m = LOCAL_ASSET_REF_RE.exec(content); m !== null; m = LOCAL_ASSET_REF_RE.exec(content)) {
      if (m[1]) names.add(m[1])
    }
  }
  return [...names]
}

function runCommandAsync(cmd, args, opts) {
  return new Promise((resolveRes, rejectRes) => {
    const child = spawn(cmd, args, {
      ...opts,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (d) => {
      stdout += d.toString()
    })
    child.stderr?.on('data', (d) => {
      stderr += d.toString()
    })
    child.on('error', rejectRes)
    child.on('close', (code) => {
      resolveRes({ code: code ?? -1, stdout, stderr })
    })
  })
}

function runNpmCommand(npmSubArgs, workDir, env) {
  if (process.platform === 'win32') {
    return runCommandAsync('cmd.exe', ['/d', '/s', '/c', `npm ${npmSubArgs.join(' ')}`], {
      cwd: workDir,
      env,
    })
  }
  return runCommandAsync('npm', npmSubArgs, { cwd: workDir, env })
}

async function waitForHttp200(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  let lastStatus = 0
  let lastErr = ''
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      lastStatus = res.status
      if (res.ok) {
        const html = await res.text()
        if (html.includes('<div id="root"')) return html
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
    }
    await sleep(200)
  }
  throw new Error(
    `Standalone server did not serve HTTP 200 at ${url} (lastStatus=${lastStatus}, lastErr=${lastErr})`,
  )
}

async function waitForCdpTargetByUrl(cdpPort, urlPrefix, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
      if (res.ok) {
        const targets = await res.json()
        const match = targets.find((t) => t.webSocketDebuggerUrl && t.url?.startsWith(urlPrefix))
        if (match) return match
      }
    } catch {
      // retry until target registers
    }
    await sleep(150)
  }
  throw new Error(`Timed out waiting for standalone CDP iframe target at ${urlPrefix}`)
}

class SimpleCdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.consoleErrors = []
    this.pageErrors = []
    this.ready = new Promise((resolveReady, rejectReady) => {
      this.ws.addEventListener('open', resolveReady, { once: true })
      this.ws.addEventListener('error', rejectReady, { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolveReq, rejectReq } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rejectReq(new Error(msg.error.message || JSON.stringify(msg.error)))
        else resolveReq(msg.result)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          'Unknown exception'
        this.pageErrors.push(desc)
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
        this.consoleErrors.push(text)
      }
    })
  }

  async connect() {
    await this.ready
    await this.send('Runtime.enable')
    await this.send('Page.enable')
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolveReq, rejectReq) => {
      this.pending.set(id, { resolveReq, rejectReq })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed',
      )
    }
    return res.result?.value
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    await new Promise((resolveKill) => {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
      })
      killer.on('close', () => resolveKill())
      killer.on('error', () => resolveKill())
    })
    return
  }
  try {
    child.kill('SIGTERM')
  } catch {
    return
  }
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
      resolveExit()
    }, 2500)
    child.once('close', () => {
      clearTimeout(timer)
      resolveExit()
    })
  })
}

async function verifyRenderedUrlInCdp({
  url,
  label,
  frameId,
  cdpPort,
  mainCdp,
  expectedText,
  interactiveSelector,
  expectedAfterClickText,
  verifyInteractiveButton,
  minRootTextLength,
  expectedLocalAssets,
}) {
  let frameCdp = null
  try {
    await mainCdp.eval(`(() => {
      document.getElementById(${JSON.stringify(frameId)})?.remove();
      const f = document.createElement('iframe');
      f.id = ${JSON.stringify(frameId)};
      f.src = ${JSON.stringify(url)};
      f.style.cssText = 'position:fixed;inset:0;width:1280px;height:800px;z-index:2147483646;border:0;background:#ffffff;';
      document.body.appendChild(f);
    })()`)

    const frameTarget = await waitForCdpTargetByUrl(cdpPort, url, 15000)
    frameCdp = new SimpleCdpClient(frameTarget.webSocketDebuggerUrl)
    await frameCdp.connect()

    const deadline = Date.now() + 12000
    let domStats = null
    let lastEvalError = null
    let lastCheck = null
    let staleAttempts = 0
    let reconnected = false
    while (Date.now() < deadline) {
      try {
        const check = await frameCdp.eval(`(() => {
          const root = document.getElementById('root');
          if (!root) return { stage: 'no-root', readyState: document.readyState, href: location.href };
          const text = (root.innerText || root.textContent || '').trim();
          if (text.length < ${minRootTextLength}) return { stage: 'short-text', textLength: text.length, readyState: document.readyState, htmlLen: root.innerHTML.length };
          if (${expectedText ? `!text.includes(${JSON.stringify(expectedText)})` : 'false'}) return { stage: 'missing-expected', textSample: text.slice(0, 120) };
          const imgs = Array.from(document.querySelectorAll('img'));
          const pendingImgs = imgs.filter(i => !i.complete).length;
          if (pendingImgs > 0) return { stage: 'loading-images', pendingImgs };
          const brokenImgs = imgs.filter(i => !i.complete || i.naturalWidth === 0).length;
          const visibleCount = Array.from(root.querySelectorAll('*')).filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          }).length;
          const stylesheets = document.styleSheets.length;
          const buttons = Array.from(root.querySelectorAll('button')).length;
          const hasFlyLoc = Boolean(document.querySelector('[data-fly-loc]'));
          return {
            textLength: text.length,
            visibleCount,
            stylesheets,
            imgCount: imgs.length,
            brokenImgs,
            buttons,
            hasFlyLoc,
            bodyBg: getComputedStyle(document.body).backgroundColor,
            bodyFont: getComputedStyle(document.body).fontFamily,
          };
        })()`)
        lastCheck = check
        if (check && check.visibleCount > 0) {
          domStats = check
          break
        }
        if (check?.stage === 'no-root') {
          staleAttempts += 1
        }
      } catch (err) {
        lastEvalError = err instanceof Error ? err.message : String(err)
        staleAttempts += 1
      }
      if (!reconnected && staleAttempts >= 6) {
        reconnected = true
        try {
          frameCdp.close()
          const freshTarget = await waitForCdpTargetByUrl(cdpPort, url, 5000)
          frameCdp = new SimpleCdpClient(freshTarget.webSocketDebuggerUrl)
          await frameCdp.connect()
        } catch {
          // keep polling within overall deadline
        }
      }
      await sleep(150)
    }

    assert.ok(
      domStats,
      `Standalone React (${label}) failed to render expected DOM at ${url} (lastCheck=${JSON.stringify(lastCheck)}, lastEvalError=${JSON.stringify(lastEvalError)}, consoleErrors=${JSON.stringify(frameCdp.consoleErrors)}, pageErrors=${JSON.stringify(frameCdp.pageErrors)})`,
    )
    assert.equal(domStats.hasFlyLoc, false, `Standalone (${label}) DOM must not contain data-fly-loc`)
    assert.equal(domStats.brokenImgs, 0, `Standalone (${label}) app must have zero broken images`)
    if (expectedLocalAssets.length > 0 && domStats.imgCount === 0) {
      // CSS background-image references are already verified via HTTP 200; <img> tags are verified for naturalWidth > 0 above
    }
    assert.ok(domStats.stylesheets > 0, `Standalone (${label}) app must load compiled CSS stylesheet`)

    let clickResult = null
    if (interactiveSelector) {
      const clicked = await frameCdp.eval(`(() => {
        const el = document.querySelector(${JSON.stringify(interactiveSelector)});
        if (!el) return false;
        el.click();
        return true;
      })()`)
      assert.equal(
        clicked,
        true,
        `Interactive selector not found in standalone (${label}) app: ${interactiveSelector}`,
      )
      await sleep(150)
      if (expectedAfterClickText) {
        const bodyText = await frameCdp.eval(`document.body.innerText || document.body.textContent || ''`)
        assert.ok(
          bodyText.includes(expectedAfterClickText),
          `Expected "${expectedAfterClickText}" after clicking ${interactiveSelector} in standalone (${label}) app`,
        )
      }
      clickResult = { selector: interactiveSelector, ok: true }
    } else if (verifyInteractiveButton) {
      const probeResult = await frameCdp.eval(`(async () => {
        const getVisibleButtons = () => Array.from(document.querySelectorAll('#root button')).filter(b => {
          const r = b.getBoundingClientRect();
          return !b.disabled && r.width > 0 && r.height > 0 && (b.textContent || '').trim().length > 0;
        });
        const initialButtons = getVisibleButtons();
        if (initialButtons.length === 0) return { ok: false, buttonCount: 0, reason: 'no visible enabled buttons' };
        const maxTry = Math.min(6, initialButtons.length);
        const tried = [];
        for (let i = 0; i < maxTry; i += 1) {
          const currentButtons = getVisibleButtons();
          const target = currentButtons[i];
          if (!target) continue;
          const labelText = (target.textContent || '').trim().slice(0, 40);
          const beforeText = (document.getElementById('root')?.innerText || '').trim();
          const beforeClass = target.className;
          const beforePressed = target.getAttribute('aria-pressed');
          const beforeSelected = target.getAttribute('aria-selected');
          target.click();
          await new Promise(r => setTimeout(r, 180));
          const afterText = (document.getElementById('root')?.innerText || '').trim();
          const afterButtons = getVisibleButtons();
          const afterTarget = afterButtons[i] || target;
          const domChanged =
            afterText !== beforeText ||
            (afterTarget.className || '') !== beforeClass ||
            afterTarget.getAttribute('aria-pressed') !== beforePressed ||
            afterTarget.getAttribute('aria-selected') !== beforeSelected;
          tried.push(labelText);
          if (domChanged) {
            return { ok: true, buttonCount: initialButtons.length, label: labelText, tried, domChanged: true };
          }
        }
        return { ok: false, buttonCount: initialButtons.length, tried, domChanged: false };
      })()`)
      assert.ok(
        probeResult.buttonCount > 0 && probeResult.ok,
        `Expected at least one interactive button causing observable DOM/state change in standalone (${label}) app (result=${JSON.stringify(probeResult)})`,
      )
      clickResult = {
        selector: 'auto-button',
        label: probeResult.label,
        buttonCount: probeResult.buttonCount,
        domChanged: probeResult.domChanged,
        tried: probeResult.tried,
        ok: true,
      }
    }

    assert.equal(
      frameCdp.consoleErrors.length,
      0,
      `Standalone (${label}) console errors: ${frameCdp.consoleErrors.join('; ')}`,
    )
    assert.equal(
      frameCdp.pageErrors.length,
      0,
      `Standalone (${label}) page errors: ${frameCdp.pageErrors.join('; ')}`,
    )

    return { domStats, clickResult }
  } finally {
    frameCdp?.close()
    try {
      await mainCdp.eval(`document.getElementById(${JSON.stringify(frameId)})?.remove()`)
    } catch {
      // ignore cleanup errors
    }
  }
}

export function parseStandaloneVerifyCliArgs(argv) {
  let artboardDir = ''
  let repoRoot = resolve(import.meta.dirname, '..')
  let realInstall = false
  let verifyDev = true
  let verifyTypecheck = true

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--real-install') {
      realInstall = true
    } else if (arg === '--skip-dev') {
      verifyDev = false
    } else if (arg === '--skip-typecheck') {
      verifyTypecheck = false
    } else if (arg === '--repo-root' && argv[i + 1]) {
      repoRoot = resolve(argv[i + 1])
      i += 1
    } else if (!arg.startsWith('--') && !artboardDir) {
      artboardDir = arg
    }
  }

  return {
    artboardDir,
    repoRoot,
    realInstall,
    verifyDev,
    verifyTypecheck,
  }
}

export function linkRepoNodeModules(repoRoot, workDir) {
  const repoNodeModules = join(repoRoot, 'node_modules')
  assert.ok(existsSync(repoNodeModules), `Missing repo node_modules at ${repoNodeModules}`)
  symlinkSync(
    repoNodeModules,
    join(workDir, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
}

/**
 * Verify that an `app-runtime` Artboard directory on disk is a clean, self-contained,
 * standalone runnable Vite + React 19 + Tailwind CSS v4 project (`typecheck`, `build`,
 * `vite preview`, `vite dev`, `./assets/` zero broken images, optional `--real-install`).
 */
export async function verifyStandaloneReactArtboard(options) {
  const {
    artboardDir,
    repoRoot = resolve(import.meta.dirname, '..'),
    cdpPort,
    mainCdp,
    expectedText,
    interactiveSelector,
    expectedAfterClickText,
    verifyInteractiveButton = false,
    minRootTextLength = 10,
    verifyTypecheck = true,
    verifyDev = true,
    realInstall = false,
    runRealInstall,
  } = options

  assert.ok(existsSync(artboardDir), `Standalone Artboard dir not found: ${artboardDir}`)

  // 1) Verify required scaffold files exist and disk source is zero-pollution
  for (const rel of REQUIRED_SCAFFOLD_FILES) {
    const full = join(artboardDir, rel)
    assert.ok(existsSync(full), `Missing required standalone scaffold file: ${rel}`)
  }

  const pkg = JSON.parse(readFileSync(join(artboardDir, 'package.json'), 'utf8'))
  assert.ok(pkg.scripts?.dev, 'Generated package.json must define scripts.dev')
  assert.ok(pkg.scripts?.build, 'Generated package.json must define scripts.build')
  assert.ok(pkg.scripts?.preview, 'Generated package.json must define scripts.preview')
  assert.ok(pkg.scripts?.typecheck, 'Generated package.json must define scripts.typecheck')

  const textFiles = collectTextFiles(artboardDir)
  for (const file of textFiles) {
    const content = readFileSync(file.full, 'utf8')
    assert.equal(
      content.includes('data-fly-loc'),
      false,
      `Standalone project file ${file.rel} must not contain data-fly-loc pollution`,
    )
    assert.equal(
      content.includes('data-fly-bridge'),
      false,
      `Standalone project file ${file.rel} must not contain data-fly-bridge pollution`,
    )
  }

  const referencedLocalAssets = extractReferencedLocalAssets(textFiles)

  // 2) Copy to isolated temp directory & install/link dependencies
  const rawTempRoot = mkdtempSync(join(tmpdir(), 'fly-ui-standalone-react-'))
  const tempRoot = typeof realpathSync.native === 'function' ? realpathSync.native(rawTempRoot) : rawTempRoot
  const workDir = join(tempRoot, 'app')
  cpSync(artboardDir, workDir, {
    recursive: true,
    filter: (src) => {
      const normalized = src.replace(/\\/g, '/')
      return !/\/(?:node_modules|dist|\.vite|\.git|\.fly-ui)(?:\/|$)/.test(normalized)
    },
  })

  for (const assetName of referencedLocalAssets) {
    const publicAsset = join(workDir, 'public', 'assets', assetName)
    assert.ok(
      existsSync(publicAsset) && statSync(publicAsset).size > 0,
      `Referenced local asset "./assets/${assetName}" missing from standalone public/assets/${assetName}`,
    )
  }

  const buildEnv = { ...process.env }
  delete buildEnv.NODE_ENV
  delete buildEnv.ELECTRON_RUN_AS_NODE

  let previewProc = null
  let devProc = null

  try {
    if (realInstall) {
      if (typeof runRealInstall === 'function') {
        await runRealInstall(workDir)
      } else {
        const installRes = await runNpmCommand(['install', '--no-audit', '--no-fund'], workDir, buildEnv)
        assert.equal(
          installRes.code,
          0,
          `Standalone "npm install" failed (exit ${installRes.code}):\n${installRes.stdout}\n${installRes.stderr}`,
        )
      }
    } else {
      linkRepoNodeModules(repoRoot, workDir)
    }

    // 3) Run the generated project's own `npm run typecheck` (`tsc --noEmit`)
    let typecheckOk = false
    if (verifyTypecheck) {
      const tcRes = await runNpmCommand(['run', 'typecheck'], workDir, buildEnv)
      assert.equal(
        tcRes.code,
        0,
        `Standalone "npm run typecheck" failed (exit ${tcRes.code}):\n${tcRes.stdout}\n${tcRes.stderr}`,
      )
      typecheckOk = true
    }

    // 4) Run the generated project's own `npm run build`
    const buildRes = await runNpmCommand(['run', 'build'], workDir, buildEnv)
    assert.equal(
      buildRes.code,
      0,
      `Standalone "npm run build" failed (exit ${buildRes.code}):\n${buildRes.stdout}\n${buildRes.stderr}`,
    )

    const distDir = join(workDir, 'dist')
    const distIndex = join(distDir, 'index.html')
    const distAssetsDir = join(distDir, 'assets')
    assert.ok(existsSync(distIndex), 'Standalone build must produce dist/index.html')
    assert.ok(existsSync(distAssetsDir), 'Standalone build must produce dist/assets/')

    const distAssets = readdirSync(distAssetsDir)
    const jsAssets = distAssets.filter((f) => f.endsWith('.js'))
    const cssAssets = distAssets.filter((f) => f.endsWith('.css'))
    assert.ok(jsAssets.length > 0, 'Standalone build must emit at least one JS bundle')
    assert.ok(cssAssets.length > 0, 'Standalone build must emit at least one CSS bundle')
    for (const f of [...jsAssets, ...cssAssets]) {
      assert.ok(statSync(join(distAssetsDir, f)).size > 0, `Built asset ${f} must be non-empty`)
    }
    for (const assetName of referencedLocalAssets) {
      const builtAsset = join(distAssetsDir, assetName)
      assert.ok(
        existsSync(builtAsset) && statSync(builtAsset).size > 0,
        `Standalone build missing public asset copy dist/assets/${assetName}`,
      )
    }

    const viteBin = join(workDir, 'node_modules', 'vite', 'bin', 'vite.js')
    assert.ok(existsSync(viteBin), `Missing Vite CLI at ${viteBin}`)
    const nodeBin = process.versions.electron ? 'node' : process.execPath

    // 5) Start standalone `vite preview` server & verify HTTP + local assets + optional CDP render/interaction
    const previewPort = await allocateFreePort()
    const previewUrl = `http://127.0.0.1:${previewPort}/`
    previewProc = spawn(
      nodeBin,
      [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'],
      {
        cwd: workDir,
        env: buildEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let previewStderr = ''
    previewProc.stderr?.on('data', (d) => {
      previewStderr += d.toString()
    })

    await waitForHttp200(previewUrl, 15000).catch((err) => {
      throw new Error(`${err.message}\npreview stderr:\n${previewStderr}`)
    })

    for (const assetName of referencedLocalAssets) {
      const assetRes = await fetch(`${previewUrl}assets/${encodeURIComponent(assetName)}`)
      assert.equal(
        assetRes.status,
        200,
        `Standalone vite preview failed to serve ./assets/${assetName} (HTTP ${assetRes.status})`,
      )
      const bytes = await assetRes.arrayBuffer()
      assert.ok(bytes.byteLength > 0, `Standalone vite preview returned empty ./assets/${assetName}`)
    }

    let domStats = null
    let clickResult = null
    if (mainCdp && cdpPort) {
      const previewCdp = await verifyRenderedUrlInCdp({
        url: previewUrl,
        label: 'vite preview',
        frameId: 'fly-standalone-preview-frame',
        cdpPort,
        mainCdp,
        expectedText,
        interactiveSelector,
        expectedAfterClickText,
        verifyInteractiveButton,
        minRootTextLength,
        expectedLocalAssets: referencedLocalAssets,
      })
      domStats = previewCdp.domStats
      clickResult = previewCdp.clickResult
    }

    await stopChildProcess(previewProc)
    previewProc = null

    // 6) Start standalone `vite dev` server & verify HTTP + TSX compilation + local assets + optional CDP render/interaction
    let devUrl = null
    let devDomStats = null
    let devClickResult = null
    if (verifyDev) {
      const devPort = await allocateFreePort()
      devUrl = `http://127.0.0.1:${devPort}/`
      devProc = spawn(
        nodeBin,
        [viteBin, '--host', '127.0.0.1', '--port', String(devPort), '--strictPort'],
        {
          cwd: workDir,
          env: buildEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      let devStderr = ''
      devProc.stderr?.on('data', (d) => {
        devStderr += d.toString()
      })

      const devHtml = await waitForHttp200(devUrl, 15000).catch((err) => {
        throw new Error(`${err.message}\ndev stderr:\n${devStderr}`)
      })
      assert.ok(devHtml.includes('/@vite/client'), 'Standalone vite dev HTML must include /@vite/client')

      const [mainModRes, appModRes] = await Promise.all([
        fetch(`${devUrl}src/main.tsx`),
        fetch(`${devUrl}src/App.tsx`),
      ])
      assert.equal(mainModRes.status, 200, `Standalone vite dev failed compiling src/main.tsx (${mainModRes.status})`)
      assert.equal(appModRes.status, 200, `Standalone vite dev failed compiling src/App.tsx (${appModRes.status})`)

      for (const assetName of referencedLocalAssets) {
        const assetRes = await fetch(`${devUrl}assets/${encodeURIComponent(assetName)}`)
        assert.equal(
          assetRes.status,
          200,
          `Standalone vite dev failed to serve ./assets/${assetName} (HTTP ${assetRes.status})`,
        )
        const bytes = await assetRes.arrayBuffer()
        assert.ok(bytes.byteLength > 0, `Standalone vite dev returned empty ./assets/${assetName}`)
      }

      if (mainCdp && cdpPort) {
        const devCdp = await verifyRenderedUrlInCdp({
          url: devUrl,
          label: 'vite dev',
          frameId: 'fly-standalone-dev-frame',
          cdpPort,
          mainCdp,
          expectedText,
          interactiveSelector,
          expectedAfterClickText,
          verifyInteractiveButton,
          minRootTextLength,
          expectedLocalAssets: referencedLocalAssets,
        })
        devDomStats = devCdp.domStats
        devClickResult = devCdp.clickResult
      }
    }

    return {
      ok: true,
      typecheckOk,
      previewUrl,
      devUrl,
      jsAssets,
      cssAssets,
      domStats,
      clickResult,
      devDomStats,
      devClickResult,
      verifiedLocalAssets: referencedLocalAssets,
      realInstall,
    }
  } finally {
    await stopChildProcess(previewProc)
    await stopChildProcess(devProc)
    // CRITICAL (Windows NTFS): Detach any symlink/junction node_modules BEFORE recursive rmSync
    // so Node/Electron on win32 can never traverse the junction and wipe the host repo node_modules.
    const workNodeModules = join(workDir, 'node_modules')
    let safeToRecursiveDelete = true
    try {
      const linkStat = lstatSync(workNodeModules)
      if (linkStat.isSymbolicLink()) {
        try {
          unlinkSync(workNodeModules)
        } catch {
          rmdirSync(workNodeModules)
        }
        if (existsSync(workNodeModules)) {
          safeToRecursiveDelete = false
        }
      }
    } catch {
      // workNodeModules does not exist or was never created
    }
    if (safeToRecursiveDelete) {
      try {
        rmSync(tempRoot, { recursive: true, force: true })
      } catch {
        // ignore temp cleanup errors
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const cli = parseStandaloneVerifyCliArgs(process.argv.slice(2))
  if (!cli.artboardDir) {
    console.error(
      'Usage: node scripts/verify-standalone-react.mjs <artboardDir> [--real-install] [--skip-dev] [--skip-typecheck] [--repo-root <dir>]',
    )
    process.exit(1)
  }
  verifyStandaloneReactArtboard(cli)
    .then((res) => {
      console.log(JSON.stringify(res, null, 2))
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err))
      process.exit(1)
    })
}
