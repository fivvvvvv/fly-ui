import type { ViewportPreset } from '@shared/constants/workbench'
import type { ArtifactTier, CdpAuditSummary } from '@shared/types/domain'

export type CdpEventListener = (method: string, params: Record<string, unknown>) => void

/**
 * 可注入的原生 CDP 会话传输抽象：
 * 生产环境基于 Electron BrowserWindow + webContents.debugger('1.3') 实现；
 * 离线 Vitest 单测可注入 Mock Transport 无头跑通。
 */
export interface CdpSessionTransport {
  attach(protocolVersion?: string): Promise<void>
  detach(): Promise<void>
  isAttached(): boolean
  sendCommand<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>
  onEvent(listener: CdpEventListener): () => void
  loadUrl(url: string): Promise<void>
  setViewport(width: number, height: number): Promise<void>
  clearStorageData?(): Promise<void>
  destroy(): Promise<void>
  isDestroyed(): boolean
}

export interface CdpHostFactoryOptions {
  allowedOriginProvider: () => string
  partitionName: string
}

export type CdpHostFactory = (options: CdpHostFactoryOptions) => Promise<CdpSessionTransport>

export interface CdpCapturePngBufferOptions {
  projectId: string
  artboardId: string
  previewPath?: string
  artifactTier?: ArtifactTier
  viewportPreset?: ViewportPreset
  width?: number
  height?: number
  scale?: 1 | 2 | 3
  fullPage?: boolean
  transparent?: boolean
  loc?: string
  selector?: string
  maxHeight?: number
  timeoutMs?: number
  signal?: AbortSignal
}

export interface CdpCapturePngBufferResult {
  ok: boolean
  artboardId: string
  viewportPreset: ViewportPreset
  width: number
  height: number
  scale: 1 | 2 | 3
  fullPage: boolean
  transparent: boolean
  truncatedHeight?: boolean
  clipped?: boolean
  targetLoc?: string
  targetSelector?: string
  buffer?: Buffer
  errorCode?: string
  message?: string
  messageEn?: string
}

export interface CdpDeterministicAuditOptions {
  projectId: string
  artboardId: string
  previewPath?: string
  artifactTier?: ArtifactTier
  viewportPreset?: ViewportPreset
  width?: number
  height?: number
  timeoutMs?: number
  /** 为 true 时在同一次页面加载中额外截取 1x/4000px 审查 PNG Buffer（仅内存流转） */
  captureScreenshot?: boolean
  screenshotMaxHeight?: number
  signal?: AbortSignal
}

export interface CdpDeterministicAuditResult {
  audit: CdpAuditSummary
  screenshotBuffer?: Buffer
  screenshotWidth?: number
  screenshotHeight?: number
  screenshotTruncatedHeight?: boolean
}

export interface CdpInspectComputedStylesOptions {
  projectId: string
  artboardId: string
  previewPath?: string
  artifactTier?: ArtifactTier
  viewportPreset?: ViewportPreset
  width?: number
  height?: number
  loc?: string
  selector?: string
  maxNodes?: number
  properties?: string[]
  timeoutMs?: number
  signal?: AbortSignal
}
