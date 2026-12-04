import type { ParentToIframeMessage } from '@shared/types/domain'

const iframeElements = new Map<string, HTMLIFrameElement>()
let previewOrigin = ''

export function setPreviewOrigin(baseUrl: string): void {
  if (!baseUrl) {
    previewOrigin = ''
    return
  }
  try {
    previewOrigin = new URL(baseUrl).origin
  } catch {
    previewOrigin = ''
  }
}

export function getPreviewOrigin(): string {
  return previewOrigin
}

export function registerArtboardIframe(artboardId: string, el: HTMLIFrameElement | null): void {
  if (el) {
    iframeElements.set(artboardId, el)
  } else {
    iframeElements.delete(artboardId)
  }
}

export function getArtboardIframe(artboardId: string): HTMLIFrameElement | undefined {
  return iframeElements.get(artboardId)
}

export function findArtboardByIframeSource(source: MessageEventSource | null): string | null {
  if (!source) return null
  for (const [id, iframe] of iframeElements.entries()) {
    if (iframe.contentWindow === source) {
      return id
    }
  }
  return null
}

export function postToArtboardIframe(artboardId: string, msg: ParentToIframeMessage): void {
  if (!previewOrigin) return
  const iframe = iframeElements.get(artboardId)
  iframe?.contentWindow?.postMessage(msg, previewOrigin)
}

export function postToAllArtboardIframes(msg: ParentToIframeMessage): void {
  if (!previewOrigin) return
  for (const iframe of iframeElements.values()) {
    iframe.contentWindow?.postMessage(msg, previewOrigin)
  }
}
