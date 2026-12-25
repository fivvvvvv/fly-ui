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
import { verifyStandaloneReactArtboard } from './verify-standalone-react.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const require = createRequire(join(REPO_ROOT, 'package.json'))
const electronBinary = require('electron')

const DEFAULT_NATURAL_PROMPT =
  '帮我做一个极简个人记账与月度预算应用，包含本月收支概览卡片、按分类筛选消费记录、以及月度/季度视图切换，界面清爽克制。'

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
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!res.ok) throw new Error(`CDP /json/list status ${res.status}`)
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
          t.url &&
          t.url !== 'about:blank' &&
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

async function waitForArtboardIframeTarget(port, artboardId, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const targets = await listCdpTargets(port)
      const frame = targets.find(
        (t) =>
          t.webSocketDebuggerUrl &&
          t.url &&
          t.url.includes(`/${artboardId}/`) &&
          !t.url.includes('fly_cdp=1'),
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
  const realInstall =
    process.argv.includes('--real-install') || process.env.FLY_UI_LIVE_REAL_INSTALL === '1'
  const rawVariants = Number(process.env.FLY_UI_LIVE_VARIANTS || '1')
  const desiredVariants = rawVariants === 2 || rawVariants === 3 ? rawVariants : 1
  const prompt = process.env.FLY_UI_LIVE_PROMPT?.trim() || DEFAULT_NATURAL_PROMPT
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
      cdpAuditEnabled: cfg.preferences?.cdpAuditEnabled ?? true,
      cdpAuditMaxRounds: cfg.preferences?.cdpAuditMaxRounds ?? 1,
      enabledRoutes: cfg.modelRoutes.filter(r => r.enabled).map(r => ({
        roleSlot: r.roleSlot,
        provider: r.provider,
        modelName: r.modelName,
        hasSecret: r.hasSecret,
      }))
    }))`)
    console.log('[LIVE ROUTES]', JSON.stringify(routeCheck.enabledRoutes))
    console.log(
      '[LIVE CDP AUDIT PREFS]',
      JSON.stringify({
        cdpAuditEnabled: routeCheck.cdpAuditEnabled,
        cdpAuditMaxRounds: routeCheck.cdpAuditMaxRounds,
      }),
    )
    assert.ok(
      routeCheck.enabledRoutes.length > 0,
      'At least one enabled Model Route is required for live smoke verification',
    )

    const geomInitial = await checkGeometry(mainCdp, 'initial-load')
    assert.equal(geomInitial.topbarOverlap, false, 'Topbar sections must not overlap')
    assert.equal(geomInitial.topbarOverflow, false, 'Topbar must not overflow horizontally')

    // 1) Create a brand new standalone project and verify clean empty state
    const projectName = `Live User Flow ${Date.now().toString().slice(-4)}`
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
      'empty stage state on new project',
    )

    const initialFlowCount = await mainCdp.eval(
      `document.querySelectorAll('.msg-user, [data-testid="run-trace-card"], .phase-capsule, [data-testid="brief-card"]').length`,
    )
    assert.equal(initialFlowCount, 0, 'New standalone project must start with zero residual messages')

    // Ensure default Canvas Dock layout before simulating a normal user sending text
    const initialLayout = await mainCdp.eval(
      `document.querySelector('[data-testid="workbench-root"]')?.getAttribute('data-layout') || ''`,
    )
    if (initialLayout !== 'dock') {
      await mainCdp.eval(`(() => {
        const segs = Array.from(document.querySelectorAll('[data-testid="workbench-topbar"] .seg-btn'));
        segs[0]?.click();
      })()`)
      await sleep(150)
    }

    // 2) Send a pure natural-language prompt (no internal/technical terms)
    if (useFastSkip) {
      await mainCdp.eval(`(() => {
        const btn = document.querySelector('[data-testid="composer-fast-skip-btn"]');
        if (btn) btn.click();
      })()`)
      await sleep(100)
    }
    console.log('[USER PROMPT]', prompt)
    await mainCdp.setInputValue('.composer-textarea', prompt)
    await sleep(100)
    await mainCdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    const obsTelemetry = {
      sawRunPill: false,
      sawComposerProgress: false,
      sawRunTrace: false,
      sawThinkingStream: false,
      sawSkeleton: false,
      sawVisualAuditStage: false,
      sawVisualAuditSection: false,
    }

    const inspectLiveObservability = async () =>
      mainCdp.eval(`(() => {
        const pill = document.querySelector('[data-testid="topbar-run-pill"]');
        const strip = document.querySelector('[data-testid="composer-progress-strip"]');
        const traceCards = Array.from(document.querySelectorAll('[data-testid="run-trace-card"]'));
        const thinking = document.querySelector('[data-testid="run-trace-thinking"]');
        const visualAudit = document.querySelector('[data-testid="run-trace-visual-audit"]');
        const skeletons = document.querySelectorAll('[data-testid="canvas-generating-skeleton"]');
        const errPanel = document.querySelector('[data-testid="run-trace-error-panel"]');
        const errCard = traceCards.find(el => el.getAttribute('data-status') === 'error');
        const missingKey = document.querySelector('[data-testid="missing-key-guidance-card"]');
        const briefConfirm = document.querySelector('[data-testid="brief-confirm-btn"]');
        const nodes = Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]'));
        const errDetail = errPanel
          ? (errPanel.textContent || '').replace(/\\s+/g, ' ').trim()
          : errCard
            ? (errCard.textContent || '').replace(/\\s+/g, ' ').trim()
            : missingKey
              ? (missingKey.textContent || '').replace(/\\s+/g, ' ').trim()
              : pill?.getAttribute('data-status') === 'error'
                ? (pill.textContent || '').replace(/\\s+/g, ' ').trim()
                : '';
        return {
          pillStatus: pill?.getAttribute('data-status') || '',
          pillText: (pill?.textContent || '').replace(/\\s+/g, ' ').trim(),
          stripText: (strip?.textContent || '').replace(/\\s+/g, ' ').trim(),
          traceCount: traceCards.length,
          hasThinking: Boolean(thinking),
          hasVisualAudit: Boolean(visualAudit),
          skeletonCount: skeletons.length,
          hasBriefConfirm: Boolean(briefConfirm),
          artboardIds: nodes.map(n => n.getAttribute('data-testid').replace('artboard-node-', '')),
          firstBadge: nodes[0]
            ? (document.querySelector('[data-testid="artboard-tier-badge-' + nodes[0].getAttribute('data-testid').replace('artboard-node-', '') + '"]')?.textContent?.trim() || '')
            : '',
          errDetail,
        };
      })()`)

    const recordObs = (snap) => {
      if (snap.pillStatus) obsTelemetry.sawRunPill = true
      if (snap.stripText) obsTelemetry.sawComposerProgress = true
      if (snap.traceCount > 0) obsTelemetry.sawRunTrace = true
      if (snap.hasThinking) obsTelemetry.sawThinkingStream = true
      if (snap.skeletonCount > 0) obsTelemetry.sawSkeleton = true
      if (snap.hasVisualAudit) obsTelemetry.sawVisualAuditSection = true
      const combined = `${snap.pillText} ${snap.stripText}`
      if (/visual audit|visual self-heal|视觉自检|视觉自愈/i.test(combined)) {
        obsTelemetry.sawVisualAuditStage = true
      }
    }

    // 3) Wait for Stage 1 Design Brief while asserting live observability & instant error detection
    if (!useFastSkip) {
      console.log('Waiting for Stage 1 Design Brief (observing Run Pill / Composer progress / Run Trace)...')
      const stage1Deadline = Date.now() + 90000
      let stage1LastLog = ''
      let briefReady = false
      while (Date.now() < stage1Deadline) {
        const snap = await inspectLiveObservability()
        recordObs(snap)
        if (snap.errDetail) {
          throw new Error(`Stage 1 failed immediately in UI (zero blind wait): ${snap.errDetail}`)
        }
        const progressLine = snap.stripText || snap.pillText
        if (progressLine && progressLine !== stage1LastLog) {
          stage1LastLog = progressLine
          console.log('[STAGE1 LIVE]', progressLine)
        }
        if (snap.hasBriefConfirm) {
          briefReady = true
          break
        }
        await sleep(300)
      }
      assert.equal(briefReady, true, 'Timed out waiting for Stage 1 Design Brief confirmation card')

      const briefEngineState = await mainCdp.eval(`(() => {
        const btns = Array.from(document.querySelectorAll('[data-testid="brief-engine-control"] .seg-btn'));
        const activeIdx = btns.findIndex(b => b.classList.contains('active'));
        return {
          labels: btns.map(b => b.textContent?.trim()),
          activeIdx,
          activeLabel: activeIdx >= 0 ? btns[activeIdx].textContent?.trim() : null,
        };
      })()`)
      console.log('[BRIEF DEFAULT ENGINE]', JSON.stringify(briefEngineState))
      assert.equal(
        briefEngineState.activeIdx,
        2,
        `Expected default Design Brief engine to be app-runtime (React, idx=2), got ${JSON.stringify(briefEngineState)}`,
      )

      const selectedVariant = await mainCdp.eval(`(() => {
        const btns = Array.from(document.querySelectorAll('[data-testid="brief-control-variantCount"] .seg-btn, .brief-row .segmented .seg-btn'));
        const target = btns.find(b => b.textContent?.trim() === ${JSON.stringify(String(desiredVariants))});
        if (!target) return null;
        target.click();
        return target.textContent?.trim() || null;
      })()`)
      console.log('[BRIEF VARIANT COUNT]', JSON.stringify({ desiredVariants, selectedVariant }))
      await sleep(100)
      await mainCdp.screenshot(join(screenshotDir, 'live-0-brief.png'))

      // Confirm without manually overriding the engine
      await mainCdp.eval(`document.querySelector('[data-testid="brief-confirm-btn"]').click()`)
    } else {
      console.log('FLY_UI_LIVE_FAST_SKIP=1: checking for fast-skip or auto-confirming brief...')
      await sleep(500)
      await mainCdp.eval(`(() => {
        const btn = document.querySelector('[data-testid="brief-confirm-btn"]');
        if (btn) btn.click();
      })()`)
    }

    // 4) Wait for Stage 2 real LLM React Artboard generation (and abort immediately on UI error)
    const stage2TimeoutMs = Math.max(210000, desiredVariants * 150000)
    console.log(
      `Waiting for Stage 2 real LLM React Artboard generation (variants=${desiredVariants}, timeout=${stage2TimeoutMs}ms)...`,
    )
    const stage2Deadline = Date.now() + stage2TimeoutMs
    let genOutcome = null
    let lastProgressText = ''
    while (Date.now() < stage2Deadline) {
      const snap = await inspectLiveObservability()
      recordObs(snap)
      if (snap.artboardIds.length > 0) {
        genOutcome = { done: true, ok: true, id: snap.artboardIds[0], badge: snap.firstBadge }
        break
      }
      if (snap.errDetail) {
        genOutcome = { done: true, ok: false, error: snap.errDetail }
        break
      }
      const prog = [snap.pillText, snap.stripText].filter(Boolean).join(' | ')
      if (prog && prog !== lastProgressText) {
        lastProgressText = prog
        console.log('[STAGE2 LIVE]', lastProgressText)
      }
      await sleep(400)
    }
    if (!genOutcome) {
      throw new Error(`Timed out waiting for generated Artboard node or Stage 2 error (lastProgress="${lastProgressText}")`)
    }
    if (!genOutcome.ok) {
      throw new Error(`Stage 2 generation failed in UI: ${genOutcome.error}`)
    }
    console.log('[OBSERVABILITY TELEMETRY]', JSON.stringify(obsTelemetry))
    assert.equal(
      obsTelemetry.sawRunPill,
      true,
      'User must observe TopBar Run Pill during real generation flow',
    )
    assert.equal(
      obsTelemetry.sawRunTrace,
      true,
      'User must observe Run Trace card in Design Flow feed during/after generation',
    )
    assert.ok(
      obsTelemetry.sawComposerProgress || obsTelemetry.sawSkeleton,
      'User must observe live Composer progress strip or Canvas Stage skeleton during generation',
    )
    const genArtboardId = genOutcome.id
    console.log('[GENERATED ARTBOARD]', JSON.stringify(genOutcome))
    assert.ok(
      genOutcome.badge.includes('App Runtime') || genOutcome.badge.includes('React'),
      `Expected app-runtime/React tier badge, got "${genOutcome.badge}"`,
    )

    // 5) Verify live React DOM rendering, zero compile overlay, zero broken images, zero disk pollution
    const genFrameTarget = await waitForArtboardIframeTarget(cdpPort, genArtboardId, 25000)
    iframeCdp = new CdpClient(genFrameTarget.webSocketDebuggerUrl)
    await iframeCdp.connect()

    const renderedStats = await waitFor(
      iframeCdp,
      `(() => {
        const errOverlay = document.getElementById('fly-runtime-compile-error');
        if (errOverlay) return { compileError: errOverlay.textContent || 'Compile error' };
        const root = document.getElementById('root');
        if (!root) return null;
        const text = (root.innerText || root.textContent || '').trim();
        const locs = document.querySelectorAll('[data-fly-loc]');
        if (locs.length < 3 || text.length < 20) return null;
        const brokenImgs = Array.from(document.querySelectorAll('img')).filter(i => !i.complete || i.naturalWidth === 0).length;
        const buttons = Array.from(root.querySelectorAll('button')).length;
        return {
          locCount: locs.length,
          textLength: text.length,
          stylesheets: document.styleSheets.length,
          buttons,
          brokenImgs,
          hasHeading: Boolean(document.querySelector('h1, h2')),
        };
      })()`,
      25000,
      'rendered auto-instrumented React DOM',
    )
    console.log('[RENDERED DOM]', JSON.stringify(renderedStats))
    assert.ok(!renderedStats.compileError, `Runtime compile error: ${renderedStats.compileError}`)
    assert.equal(renderedStats.brokenImgs, 0, 'Zero broken images expected')
    assert.ok(renderedStats.stylesheets > 0, 'Expected stylesheets loaded in live preview')

    const projMeta = await mainCdp.eval(
      `window.flyApi.project.listRecent().then(list => list.find(p => p.name === ${JSON.stringify(projectName)}))`,
    )
    assert.ok(projMeta?.rootPath, 'Expected generated project rootPath')
    const artboardDir = join(projMeta.rootPath, 'artboards', genArtboardId)

    // 5b) Verify automatic Visual Audit stage completed cleanly without blocking generation (or degraded smoothly if model lacks vision)
    await waitFor(
      mainCdp,
      `(() => {
        const pill = document.querySelector('[data-testid="topbar-run-pill"]');
        return !pill || pill.getAttribute('data-status') !== 'running';
      })()`,
      60000,
      'automatic Visual Audit stage finished without blocking',
    )
    const liveVisualAuditReport = await mainCdp.eval(`(async () => {
      const session = await window.flyApi.agent.getSession({ projectId: ${JSON.stringify(projMeta.id)} });
      const msgs = session?.messages || [];
      let latestAudit = null;
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        const va = msgs[i].visualAudit || msgs[i].runTrace?.visualAudit || (msgs[i].visualAudits && msgs[i].visualAudits[0]);
        if (va) {
          latestAudit = va;
          break;
        }
      }
      const cdpDiag = await window.flyApi.cdp.getDiagnostics();
      const hasVisualAuditUi = Boolean(document.querySelector('[data-testid="run-trace-visual-audit"]'));
      return { latestAudit, cdpDiag, hasVisualAuditUi };
    })()`)
    console.log(
      '[LIVE VISUAL AUDIT]',
      JSON.stringify({
        enabled: routeCheck.cdpAuditEnabled,
        sawVisualAuditStage: obsTelemetry.sawVisualAuditStage,
        hasVisualAuditUi: liveVisualAuditReport.hasVisualAuditUi,
        cdpDiag: liveVisualAuditReport.cdpDiag,
        summary: liveVisualAuditReport.latestAudit
          ? {
              artboardId: liveVisualAuditReport.latestAudit.artboardId,
              status: liveVisualAuditReport.latestAudit.status,
              passed: liveVisualAuditReport.latestAudit.passed,
              visionStatus: liveVisualAuditReport.latestAudit.visionStatus,
              hardFaultCount: liveVisualAuditReport.latestAudit.metrics?.hardFaultCount ?? 0,
              roundsExecuted: liveVisualAuditReport.latestAudit.roundsExecuted,
              rolledBack: liveVisualAuditReport.latestAudit.rolledBack,
              summaryEn: liveVisualAuditReport.latestAudit.summaryEn,
            }
          : null,
      }),
    )
    assert.equal(
      liveVisualAuditReport.cdpDiag?.attachedDebuggers ?? 0,
      0,
      `Expected 0 leaked CDP debugger handles after live run, got ${JSON.stringify(liveVisualAuditReport.cdpDiag)}`,
    )
    if (routeCheck.cdpAuditEnabled) {
      assert.ok(
        liveVisualAuditReport.latestAudit,
        'Expected automatic Visual Audit summary persisted in Run Trace when cdpAuditEnabled is true',
      )
      const validVisionStatuses = new Set([
        'used',
        'skipped_not_needed',
        'degraded_no_vision',
        'degraded_error',
      ])
      assert.ok(
        validVisionStatuses.has(liveVisualAuditReport.latestAudit.visionStatus),
        `Unexpected visionStatus: ${liveVisualAuditReport.latestAudit.visionStatus}`,
      )
      const liveSessionPath = join(projMeta.rootPath, '.fly-ui', 'sessions', 'current.json')
      if (existsSync(liveSessionPath)) {
        const sessionRaw = readFileSync(liveSessionPath, 'utf8')
        assert.equal(
          sessionRaw.includes('dataBase64'),
          false,
          'Live session JSON must not persist large PNG dataBase64 payloads',
        )
      }
    }

    // 6) Verify Interact Mode real click interaction inside iframe, then exit back to Design Mode
    await mainCdp.eval(`document.querySelector('[data-testid="interact-toggle-${genArtboardId}"]')?.click()`)
    await waitFor(
      iframeCdp,
      `document.documentElement.getAttribute('data-fly-mode') === 'interact'`,
      5000,
      'entered Interact Mode',
    )
    const interactResult = await iframeCdp.eval(`(async () => {
      const getVisibleButtons = () => Array.from(document.querySelectorAll('#root button')).filter(b => {
        const r = b.getBoundingClientRect();
        return !b.disabled && r.width > 0 && r.height > 0 && (b.textContent || '').trim().length > 0;
      });
      const initialButtons = getVisibleButtons();
      if (initialButtons.length === 0) return { clicked: false, buttonCount: 0, interactChanged: false, hasErrorOverlay: false };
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
        await new Promise(r => setTimeout(r, 200));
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
          return {
            clicked: true,
            buttonCount: initialButtons.length,
            label,
            tried,
            beforeLen: beforeText.length,
            afterLen: afterText.length,
            interactChanged: true,
            hasErrorOverlay: Boolean(document.getElementById('fly-runtime-compile-error')),
          };
        }
      }
      return {
        clicked: true,
        buttonCount: initialButtons.length,
        tried,
        interactChanged: false,
        hasErrorOverlay: Boolean(document.getElementById('fly-runtime-compile-error')),
      };
    })()`)
    console.log('[INTERACT MODE]', JSON.stringify(interactResult))
    assert.ok(interactResult.buttonCount > 0, 'Expected at least one clickable button in Interact Mode')
    assert.equal(interactResult.clicked, true, 'Expected Interact Mode button click to succeed')
    assert.equal(interactResult.hasErrorOverlay, false, 'Interact Mode click must not trigger compile error')
    assert.equal(
      interactResult.interactChanged,
      true,
      `Interact Mode clicks (${JSON.stringify(interactResult.tried)}) produced no observable DOM or state change`,
    )

    await mainCdp.eval(`document.querySelector('[data-testid="interact-toggle-${genArtboardId}"]')?.click()`)
    await waitFor(
      iframeCdp,
      `document.documentElement.getAttribute('data-fly-mode') === 'design'`,
      5000,
      'returned to Design Mode',
    )

    // 7) Select a static text node in Design Mode -> verify Direct Patch & byte-identical Undo
    const pickedTarget = await iframeCdp.eval(`(() => {
      const candidates = Array.from(document.querySelectorAll('h1[data-fly-loc], h2[data-fly-loc], p[data-fly-loc], span[data-fly-loc], button[data-fly-loc]'));
      const staticNode = candidates.find(
        el => el.children.length === 0 && el.getAttribute('data-fly-text-dynamic') !== 'true' && (el.textContent || '').trim().length > 0,
      );
      if (!staticNode) return null;
      staticNode.click();
      return { loc: staticNode.getAttribute('data-fly-loc'), tag: staticNode.tagName, text: (staticNode.textContent || '').trim() };
    })()`)
    assert.ok(pickedTarget, 'Expected at least one selectable static text node with data-fly-loc')
    console.log('[DESIGN MODE PICK]', JSON.stringify(pickedTarget))

    await waitFor(
      mainCdp,
      `Boolean(document.querySelector('[data-testid="inspector-text-input"]'))`,
      6000,
      'RightInspector Style tab',
    )
    await sleep(300)
    await mainCdp.screenshot(join(screenshotDir, 'live-1-inspector.png'))

    const h1RelPath = pickedTarget.loc.split(':')[0]
    const diskSourcePath = join(artboardDir, h1RelPath)
    const diskBefore = readFileSync(diskSourcePath, 'utf8')
    assert.equal(diskBefore.includes('data-fly-loc'), false, 'Disk source must stay zero-pollution')

    const textDisabled = await mainCdp.eval(
      `Boolean(document.querySelector('[data-testid="inspector-text-input"]')?.disabled)`,
    )
    assert.equal(
      textDisabled,
      false,
      `Selected static text node (${pickedTarget.loc}) must be editable in RightInspector`,
    )
    const markerText = 'Fly-UI Live Patch OK'
    await mainCdp.setInputValue('[data-testid="inspector-text-input"]', markerText)
    await sleep(800)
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
    await sleep(800)
    const diskAfterUndo = readFileSync(diskSourcePath, 'utf8')
    assert.equal(diskAfterUndo, diskBefore, 'Undo must restore byte-identical source on disk')

    // 8) Verify Code & Tokens tabs + RightInspector geometry + zero errors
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

    // 9) Standalone React project typecheck + build + vite dev + preview + real browser render verification outside Fly-UI
    console.log(
      `Verifying generated React project typecheck/build/dev/preview standalone outside Fly-UI (realInstall=${realInstall})...`,
    )
    const standaloneRes = await verifyStandaloneReactArtboard({
      artboardDir,
      repoRoot: REPO_ROOT,
      cdpPort,
      mainCdp,
      verifyInteractiveButton: true,
      verifyTypecheck: true,
      verifyDev: true,
      realInstall,
      minRootTextLength: 20,
    })
    console.log('[STANDALONE REACT]', JSON.stringify(standaloneRes))
    assert.ok(standaloneRes.ok)
    assert.equal(standaloneRes.typecheckOk, true, 'Standalone generated React project must pass tsc --noEmit')
    assert.ok(standaloneRes.devUrl, 'Standalone generated React project must start vite dev server')
    assert.equal(standaloneRes.devDomStats?.brokenImgs, 0, 'Standalone vite dev must render zero broken images')

    console.log('LIVE USER FLOW VERIFICATION PASSED!')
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
