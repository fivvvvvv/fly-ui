import { randomUUID } from 'node:crypto'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { CdpDiagnosticsCounters } from '@shared/types/domain'
import type { CdpEventListener, CdpHostFactory, CdpSessionTransport } from './cdpTypes'

const DEFAULT_IDLE_TTL_MS = 45_000

/**
 * 严格环回导航围栏：仅放行 `about:blank` 与精确匹配目标 Preview Engine
 * 本地 `http://127.0.0.1:<port>` 源的 URL，杜绝外部导航、文件协议或带凭据 URL。
 */
export function isAllowedCdpNavigationUrl(rawUrl: string, allowedOrigin: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  if (trimmed === 'about:blank') return true

  let target: URL
  let allowed: URL
  try {
    target = new URL(trimmed)
    allowed = new URL(allowedOrigin)
  } catch {
    return false
  }

  if (target.protocol !== 'http:' || allowed.protocol !== 'http:') {
    return false
  }
  if (target.username || target.password) {
    return false
  }
  if (target.hostname !== '127.0.0.1' || allowed.hostname !== '127.0.0.1') {
    return false
  }
  return target.origin === allowed.origin
}

function assertAllowedCdpNavigationUrl(rawUrl: string, allowedOrigin: string): void {
  if (!isAllowedCdpNavigationUrl(rawUrl, allowedOrigin)) {
    throw new Error(
      `${ERROR_CODES.CDP_NAVIGATION_BLOCKED}: Blocked offscreen CDP navigation outside local Preview Engine origin (${rawUrl})`,
    )
  }
}

function createAbortError(message = 'CDP session aborted'): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

export interface ElectronCdpHostFactoryOptions {
  loadElectron?: () => Promise<{
    BrowserWindow?: typeof import('electron').BrowserWindow
    session?: typeof import('electron').session
  }>
}

/**
 * 基于 Electron 原生隐藏 BrowserWindow + 独立内存临时 Session Partition + webContents.debugger
 * 的默认宿主工厂（零 Playwright / Puppeteer 依赖）。
 */
export function createElectronCdpHostFactory(
  options?: ElectronCdpHostFactoryOptions,
): CdpHostFactory {
  return async ({ allowedOriginProvider, partitionName }) => {
    // 延迟加载 electron，保证离线 Node / ELECTRON_RUN_AS_NODE 单测无 GUI 时也能安全导入模块
    const electronMod = options?.loadElectron
      ? await options.loadElectron()
      : ((await import('electron')) as unknown as {
          BrowserWindow?: typeof import('electron').BrowserWindow
          session?: typeof import('electron').session
        })
    const BrowserWindowCtor = electronMod.BrowserWindow
    const sessionApi = electronMod.session
    if (!BrowserWindowCtor || !sessionApi) {
      throw new Error(
        `${ERROR_CODES.CDP_UNAVAILABLE}: Electron BrowserWindow / session API is unavailable in current runtime`,
      )
    }

    // 强制不带 persist: 前缀，确保纯内存临时 Session Partition
    const ephemeralPartition = partitionName.replace(/^persist:/i, '')
    const ephemeralSession = sessionApi.fromPartition(ephemeralPartition, { cache: false })

    const win = new BrowserWindowCtor({
      show: false,
      width: 1280,
      height: 800,
      skipTaskbar: true,
      useContentSize: true,
      paintWhenInitiallyHidden: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
        session: ephemeralSession,
      },
    })

    const wc = win.webContents

    // 严格环回导航与弹窗围栏
    wc.on('will-navigate', (event, navigationUrl) => {
      if (!isAllowedCdpNavigationUrl(navigationUrl, allowedOriginProvider())) {
        event.preventDefault()
      }
    })
    wc.on('will-redirect', (event, navigationUrl) => {
      if (!isAllowedCdpNavigationUrl(navigationUrl, allowedOriginProvider())) {
        event.preventDefault()
      }
    })
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))

    // 关键：新建未导航的隐藏 BrowserWindow 尚未初始化主帧渲染进程与 DevTools AgentHost，
    // 直接 attach 后发 Page.enable 会永久阻塞；先预导航 about:blank 孵化主帧并在失败时销毁防泄漏。
    try {
      await win.loadURL('about:blank')
    } catch (err) {
      if (!win.isDestroyed()) {
        try {
          win.destroy()
        } catch {
          // ignore teardown error
        }
      }
      throw err
    }

    const listeners = new Set<CdpEventListener>()
    let attached = false
    let destroyed = false

    const onDebuggerMessage = (
      _event: Electron.Event,
      method: string,
      params: Record<string, unknown>,
    ) => {
      for (const listener of [...listeners]) {
        try {
          listener(method, params)
        } catch {
          // 隔离单个监听器异常，避免影响主进程事件分发
        }
      }
    }

    const onDebuggerDetach = () => {
      attached = false
    }

    const transport: CdpSessionTransport = {
      async attach(protocolVersion = '1.3'): Promise<void> {
        if (destroyed || win.isDestroyed()) {
          throw new Error(`${ERROR_CODES.CDP_UNAVAILABLE}: Offscreen CDP host already destroyed`)
        }
        if (attached && wc.debugger.isAttached()) return
        if (!wc.debugger.isAttached()) {
          wc.debugger.attach(protocolVersion)
        }
        wc.debugger.removeListener('message', onDebuggerMessage)
        wc.debugger.removeListener('detach', onDebuggerDetach)
        wc.debugger.on('message', onDebuggerMessage)
        wc.debugger.on('detach', onDebuggerDetach)
        attached = true
      },

      async detach(): Promise<void> {
        listeners.clear()
        if (!attached && (destroyed || win.isDestroyed() || !wc.debugger.isAttached())) {
          attached = false
          return
        }
        attached = false
        if (!win.isDestroyed()) {
          try {
            wc.debugger.removeListener('message', onDebuggerMessage)
            wc.debugger.removeListener('detach', onDebuggerDetach)
            if (wc.debugger.isAttached()) {
              wc.debugger.detach()
            }
          } catch {
            // 忽略窗口关闭竞争下的 detach 异常
          }
        }
      },

      isAttached(): boolean {
        if (destroyed || win.isDestroyed()) return false
        return attached && wc.debugger.isAttached()
      },

      async sendCommand<T = Record<string, unknown>>(
        method: string,
        params?: Record<string, unknown>,
      ): Promise<T> {
        if (destroyed || win.isDestroyed() || !wc.debugger.isAttached()) {
          throw new Error(
            `${ERROR_CODES.CDP_UNAVAILABLE}: Cannot send CDP command "${method}" on detached host`,
          )
        }
        return (await wc.debugger.sendCommand(method, params)) as T
      },

      onEvent(listener: CdpEventListener): () => void {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },

      async loadUrl(url: string): Promise<void> {
        if (destroyed || win.isDestroyed()) {
          throw new Error(`${ERROR_CODES.CDP_UNAVAILABLE}: Offscreen CDP host already destroyed`)
        }
        assertAllowedCdpNavigationUrl(url, allowedOriginProvider())
        await win.loadURL(url)
      },

      async setViewport(width: number, height: number): Promise<void> {
        if (destroyed || win.isDestroyed()) return
        win.setContentSize(Math.max(160, Math.round(width)), Math.max(160, Math.round(height)))
      },

      async clearStorageData(): Promise<void> {
        try {
          await ephemeralSession.clearCache()
          await ephemeralSession.clearStorageData()
        } catch {
          // 忽略临时 partition 清理失败
        }
      },

      async destroy(): Promise<void> {
        if (destroyed) return
        destroyed = true
        await transport.detach()
        await transport.clearStorageData?.()
        if (!win.isDestroyed()) {
          try {
            win.destroy()
          } catch {
            // ignore teardown error
          }
        }
      },

      isDestroyed(): boolean {
        return destroyed || win.isDestroyed()
      },
    }

    return transport
  }
}

export interface CdpHostPoolOptions {
  allowedOriginProvider: () => string
  hostFactory?: CdpHostFactory
  idleTtlMs?: number
}

/**
 * 单隐藏宿主串行复用池：
 * - 串行借用锁防止并发污染同一离屏页面；
 * - 每次借用完毕在 finally 100% detach 调试器并重置 about:blank；
 * - 空闲 TTL 到期或应用退出 dispose() 时自动清理内存临时 Partition 并销毁窗口；
 * - 暴露精确诊断计数器供 E2E 零泄漏断言。
 */
export class CdpHostPool {
  private readonly allowedOriginProvider: () => string
  private readonly hostFactory: CdpHostFactory
  private readonly idleTtlMs: number

  private host: CdpSessionTransport | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private borrowQueue: Promise<void> = Promise.resolve()
  private inUse = false
  private disposed = false

  private activeHosts = 0
  private attachedDebuggers = 0
  private totalSessionsCreated = 0
  private totalSessionsDisposed = 0

  constructor(options: CdpHostPoolOptions) {
    this.allowedOriginProvider = options.allowedOriginProvider
    this.hostFactory = options.hostFactory ?? createElectronCdpHostFactory()
    this.idleTtlMs = Math.max(10, options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS)
  }

  getDiagnosticsCounters(): CdpDiagnosticsCounters {
    return {
      activeHosts: this.activeHosts,
      attachedDebuggers: this.attachedDebuggers,
      totalSessionsCreated: this.totalSessionsCreated,
      totalSessionsDisposed: this.totalSessionsDisposed,
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleRecycle(): void {
    this.clearIdleTimer()
    if (this.disposed || this.inUse || !this.host) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.inUse && this.host) {
        void this.destroyCurrentHost()
      }
    }, this.idleTtlMs)
    if (typeof this.idleTimer.unref === 'function') {
      this.idleTimer.unref()
    }
  }

  private async destroyCurrentHost(): Promise<void> {
    this.clearIdleTimer()
    const target = this.host
    this.host = null
    if (!target) return
    try {
      await target.clearStorageData?.()
    } catch {
      // ignore storage cleanup error
    }
    try {
      await target.destroy()
    } catch {
      // ignore destroy error
    } finally {
      this.activeHosts = 0
    }
  }

  private async ensureHost(): Promise<CdpSessionTransport> {
    if (this.host && !this.host.isDestroyed()) {
      return this.host
    }
    if (this.host) {
      this.host = null
      this.activeHosts = 0
    }
    const created = await this.hostFactory({
      allowedOriginProvider: this.allowedOriginProvider,
      partitionName: `fly-cdp-ephemeral-${randomUUID().slice(0, 8)}`,
    })
    if (this.disposed) {
      await created.destroy().catch(() => {})
      throw new Error(`${ERROR_CODES.CDP_UNAVAILABLE}: CDP host pool has been disposed`)
    }
    this.host = created
    this.activeHosts = 1
    return created
  }

  async withSession<T>(
    task: (transport: CdpSessionTransport) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (this.disposed) {
      throw new Error(`${ERROR_CODES.CDP_UNAVAILABLE}: CDP host pool has been disposed`)
    }
    if (signal?.aborted) {
      throw createAbortError()
    }

    const previousTail = this.borrowQueue
    let releaseQueue!: () => void
    this.borrowQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve
    })

    // 串行排队，同时响应排队期间的取消信号
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        reject(createAbortError())
      }
      if (signal) {
        if (signal.aborted) {
          reject(createAbortError())
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      previousTail.then(
        () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        },
        () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        },
      )
    }).catch((err) => {
      releaseQueue()
      throw err
    })

    if (this.disposed) {
      releaseQueue()
      throw new Error(`${ERROR_CODES.CDP_UNAVAILABLE}: CDP host pool has been disposed`)
    }
    if (signal?.aborted) {
      releaseQueue()
      throw createAbortError()
    }

    this.clearIdleTimer()
    this.inUse = true

    let transport: CdpSessionTransport | null = null
    let sessionAttached = false
    let leaseRevoked = false

    try {
      transport = await this.ensureHost()
      if (signal?.aborted) {
        throw createAbortError()
      }

      await transport.attach('1.3')
      sessionAttached = true
      this.attachedDebuggers += 1
      this.totalSessionsCreated += 1

      const activeTransport = transport
      const allowedOriginProvider = this.allowedOriginProvider
      const assertLeaseActive = (operation: string): void => {
        if (leaseRevoked) {
          throw createAbortError(`CDP session aborted: lease revoked before ${operation}`)
        }
      }

      // 为外层调用方包装带租约校验与环回围栏的代理：
      // 租约撤销后（abort 或 teardown）立即阻断滞留任务对共享底层 transport 的一切命令与导航，
      // 防止旧任务 finally（如 resetEmulationState）污染下一借用方会话。
      const guardedTransport: CdpSessionTransport = {
        attach: async (v) => {
          assertLeaseActive('attach')
          await activeTransport.attach(v)
        },
        detach: async () => {
          if (leaseRevoked) return
          await activeTransport.detach()
        },
        isAttached: () => (leaseRevoked ? false : activeTransport.isAttached()),
        sendCommand: async <R = Record<string, unknown>>(
          method: string,
          params?: Record<string, unknown>,
        ): Promise<R> => {
          assertLeaseActive(`sendCommand(${method})`)
          return await activeTransport.sendCommand<R>(method, params)
        },
        onEvent: (listener) => {
          assertLeaseActive('onEvent')
          const unsub = activeTransport.onEvent((method, params) => {
            if (leaseRevoked) return
            listener(method, params)
          })
          return () => {
            unsub()
          }
        },
        loadUrl: async (url: string) => {
          assertLeaseActive('loadUrl')
          assertAllowedCdpNavigationUrl(url, allowedOriginProvider())
          await activeTransport.loadUrl(url)
        },
        setViewport: async (w, h) => {
          assertLeaseActive('setViewport')
          await activeTransport.setViewport(w, h)
        },
        clearStorageData: async () => {
          if (leaseRevoked) return
          await activeTransport.clearStorageData?.()
        },
        destroy: async () => {
          if (leaseRevoked) return
          await activeTransport.destroy()
        },
        isDestroyed: () => (leaseRevoked ? true : activeTransport.isDestroyed()),
      }

      if (!signal) {
        return await task(guardedTransport)
      }

      return await new Promise<T>((resolve, reject) => {
        const onAbort = () => {
          leaseRevoked = true
          reject(createAbortError())
        }
        if (signal.aborted) {
          leaseRevoked = true
          reject(createAbortError())
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
        task(guardedTransport).then(
          (val) => {
            signal.removeEventListener('abort', onAbort)
            resolve(val)
          },
          (err) => {
            signal.removeEventListener('abort', onAbort)
            reject(err)
          },
        )
      })
    } finally {
      leaseRevoked = true
      if (sessionAttached && transport) {
        try {
          await transport.detach()
        } catch {
          // ignore detach failure during teardown
        } finally {
          this.attachedDebuggers = Math.max(0, this.attachedDebuggers - 1)
          this.totalSessionsDisposed += 1
        }
      }

      if (transport && !this.disposed && !transport.isDestroyed()) {
        try {
          await transport.loadUrl('about:blank')
        } catch {
          await this.destroyCurrentHost()
        }
      } else if (transport && (this.disposed || transport.isDestroyed())) {
        await this.destroyCurrentHost()
      }

      this.inUse = false
      if (!this.disposed) {
        this.scheduleIdleRecycle()
      }
      releaseQueue()
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.clearIdleTimer()
    const target = this.host
    if (target) {
      if (target.isAttached()) {
        try {
          await target.detach()
        } catch {
          // ignore
        }
      }
      await this.destroyCurrentHost()
    } else {
      this.activeHosts = 0
    }
  }
}
