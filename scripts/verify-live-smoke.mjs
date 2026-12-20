import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const require = createRequire(join(REPO_ROOT, 'package.json'))
const electronBinary = require('electron')

function resolveDefaultUserDataDir() {
  if (process.env.FLY_UI_LIVE_USER_DATA_DIR?.trim()) {
    return resolve(process.env.FLY_UI_LIVE_USER_DATA_DIR.trim())
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Fly-UI')
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    return join(appData, 'Fly-UI')
  }
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(xdg, 'Fly-UI')
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function allocateFreePort() {
  if (process.env.FLY_UI_LIVE_CDP_PORT) {
    return Number(process.env.FLY_UI_LIVE_CDP_PORT)
  }
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', rejectPort)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 9346
      srv.close(() => resolvePort(port))
    })
  })
}

async function listCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json`)
  if (!res.ok) throw new Error(`CDP /json status ${res.status}`)
  return res.json()
}

async function waitForMainTarget(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const targets = await listCdpTargets(port)
      const main = targets.find(
        (t) =>
          t.type === 'page' &&
          t.webSocketDebuggerUrl &&
          (t.url.includes('index.html') || t.url.startsWith('http://localhost')),
      )
      if (main) return main
    } catch {
      // retry
    }
    await sleep(200)
  }
  throw new Error('Timed out waiting for Electron CDP main target')
}

async function waitForArtboardIframeTarget(port, artboardId, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const targets = await listCdpTargets(port)
      const frame = targets.find(
        (t) => t.webSocketDebuggerUrl && t.url && t.url.includes(`/${artboardId}/`),
      )
      if (frame) return frame
    } catch {
      // retry
    }
    await sleep(200)
  }
  throw new Error(`Timed out waiting for iframe target for ${artboardId}`)
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.nextId = 1
    this.pending = new Map()
    this.consoleErrors = []
    this.pageErrors = []
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl)
    await new Promise((resolveConn, rejectConn) => {
      this.ws.addEventListener('open', () => resolveConn(), { once: true })
      this.ws.addEventListener('error', (err) => rejectConn(err), { once: true })
    })
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolveReq, rejectReq } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rejectReq(new Error(msg.error.message || JSON.stringify(msg.error)))
        else resolveReq(msg.result)
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
        this.consoleErrors.push(text)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          'Unknown exception'
        this.pageErrors.push(desc)
      }
    })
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

  async setInputValue(selector, value) {
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Missing selector: ' + ${JSON.stringify(selector)});
      el.focus();
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
  }

  async clickSelector(selector) {
    const pt = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Missing selector: ' + ${JSON.stringify(selector)});
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`)
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: pt.x,
      y: pt.y,
      button: 'none',
    })
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: pt.x,
      y: pt.y,
      button: 'left',
      clickCount: 1,
    })
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: pt.x,
      y: pt.y,
      button: 'left',
      clickCount: 1,
    })
  }

  async screenshot(outFile) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(outFile, Buffer.from(data, 'base64'))
  }

  close() {
    try {
      this.ws?.close()
    } catch {
      // ignore
    }
  }
}

async function waitFor(cdp, expr, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let lastVal = null
  while (Date.now() < deadline) {
    try {
      lastVal = await cdp.eval(expr)
      if (lastVal) return lastVal
    } catch {
      // retry
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for: ${label} (last=${JSON.stringify(lastVal)})`)
}

async function checkGeometry(cdp, label) {
  const geom = await cdp.eval(`(() => {
    const topbar = document.querySelector('[data-testid="workbench-topbar"]');
    const tbRect = topbar.getBoundingClientRect();
    const sections = ['.topbar-left', '.topbar-center', '.topbar-right'].map(sel => {
      const el = topbar.querySelector(sel);
      const r = el.getBoundingClientRect();
      return { sel, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
    });
    const topbarOverlap = sections[0].right > sections[1].left + 1 || sections[1].right > sections[2].left + 1;
    const topbarOverflow = topbar.scrollWidth > topbar.clientWidth + 2 || sections[2].right > tbRect.right + 2;
    const insp = document.querySelector('[data-testid="right-inspector"]');
    const inspBody = insp?.querySelector('.insp-body');
    const inspOverflowX = inspBody ? inspBody.scrollWidth > inspBody.clientWidth + 4 : false;
    return { topbarOverlap, topbarOverflow, inspOverflowX };
  })()`)
  console.log(`[GEOM ${label}]`, JSON.stringify(geom))
  return geom
}

async function main() {
  if (!existsSync(join(REPO_ROOT, 'out', 'main', 'index.js'))) {
    throw new Error('Missing production build out/main/index.js. Run `npm run build` first.')
  }

  const sourceUserDataDir = resolveDefaultUserDataDir()
  const isoRoot = mkdtempSync(join(tmpdir(), 'fly-ui-live-smoke-'))
  const userDataDir = join(isoRoot, 'userData')
  const screenshotDir = process.env.FLY_UI_LIVE_SCREENSHOT_DIR
    ? resolve(process.env.FLY_UI_LIVE_SCREENSHOT_DIR)
    : join(isoRoot, 'screenshots')
  mkdirSync(userDataDir, { recursive: true })
  mkdirSync(screenshotDir, { recursive: true })

  let copiedDb = false
  for (const name of ['app.db', 'app.db-wal', 'app.db-shm']) {
    const src = join(sourceUserDataDir, name)
    if (existsSync(src)) {
      copyFileSync(src, join(userDataDir, name))
      if (name === 'app.db') copiedDb = true
    }
  }
  if (!copiedDb) {
    throw new Error(
      `No configured Fly-UI database found in ${sourceUserDataDir}. Configure a Model Route in Fly-UI first or set FLY_UI_LIVE_USER_DATA_DIR.`,
    )
  }

  const cdpPort = await allocateFreePort()
  const useFastSkip = process.env.FLY_UI_LIVE_FAST_SKIP === '1'
  const env = { ...process.env, FLY_UI_USER_DATA_DIR: userDataDir }
  delete env.ELECTRON_RUN_AS_NODE

  const electronProc = spawn(electronBinary, ['.', `--remote-debugging-port=${cdpPort}`], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderrBuf = ''
  electronProc.stderr.on('data', (d) => {
    stderrBuf += d.toString()
  })

  let mainCdp = null
  let iframeCdp = null
  let failed = false

  try {
    const mainTarget = await waitForMainTarget(cdpPort)
    mainCdp = new CdpClient(mainTarget.webSocketDebuggerUrl)
    await mainCdp.connect()
    await sleep(1400)

    const routeCheck = await mainCdp.eval(`window.flyApi.settings.getConfig().then(cfg => ({
      enabledRoutes: cfg.modelRoutes.filter(r => r.enabled).map(r => ({
        roleSlot: r.roleSlot,
        provider: r.provider,
        modelName: r.modelName,
        hasSecret: r.hasSecret,
      }))
    }))`)
    console.log('[LIVE ROUTES]', JSON.stringify(routeCheck.enabledRoutes))
    assert.ok(
      routeCheck.enabledRoutes.length > 0,
      'At least one enabled Model Route is required for live smoke verification',
    )

    const geomInitial = await checkGeometry(mainCdp, 'initial-load')
    assert.equal(geomInitial.topbarOverlap, false, 'Topbar sections must not overlap')
    assert.equal(geomInitial.topbarOverflow, false, 'Topbar must not overflow horizontally')

    // 1) Create a brand new standalone project and verify clean empty state
    const projectName = `Live Smoke ${Date.now().toString().slice(-4)}`
    await mainCdp.eval(`document.querySelector('[data-testid="project-switcher-trigger"]').click()`)
    await waitFor(
      mainCdp,
      `Boolean(document.querySelector('[data-testid="new-project-open-btn"]'))`,
      5000,
      'new project button',
    )
    await mainCdp.eval(`document.querySelector('[data-testid="new-project-open-btn"]').click()`)
    await waitFor(
      mainCdp,
      `Boolean(document.querySelector('[data-testid="new-project-name-input"]'))`,
      5000,
      'new project name input',
    )
    await mainCdp.setInputValue('[data-testid="new-project-name-input"]', projectName)
    await mainCdp.eval(`document.querySelector('[data-testid="create-project-submit-btn"]').click()`)
    await waitFor(
      mainCdp,
      `Boolean(document.querySelector('[data-testid="canvas-empty-state"]'))`,
      6000,
      'empty canvas state on new project',
    )

    const initialFlowCount = await mainCdp.eval(
      `document.querySelectorAll('.msg-bubble, .phase-card, .brief-card').length`,
    )
    assert.equal(initialFlowCount, 0, 'New standalone project must start with zero residual messages')

    // 2) Send natural language prompt to generate an app-runtime React + Tailwind Artboard
    if (useFastSkip) {
      await mainCdp.eval(`document.querySelector('[data-testid="composer-fast-skip-btn"]')?.click()`)
      await sleep(150)
    }

    const prompt = [
      '请生成一个精美的音频工作室产品落地页（app-runtime React + Tailwind CSS + Lucide，1 个主方案即可）。',
      '要求包含：1) 顶部导航栏；2) 居中 Hero 静态主标题 <h1>、静态副标题 <p> 和带 bg-blue-500 的主按钮 <button>；',
      '3) 用数组 const features = [...] 配合 features.map(...) 渲染 3 张特性卡片（标题用 {item.title} 动态表达式）；',
      '4) 不要手写 data-fly-loc 或 editable-text。',
    ].join('\n')

    await mainCdp.setInputValue('.composer-textarea', prompt)
    await sleep(100)
    await mainCdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    if (!useFastSkip) {
      console.log('Waiting for Stage 1 Design Brief...')
      await waitFor(
        mainCdp,
        `Boolean(document.querySelector('[data-testid="confirm-brief-btn"]'))`,
        90000,
        'Stage 1 Design Brief confirmation card',
      )
      await mainCdp.eval(`document.querySelector('[data-testid="confirm-brief-btn"]').click()`)
    }

    console.log('Waiting for Stage 2 real LLM React Artboard generation...')
    const genArtboardId = await waitFor(
      mainCdp,
      `(() => {
        const nodes = Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]'));
        if (nodes.length === 0) return null;
        return nodes[0].getAttribute('data-testid').replace('artboard-node-', '');
      })()`,
      150000,
      'generated Artboard node',
    )
    console.log('[GENERATED ARTBOARD]', genArtboardId)

    // 3) Verify live React DOM rendering, zero compile overlay, zero broken images, zero disk pollution
    const genFrameTarget = await waitForArtboardIframeTarget(cdpPort, genArtboardId, 20000)
    iframeCdp = new CdpClient(genFrameTarget.webSocketDebuggerUrl)
    await iframeCdp.connect()

    const renderedStats = await waitFor(
      iframeCdp,
      `(() => {
        const errOverlay = document.getElementById('fly-runtime-compile-error');
        if (errOverlay) return { compileError: errOverlay.textContent || 'Compile error' };
        const locs = document.querySelectorAll('[data-fly-loc]');
        const h1 = document.querySelector('h1[data-fly-loc]');
        if (locs.length < 3 || !h1) return null;
        const loopEl = document.querySelector('[data-fly-loop="true"]');
        const dynEl = document.querySelector('[data-fly-text-dynamic="true"], [data-fly-class-dynamic="true"]');
        const brokenImgs = Array.from(document.querySelectorAll('img')).filter(i => !i.complete || i.naturalWidth === 0).length;
        return {
          locCount: locs.length,
          h1Loc: h1.getAttribute('data-fly-loc'),
          h1Text: (h1.textContent || '').trim(),
          hasLoop: Boolean(loopEl),
          hasDyn: Boolean(dynEl),
          brokenImgs,
        };
      })()`,
      20000,
      'rendered auto-instrumented React DOM',
    )
    console.log('[RENDERED DOM]', JSON.stringify(renderedStats))
    assert.ok(!renderedStats.compileError, `Runtime compile error: ${renderedStats.compileError}`)
    assert.equal(renderedStats.brokenImgs, 0, 'Zero broken images expected')

    const projMeta = await mainCdp.eval(
      `window.flyApi.project.listRecent().then(list => list.find(p => p.name === ${JSON.stringify(projectName)}))`,
    )
    const h1RelPath = renderedStats.h1Loc.split(':')[0]
    const diskSourcePath = join(projMeta.rootPath, 'artboards', genArtboardId, h1RelPath)
    const diskBefore = readFileSync(diskSourcePath, 'utf8')
    assert.equal(diskBefore.includes('data-fly-loc'), false, 'Disk source must stay zero-pollution')

    // 4) Click H1 -> Direct Patch -> verify disk sync -> Undo byte-identical restore
    await iframeCdp.eval(`document.querySelector('h1[data-fly-loc]')?.click()`)
    await waitFor(
      mainCdp,
      `Boolean(document.querySelector('[data-testid="inspector-text-input"]'))`,
      5000,
      'RightInspector Style tab',
    )
    await sleep(300)
    await mainCdp.screenshot(join(screenshotDir, 'live-1-inspector.png'))

    const textDisabled = await mainCdp.eval(
      `Boolean(document.querySelector('[data-testid="inspector-text-input"]')?.disabled)`,
    )
    if (!textDisabled) {
      const markerText = 'Fly-UI Live Smoke Direct Patch OK'
      await mainCdp.setInputValue('[data-testid="inspector-text-input"]', markerText)
      await sleep(750)
      const diskAfterPatch = readFileSync(diskSourcePath, 'utf8')
      assert.ok(diskAfterPatch.includes(markerText), 'Direct Patch must persist to disk source')
      assert.equal(
        diskAfterPatch.includes('data-fly-loc'),
        false,
        'Disk source must remain zero-pollution after Direct Patch',
      )

      const undoKeyInit =
        process.platform === 'darwin'
          ? `{ key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }`
          : `{ key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }`
      await mainCdp.eval(`(() => {
        const active = document.activeElement;
        if (active && active instanceof HTMLElement) active.blur();
        window.dispatchEvent(new KeyboardEvent('keydown', ${undoKeyInit}));
      })()`)
      await sleep(750)
      const diskAfterUndo = readFileSync(diskSourcePath, 'utf8')
      assert.equal(diskAfterUndo, diskBefore, 'Undo must restore byte-identical source on disk')
    }

    // 5) Verify Code & Tokens tabs + zero console/page errors
    await mainCdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(3)')
    await waitFor(
      mainCdp,
      `Boolean(document.querySelector('[data-testid="code-source-viewer"] .code-line.hl'))`,
      5000,
      'Code viewer highlighted line',
    )
    await mainCdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(2)')
    await waitFor(
      mainCdp,
      `Boolean(document.querySelector('[data-testid="token-color-accent"]'))`,
      5000,
      'Project Tokens tab',
    )
    const geomFinal = await checkGeometry(mainCdp, 'inspector-open')
    assert.equal(geomFinal.inspOverflowX, false, 'RightInspector must not overflow horizontally')

    assert.equal(
      mainCdp.consoleErrors.length,
      0,
      `Main console errors: ${mainCdp.consoleErrors.join('; ')}`,
    )
    assert.equal(mainCdp.pageErrors.length, 0, `Main page errors: ${mainCdp.pageErrors.join('; ')}`)
    assert.equal(
      iframeCdp.consoleErrors.length,
      0,
      `Iframe console errors: ${iframeCdp.consoleErrors.join('; ')}`,
    )
    assert.equal(
      iframeCdp.pageErrors.length,
      0,
      `Iframe page errors: ${iframeCdp.pageErrors.join('; ')}`,
    )

    console.log('LIVE MODEL SMOKE VERIFICATION PASSED!')
  } catch (err) {
    failed = true
    if (mainCdp) {
      try {
        const failShot = join(screenshotDir, 'live-fail.png')
        await mainCdp.screenshot(failShot)
        console.error('[DIAG FAIL SCREENSHOT]', failShot)
      } catch {
        // ignore screenshot failure
      }
    }
    throw err
  } finally {
    iframeCdp?.close()
    mainCdp?.close()
    try {
      electronProc.kill('SIGTERM')
    } catch {
      // ignore
    }
    await sleep(600)
    if (!failed && !process.env.FLY_UI_LIVE_SCREENSHOT_DIR) {
      try {
        rmSync(isoRoot, { recursive: true, force: true })
      } catch {
        // ignore
      }
    } else if (failed) {
      console.error('[DIAG ISOLATED DIR KEPT]', isoRoot)
    }
    if (stderrBuf.trim()) {
      console.log('[ELECTRON STDERR TAIL]', stderrBuf.slice(-400))
    }
  }
}

main().catch((err) => {
  console.error('LIVE MODEL SMOKE FAILED:', err)
  process.exit(1)
})
