import type { ParentToIframeMessage } from '@shared/types/domain'

const iframeElements = new Map<string, HTMLIFrameElement>()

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

export function postToArtboardIframe(artboardId: string, msg: ParentToIframeMessage): void {
  const iframe = iframeElements.get(artboardId)
  iframe?.contentWindow?.postMessage(msg, '*')
}

export function postToAllArtboardIframes(msg: ParentToIframeMessage): void {
  for (const iframe of iframeElements.values()) {
    iframe.contentWindow?.postMessage(msg, '*')
  }
}
