import { describe, expect, it, vi } from 'vitest'
import {
  CDP_AUDIT_MAX_HEIGHT,
  CDP_CAPTURE_MAX_HEIGHT,
  CDP_VIEWPORT_SPECS,
  ERROR_CODES,
  VIEWPORT_SPECS,
} from '@shared/constants/workbench'
import {
  buildCdpAuditSummary,
  buildDeterministicAuditExpression,
  buildInspectComputedStylesExpression,
  buildTargetClipExpression,
  type RawDomAuditSnapshot,
} from '@main/cdp/cdpAuditScript'
import { CdpEngine } from '@main/cdp/cdpEngine'
import {
  CdpHostPool,
  createElectronCdpHostFactory,
  isAllowedCdpNavigationUrl,
} from '@main/cdp/cdpHostPool'
import type { CdpEventListener, CdpHostFactory, CdpSessionTransport } from '@main/cdp/cdpTypes'

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

interface MockCommandCall {
  method: string
  params?: Record<string, unknown>
}

interface MockTransportConfig {
  onSendCommand?: (
    method: string,
    params: Record<string, unknown> | undefined,
    transport: MockCdpTransport,
  ) => unknown | Promise<unknown>
  onLoadUrl?: (url: string, transport: MockCdpTransport) => void | Promise<void>
}

class MockCdpTransport implements CdpSessionTransport {
  public readonly commands: MockCommandCall[] = []
  public readonly loadedUrls: string[] = []
  public readonly viewports: Array<{ width: number; height: number }> = []
  public attachCount = 0
  public detachCount = 0
  public clearStorageCount = 0
  public destroyCount = 0
  private attached = false
  private destroyed = false
  private readonly listeners = new Set<CdpEventListener>()

  constructor(private readonly config: MockTransportConfig = {}) {}

  async attach(): Promise<void> {
    if (this.destroyed) throw new Error('Transport destroyed')
    this.attached = true
    this.attachCount += 1
  }

  async detach(): Promise<void> {
    if (!this.attached) return
    this.attached = false
    this.detachCount += 1
  }

  isAttached(): boolean {
    return this.attached
  }

  async sendCommand<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    if (!this.attached) {
      throw new Error(`CDP command "${method}" sent while debugger detached`)
    }
    this.commands.push({ method, params })
    if (this.config.onSendCommand) {
      return (await this.config.onSendCommand(method, params, this)) as T
    }
    if (method === 'Page.captureScreenshot') {
      return { data: TINY_PNG_BASE64 } as T
    }
    if (method === 'Page.getLayoutMetrics') {
      return {
        cssContentSize: { width: 1280, height: 1400 },
        contentSize: { width: 1280, height: 1400 },
      } as T
    }
    return {} as T
  }

  onEvent(listener: CdpEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emitEvent(method: string, params: Record<string, unknown>): void {
    for (const listener of [...this.listeners]) {
      listener(method, params)
    }
  }

  async loadUrl(url: string): Promise<void> {
    this.loadedUrls.push(url)
    if (this.config.onLoadUrl) {
      await this.config.onLoadUrl(url, this)
    }
  }

  async setViewport(width: number, height: number): Promise<void> {
    this.viewports.push({ width, height })
  }

  async clearStorageData(): Promise<void> {
    this.clearStorageCount += 1
  }

  async destroy(): Promise<void> {
    await this.detach()
    this.destroyed = true
    this.destroyCount += 1
  }

  isDestroyed(): boolean {
    return this.destroyed
  }
}

function makeCleanRawDomSnapshot(overrides: Partial<RawDomAuditSnapshot> = {}): RawDomAuditSnapshot {
  return {
    compileErrors: [],
    runtimeErrors: [],
    brokenImages: [],
    overflowElements: [],
    truncatedTexts: [],
    overlaps: [],
    zeroSizeElements: [],
    matchedLocs: ['index.html:4:5', 'index.html:5:7'],
    visibleTextLength: 180,
    visiblePaintNodes: 8,
    rootOverflowPx: 0,
    pageWidth: 1280,
    pageHeight: 960,
    ...overrides,
  }
}

function createFakeDomEnvironment(opts: {
  rootScrollWidth?: number
  rootClientWidth?: number
  pageHeight?: number
  elements?: Array<{
    tagName: string
    id?: string
    className?: string
    loc?: string
    textContent?: string
    rect: { left: number; top: number; width: number; height: number }
    scrollWidth?: number
    clientWidth?: number
    scrollHeight?: number
    clientHeight?: number
    styles?: Record<string, string>
    complete?: boolean
    naturalWidth?: number
    src?: string
    alt?: string
    attrs?: Record<string, string>
    parent?: unknown
    children?: unknown[]
  }>
}) {
  const rootWidth = opts.rootClientWidth ?? 1280
  const rootScrollW = opts.rootScrollWidth ?? rootWidth
  const pageHeight = opts.pageHeight ?? 900

  type FakeEl = {
    tagName: string
    nodeType: number
    id: string
    className: string
    textContent: string
    innerText: string
    scrollWidth: number
    clientWidth: number
    scrollHeight: number
    clientHeight: number
    complete?: boolean
    naturalWidth?: number
    src?: string
    alt?: string
    parentElement: FakeEl | null
    children: FakeEl[]
    childElementCount: number
    _styles: Record<string, string>
    _attrs: Record<string, string>
    _rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }
    getAttribute: (name: string) => string | null
    hasAttribute: (name: string) => boolean
    closest: (selector: string) => FakeEl | null
    contains: (other: unknown) => boolean
    getBoundingClientRect: () => {
      left: number
      top: number
      right: number
      bottom: number
      width: number
      height: number
    }
    matches: (selector: string) => boolean
  }

  const fakeElements: FakeEl[] = []
  for (const spec of opts.elements ?? []) {
    const attrs: Record<string, string> = { ...(spec.attrs ?? {}) }
    if (spec.loc) attrs['data-fly-loc'] = spec.loc
    if (spec.src) attrs.src = spec.src
    if (spec.alt) attrs.alt = spec.alt
    const r = {
      left: spec.rect.left,
      top: spec.rect.top,
      width: spec.rect.width,
      height: spec.rect.height,
      right: spec.rect.left + spec.rect.width,
      bottom: spec.rect.top + spec.rect.height,
    }
    const el: FakeEl = {
      tagName: spec.tagName.toUpperCase(),
      nodeType: 1,
      id: spec.id ?? '',
      className: spec.className ?? '',
      textContent: spec.textContent ?? '',
      innerText: spec.textContent ?? '',
      scrollWidth: spec.scrollWidth ?? spec.rect.width,
      clientWidth: spec.clientWidth ?? spec.rect.width,
      scrollHeight: spec.scrollHeight ?? spec.rect.height,
      clientHeight: spec.clientHeight ?? spec.rect.height,
      complete: spec.complete,
      naturalWidth: spec.naturalWidth,
      src: spec.src,
      alt: spec.alt,
      parentElement: null,
      children: [],
      childElementCount: 0,
      _styles: {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        position: 'static',
        overflow: 'visible',
        overflowX: 'visible',
        overflowY: 'visible',
        textOverflow: 'clip',
        webkitLineClamp: 'none',
        whiteSpace: 'normal',
        pointerEvents: 'auto',
        backgroundColor: 'rgba(0, 0, 0, 0)',
        borderTopWidth: '0px',
        color: 'rgb(20, 20, 19)',
        fontSize: '14px',
        ...(spec.styles ?? {}),
      },
      _attrs: attrs,
      _rect: r,
      getAttribute(name: string) {
        return name in this._attrs ? this._attrs[name] : null
      },
      hasAttribute(name: string) {
        return name in this._attrs
      },
      closest(selector: string) {
        if (selector === '[data-fly-loc]') {
          let cur: FakeEl | null = this
          while (cur) {
            if (cur._attrs['data-fly-loc']) return cur
            cur = cur.parentElement
          }
        }
        return null
      },
      contains(other: unknown) {
        let cur = other as FakeEl | null
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement
        }
        return false
      },
      getBoundingClientRect() {
        return this._rect
      },
      matches(selector: string) {
        if (selector.startsWith('.')) {
          return this.className.split(/\s+/).includes(selector.slice(1))
        }
        if (selector.startsWith('#')) {
          return this.id === selector.slice(1)
        }
        return this.tagName.toLowerCase() === selector.toLowerCase()
      },
    }
    fakeElements.push(el)
  }

  const bodyEl: FakeEl = {
    tagName: 'BODY',
    nodeType: 1,
    id: '',
    className: '',
    textContent: fakeElements.map((e) => e.textContent).join(' ').trim(),
    innerText: fakeElements.map((e) => e.textContent).join(' ').trim(),
    scrollWidth: rootScrollW,
    clientWidth: rootWidth,
    scrollHeight: pageHeight,
    clientHeight: 800,
    parentElement: null,
    children: fakeElements,
    childElementCount: fakeElements.length,
    _styles: {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      position: 'static',
      overflow: 'visible',
      overflowX: 'visible',
      overflowY: 'visible',
      textOverflow: 'clip',
      webkitLineClamp: 'none',
      whiteSpace: 'normal',
      pointerEvents: 'auto',
      backgroundColor: 'rgb(255, 255, 255)',
      borderTopWidth: '0px',
    },
    _attrs: {},
    _rect: { left: 0, top: 0, width: rootWidth, height: pageHeight, right: rootWidth, bottom: pageHeight },
    getAttribute() {
      return null
    },
    hasAttribute() {
      return false
    },
    closest() {
      return null
    },
    contains(other: unknown) {
      return other === bodyEl || fakeElements.includes(other as FakeEl)
    },
    getBoundingClientRect() {
      return this._rect
    },
    matches(selector: string) {
      return selector.toLowerCase() === 'body'
    },
  }
  for (const el of fakeElements) {
    el.parentElement = bodyEl
  }

  const docEl = {
    scrollWidth: rootScrollW,
    clientWidth: rootWidth,
    scrollHeight: pageHeight,
    clientHeight: 800,
    _styles: {
      '--fly-css-compile-error': '',
      getPropertyValue: (prop: string) => (prop === '--fly-css-compile-error' ? '' : ''),
    },
  }

  const querySelectorAll = (sel: string): FakeEl[] => {
    if (sel === 'img') return fakeElements.filter((e) => e.tagName === 'IMG')
    if (sel === '[data-fly-compile-error="true"]') {
      return fakeElements.filter((e) => e.getAttribute('data-fly-compile-error') === 'true')
    }
    if (sel === '[data-fly-runtime-error="true"]') {
      return fakeElements.filter((e) => e.getAttribute('data-fly-runtime-error') === 'true')
    }
    if (sel === '[data-fly-loc]') {
      return fakeElements.filter((e) => Boolean(e.getAttribute('data-fly-loc')))
    }
    if (sel === '*') return fakeElements
    return fakeElements.filter((e) => e.matches(sel))
  }

  const querySelector = (sel: string): FakeEl | null => {
    const locMatch = /^\[data-fly-loc="(.+)"\]$/.exec(sel)
    if (locMatch) {
      const target = locMatch[1].replace(/\\(.)/g, '$1')
      return fakeElements.find((e) => e.getAttribute('data-fly-loc') === target) ?? null
    }
    return querySelectorAll(sel)[0] ?? null
  }

  const fakeDoc = {
    documentElement: docEl,
    body: bodyEl,
    readyState: 'complete',
    querySelectorAll,
    querySelector,
    getElementById: (id: string) => fakeElements.find((e) => e.id === id) ?? null,
  }

  const getComputedStyle = (el: FakeEl | typeof docEl) => {
    const styles = (el as FakeEl)._styles ?? {}
    return {
      ...styles,
      getPropertyValue(prop: string) {
        if (prop in styles) return styles[prop]
        const camel = prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
        return styles[camel] ?? ''
      },
    }
  }

  const fakeWin = {
    innerWidth: rootWidth,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    getComputedStyle,
    __FLY_CDP_RUNTIME_ERRORS__: [] as Array<{ kind?: string; message: string }>,
  }

  return {
    document: fakeDoc,
    window: fakeWin,
    getComputedStyle,
    CSS: { escape: (v: string) => v.replace(/(["\\])/g, '\\$1') },
  }
}

describe('Phase 5A T1 — Native CDP Engine, Host Pool, Deterministic Audit & Style Inspector', () => {
  it('unifies Canvas Stage VIEWPORT_SPECS with standard CDP_VIEWPORT_SPECS logical viewports', async () => {
    expect(VIEWPORT_SPECS.desktop).toMatchObject({ width: 1280, height: 800 })
    expect(VIEWPORT_SPECS.tablet).toMatchObject({ width: 768, height: 1024 })
    expect(VIEWPORT_SPECS.mobile).toMatchObject({ width: 390, height: 844 })
    expect(CDP_VIEWPORT_SPECS.desktop).toMatchObject({
      width: VIEWPORT_SPECS.desktop.width,
      height: VIEWPORT_SPECS.desktop.height,
    })
    expect(CDP_VIEWPORT_SPECS.tablet).toMatchObject({
      width: VIEWPORT_SPECS.tablet.width,
      height: VIEWPORT_SPECS.tablet.height,
    })
    expect(CDP_VIEWPORT_SPECS.mobile).toMatchObject({
      width: VIEWPORT_SPECS.mobile.width,
      height: VIEWPORT_SPECS.mobile.height,
    })
    expect(CDP_CAPTURE_MAX_HEIGHT).toBe(12_000)
    expect(CDP_AUDIT_MAX_HEIGHT).toBe(4_000)

    const transport = new MockCdpTransport({
      onSendCommand: (method, params) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr.includes('__fly_cdp_ready_probe')) {
            return { result: { value: { ready: true, earlyError: false } } }
          }
        }
        if (method === 'Page.getLayoutMetrics') {
          return { cssContentSize: { width: 768, height: 1024 } }
        }
        if (method === 'Page.captureScreenshot') {
          return { data: TINY_PNG_BASE64 }
        }
        return {}
      },
    })

    const engine = new CdpEngine({
      previewBaseUrlProvider: () => 'http://127.0.0.1:43123',
      hostFactory: async () => transport,
      idleTtlMs: 60_000,
      readyPollIntervalMs: 5,
    })

    try {
      const res = await engine.capturePngBuffer({
        projectId: 'proj-1',
        artboardId: 'ab-1',
        viewportPreset: 'tablet',
      })
      expect(res.ok).toBe(true)
      expect(res.width).toBe(768)
      expect(res.height).toBe(1024)
      expect(transport.loadedUrls[0]).toBe('http://127.0.0.1:43123/artboard/proj-1/ab-1/?fly_cdp=1')
      expect(transport.viewports[0]).toEqual({ width: 768, height: 1024 })

      const metricsCmd = transport.commands.find(
        (c) => c.method === 'Emulation.setDeviceMetricsOverride',
      )
      expect(metricsCmd?.params).toMatchObject({
        width: 768,
        height: 1024,
        deviceScaleFactor: 1,
        mobile: false,
      })
    } finally {
      await engine.dispose()
    }
  })

  it('supports 1x/2x/3x scale, transparent background override/reset, and 12000px/4000px fullPage height caps', async () => {
    const transport = new MockCdpTransport({
      onSendCommand: (method, params) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr.includes('__fly_cdp_ready_probe')) {
            return { result: { value: { ready: true, earlyError: false } } }
          }
        }
        if (method === 'Page.getLayoutMetrics') {
          return { cssContentSize: { width: 1280, height: 18_500 } }
        }
        if (method === 'Page.captureScreenshot') {
          return { data: TINY_PNG_BASE64 }
        }
        return {}
      },
    })

    const engine = new CdpEngine({
      previewBaseUrlProvider: () => 'http://127.0.0.1:43123',
      hostFactory: async () => transport,
      readyPollIntervalMs: 5,
    })

    try {
      // 1) 3x transparent export capped at 12000px
      const exportRes = await engine.capturePng({
        projectId: 'proj-cap',
        artboardId: 'ab-tall',
        scale: 3,
        fullPage: true,
        transparent: true,
      })
      expect(exportRes.ok).toBe(true)
      expect(exportRes.scale).toBe(3)
      expect(exportRes.height).toBe(CDP_CAPTURE_MAX_HEIGHT)
      expect(exportRes.truncatedHeight).toBe(true)
      expect(exportRes.transparent).toBe(true)
      expect(exportRes.dataBase64).toBe(TINY_PNG_BASE64)

      const dprCmd = transport.commands.find(
        (c) => c.method === 'Emulation.setDeviceMetricsOverride',
      )
      expect(dprCmd?.params?.deviceScaleFactor).toBe(3)

      const bgCalls = transport.commands.filter(
        (c) => c.method === 'Emulation.setDefaultBackgroundColorOverride',
      )
      expect(bgCalls[0]?.params).toEqual({ color: { r: 0, g: 0, b: 0, a: 0 } })
      expect(bgCalls[bgCalls.length - 1]?.params).toEqual({})

      const shotCmd = transport.commands.find((c) => c.method === 'Page.captureScreenshot')
      expect(shotCmd?.params?.clip).toMatchObject({
        x: 0,
        y: 0,
        width: 1280,
        height: 12_000,
        scale: 1,
      })

      // 2) Audit cap at 4000px
      transport.commands.length = 0
      const auditCapRes = await engine.capturePngBuffer({
        projectId: 'proj-cap',
        artboardId: 'ab-tall',
        scale: 1,
        fullPage: true,
        maxHeight: CDP_AUDIT_MAX_HEIGHT,
      })
      expect(auditCapRes.ok).toBe(true)
      expect(auditCapRes.height).toBe(CDP_AUDIT_MAX_HEIGHT)
      expect(auditCapRes.truncatedHeight).toBe(true)
      expect(auditCapRes.buffer?.byteLength).toBeGreaterThan(0)
    } finally {
      await engine.dispose()
    }
  })

  it('clips accurately by loc/selector and returns structured NODE_NOT_FOUND or ZERO_SIZE_NODE without falling back to full page', async () => {
    let targetMode: 'found' | 'missing' | 'zero' = 'found'
    const transport = new MockCdpTransport({
      onSendCommand: (method, params) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr.includes('__fly_cdp_ready_probe')) {
            return { result: { value: { ready: true, earlyError: false } } }
          }
          if (expr.includes('__fly_cdp_target_clip')) {
            if (targetMode === 'missing') {
              return { result: { value: { found: false } } }
            }
            if (targetMode === 'zero') {
              return {
                result: {
                  value: { found: true, zeroSize: true, rect: { x: 10, y: 20, width: 0, height: 40 } },
                },
              }
            }
            return {
              result: {
                value: {
                  found: true,
                  zeroSize: false,
                  rect: { x: 40, y: 120, width: 320, height: 180 },
                },
              },
            }
          }
        }
        if (method === 'Page.captureScreenshot') {
          return { data: TINY_PNG_BASE64 }
        }
        return {}
      },
    })

    const engine = new CdpEngine({
      previewBaseUrlProvider: () => 'http://127.0.0.1:43123',
      hostFactory: async () => transport,
      readyPollIntervalMs: 5,
    })

    try {
      // 1) Found node -> clips precisely
      targetMode = 'found'
      const hitRes = await engine.capturePng({
        projectId: 'proj-clip',
        artboardId: 'ab-clip',
        loc: 'src/App.tsx:12:5',
        scale: 2,
      })
      expect(hitRes.ok).toBe(true)
      expect(hitRes.clipped).toBe(true)
      expect(hitRes.width).toBe(320)
      expect(hitRes.height).toBe(180)
      const shot = transport.commands.find((c) => c.method === 'Page.captureScreenshot')
      expect(shot?.params?.clip).toMatchObject({ x: 40, y: 120, width: 320, height: 180, scale: 1 })

      // 2) Missing loc -> NODE_NOT_FOUND & zero captureScreenshot calls
      transport.commands.length = 0
      targetMode = 'missing'
      const missingRes = await engine.capturePng({
        projectId: 'proj-clip',
        artboardId: 'ab-clip',
        loc: 'src/App.tsx:999:1',
      })
      expect(missingRes.ok).toBe(false)
      expect(missingRes.errorCode).toBe(ERROR_CODES.CDP_NODE_NOT_FOUND)
      expect(missingRes.dataBase64).toBeUndefined()
      expect(transport.commands.some((c) => c.method === 'Page.captureScreenshot')).toBe(false)

      // 3) Zero-size selector -> ZERO_SIZE_NODE & zero captureScreenshot calls
      transport.commands.length = 0
      targetMode = 'zero'
      const zeroRes = await engine.capturePng({
        projectId: 'proj-clip',
        artboardId: 'ab-clip',
        selector: '.collapsed-cta',
      })
      expect(zeroRes.ok).toBe(false)
      expect(zeroRes.errorCode).toBe(ERROR_CODES.CDP_ZERO_SIZE_NODE)
      expect(zeroRes.dataBase64).toBeUndefined()
      expect(transport.commands.some((c) => c.method === 'Page.captureScreenshot')).toBe(false)
    } finally {
      await engine.dispose()
    }
  })

  it('detects all 6 deterministic fault categories while exempting scrollable overflow-x and intentional ellipsis/line-clamp/truncate', () => {
    // 1) Execute the actual injected audit expression against an exemption-heavy clean mock DOM
    const cleanEnv = createFakeDomEnvironment({
      rootClientWidth: 1280,
      rootScrollWidth: 1282, // 2px exact boundary within >2px tolerance
      elements: [
        {
          tagName: 'div',
          className: 'table-scroll',
          loc: 'src/App.tsx:10:5',
          textContent: 'Wide horizontal data table',
          rect: { left: 0, top: 0, width: 600, height: 120 },
          scrollWidth: 1400,
          clientWidth: 600,
          styles: { overflowX: 'auto', overflowY: 'visible' },
        },
        {
          tagName: 'div',
          className: 'carousel-track',
          loc: 'src/App.tsx:15:5',
          textContent: 'Carousel cards',
          rect: { left: 0, top: 140, width: 600, height: 120 },
          scrollWidth: 1800,
          clientWidth: 600,
          styles: { overflowX: 'scroll', overflowY: 'hidden' },
        },
        {
          tagName: 'div',
          className: 'clipped-banner',
          loc: 'src/App.tsx:20:5',
          textContent: 'Clipped banner',
          rect: { left: 0, top: 280, width: 600, height: 80 },
          scrollWidth: 900,
          clientWidth: 600,
          styles: { overflowX: 'hidden', overflowY: 'visible' },
        },
        {
          tagName: 'p',
          className: 'truncate',
          loc: 'src/App.tsx:25:5',
          textContent: 'Long title intentionally truncated with Tailwind truncate utility',
          rect: { left: 0, top: 380, width: 200, height: 24 },
          scrollWidth: 420,
          clientWidth: 200,
          styles: { overflowX: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        },
        {
          tagName: 'p',
          className: 'line-clamp-2',
          loc: 'src/App.tsx:30:5',
          textContent: 'Multi-line card description clamped cleanly to two lines',
          rect: { left: 0, top: 420, width: 240, height: 40 },
          scrollHeight: 96,
          clientHeight: 40,
          styles: { overflow: 'hidden', overflowY: 'hidden', webkitLineClamp: '2' },
        },
        {
          tagName: 'img',
          loc: 'src/App.tsx:35:5',
          src: './assets/ok.png',
          alt: 'OK image',
          complete: true,
          naturalWidth: 400,
          rect: { left: 0, top: 480, width: 200, height: 120 },
        },
      ],
    })

    const auditScript = buildDeterministicAuditExpression()
    const runScript = new Function(
      'document',
      'window',
      'getComputedStyle',
      'CSS',
      `return (${auditScript});`,
    ) as (
      d: unknown,
      w: unknown,
      gcs: unknown,
      css: unknown,
    ) => RawDomAuditSnapshot

    const cleanRaw = runScript(
      cleanEnv.document,
      cleanEnv.window,
      cleanEnv.getComputedStyle,
      cleanEnv.CSS,
    )
    const cleanSummary = buildCdpAuditSummary({
      artboardId: 'ab-clean',
      viewportPreset: 'desktop',
      domSnapshot: cleanRaw,
      cdpExceptions: [],
      cdpConsoleErrors: [],
      cdpLogErrors: [],
      cdpFailedResources: [],
      readyTimedOut: false,
    })

    expect(cleanSummary.passed).toBe(true)
    expect(cleanSummary.hardFaultCount).toBe(0)
    expect(cleanSummary.overflowIssues).toBe(0)
    expect(cleanSummary.metrics.truncationIssues).toBe(0)
    expect(cleanSummary.metrics.overlapIssues).toBe(0)
    expect(cleanSummary.brokenImages).toBe(0)

    // 2) Execute the same injected script against a faulty DOM containing all 6 signal categories
    const faultyEnv = createFakeDomEnvironment({
      rootClientWidth: 1280,
      rootScrollWidth: 1520, // >2px root horizontal overflow
      elements: [
        {
          tagName: 'div',
          attrs: { 'data-fly-compile-error': 'true', 'data-fly-runtime-error': 'true' },
          textContent: 'SyntaxError: Unexpected token in src/App.tsx',
          rect: { left: 0, top: 0, width: 520, height: 120 },
        },
        {
          tagName: 'img',
          loc: 'src/App.tsx:18:7',
          src: './assets/missing.png',
          alt: 'Broken hero',
          complete: true,
          naturalWidth: 0,
          rect: { left: 20, top: 140, width: 320, height: 180 },
        },
        {
          tagName: 'div',
          loc: 'src/App.tsx:22:7',
          textContent: 'Non-scrolling overflow container',
          rect: { left: 900, top: 340, width: 620, height: 80 },
          scrollWidth: 620,
          clientWidth: 400,
          styles: { overflowX: 'visible', overflowY: 'visible' },
        },
        {
          tagName: 'p',
          loc: 'src/App.tsx:28:7',
          textContent: 'Accidentally clipped paragraph without ellipsis or line-clamp',
          rect: { left: 20, top: 440, width: 220, height: 28 },
          scrollHeight: 72,
          clientHeight: 28,
          styles: { overflowY: 'hidden', textOverflow: 'clip', webkitLineClamp: 'none' },
        },
        {
          tagName: 'h2',
          loc: 'src/App.tsx:32:7',
          textContent: 'Overlapping Heading Alpha',
          rect: { left: 20, top: 520, width: 200, height: 40 },
        },
        {
          tagName: 'p',
          loc: 'src/App.tsx:33:7',
          textContent: 'Overlapping Subtitle Beta',
          rect: { left: 30, top: 525, width: 200, height: 36 },
        },
        {
          tagName: 'button',
          loc: 'src/App.tsx:40:7',
          textContent: 'Invisible CTA',
          rect: { left: 20, top: 600, width: 0, height: 36 },
        },
      ],
    })

    const faultyRaw = runScript(
      faultyEnv.document,
      faultyEnv.window,
      faultyEnv.getComputedStyle,
      faultyEnv.CSS,
    )
    const faultySummary = buildCdpAuditSummary({
      artboardId: 'ab-faulty',
      viewportPreset: 'desktop',
      domSnapshot: faultyRaw,
      cdpExceptions: ['ReferenceError: foo is not defined'],
      cdpConsoleErrors: [
        '[Fly-UI compile error] SyntaxError: Unexpected token in src/App.tsx',
        'Uncaught TypeError: Cannot read properties of null',
      ],
      cdpLogErrors: [],
      cdpFailedResources: [{ url: 'http://127.0.0.1:43123/assets/missing.png', reason: '404 Not Found' }],
      readyTimedOut: false,
    })

    expect(faultySummary.passed).toBe(false)
    expect(faultySummary.metrics.compileErrors).toBe(1)
    expect(faultySummary.metrics.runtimeErrors).toBeGreaterThanOrEqual(1)
    expect(faultySummary.metrics.consoleErrors).toBeGreaterThanOrEqual(1)
    expect(faultySummary.brokenImages).toBe(1)
    expect(faultySummary.metrics.failedResources).toBe(1)
    expect(faultySummary.overflowIssues).toBeGreaterThanOrEqual(1)
    expect(faultySummary.metrics.truncationIssues).toBe(1)
    expect(faultySummary.metrics.overlapIssues).toBe(1)
    expect(faultySummary.metrics.zeroSizeElements).toBe(1)
    expect(faultySummary.hardFaultCount).toBeGreaterThanOrEqual(6)
    expect(faultySummary.issues.some((i) => i.loc === 'src/App.tsx:18:7')).toBe(true)
    expect(faultySummary.issues.some((i) => i.loc === 'src/App.tsx:40:7')).toBe(true)

    // 3) Blank screen detection
    const blankEnv = createFakeDomEnvironment({
      elements: [],
    })
    const blankRaw = runScript(
      blankEnv.document,
      blankEnv.window,
      blankEnv.getComputedStyle,
      blankEnv.CSS,
    )
    const blankSummary = buildCdpAuditSummary({
      artboardId: 'ab-blank',
      viewportPreset: 'desktop',
      domSnapshot: blankRaw,
      cdpExceptions: [],
      cdpConsoleErrors: [],
      cdpLogErrors: [],
      cdpFailedResources: [],
      readyTimedOut: false,
    })
    expect(blankSummary.passed).toBe(false)
    expect(blankSummary.metrics.blankScreen).toBe(true)
    expect(blankSummary.issues.some((i) => i.category === 'blank_screen')).toBe(true)
  })

  it('runs single-load deterministic audit with optional 1x/4000px screenshot buffer, early error exit, and ready timeout fallback', async () => {
    let probeChecks = 0
    let mode: 'early-error' | 'timeout' | 'healthy-with-shot' = 'healthy-with-shot'

    const transport = new MockCdpTransport({
      onLoadUrl: (_url, tr) => {
        if (mode === 'early-error') {
          tr.emitEvent('Runtime.exceptionThrown', {
            exceptionDetails: {
              text: 'Uncaught Error',
              exception: { description: 'Error: Boom in App' },
            },
          })
          tr.emitEvent('Network.loadingFailed', {
            requestId: 'req-1',
            errorText: 'net::ERR_FAILED',
            type: 'Image',
          })
        }
      },
      onSendCommand: (method, params) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr.includes('__fly_cdp_ready_probe')) {
            probeChecks += 1
            if (mode === 'early-error') {
              return { result: { value: { ready: true, earlyError: true } } }
            }
            if (mode === 'timeout') {
              return { result: { value: { ready: false, earlyError: false } } }
            }
            return { result: { value: { ready: probeChecks >= 2, earlyError: false } } }
          }
          if (expr.includes('__fly_cdp_deterministic_audit')) {
            return { result: { value: makeCleanRawDomSnapshot() } }
          }
        }
        if (method === 'Page.getLayoutMetrics') {
          return { cssContentSize: { width: 1280, height: 6200 } }
        }
        if (method === 'Page.captureScreenshot') {
          return { data: TINY_PNG_BASE64 }
        }
        return {}
      },
    })

    const engine = new CdpEngine({
      previewBaseUrlProvider: () => 'http://127.0.0.1:43123',
      hostFactory: async () => transport,
      readyPollIntervalMs: 5,
    })

    try {
      // 1) Healthy single-load audit + 1x/4000px screenshot Buffer (without leaking base64 into audit summary)
      mode = 'healthy-with-shot'
      probeChecks = 0
      const okResult = await engine.runDeterministicAudit({
        projectId: 'proj-aud',
        artboardId: 'ab-ok',
        captureScreenshot: true,
      })
      expect(okResult.audit.passed).toBe(true)
      expect(okResult.screenshotBuffer).toBeInstanceOf(Buffer)
      expect(okResult.screenshotHeight).toBe(CDP_AUDIT_MAX_HEIGHT)
      expect(JSON.stringify(okResult.audit)).not.toContain('dataBase64')
      expect(transport.loadedUrls.filter((u) => u !== 'about:blank')).toHaveLength(1)
      expect(transport.loadedUrls.at(-1)).toBe('about:blank')
      expect(probeChecks).toBe(2)

      // 2) Early error exit finishes on first probe and captures CDP protocol events
      mode = 'early-error'
      probeChecks = 0
      const errResult = await engine.runDeterministicAudit({
        projectId: 'proj-aud',
        artboardId: 'ab-err',
        timeoutMs: 5000,
      })
      expect(probeChecks).toBe(1)
      expect(errResult.audit.passed).toBe(false)
      expect(errResult.audit.metrics.runtimeErrors).toBe(1)
      expect(errResult.audit.metrics.failedResources).toBe(1)

      // 3) Ready timeout fallback does not hang and marks readyTimedOut = true
      mode = 'timeout'
      const timeoutResult = await engine.runDeterministicAudit({
        projectId: 'proj-aud',
        artboardId: 'ab-slow',
        timeoutMs: 35,
      })
      expect(timeoutResult.audit.readyTimedOut).toBe(true)
      expect(timeoutResult.audit.metrics.readyTimedOut).toBe(true)
    } finally {
      await engine.dispose()
    }
  })

  it('inspects computed styles for target loc/selector or default body tree with NODE_NOT_FOUND enforcement', async () => {
    const env = createFakeDomEnvironment({
      elements: [
        {
          tagName: 'h1',
          id: 'hero-title',
          className: 'title',
          loc: 'src/App.tsx:8:5',
          textContent: 'Hello Fly-UI',
          rect: { left: 32, top: 24, width: 420, height: 48 },
          styles: { color: 'rgb(15, 23, 42)', fontSize: '32px', fontWeight: '700' },
        },
        {
          tagName: 'button',
          className: 'cta',
          loc: 'src/App.tsx:9:5',
          textContent: 'Get Started',
          rect: { left: 32, top: 90, width: 160, height: 44 },
          styles: { backgroundColor: 'rgb(37, 99, 235)', borderTopLeftRadius: '10px' },
        },
      ],
    })

    // Evaluate real generated inspect expression directly
    const inspectBodyScript = buildInspectComputedStylesExpression({ maxNodes: 2 })
    const runInspect = new Function(
      'document',
      'window',
      'getComputedStyle',
      'CSS',
      `return (${inspectBodyScript});`,
    )
    const bodyEval = runInspect(env.document, env.window, env.getComputedStyle, env.CSS) as {
      found: boolean
      nodes: Array<{ tagName: string; loc?: string; styles: Record<string, string> }>
      truncated: boolean
    }
    expect(bodyEval.found).toBe(true)
    expect(bodyEval.nodes.length).toBe(2)
    expect(bodyEval.truncated).toBe(true)

    // Evaluate via CdpEngine with missing selector -> NODE_NOT_FOUND
    const transport = new MockCdpTransport({
      onSendCommand: (method, params) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr.includes('__fly_cdp_ready_probe')) {
            return { result: { value: { ready: true, earlyError: false } } }
          }
          if (expr.includes('__fly_cdp_inspect_styles')) {
            const run = new Function(
              'document',
              'window',
              'getComputedStyle',
              'CSS',
              `return (${expr});`,
            )
            return {
              result: { value: run(env.document, env.window, env.getComputedStyle, env.CSS) },
            }
          }
        }
        return {}
      },
    })

    const engine = new CdpEngine({
      previewBaseUrlProvider: () => 'http://127.0.0.1:43123',
      hostFactory: async () => transport,
      readyPollIntervalMs: 5,
    })

    try {
      const targetHit = await engine.inspectComputedStyles({
        projectId: 'proj-styles',
        artboardId: 'ab-1',
        loc: 'src/App.tsx:8:5',
      })
      expect(targetHit.ok).toBe(true)
      expect(targetHit.nodes).toHaveLength(1)
      expect(targetHit.nodes[0]?.loc).toBe('src/App.tsx:8:5')
      expect(targetHit.nodes[0]?.styles.fontSize).toBe('32px')

      const targetMiss = await engine.inspectComputedStyles({
        projectId: 'proj-styles',
        artboardId: 'ab-1',
        selector: '#non-existent-node',
      })
      expect(targetMiss.ok).toBe(false)
      expect(targetMiss.errorCode).toBe(ERROR_CODES.CDP_NODE_NOT_FOUND)
      expect(targetMiss.nodes).toEqual([])
    } finally {
      await engine.dispose()
    }
  })

  it('enforces loopback navigation fence, serializes concurrent borrows, recycles idle host via TTL, and guarantees zero debugger/host leaks on error/cancel/dispose', async () => {
    // 1) Navigation fence checks
    expect(isAllowedCdpNavigationUrl('about:blank', 'http://127.0.0.1:45678')).toBe(true)
    expect(
      isAllowedCdpNavigationUrl(
        'http://127.0.0.1:45678/artboard/p1/ab1/?fly_cdp=1',
        'http://127.0.0.1:45678',
      ),
    ).toBe(true)
    expect(isAllowedCdpNavigationUrl('https://example.com/', 'http://127.0.0.1:45678')).toBe(false)
    expect(
      isAllowedCdpNavigationUrl('http://127.0.0.1:9999/artboard/p1/ab1/', 'http://127.0.0.1:45678'),
    ).toBe(false)
    expect(isAllowedCdpNavigationUrl('file:///etc/passwd', 'http://127.0.0.1:45678')).toBe(false)
    expect(
      isAllowedCdpNavigationUrl(
        'http://user:pass@127.0.0.1:45678/artboard/p1/ab1/',
        'http://127.0.0.1:45678',
      ),
    ).toBe(false)

    // 2) Pool serialization, reuse, error cleanup, abort, idle TTL, and zero leak counters
    const createdTransports: MockCdpTransport[] = []
    const hostFactory: CdpHostFactory = vi.fn(async () => {
      const tr = new MockCdpTransport()
      createdTransports.push(tr)
      return tr
    })

    const pool = new CdpHostPool({
      allowedOriginProvider: () => 'http://127.0.0.1:45678',
      hostFactory,
      idleTtlMs: 40,
    })

    const timeline: string[] = []
    const p1 = pool.withSession(async (tr) => {
      timeline.push('start-1')
      expect(pool.getDiagnosticsCounters().attachedDebuggers).toBe(1)
      await new Promise((r) => setTimeout(r, 20))
      await tr.loadUrl('http://127.0.0.1:45678/artboard/p1/ab1/?fly_cdp=1')
      timeline.push('end-1')
      return 'one'
    })
    const p2 = pool.withSession(async () => {
      timeline.push('start-2')
      timeline.push('end-2')
      return 'two'
    })

    expect(await Promise.all([p1, p2])).toEqual(['one', 'two'])
    expect(timeline).toEqual(['start-1', 'end-1', 'start-2', 'end-2'])
    expect(createdTransports).toHaveLength(1) // Reused single hidden host
    expect(createdTransports[0].loadedUrls.at(-1)).toBe('about:blank')

    // Error inside session still detaches debugger 100%
    await expect(
      pool.withSession(async () => {
        throw new Error('simulated failure')
      }),
    ).rejects.toThrow('simulated failure')

    const midCounters = pool.getDiagnosticsCounters()
    expect(midCounters.attachedDebuggers).toBe(0)
    expect(midCounters.totalSessionsCreated).toBe(3)
    expect(midCounters.totalSessionsDisposed).toBe(3)

    // Aborted signal fails cleanly without leaking
    const ac = new AbortController()
    ac.abort()
    await expect(pool.withSession(async () => 'never', ac.signal)).rejects.toThrow(/aborted|cancel/i)
    expect(pool.getDiagnosticsCounters().attachedDebuggers).toBe(0)

    // Wait past idle TTL -> host automatically destroyed & storage cleared
    await new Promise((r) => setTimeout(r, 80))
    expect(pool.getDiagnosticsCounters().activeHosts).toBe(0)
    expect(createdTransports[0].destroyCount).toBe(1)
    expect(createdTransports[0].clearStorageCount).toBeGreaterThanOrEqual(1)

    // Next borrow recreates host, then dispose() cleans it up to zero
    await pool.withSession(async () => 'recreated')
    expect(createdTransports).toHaveLength(2)
    expect(pool.getDiagnosticsCounters().activeHosts).toBe(1)

    await pool.dispose()
    const finalCounters = pool.getDiagnosticsCounters()
    expect(finalCounters.activeHosts).toBe(0)
    expect(finalCounters.attachedDebuggers).toBe(0)
    expect(finalCounters.totalSessionsCreated).toBe(finalCounters.totalSessionsDisposed)
    expect(createdTransports[1].destroyCount).toBe(1)
  })

  it('rejects targetClipScript cleanly for invalid CSS selector without throwing uncaught error', () => {
    const env = createFakeDomEnvironment({ elements: [] })
    const expr = buildTargetClipExpression({ selector: 'div[invalid' })
    const run = new Function(
      'document',
      'window',
      'getComputedStyle',
      'CSS',
      `return (${expr});`,
    )
    const val = run(env.document, env.window, env.getComputedStyle, env.CSS) as {
      found: boolean
    }
    expect(val.found).toBe(false)
  })

  it('pre-navigates hidden BrowserWindow to about:blank before returning transport and destroys window if bootstrap fails', async () => {
    const events: string[] = []
    let partitionUsed = ''
    let shouldFailBootstrap = false
    let destroyedCount = 0

    class FakeBrowserWindow {
      public webContents = {
        on: (ev: string, _cb: unknown) => {
          events.push(`wc.on:${ev}`)
        },
        setWindowOpenHandler: () => {
          events.push('wc.setWindowOpenHandler')
        },
        debugger: {
          isAttached: () => false,
          attach: (ver: string) => {
            events.push(`debugger.attach:${ver}`)
          },
          detach: () => {
            events.push('debugger.detach')
          },
          on: () => {},
          removeListener: () => {},
          sendCommand: async (method: string) => {
            events.push(`debugger.sendCommand:${method}`)
            return {}
          },
        },
      }
      private destroyed = false

      async loadURL(url: string): Promise<void> {
        events.push(`win.loadURL:${url}`)
        if (shouldFailBootstrap) {
          throw new Error('simulated about:blank failure')
        }
      }

      setContentSize(): void {}
      isDestroyed(): boolean {
        return this.destroyed
      }
      destroy(): void {
        if (!this.destroyed) {
          this.destroyed = true
          destroyedCount += 1
          events.push('win.destroy')
        }
      }
    }

    const fakeSession = {
      fromPartition: (name: string) => {
        partitionUsed = name
        return {
          clearCache: async () => {},
          clearStorageData: async () => {},
        }
      },
    }

    const factory = createElectronCdpHostFactory({
      loadElectron: async () => ({
        BrowserWindow: FakeBrowserWindow as unknown as typeof import('electron').BrowserWindow,
        session: fakeSession as unknown as typeof import('electron').session,
      }),
    })

    // 1) Normal creation: about:blank navigation runs before caller can attach debugger
    const transport = await factory({
      allowedOriginProvider: () => 'http://127.0.0.1:45678',
      partitionName: 'persist:fly-cdp-test',
    })
    expect(partitionUsed).toBe('fly-cdp-test')
    expect(events).toContain('wc.on:will-navigate')
    expect(events).toContain('wc.on:will-redirect')
    expect(events).toContain('wc.setWindowOpenHandler')
    expect(events).toContain('win.loadURL:about:blank')

    await transport.attach('1.3')
    expect(events.indexOf('win.loadURL:about:blank')).toBeLessThan(
      events.indexOf('debugger.attach:1.3'),
    )
    await transport.destroy()

    // 2) Failed about:blank bootstrap must immediately destroy the hidden window (zero leak)
    shouldFailBootstrap = true
    const destroyedBefore = destroyedCount
    await expect(
      factory({
        allowedOriginProvider: () => 'http://127.0.0.1:45678',
        partitionName: 'fly-cdp-fail',
      }),
    ).rejects.toThrow('simulated about:blank failure')
    expect(destroyedCount).toBe(destroyedBefore + 1)
  })

  it('exempts wide children nested inside an overflow-x: auto scroll container from false-positive horizontal overflow', () => {
    const env = createFakeDomEnvironment({
      rootClientWidth: 1280,
      rootScrollWidth: 1280,
      elements: [
        {
          tagName: 'div',
          className: 'legal-scroll-rail',
          loc: 'index.html:10:3',
          textContent: 'Wide scrollable rail',
          rect: { left: 24, top: 40, width: 360, height: 64 },
          scrollWidth: 1800,
          clientWidth: 360,
          styles: { overflowX: 'auto', overflow: 'auto' },
        },
        {
          tagName: 'div',
          className: 'wide-scroll-child',
          loc: 'index.html:11:5',
          textContent: 'Wide inner table inside legal scroll rail',
          rect: { left: 24, top: 40, width: 1800, height: 48 },
          scrollWidth: 1800,
          clientWidth: 1800,
          styles: { overflowX: 'visible', overflow: 'visible' },
        },
      ],
    })
    // Link child -> parent scroll container
    const nodes = env.document.querySelectorAll('*') as Array<{
      className?: string
      parentElement?: unknown
    }>
    const parentRail = nodes.find((n) => n.className === 'legal-scroll-rail')
    const wideChild = nodes.find((n) => n.className === 'wide-scroll-child')
    if (wideChild && parentRail) {
      wideChild.parentElement = parentRail
    }

    const expr = buildDeterministicAuditExpression()
    const run = new Function(
      'document',
      'window',
      'getComputedStyle',
      'CSS',
      `return (${expr});`,
    )
    const snap = run(env.document, env.window, env.getComputedStyle, env.CSS) as RawDomAuditSnapshot
    expect(snap.overflowElements).toEqual([])
    expect(snap.rootOverflowPx).toBe(0)
  })

  it('revokes withSession lease immediately on abort so lingering commands never pollute the next borrower sharing the host', async () => {
    const underlying = new MockCdpTransport()
    const pool = new CdpHostPool({
      allowedOriginProvider: () => 'http://127.0.0.1:45678',
      hostFactory: async () => underlying,
      idleTtlMs: 60_000,
    })

    let leakedTransport!: CdpSessionTransport
    let session1Entered!: () => void
    const session1Ready = new Promise<void>((resolve) => {
      session1Entered = resolve
    })
    let releaseSession1Task!: () => void
    const holdSession1 = new Promise<void>((resolve) => {
      releaseSession1Task = resolve
    })

    const ac1 = new AbortController()
    const session1Promise = pool.withSession(async (tr) => {
      leakedTransport = tr
      session1Entered()
      await holdSession1
      return 'stale'
    }, ac1.signal)

    await session1Ready
    ac1.abort()
    await expect(session1Promise).rejects.toMatchObject({ name: 'AbortError' })

    // Next borrower acquires the exact same shared host
    let session2SawAttached = false
    let session2CommandsBeforeLeak = 0
    let session2CommandsAfterLeak = 0

    const session2Result = await pool.withSession(async (tr2) => {
      await tr2.sendCommand('Page.enable')
      session2SawAttached = tr2.isAttached()
      session2CommandsBeforeLeak = underlying.commands.length

      // Lingering Session 1 code tries to run cleanup & commands after Session 2 owns the host
      await expect(
        leakedTransport.sendCommand('Emulation.clearDeviceMetricsOverride'),
      ).rejects.toMatchObject({ name: 'AbortError' })
      await expect(
        leakedTransport.loadUrl('http://127.0.0.1:45678/artboard/p1/ab1/?fly_cdp=1'),
      ).rejects.toMatchObject({ name: 'AbortError' })
      await expect(leakedTransport.setViewport(320, 480)).rejects.toMatchObject({
        name: 'AbortError',
      })
      let onEventErr: unknown
      try {
        leakedTransport.onEvent(() => {})
      } catch (err) {
        onEventErr = err
      }
      expect(onEventErr).toBeInstanceOf(Error)
      expect((onEventErr as Error).name).toBe('AbortError')
      // Cleanup calls on a revoked lease must be silent no-ops and must NOT detach Session 2
      await expect(leakedTransport.detach()).resolves.toBeUndefined()
      await expect(leakedTransport.clearStorageData?.()).resolves.toBeUndefined()
      expect(tr2.isAttached()).toBe(true)

      session2CommandsAfterLeak = underlying.commands.length
      return 'clean-session-2'
    })

    releaseSession1Task()
    expect(session2Result).toBe('clean-session-2')
    expect(session2SawAttached).toBe(true)
    expect(session2CommandsAfterLeak).toBe(session2CommandsBeforeLeak)
    expect(underlying.commands.some((c) => c.method === 'Emulation.clearDeviceMetricsOverride')).toBe(
      false,
    )

    await pool.dispose()
    const counters = pool.getDiagnosticsCounters()
    expect(counters.activeHosts).toBe(0)
    expect(counters.attachedDebuggers).toBe(0)
    expect(counters.totalSessionsCreated).toBe(counters.totalSessionsDisposed)
  })

  it('returns structured CDP_TIMEOUT on stalled offscreen navigation and localizes viewport labels in buildCdpAuditSummary', async () => {
    const stalledTransport = new MockCdpTransport({
      onLoadUrl: async (url) => {
        if (url === 'about:blank') return
        await new Promise((r) => setTimeout(r, 250))
      },
    })
    const engine = new CdpEngine({
      previewBaseUrlProvider: () => 'http://127.0.0.1:43123',
      hostFactory: async () => stalledTransport,
      readyPollIntervalMs: 5,
    })

    try {
      const capTimeout = await engine.capturePngBuffer({
        projectId: 'proj-to',
        artboardId: 'ab-to',
        timeoutMs: 30,
      })
      expect(capTimeout.ok).toBe(false)
      expect(capTimeout.errorCode).toBe(ERROR_CODES.CDP_TIMEOUT)

      const stylesTimeout = await engine.inspectComputedStyles({
        projectId: 'proj-to',
        artboardId: 'ab-to',
        timeoutMs: 30,
      })
      expect(stylesTimeout.ok).toBe(false)
      expect(stylesTimeout.errorCode).toBe(ERROR_CODES.CDP_TIMEOUT)
      expect(stylesTimeout.nodes).toEqual([])
    } finally {
      await engine.dispose()
    }

    const tabletSummary = buildCdpAuditSummary({
      artboardId: 'ab-tablet',
      viewportPreset: 'tablet',
      domSnapshot: makeCleanRawDomSnapshot(),
      cdpExceptions: [],
      cdpConsoleErrors: [],
      cdpLogErrors: [],
      cdpFailedResources: [],
      readyTimedOut: false,
    })
    expect(tabletSummary.summary).toContain('平板')
    expect(tabletSummary.summary).not.toContain('tablet')
    expect(tabletSummary.summaryEn).toContain('Tablet')
  })
})
