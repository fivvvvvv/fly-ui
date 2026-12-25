import {
  CDP_AUDIT_MAX_HEIGHT,
  CDP_CAPTURE_MAX_HEIGHT,
  CDP_VIEWPORT_SPECS,
  ERROR_CODES,
  type ViewportPreset,
} from '@shared/constants/workbench'
import type {
  ArtifactTier,
  CdpCapturePngResult,
  CdpComputedStyleNode,
  CdpComputedStylesResult,
  CdpDiagnosticsCounters,
} from '@shared/types/domain'
import {
  buildCdpAuditSummary,
  buildDeterministicAuditExpression,
  buildInspectComputedStylesExpression,
  buildReadinessProbeExpression,
  buildTargetClipExpression,
  CDP_PRELOAD_OBSERVER_SCRIPT,
  type CdpFailedResourceEvent,
  type RawDomAuditSnapshot,
} from './cdpAuditScript'
import { CdpHostPool } from './cdpHostPool'
import type {
  CdpCapturePngBufferOptions,
  CdpCapturePngBufferResult,
  CdpDeterministicAuditOptions,
  CdpDeterministicAuditResult,
  CdpHostFactory,
  CdpInspectComputedStylesOptions,
  CdpSessionTransport,
} from './cdpTypes'

const DEFAULT_READY_TIMEOUT_MS = 10_000
const DEFAULT_READY_POLL_MS = 120

export interface ResolvedArtboardPreviewInfo {
  previewPath: string
  artifactTier?: ArtifactTier
}

export interface CdpEngineOptions {
  previewBaseUrlProvider: () => string
  resolveArtboardInfo?: (projectId: string, artboardId: string) => ResolvedArtboardPreviewInfo | null
  hostFactory?: CdpHostFactory
  idleTtlMs?: number
  defaultReadyTimeoutMs?: number
  readyPollIntervalMs?: number
}

interface ResolvedViewport {
  viewportPreset: ViewportPreset
  width: number
  height: number
  isMobile: boolean
}

function resolveLogicalViewport(opts: {
  viewportPreset?: ViewportPreset
  width?: number
  height?: number
}): ResolvedViewport {
  const preset: ViewportPreset = opts.viewportPreset ?? 'desktop'
  const spec = CDP_VIEWPORT_SPECS[preset]
  return {
    viewportPreset: preset,
    width: Math.max(160, Math.round(opts.width ?? spec.width)),
    height: Math.max(160, Math.round(opts.height ?? spec.height)),
    isMobile: preset === 'mobile',
  }
}

function buildPureCdpUrl(baseUrl: string, previewPath: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '')
  const normalizedPath = previewPath.startsWith('/') ? previewPath : `/${previewPath}`
  const url = new URL(`${normalizedBase}${normalizedPath}`)
  url.searchParams.set('fly_cdp', '1')
  return url.toString()
}

function extractConsoleArgsText(args: unknown): string {
  if (!Array.isArray(args)) return ''
  return args
    .map((item) => {
      if (!item || typeof item !== 'object') return String(item ?? '')
      const rec = item as Record<string, unknown>
      if (typeof rec.value === 'string' || typeof rec.value === 'number' || typeof rec.value === 'boolean') {
        return String(rec.value)
      }
      if (typeof rec.description === 'string' && rec.description.trim()) {
        return rec.description
      }
      return ''
    })
    .filter(Boolean)
    .join(' ')
    .trim()
}

function extractExceptionText(params: Record<string, unknown>): string {
  const details = params.exceptionDetails as Record<string, unknown> | undefined
  if (!details) return 'Uncaught JS exception'
  const exc = details.exception as Record<string, unknown> | undefined
  if (exc && typeof exc.description === 'string' && exc.description.trim()) {
    return exc.description.split('\n')[0]?.trim() || exc.description.trim()
  }
  if (typeof details.text === 'string' && details.text.trim()) {
    return details.text.trim()
  }
  return 'Uncaught JS exception'
}

/**
 * 主进程原生 CDP Engine：
 * 统一封装多倍率截屏（Buffer + IPC Base64）、确定性 Visual Audit（可选同步输出 1x/4000px 审查图）
 * 以及盒模型计算样式采集，底层复用单隐藏宿主池并严格遵循 ?fly_cdp=1 纯净观测模式。
 */
export class CdpEngine {
  private readonly pool: CdpHostPool
  private readonly previewBaseUrlProvider: () => string
  private readonly resolveArtboardInfo?: CdpEngineOptions['resolveArtboardInfo']
  private readonly defaultReadyTimeoutMs: number
  private readonly readyPollIntervalMs: number

  constructor(options: CdpEngineOptions) {
    this.previewBaseUrlProvider = options.previewBaseUrlProvider
    this.resolveArtboardInfo = options.resolveArtboardInfo
    this.defaultReadyTimeoutMs = Math.max(200, options.defaultReadyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS)
    this.readyPollIntervalMs = Math.max(5, options.readyPollIntervalMs ?? DEFAULT_READY_POLL_MS)
    this.pool = new CdpHostPool({
      allowedOriginProvider: () => {
        const raw = this.previewBaseUrlProvider()
        return raw ? new URL(raw).origin : ''
      },
      hostFactory: options.hostFactory,
      idleTtlMs: options.idleTtlMs,
    })
  }

  getDiagnosticsCounters(): CdpDiagnosticsCounters {
    return this.pool.getDiagnosticsCounters()
  }

  async dispose(): Promise<void> {
    await this.pool.dispose()
  }

  private resolveTargetArtboard(opts: {
    projectId: string
    artboardId: string
    previewPath?: string
    artifactTier?: ArtifactTier
  }): { url: string; artifactTier: ArtifactTier } {
    const resolved = this.resolveArtboardInfo?.(opts.projectId, opts.artboardId)
    const previewPath =
      opts.previewPath ??
      resolved?.previewPath ??
      `/artboard/${opts.projectId}/${opts.artboardId}/`
    const artifactTier = opts.artifactTier ?? resolved?.artifactTier ?? 'static'
    const baseUrl = this.previewBaseUrlProvider()
    if (!baseUrl) {
      throw new Error(`${ERROR_CODES.CDP_UNAVAILABLE}: Preview Engine is not running`)
    }
    return {
      url: buildPureCdpUrl(baseUrl, previewPath),
      artifactTier,
    }
  }

  private async evaluateValue<T>(
    transport: CdpSessionTransport,
    expression: string,
  ): Promise<T | undefined> {
    const res = await transport.sendCommand<{
      result?: { value?: T }
      exceptionDetails?: { text?: string }
    }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    return res?.result?.value
  }

  private async waitForCompositeReadiness(
    transport: CdpSessionTransport,
    isAppRuntime: boolean,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ timedOut: boolean; earlyError: boolean }> {
    const deadline = Date.now() + Math.max(20, timeoutMs)
    const probeExpr = buildReadinessProbeExpression(isAppRuntime)

    while (true) {
      if (signal?.aborted) {
        const err = new Error('CDP readiness wait aborted')
        err.name = 'AbortError'
        throw err
      }

      try {
        const state = await this.evaluateValue<{ ready?: boolean; earlyError?: boolean }>(
          transport,
          probeExpr,
        )
        if (state?.earlyError) {
          return { timedOut: false, earlyError: true }
        }
        if (state?.ready) {
          return { timedOut: false, earlyError: false }
        }
      } catch {
        // 页面导航过渡期的短暂求值异常忽略并继续轮询直至就绪或超时
      }

      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        return { timedOut: true, earlyError: false }
      }
      await new Promise((r) => setTimeout(r, Math.min(this.readyPollIntervalMs, remaining)))
    }
  }

  private async measureContentDimensions(
    transport: CdpSessionTransport,
    fallbackWidth: number,
    fallbackHeight: number,
  ): Promise<{ width: number; height: number }> {
    try {
      const metrics = await transport.sendCommand<{
        cssContentSize?: { width?: number; height?: number }
        contentSize?: { width?: number; height?: number }
      }>('Page.getLayoutMetrics')
      const size = metrics?.cssContentSize ?? metrics?.contentSize
      if (size && typeof size.width === 'number' && typeof size.height === 'number') {
        return {
          width: Math.max(fallbackWidth, Math.ceil(size.width)),
          height: Math.max(fallbackHeight, Math.ceil(size.height)),
        }
      }
    } catch {
      // 回退至 DOM 尺寸读取
    }

    const domSize = await this.evaluateValue<{ width?: number; height?: number }>(
      transport,
      `({ width: Math.max(window.innerWidth || 0, document.documentElement ? document.documentElement.scrollWidth : 0), height: Math.max(window.innerHeight || 0, document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0) })`,
    )
    return {
      width: Math.max(fallbackWidth, Math.ceil(domSize?.width ?? fallbackWidth)),
      height: Math.max(fallbackHeight, Math.ceil(domSize?.height ?? fallbackHeight)),
    }
  }

  private async loadUrlWithTimeout(
    transport: CdpSessionTransport,
    url: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) {
      const err = new Error('CDP navigation aborted')
      err.name = 'AbortError'
      throw err
    }

    const effectiveTimeout = Math.max(20, timeoutMs)
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const err = new Error('CDP navigation aborted')
          err.name = 'AbortError'
          reject(err)
        }
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true })
        }
        timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          reject(
            new Error(
              `${ERROR_CODES.CDP_TIMEOUT}: Offscreen CDP navigation timed out after ${effectiveTimeout}ms`,
            ),
          )
        }, effectiveTimeout)
        if (typeof timer.unref === 'function') {
          timer.unref()
        }
        transport.loadUrl(url).then(
          () => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
          },
          (err) => {
            signal?.removeEventListener('abort', onAbort)
            reject(err)
          },
        )
      })
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async preparePageSession(
    transport: CdpSessionTransport,
    options: {
      url: string
      artifactTier: ArtifactTier
      viewport: ResolvedViewport
      scale?: 1 | 2 | 3
      transparent?: boolean
      enableAuditObservers?: boolean
      timeoutMs?: number
      signal?: AbortSignal
    },
  ): Promise<{
    preloadScriptId?: string
    readiness: { timedOut: boolean; earlyError: boolean }
  }> {
    const {
      viewport,
      scale = 1,
      transparent = false,
      enableAuditObservers = false,
      signal,
    } = options
    const totalBudgetMs = Math.max(20, options.timeoutMs ?? this.defaultReadyTimeoutMs)
    const startedAt = Date.now()

    await transport.sendCommand('Page.enable')
    await transport.sendCommand('Runtime.enable')
    let preloadScriptId: string | undefined
    if (enableAuditObservers) {
      await transport.sendCommand('Network.enable').catch(() => {})
      await transport.sendCommand('Log.enable').catch(() => {})
      const addedScript = await transport
        .sendCommand<{ identifier?: string }>('Page.addScriptToEvaluateOnNewDocument', {
          source: CDP_PRELOAD_OBSERVER_SCRIPT,
        })
        .catch(() => undefined)
      preloadScriptId = addedScript?.identifier
    }

    await transport.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: scale,
      mobile: viewport.isMobile,
    })
    await transport.setViewport(viewport.width, viewport.height)

    if (transparent) {
      await transport.sendCommand('Emulation.setDefaultBackgroundColorOverride', {
        color: { r: 0, g: 0, b: 0, a: 0 },
      })
    }

    try {
      await this.loadUrlWithTimeout(transport, options.url, totalBudgetMs, signal)
      const remainingMs = Math.max(20, totalBudgetMs - (Date.now() - startedAt))
      const readiness = await this.waitForCompositeReadiness(
        transport,
        options.artifactTier === 'app-runtime',
        remainingMs,
        signal,
      )
      return { preloadScriptId, readiness }
    } catch (err) {
      if (preloadScriptId) {
        await transport
          .sendCommand('Page.removeScriptToEvaluateOnNewDocument', {
            identifier: preloadScriptId,
          })
          .catch(() => {})
      }
      throw err
    }
  }

  private async cleanupPageSession(
    transport: CdpSessionTransport,
    options: {
      unsub?: () => void
      preloadScriptId?: string
      resetTransparency?: boolean
    } = {},
  ): Promise<void> {
    options.unsub?.()
    if (options.preloadScriptId) {
      await transport
        .sendCommand('Page.removeScriptToEvaluateOnNewDocument', {
          identifier: options.preloadScriptId,
        })
        .catch(() => {})
    }
    await this.resetEmulationState(transport, Boolean(options.resetTransparency))
  }

  private async resetEmulationState(
    transport: CdpSessionTransport,
    resetTransparency: boolean,
  ): Promise<void> {
    if (resetTransparency) {
      await transport.sendCommand('Emulation.setDefaultBackgroundColorOverride', {}).catch(() => {})
    }
    await transport.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => {})
  }

  /**
   * 离屏截屏并返回原始 PNG Buffer（供主进程内部 Visual Audit 与 Phase 5B 零拷贝复用）
   */
  async capturePngBuffer(options: CdpCapturePngBufferOptions): Promise<CdpCapturePngBufferResult> {
    const vp = resolveLogicalViewport(options)
    const scale: 1 | 2 | 3 = options.scale ?? 1
    const fullPage = options.fullPage ?? true
    const transparent = Boolean(options.transparent)
    const hasExplicitTarget = Boolean(options.loc || options.selector)
    const effectiveMaxHeight = Math.max(
      160,
      Math.min(options.maxHeight ?? CDP_CAPTURE_MAX_HEIGHT, CDP_CAPTURE_MAX_HEIGHT),
    )
    const { url, artifactTier } = this.resolveTargetArtboard(options)

    return await this.pool.withSession(async (transport) => {
      try {
        try {
          await this.preparePageSession(transport, {
            url,
            artifactTier,
            viewport: vp,
            scale,
            transparent,
            timeoutMs: options.timeoutMs,
            signal: options.signal,
          })
        } catch (err) {
          if (err instanceof Error && err.message.includes(ERROR_CODES.CDP_TIMEOUT)) {
            return {
              ok: false,
              artboardId: options.artboardId,
              viewportPreset: vp.viewportPreset,
              width: 0,
              height: 0,
              scale,
              fullPage: hasExplicitTarget ? false : fullPage,
              transparent,
              clipped: hasExplicitTarget,
              targetLoc: options.loc,
              targetSelector: options.selector,
              errorCode: ERROR_CODES.CDP_TIMEOUT,
              message: '离屏预览加载超时，未能完成截屏。',
              messageEn: 'Offscreen preview load timed out before capture completed.',
            }
          }
          throw err
        }

        let clipX = 0
        let clipY = 0
        let clipWidth = vp.width
        let clipHeight = vp.height
        let truncatedHeight = false

        if (hasExplicitTarget) {
          const targetRes = await this.evaluateValue<{
            found?: boolean
            zeroSize?: boolean
            rect?: { x: number; y: number; width: number; height: number }
          }>(
            transport,
            buildTargetClipExpression({ loc: options.loc, selector: options.selector }),
          )

          if (!targetRes?.found) {
            const label = options.loc ? `loc="${options.loc}"` : `selector="${options.selector}"`
            return {
              ok: false,
              artboardId: options.artboardId,
              viewportPreset: vp.viewportPreset,
              width: 0,
              height: 0,
              scale,
              fullPage: false,
              transparent,
              clipped: false,
              targetLoc: options.loc,
              targetSelector: options.selector,
              errorCode: ERROR_CODES.CDP_NODE_NOT_FOUND,
              message: `未找到指定截屏目标节点（${label}），已中止截屏而非回退整页。`,
              messageEn: `Target capture node not found (${label}); aborted without falling back to full page.`,
            }
          }

          if (targetRes.zeroSize || !targetRes.rect || targetRes.rect.width <= 0 || targetRes.rect.height <= 0) {
            const label = options.loc ? `loc="${options.loc}"` : `selector="${options.selector}"`
            return {
              ok: false,
              artboardId: options.artboardId,
              viewportPreset: vp.viewportPreset,
              width: Math.max(0, Math.round(targetRes.rect?.width ?? 0)),
              height: Math.max(0, Math.round(targetRes.rect?.height ?? 0)),
              scale,
              fullPage: false,
              transparent,
              clipped: false,
              targetLoc: options.loc,
              targetSelector: options.selector,
              errorCode: ERROR_CODES.CDP_ZERO_SIZE_NODE,
              message: `指定目标节点渲染尺寸为零（${label}），无法裁切截屏。`,
              messageEn: `Target capture node has zero dimensions (${label}); cannot clip screenshot.`,
            }
          }

          clipX = Math.max(0, targetRes.rect.x)
          clipY = Math.max(0, targetRes.rect.y)
          clipWidth = Math.ceil(targetRes.rect.width)
          const rawNodeHeight = Math.ceil(targetRes.rect.height)
          truncatedHeight = rawNodeHeight > effectiveMaxHeight
          clipHeight = Math.min(rawNodeHeight, effectiveMaxHeight)
        } else if (fullPage) {
          const measured = await this.measureContentDimensions(transport, vp.width, vp.height)
          clipWidth = vp.width
          truncatedHeight = measured.height > effectiveMaxHeight
          clipHeight = Math.min(measured.height, effectiveMaxHeight)
        }

        // 注意：Emulation.setDeviceMetricsOverride 已应用 deviceScaleFactor=scale，
        // 故 Page.captureScreenshot 的 clip.scale 固定传 1，避免输出 scale^2 倍放大。
        const shot = await transport.sendCommand<{ data?: string }>('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: true,
          clip: {
            x: clipX,
            y: clipY,
            width: clipWidth,
            height: clipHeight,
            scale: 1,
          },
        })

        if (!shot?.data) {
          return {
            ok: false,
            artboardId: options.artboardId,
            viewportPreset: vp.viewportPreset,
            width: clipWidth,
            height: clipHeight,
            scale,
            fullPage: hasExplicitTarget ? false : fullPage,
            transparent,
            errorCode: ERROR_CODES.CDP_CAPTURE_FAILED,
            message: 'CDP Page.captureScreenshot 未返回有效图像数据。',
            messageEn: 'CDP Page.captureScreenshot returned empty image payload.',
          }
        }

        return {
          ok: true,
          artboardId: options.artboardId,
          viewportPreset: vp.viewportPreset,
          width: clipWidth,
          height: clipHeight,
          scale,
          fullPage: hasExplicitTarget ? false : fullPage,
          transparent,
          truncatedHeight,
          clipped: hasExplicitTarget,
          targetLoc: options.loc,
          targetSelector: options.selector,
          buffer: Buffer.from(shot.data, 'base64'),
        }
      } finally {
        await this.cleanupPageSession(transport, { resetTransparency: transparent })
      }
    }, options.signal)
  }

  /**
   * IPC 友好的截屏封装（返回含 dataBase64 与元数据的结构化结果）
   */
  async capturePng(options: CdpCapturePngBufferOptions): Promise<CdpCapturePngResult> {
    const res = await this.capturePngBuffer(options)
    const { buffer, ...rest } = res
    return {
      ...rest,
      ...(buffer
        ? {
            dataBase64: buffer.toString('base64'),
            byteLength: buffer.byteLength,
          }
        : {}),
    }
  }

  /**
   * 单次加载完成确定性 Visual Audit 诊断 + 可选 1x/4000px 审查图 Buffer（供 T2 复用，避免二次加载）
   */
  async runDeterministicAudit(
    options: CdpDeterministicAuditOptions,
  ): Promise<CdpDeterministicAuditResult> {
    const vp = resolveLogicalViewport(options)
    const { url, artifactTier } = this.resolveTargetArtboard(options)
    const screenshotCap = Math.max(
      160,
      Math.min(options.screenshotMaxHeight ?? CDP_AUDIT_MAX_HEIGHT, CDP_CAPTURE_MAX_HEIGHT),
    )

    return await this.pool.withSession(async (transport) => {
      const cdpExceptions: string[] = []
      const cdpConsoleErrors: string[] = []
      const cdpLogErrors: string[] = []
      const cdpFailedResources: CdpFailedResourceEvent[] = []
      const requestUrlMap = new Map<string, string>()

      const unsub = transport.onEvent((method, params) => {
        if (method === 'Runtime.exceptionThrown') {
          cdpExceptions.push(extractExceptionText(params))
        } else if (method === 'Runtime.consoleAPICalled') {
          if (params.type === 'error') {
            const text = extractConsoleArgsText(params.args)
            if (text) cdpConsoleErrors.push(text)
          }
        } else if (method === 'Log.entryAdded') {
          const entry = params.entry as Record<string, unknown> | undefined
          if (entry && entry.level === 'error' && typeof entry.text === 'string' && entry.text.trim()) {
            cdpLogErrors.push(entry.text.trim())
          }
        } else if (method === 'Network.requestWillBeSent') {
          const reqId = typeof params.requestId === 'string' ? params.requestId : ''
          const reqObj = params.request as Record<string, unknown> | undefined
          const reqUrl = typeof reqObj?.url === 'string' ? reqObj.url : ''
          if (reqId && reqUrl) {
            requestUrlMap.set(reqId, reqUrl)
          }
        } else if (method === 'Network.loadingFailed') {
          if (params.canceled === true) return
          const reqId = typeof params.requestId === 'string' ? params.requestId : ''
          const failedUrl = requestUrlMap.get(reqId) ?? ''
          const errorText = typeof params.errorText === 'string' ? params.errorText : 'Network failure'
          const resourceType = typeof params.type === 'string' ? params.type : undefined
          cdpFailedResources.push({
            url: failedUrl,
            reason: errorText,
            resourceType,
          })
        } else if (method === 'Network.responseReceived') {
          const response = params.response as Record<string, unknown> | undefined
          const status = typeof response?.status === 'number' ? response.status : 0
          const resUrl = typeof response?.url === 'string' ? response.url : ''
          if (status >= 400 && resUrl && !resUrl.endsWith('/favicon.ico')) {
            cdpFailedResources.push({
              url: resUrl,
              status,
              reason: `HTTP ${status}`,
              resourceType: typeof params.type === 'string' ? params.type : undefined,
            })
          }
        }
      })

      let preloadScriptId: string | undefined
      try {
        const prepared = await this.preparePageSession(transport, {
          url,
          artifactTier,
          viewport: vp,
          scale: 1,
          enableAuditObservers: true,
          timeoutMs: options.timeoutMs,
          signal: options.signal,
        })
        preloadScriptId = prepared.preloadScriptId
        const readiness = prepared.readiness

        const rawDom = await this.evaluateValue<RawDomAuditSnapshot>(
          transport,
          buildDeterministicAuditExpression(),
        )

        const safeDom: RawDomAuditSnapshot = rawDom ?? {
          compileErrors: [],
          runtimeErrors: [],
          brokenImages: [],
          overflowElements: [],
          truncatedTexts: [],
          overlaps: [],
          zeroSizeElements: [],
          matchedLocs: [],
          visibleTextLength: 0,
          visiblePaintNodes: 0,
          rootOverflowPx: 0,
          pageWidth: vp.width,
          pageHeight: vp.height,
        }

        const audit = buildCdpAuditSummary({
          artboardId: options.artboardId,
          viewportPreset: vp.viewportPreset,
          domSnapshot: safeDom,
          cdpExceptions,
          cdpConsoleErrors,
          cdpLogErrors,
          cdpFailedResources,
          readyTimedOut: readiness.timedOut,
        })

        let screenshotBuffer: Buffer | undefined
        let screenshotWidth: number | undefined
        let screenshotHeight: number | undefined
        let screenshotTruncatedHeight: boolean | undefined

        if (options.captureScreenshot) {
          const measured = await this.measureContentDimensions(transport, vp.width, vp.height)
          const clampedHeight = Math.min(measured.height, screenshotCap)
          screenshotWidth = vp.width
          screenshotHeight = clampedHeight
          screenshotTruncatedHeight = measured.height > screenshotCap

          const shot = await transport
            .sendCommand<{ data?: string }>('Page.captureScreenshot', {
              format: 'png',
              fromSurface: true,
              captureBeyondViewport: true,
              clip: {
                x: 0,
                y: 0,
                width: vp.width,
                height: clampedHeight,
                scale: 1,
              },
            })
            .catch(() => undefined)

          if (shot?.data) {
            screenshotBuffer = Buffer.from(shot.data, 'base64')
          }
        }

        return {
          audit,
          ...(screenshotBuffer
            ? {
                screenshotBuffer,
                screenshotWidth,
                screenshotHeight,
                screenshotTruncatedHeight,
              }
            : {}),
        }
      } finally {
        await this.cleanupPageSession(transport, { unsub, preloadScriptId })
      }
    }, options.signal)
  }

  /**
   * 采集节点或默认 body 根容器关键可视节点树的盒模型几何与计算样式（服务 Phase 5B 离线 SVG）
   */
  async inspectComputedStyles(
    options: CdpInspectComputedStylesOptions,
  ): Promise<CdpComputedStylesResult> {
    const vp = resolveLogicalViewport(options)
    const { url, artifactTier } = this.resolveTargetArtboard(options)

    return await this.pool.withSession(async (transport) => {
      try {
        try {
          await this.preparePageSession(transport, {
            url,
            artifactTier,
            viewport: vp,
            scale: 1,
            timeoutMs: options.timeoutMs,
            signal: options.signal,
          })
        } catch (err) {
          if (err instanceof Error && err.message.includes(ERROR_CODES.CDP_TIMEOUT)) {
            return {
              ok: false,
              artboardId: options.artboardId,
              viewportPreset: vp.viewportPreset,
              targetLoc: options.loc,
              targetSelector: options.selector,
              nodes: [],
              errorCode: ERROR_CODES.CDP_TIMEOUT,
              message: '离屏预览加载超时，未能完成计算样式采集。',
              messageEn: 'Offscreen preview load timed out before inspecting computed styles.',
            }
          }
          throw err
        }

        const inspected = await this.evaluateValue<{
          found?: boolean
          nodes?: CdpComputedStyleNode[]
          truncated?: boolean
        }>(
          transport,
          buildInspectComputedStylesExpression({
            loc: options.loc,
            selector: options.selector,
            maxNodes: options.maxNodes,
            properties: options.properties,
          }),
        )

        if (!inspected?.found) {
          const label = options.loc
            ? `loc="${options.loc}"`
            : options.selector
              ? `selector="${options.selector}"`
              : 'body'
          return {
            ok: false,
            artboardId: options.artboardId,
            viewportPreset: vp.viewportPreset,
            targetLoc: options.loc,
            targetSelector: options.selector,
            nodes: [],
            errorCode: ERROR_CODES.CDP_NODE_NOT_FOUND,
            message: `未找到样式采集目标节点（${label}）。`,
            messageEn: `Target node for computed styles inspection not found (${label}).`,
          }
        }

        return {
          ok: true,
          artboardId: options.artboardId,
          viewportPreset: vp.viewportPreset,
          targetLoc: options.loc,
          targetSelector: options.selector,
          nodes: inspected.nodes ?? [],
          truncated: Boolean(inspected.truncated),
        }
      } finally {
        await this.cleanupPageSession(transport)
      }
    }, options.signal)
  }
}
