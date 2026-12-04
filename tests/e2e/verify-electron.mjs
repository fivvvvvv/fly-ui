import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const REPO_ROOT = resolve(import.meta.dirname, '../..')
const SCREENSHOTS_DIR = process.env.FLY_UI_E2E_SCREENSHOTS || ''
if (SCREENSHOTS_DIR) {
  mkdirSync(SCREENSHOTS_DIR, { recursive: true })
}

const userDataDir = mkdtempSync(join(tmpdir(), 'fly-ui-e2e-'))
const sampleAttachPath = join(userDataDir, 'sample-spec.md')
writeFileSync(sampleAttachPath, '# Attached Spec\n- Keep zero AI-slop\n- Use tabular-nums\n', 'utf8')
const CDP_PORT = Number(process.env.FLY_UI_CDP_PORT || 9231)

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function listCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!res.ok) throw new Error('Failed to fetch CDP targets')
  return res.json()
}

async function waitForMainTarget(port, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await listCdpTargets(port)
      const mainPage = list.find(
        (t) => t.type === 'page' && t.url && !t.url.startsWith('http://127.0.0.1:'),
      )
      if (mainPage?.webSocketDebuggerUrl) {
        return { mainPage, allTargets: list }
      }
    } catch {
      // retry until renderer initializes
    }
    await sleep(250)
  }
  throw new Error('Timed out waiting for Electron CDP target')
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.errors = []
    this.warnings = []
    this.ready = new Promise((resolveReady, rejectReady) => {
      this.ws.addEventListener('open', resolveReady, { once: true })
      this.ws.addEventListener('error', rejectReady, { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: resFn, reject: rejFn } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rejFn(new Error(msg.error.message))
        else resFn(msg.result)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(JSON.stringify(msg.params))
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          this.errors.push(JSON.stringify(msg.params.args))
        } else if (msg.params?.type === 'warning') {
          this.warnings.push(JSON.stringify(msg.params.args))
        }
      }
    })
  }

  async connect() {
    await this.ready
    await this.call('Runtime.enable')
    await this.call('Page.enable')
    await this.call('DOM.enable')
  }

  call(method, params = {}) {
    const id = this.nextId++
    return new Promise((resFn, rejFn) => {
      this.pending.set(id, { resolve: resFn, reject: rejFn })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${JSON.stringify(res.exceptionDetails)}`)
    }
    return res.result?.value
  }

  async screenshot(filename) {
    if (!SCREENSHOTS_DIR) return null
    const res = await this.call('Page.captureScreenshot', { format: 'png' })
    const outPath = join(SCREENSHOTS_DIR, filename)
    writeFileSync(outPath, Buffer.from(res.data, 'base64'))
    return outPath
  }

  async clickAt(x, y) {
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
    })
    await this.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    })
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    })
  }

  async pressKey(key, code, windowsVirtualKeyCode, modifiers = 0) {
    await this.call('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      modifiers,
    })
    await this.call('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      modifiers,
    })
  }

  async clickSelector(selector) {
    const rect = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`)
    assert.ok(rect, `Selector not found for clickSelector: ${selector}`)
    await this.clickAt(rect.x, rect.y)
  }

  async rightClickSelector(selector) {
    const rect = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`)
    assert.ok(rect, `Selector not found for rightClickSelector: ${selector}`)
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el?.dispatchEvent(new MouseEvent('contextmenu', { clientX: ${rect.x}, clientY: ${rect.y}, bubbles: true, cancelable: true }));
    })()`)
  }

  close() {
    this.ws.close()
  }
}

function launchElectron() {
  const electronBin = join(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron',
  )
  const proc = spawn(electronBin, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: REPO_ROOT,
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      FLY_UI_USER_DATA_DIR: userDataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderrLogs = ''
  let stdoutLogs = ''
  proc.stdout.on('data', (d) => (stdoutLogs += d.toString()))
  proc.stderr.on('data', (d) => (stderrLogs += d.toString()))
  return { proc, getStdout: () => stdoutLogs, getStderr: () => stderrLogs }
}

async function run() {
  console.log('1) Checking production bundle size convergence...')
  const assetDir = join(REPO_ROOT, 'out/renderer/assets')
  const jsAsset = readdirSync(assetDir).find((f) => f.endsWith('.js'))
  assert.ok(jsAsset, 'Missing minified renderer bundle in out/renderer/assets; run npm run build first')
  const jsSizeKb = Math.round(statSync(join(assetDir, jsAsset)).size / 1024)
  console.log(`   Minified renderer bundle ${jsAsset}: ${jsSizeKb} kB`)
  assert.ok(jsSizeKb < 650, `Expected minified renderer JS < 650kB, got ${jsSizeKb}kB`)

  console.log('2) Launching built Electron app with isolated userData:', userDataDir)
  let instance = launchElectron()
  let cdp = null
  let iframeCdp = null

  try {
    const { mainPage } = await waitForMainTarget(CDP_PORT)
    cdp = new CdpClient(mainPage.webSocketDebuggerUrl)
    await cdp.connect()
    await sleep(1600)

    // A) Optical Prismatic --prism-angle refraction & 0fps idle
    const prismCheck = await cdp.eval(`(async () => {
      const shell = document.querySelector('[data-testid="prism-shell"]');
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 250, clientY: 780, bubbles: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const bg1 = getComputedStyle(shell, '::before').backgroundImage;
      const ang1 = shell.style.getPropertyValue('--prism-angle');

      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 1120, clientY: 780, bubbles: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const bg2 = getComputedStyle(shell, '::before').backgroundImage;
      const ang2 = shell.style.getPropertyValue('--prism-angle');

      await new Promise(r => setTimeout(r, 280));
      const idleAnims = shell.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length;
      const idleCssAnims = shell.getAnimations({ subtree: true }).filter(a => a.playState === 'running' && a instanceof CSSAnimation).length;
      return { bg1, bg2, ang1, ang2, idleAnims, idleCssAnims };
    })()`)
    console.log('   Prism refraction check:', {
      ang1: prismCheck.ang1,
      ang2: prismCheck.ang2,
      gradientChanged: prismCheck.bg1 !== prismCheck.bg2,
      idleAnims: prismCheck.idleAnims,
      idleCssAnims: prismCheck.idleCssAnims,
    })
    assert.notEqual(prismCheck.ang1, prismCheck.ang2)
    assert.notEqual(prismCheck.bg1, prismCheck.bg2)
    assert.equal(prismCheck.idleAnims, 0)
    assert.equal(prismCheck.idleCssAnims, 0)

    // B) Native non-passive wheel zoom + trackpad two-finger pan
    const wheelRes = await cdp.eval(`(async () => {
      const vp = document.querySelector('[data-testid="canvas-stage"]');
      const zoomBefore = document.querySelector('[data-testid="zoom-reset-btn"]').textContent;
      vp.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, deltaX: 0, clientX: 500, clientY: 400, bubbles: true, cancelable: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const zoomAfter = document.querySelector('[data-testid="zoom-reset-btn"]').textContent;
      const worldBeforePan = document.querySelector('.stage-world').style.transform;
      vp.dispatchEvent(new WheelEvent('wheel', { deltaY: -18, deltaX: -24, clientX: 500, clientY: 400, bubbles: true, cancelable: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const worldAfterPan = document.querySelector('.stage-world').style.transform;
      return { zoomBefore, zoomAfter, worldBeforePan, worldAfterPan };
    })()`)
    console.log('   Wheel zoom & trackpad pan:', wheelRes)
    assert.notEqual(wheelRes.zoomBefore, wheelRes.zoomAfter)
    assert.notEqual(wheelRes.worldBeforePan, wheelRes.worldAfterPan)

    // C) Overlay avoidance: Dock Drawer + Right Inspector + Onboarding Strip
    await cdp.eval(`document.querySelector('[data-testid="toggle-left-btn"]').click()`)
    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(300)
    const overlapCheck = await cdp.eval(`(() => {
      const strip = document.querySelector('[data-testid="onboarding-strip"]').getBoundingClientRect();
      const closeBtn = document.querySelector('[data-testid="close-drawer-btn"]').getBoundingClientRect();
      const overlaps = !(strip.right <= closeBtn.left || strip.left >= closeBtn.right || strip.bottom <= closeBtn.top || strip.top >= closeBtn.bottom);
      return { overlaps, stripLeft: strip.left, closeRight: closeBtn.right };
    })()`)
    console.log('   Drawer vs Onboarding strip overlap check:', overlapCheck)
    assert.equal(overlapCheck.overlaps, false)
    await cdp.screenshot('e2e_1_dock_drawer_inspector.png')
    await cdp.eval(`document.querySelector('[data-testid="close-drawer-btn"]').click()`)
    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(250)

    // D) Snapshot filmstrip: composer yields in Dock AND Split-collapsed, and wheel inside filmstrip is NOT prevented
    await cdp.eval(`document.querySelector('[data-testid="history-btn-ab-v1"]').click()`)
    await sleep(250)
    const filmstripDockCheck = await cdp.eval(`(() => {
      const fs = document.querySelector('[data-testid="snapshot-filmstrip"]');
      const list = fs.querySelector('.filmstrip-list');
      const wheelEv = new WheelEvent('wheel', { deltaY: 40, deltaX: 40, bubbles: true, cancelable: true });
      const notCancelled = list.dispatchEvent(wheelEv);
      const comp = document.querySelector('[data-testid="prismatic-composer"]');
      return {
        filmstripVisible: Boolean(fs),
        wheelAllowedOnFilmstrip: notCancelled,
        composerPointerEvents: getComputedStyle(comp).pointerEvents,
        composerOpacity: getComputedStyle(comp).opacity
      };
    })()`)
    console.log('   Snapshot filmstrip check (Dock):', filmstripDockCheck)
    assert.equal(filmstripDockCheck.filmstripVisible, true)
    assert.equal(filmstripDockCheck.wheelAllowedOnFilmstrip, true)
    assert.equal(filmstripDockCheck.composerPointerEvents, 'none')
    assert.equal(filmstripDockCheck.composerOpacity, '0')
    await cdp.screenshot('e2e_2_snapshot_filmstrip.png')

    // Also test Studio Split collapsed composer yielding to Snapshot filmstrip
    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Studio Split'))?.click()`)
    await sleep(200)
    await cdp.eval(`document.querySelector('[data-testid="toggle-left-btn"]').click()`)
    await sleep(200)
    const filmstripSplitCollapsed = await cdp.eval(`(() => {
      const comp = document.querySelector('[data-testid="prismatic-composer"]');
      return {
        opacity: getComputedStyle(comp).opacity,
        pointerEvents: getComputedStyle(comp).pointerEvents,
      };
    })()`)
    assert.equal(filmstripSplitCollapsed.opacity, '0')
    assert.equal(filmstripSplitCollapsed.pointerEvents, 'none')

    // Close filmstrip and restore Dock layout
    await cdp.eval(`document.querySelector('[data-testid="snapshot-filmstrip"] button')?.click()`)
    await sleep(150)

    // E) Dialogue Focus -> jump to ab-v2 -> wait 300ms -> confirm focus NOT overwritten + zero iframe reload
    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Dialogue Focus'))?.click()`)
    await sleep(250)
    await cdp.eval(`document.querySelector('[data-testid="focus-rail-card-ab-v2"]')?.click()`)
    await sleep(320)
    const focusJump = await cdp.eval(`({
      layout: document.querySelector('[data-testid="workbench-root"]').getAttribute('data-layout'),
      zoom: document.querySelector('[data-testid="zoom-reset-btn"]').textContent,
      loads: Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]')).map(n => Number(n.getAttribute('data-iframe-loads')))
    })`)
    console.log('   Dialogue Focus -> ab-v2 jump check:', focusJump)
    assert.equal(focusJump.layout, 'dock')
    assert.equal(focusJump.zoom, '85%')
    assert.deepEqual(focusJump.loads, [1, 1, 1])

    // F) Connect inside ab-v1 iframe, shortcuts, spoofed postMessage rejection, Undo/Redo, Brand Accent editing & Esc modal isolation
    const allTargets = await listCdpTargets(CDP_PORT)
    const ab1Target = allTargets.find((t) => t.url && t.url.includes('/ab-v1/'))
    if (ab1Target?.webSocketDebuggerUrl) {
      iframeCdp = new CdpClient(ab1Target.webSocketDebuggerUrl)
      await iframeCdp.connect()

      // Reject spoofed postMessage from parent/wrong origin
      await cdp.eval(`window.postMessage({ type: 'FLY_ELEMENT_SELECTED', element: { artboardId: 'ab-v1', loc: 'Spoof.tsx:1:1', kind: 'text', computed: { text: 'HACK', color: '#000000', backgroundColor: '#ffffff', fontSize: 12, borderRadius: 0, paddingTop: 0, tagName: 'div' }, rect: { left: 0, top: 0, width: 10, height: 10 } } }, '*')`)
      await sleep(100)
      assert.equal(
        await cdp.eval(`Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`),
        false,
      )

      // Real element click inside iframe
      await iframeCdp.eval(`document.querySelector('[data-fly-loc="Hero.tsx:38:8"]')?.click()`)
      await sleep(250)
      assert.equal(
        await cdp.eval(`Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`),
        true,
      )

      // Test Esc isolation when a modal (Command Palette) is open: Esc must close modal ONLY and NOT clear floating-action-bar!
      await cdp.eval(`document.querySelector('[data-testid="cmdk-trigger"]').click()`)
      await sleep(150)
      assert.equal(await cdp.eval(`Boolean(document.querySelector('[role="dialog"]'))`), true)
      await cdp.pressKey('Escape', 'Escape', 27)
      await sleep(200)
      assert.equal(
        await cdp.eval(`Boolean(document.querySelector('[role="dialog"]'))`),
        false,
        'Expected Command Palette to close on native Escape',
      )
      assert.equal(
        await cdp.eval(`Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`),
        true,
        'Closing modal via Esc must not clear canvas selection underneath',
      )

      // Test Brand Accent keyboard editing (partial backspace + typing full hex)
      await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(2)')
      await sleep(150)
      const accentEdit = await cdp.eval(`(async () => {
        const inputs = Array.from(document.querySelectorAll('[data-testid="right-inspector"] input.prop-input'));
        const accentInput = inputs[inputs.length - 1];
        accentInput.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(accentInput, '#0D9');
        accentInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        const midDraft = accentInput.value;
        setter.call(accentInput, '#0D9488');
        accentInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        const liveProjAccent = getComputedStyle(document.documentElement).getPropertyValue('--proj-accent').trim();
        return { midDraft, liveProjAccent };
      })()`)
      console.log('   Brand Accent keyboard edit check:', accentEdit)
      assert.equal(accentEdit.midDraft, '#0D9')
      assert.equal(accentEdit.liveProjAccent, '#0D9488')
      await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(1)')
      await sleep(100)

      // Test iframe Cmd+0 / Cmd+[ / Esc (when no modal open -> clears selection) + Undo/Redo
      await iframeCdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', code: 'Digit0', metaKey: true, bubbles: true, cancelable: true }))`)
      await sleep(150)
      await iframeCdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true }))`)
      await sleep(150)
      assert.equal(await cdp.eval(`document.querySelector('[data-testid="workbench-root"]').classList.contains('drawer-open')`), true)
      await iframeCdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true }))`)
      await sleep(150)
      await iframeCdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`)
      await sleep(150)
      assert.equal(
        await cdp.eval(`Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`),
        false,
      )

      // Undo/Redo Inspector edit
      await iframeCdp.eval(`document.querySelector('[data-fly-loc="Hero.tsx:38:8"]')?.click()`)
      await sleep(200)
      const origText = await cdp.eval(`document.querySelector('[data-testid="inspector-text-input"]').value`)
      await cdp.eval(`(() => {
        const inp = document.querySelector('[data-testid="inspector-text-input"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'Updated CTA Label');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await sleep(150)
      assert.equal(await cdp.eval(`document.querySelector('[data-testid="inspector-text-input"]').value`), 'Updated CTA Label')
      await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }))`)
      await sleep(150)
      assert.equal(await cdp.eval(`document.querySelector('[data-testid="inspector-text-input"]').value`), origText)
      await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))`)
      await sleep(150)
      assert.equal(await cdp.eval(`document.querySelector('[data-testid="inspector-text-input"]').value`), 'Updated CTA Label')

      await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
      await sleep(150)
      iframeCdp.close()
      iframeCdp = null
    }

    // G) Space + window.blur resets panning state cleanly
    await cdp.eval(`(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const activePan = document.querySelector('[data-testid="canvas-stage"]').classList.contains('panning');
      window.dispatchEvent(new Event('blur'));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const afterBlur = document.querySelector('[data-testid="canvas-stage"]').classList.contains('panning');
      if (!activePan || afterBlur) throw new Error('Space blur reset failed: ' + activePan + '/' + afterBlur);
    })()`)

    // H) ExpandedPrdModal preserves unsaved localText when attaching files + full chip workflow
    await cdp.eval(`document.querySelector('[data-testid="expand-composer-btn"]').click()`)
    await sleep(200)
    await cdp.eval(`(() => {
      const ta = document.querySelector('[data-testid="expanded-prd-textarea"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'UNSAVED_PRD_DRAFT_KEEP_ME');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(100)
    const modalDoc = await cdp.call('DOM.getDocument')
    const modalFileInput = await cdp.call('DOM.querySelector', {
      nodeId: modalDoc.root.nodeId,
      selector: '[data-testid="prd-modal-file-input"]',
    })
    await cdp.call('DOM.setFileInputFiles', {
      nodeId: modalFileInput.nodeId,
      files: [sampleAttachPath],
    })
    await sleep(200)
    const keptDraft = await cdp.eval(`document.querySelector('[data-testid="expanded-prd-textarea"]').value`)
    assert.equal(keptDraft, 'UNSAVED_PRD_DRAFT_KEEP_ME', 'Attaching file in ExpandedPrdModal must preserve unsaved text')
    // Clean up attached file chip & close modal before next composer check
    await cdp.eval(`document.querySelector('.modal-card.wide-editor .chip-del')?.click()`)
    await sleep(100)
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label]')?.click()`)
    await sleep(150)
    assert.equal(await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`), 0)

    // Prismatic Composer: manual >500, paste fold, in-place edit, file attach, empty send merges full body
    const manual520 = await cdp.eval(`(() => {
      const ta = document.querySelector('.composer-textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'M'.repeat(520));
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      const len = ta.value.length;
      setter.call(ta, '');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return len;
    })()`)
    assert.equal(manual520, 520)

    const pasteFold = await cdp.eval(`(async () => {
      const ta = document.querySelector('.composer-textarea');
      const ev = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', {
        value: { getData: (t) => (t === 'text/plain' ? 'P'.repeat(620) : '') }
      });
      ta.dispatchEvent(ev);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return document.querySelectorAll('[data-testid="composer-attachment-chips"] .attach-chip').length;
    })()`)
    assert.equal(pasteFold, 1)

    await cdp.eval(`document.querySelector('[data-testid="composer-attachment-chips"] .attach-chip')?.click()`)
    await sleep(250)
    const modalWidth = await cdp.eval(`document.querySelector('.modal-card.wide-editor')?.getBoundingClientRect().width`)
    assert.ok(modalWidth <= 760 && modalWidth >= 700, `Expected wide editor <= 760px, got ${modalWidth}`)
    await cdp.eval(`(() => {
      const ta = document.querySelector('[data-testid="expanded-prd-textarea"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'UNIQUE_FULL_PRD_BODY_' + 'A'.repeat(680));
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(100)
    await cdp.eval(`document.querySelector('[data-testid="fold-to-chip-btn"]')?.click()`)
    await sleep(200)
    assert.equal(
      await cdp.eval(`document.querySelectorAll('[data-testid="composer-attachment-chips"] .attach-chip').length`),
      1,
    )

    const docNode2 = await cdp.call('DOM.getDocument')
    const fileInputNode = await cdp.call('DOM.querySelector', {
      nodeId: docNode2.root.nodeId,
      selector: '[data-testid="composer-file-input"]',
    })
    await cdp.call('DOM.setFileInputFiles', {
      nodeId: fileInputNode.nodeId,
      files: [sampleAttachPath],
    })
    await sleep(250)
    assert.equal(
      await cdp.eval(`document.querySelectorAll('[data-testid="composer-attachment-chips"] .attach-chip').length`),
      2,
    )

    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await sleep(180)
    const sentInfo = await cdp.eval(`({
      bubbleText: document.querySelector('[data-testid="studio-companion"] .companion-bubble')?.textContent || '',
      companionMoodDuringRun: document.querySelector('[data-testid="studio-companion"]')?.getAttribute('data-mood')
    })`)
    console.log('   Full chip merge & Companion working state:', sentInfo)
    assert.equal(sentInfo.companionMoodDuringRun, 'working')
    assert.ok(sentInfo.bubbleText.includes('UNIQUE_FULL_PRD_BODY_'))

    await sleep(1250)
    assert.equal(await cdp.eval(`document.querySelector('[data-testid="studio-companion"]')?.getAttribute('data-mood')`), 'happy')
    await sleep(2700)
    assert.equal(await cdp.eval(`document.querySelector('[data-testid="studio-companion"]')?.getAttribute('data-mood')`), 'idle')

    // Cancel run resets to idle (never happy)
    await cdp.eval(`(() => {
      const ta = document.querySelector('.composer-textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'Test cancel run flow');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(60)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await sleep(150)
    assert.equal(
      await cdp.eval(`document.querySelector('[data-testid="prism-shell"]').getAnimations().some(a => a.playState === 'running' && a.animationName === 'prismSpin')`),
      true,
    )
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await sleep(200)
    assert.equal(await cdp.eval(`document.querySelector('[data-testid="studio-companion"]')?.getAttribute('data-mood')`), 'idle')

    // ContextMenu toggles Studio Companion
    await cdp.rightClickSelector('[data-testid="prism-shell"]')
    await sleep(250)
    await cdp.clickSelector('[data-testid="ctx-toggle-companion"]')
    await sleep(250)
    assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="studio-companion"]'))`), false)
    await cdp.rightClickSelector('[data-testid="prism-shell"]')
    await sleep(250)
    await cdp.clickSelector('[data-testid="ctx-toggle-companion"]')
    await sleep(250)
    assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="studio-companion"]'))`), true)

    // I) Empty API Key blocked + async safeStorage persistence
    await cdp.eval(`document.querySelector('[data-testid="open-settings-btn"]').click()`)
    await sleep(250)
    await cdp.eval(`document.querySelector('[data-testid="save-model-btn"]').click()`)
    await sleep(150)
    const emptyErr = await cdp.eval(`({
      statusText: document.querySelector('[data-testid="setup-test-status"]')?.textContent || '',
      modalStillOpen: Boolean(document.querySelector('[data-testid="save-model-btn"]'))
    })`)
    assert.equal(emptyErr.modalStillOpen, true)
    assert.ok(emptyErr.statusText.length > 0)

    const realSecret = 'sk-ant-issue1-e2e-async-secret-999'
    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-testid="api-key-input"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, ${JSON.stringify(realSecret)});
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(100)
    await cdp.eval(`document.querySelector('[data-testid="save-model-btn"]').click()`)
    await sleep(450)

    // J) English mode zero-Chinese check (including Sample Long PRD & all modals/tabs)
    await sleep(2200)
    await cdp.eval(`document.querySelector('[data-testid="lang-toggle-btn"]').click()`)
    await sleep(250)

    const checkNoChinese = async (label) => {
      const text = await cdp.eval(`(() => {
        const clone = document.body.cloneNode(true);
        clone.querySelectorAll('[data-testid="lang-toggle-btn"], .msg-user').forEach(el => el.remove());
        return clone.innerText;
      })()`)
      const matches = text.match(/[\u4e00-\u9fff]+/g)
      assert.equal(matches, null, `Chinese character leak in ${label}: ${JSON.stringify(matches)}`)
    }

    await checkNoChinese('Main Workbench')

    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(200)
    await checkNoChinese('Right Inspector (Style)')
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(2)')
    await sleep(120)
    await checkNoChinese('Right Inspector (Project Tokens)')
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(3)')
    await sleep(120)
    await checkNoChinese('Right Inspector (Code)')
    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(150)

    await cdp.eval(`document.querySelector('[title*="Router"]')?.click()`)
    await sleep(150)
    await checkNoChinese('Optical Telemetry Popover')
    await cdp.eval(`document.querySelector('[title*="Router"]')?.click()`)
    await sleep(100)

    await cdp.eval(`document.querySelector('[data-testid="open-export-btn"]').click()`)
    await sleep(200)
    await checkNoChinese('Export Modal (Figma)')
    await cdp.screenshot('e2e_3_english_export_modal.png')
    for (let i = 1; i <= 3; i++) {
      await cdp.clickSelector(`.export-tab:nth-child(${i + 1})`)
      await sleep(100)
      await checkNoChinese(`Export Modal tab ${i}`)
    }
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)
    assert.equal(await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`), 0)

    await cdp.eval(`document.querySelector('[title*="Skill"]')?.click()`)
    await sleep(200)
    await checkNoChinese('Skill Hub Modal')
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)
    assert.equal(await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`), 0)

    await cdp.eval(`document.querySelector('[data-testid="open-settings-btn"]').click()`)
    await sleep(200)
    await checkNoChinese('Settings Modal')
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)
    assert.equal(await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`), 0)

    await cdp.eval(`document.querySelector('[data-testid="cmdk-trigger"]').click()`)
    await sleep(200)
    await checkNoChinese('Command Palette')
    await cdp.pressKey('Escape', 'Escape', 27)
    await sleep(150)
    assert.equal(await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`), 0)

    // Sample Long PRD in English mode must be 100% English
    await cdp.clickSelector('[data-testid="composer-add-btn"]')
    await sleep(200)
    await cdp.clickSelector('[data-testid="composer-add-menu"] .studio-menu-item:nth-child(2)')
    await sleep(150)
    await cdp.eval(`document.querySelector('[data-testid="composer-attachment-chips"] .attach-chip')?.click()`)
    await sleep(200)
    const samplePrdEn = await cdp.eval(`document.querySelector('[data-testid="expanded-prd-textarea"]').value`)
    assert.equal(samplePrdEn.match(/[\u4e00-\u9fff]+/g), null, 'English Sample Long PRD still contains Chinese characters')
    assert.ok(samplePrdEn.includes('Kino Audio Studio'))
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)
    assert.equal(await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`), 0)

    const passiveWarnings = cdp.warnings.filter((w) => w.toLowerCase().includes('passive'))
    console.log('   Console errors:', cdp.errors.length, 'Passive warnings:', passiveWarnings.length)
    assert.equal(cdp.errors.length, 0, `Console errors detected: ${cdp.errors.join('; ')}`)
    assert.equal(passiveWarnings.length, 0, `Passive warnings detected: ${passiveWarnings.join('; ')}`)

    cdp.close()
    cdp = null

    instance.proc.kill('SIGTERM')
    await sleep(900)

    const stderr = instance.getStderr()
    assert.equal(
      stderr.toLowerCase().includes('safestorage') && stderr.toLowerCase().includes('deprecated'),
      false,
      `Electron safeStorage deprecation warning detected in stderr: ${stderr}`,
    )

    const dbPath = join(userDataDir, 'app.db')
    const walPath = `${dbPath}-wal`
    assert.equal(readFileSync(dbPath).includes(Buffer.from(realSecret, 'utf8')), false)
    if (existsSync(walPath)) {
      assert.equal(readFileSync(walPath).includes(Buffer.from(realSecret, 'utf8')), false)
    }

    // Relaunch to confirm persistence
    instance = launchElectron()
    const { mainPage: mainPage2 } = await waitForMainTarget(CDP_PORT)
    cdp = new CdpClient(mainPage2.webSocketDebuggerUrl)
    await cdp.connect()
    await sleep(1000)

    const persisted = await cdp.eval(`window.flyApi.settings.getConfig()`)
    const recentProjects = await cdp.eval(`window.flyApi.project.listRecent()`)
    assert.equal(persisted.preferences.locale, 'en')
    assert.equal(persisted.modelRoutes[0]?.hasSecret, true)
    assert.equal(persisted.modelRoutes[0]?.maskedSecret, 'sk-a••••999')
    assert.equal(recentProjects[0]?.tokens?.accent, '#0D9488')
    assert.equal(cdp.errors.length, 0)

    console.log('ALL FLY-UI BLACKBOX CDP E2E VERIFICATIONS PASSED!')
  } finally {
    if (iframeCdp) iframeCdp.close()
    if (cdp) cdp.close()
    try {
      instance.proc.kill('SIGTERM')
    } catch {
      // ignore if already stopped
    }
    await sleep(400)
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

run().catch((err) => {
  console.error('Fly-UI E2E failed:', err)
  process.exit(1)
})
