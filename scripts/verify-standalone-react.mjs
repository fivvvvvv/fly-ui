import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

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
    `Standalone preview server did not serve HTTP 200 at ${url} (lastStatus=${lastStatus}, lastErr=${lastErr})`,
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

/**
 * Verify that an `app-runtime` Artboard directory on disk is a clean, self-contained,
 * standalone runnable Vite + React 19 + Tailwind CSS v4 project.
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
  }

  // 2) Copy to isolated temp directory & symlink repo node_modules (offline reuse)
  const tempRoot = mkdtempSync(join(tmpdir(), 'fly-ui-standalone-react-'))
  const workDir = join(tempRoot, 'app')
  cpSync(artboardDir, workDir, {
    recursive: true,
    filter: (src) => {
      const normalized = src.replace(/\\/g, '/')
      return !/\/(?:node_modules|dist|\.vite|\.git|\.fly-ui)(?:\/|$)/.test(normalized)
    },
  })

  const repoNodeModules = join(repoRoot, 'node_modules')
  assert.ok(existsSync(repoNodeModules), `Missing repo node_modules at ${repoNodeModules}`)
  symlinkSync(
    repoNodeModules,
    join(workDir, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  let previewProc = null
  let frameCdp = null
  const frameId = 'fly-standalone-verify-frame'

  try {
    // 3) Run the generated project's own `npm run build`
    const buildEnv = { ...process.env }
    delete buildEnv.NODE_ENV
    delete buildEnv.ELECTRON_RUN_AS_NODE

    const npmCmd = process.platform === 'win32' ? 'cmd.exe' : 'npm'
    const npmArgs =
      process.platform === 'win32' ? ['/d', '/s', '/c', 'npm run build'] : ['run', 'build']

    const buildRes = await runCommandAsync(npmCmd, npmArgs, {
      cwd: workDir,
      env: buildEnv,
    })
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

    // 4) Start standalone preview server on an ephemeral loopback port
    const previewPort = await allocateFreePort()
    const previewUrl = `http://127.0.0.1:${previewPort}/`
    const viteBin = join(repoNodeModules, 'vite', 'bin', 'vite.js')
    assert.ok(existsSync(viteBin), `Missing Vite CLI at ${viteBin}`)

    previewProc = spawn(
      process.execPath,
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

    // 5) Load standalone URL in real Chromium via CDP iframe and assert render + style + interaction
    let domStats = null
    let clickResult = null
    if (mainCdp && cdpPort) {
      await mainCdp.eval(`(() => {
        document.getElementById(${JSON.stringify(frameId)})?.remove();
        const f = document.createElement('iframe');
        f.id = ${JSON.stringify(frameId)};
        f.src = ${JSON.stringify(previewUrl)};
        f.style.cssText = 'position:fixed;inset:0;width:1280px;height:800px;z-index:2147483646;border:0;background:#ffffff;';
        document.body.appendChild(f);
      })()`)

      const frameTarget = await waitForCdpTargetByUrl(cdpPort, previewUrl, 15000)
      frameCdp = new SimpleCdpClient(frameTarget.webSocketDebuggerUrl)
      await frameCdp.connect()

      const deadline = Date.now() + 12000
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
            const freshTarget = await waitForCdpTargetByUrl(cdpPort, previewUrl, 5000)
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
        `Standalone React app failed to render expected DOM at ${previewUrl} (lastCheck=${JSON.stringify(lastCheck)}, lastEvalError=${JSON.stringify(lastEvalError)}, consoleErrors=${JSON.stringify(frameCdp.consoleErrors)}, pageErrors=${JSON.stringify(frameCdp.pageErrors)})`,
      )
      assert.equal(domStats.hasFlyLoc, false, 'Standalone built DOM must not contain data-fly-loc')
      assert.equal(domStats.brokenImgs, 0, 'Standalone built app must have zero broken images')
      assert.ok(domStats.stylesheets > 0, 'Standalone built app must load compiled CSS stylesheet')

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
          `Interactive selector not found in standalone app: ${interactiveSelector}`,
        )
        await sleep(150)
        if (expectedAfterClickText) {
          const bodyText = await frameCdp.eval(`document.body.innerText || document.body.textContent || ''`)
          assert.ok(
            bodyText.includes(expectedAfterClickText),
            `Expected "${expectedAfterClickText}" after clicking ${interactiveSelector} in standalone app`,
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
            const label = (target.textContent || '').trim().slice(0, 40);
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
            tried.push(label);
            if (domChanged) {
              return { ok: true, buttonCount: initialButtons.length, label, tried, domChanged: true };
            }
          }
          return { ok: false, buttonCount: initialButtons.length, tried, domChanged: false };
        })()`)
        assert.ok(
          probeResult.buttonCount > 0 && probeResult.ok,
          `Expected at least one interactive button causing observable DOM/state change in standalone app (result=${JSON.stringify(probeResult)})`,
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
        `Standalone app console errors: ${frameCdp.consoleErrors.join('; ')}`,
      )
      assert.equal(
        frameCdp.pageErrors.length,
        0,
        `Standalone app page errors: ${frameCdp.pageErrors.join('; ')}`,
      )
    }

    return {
      ok: true,
      previewUrl,
      jsAssets,
      cssAssets,
      domStats,
      clickResult,
    }
  } finally {
    frameCdp?.close()
    if (mainCdp) {
      try {
        await mainCdp.eval(`document.getElementById(${JSON.stringify(frameId)})?.remove()`)
      } catch {
        // ignore cleanup errors
      }
    }
    await stopChildProcess(previewProc)
    try {
      rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // ignore temp cleanup errors
    }
  }
}
