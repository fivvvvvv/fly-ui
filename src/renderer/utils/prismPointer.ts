import type React from 'react'

/**
 * Compute and write CSS custom properties (`--mx`, `--my`, `--prism-prox`, `--prism-angle`)
 * onto a prismatic border host element without leaving persistent animations running at idle.
 */
export function applyPrismPointerAtPoint(
  el: HTMLElement | null,
  clientX: number,
  clientY: number,
  maxDistancePx = 0,
): void {
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return

  const x = clientX - rect.left
  const y = clientY - rect.top
  let prox = 1
  if (maxDistancePx > 0) {
    const dx = Math.max(rect.left - clientX, 0, clientX - rect.right)
    const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom)
    const dist = Math.hypot(dx, dy)
    prox = Math.max(0, 1 - dist / maxDistancePx)
  }

  el.style.setProperty('--prism-prox', prox.toFixed(3))
  if (prox > 0) {
    el.style.setProperty('--mx', `${x.toFixed(1)}px`)
    el.style.setProperty('--my', `${y.toFixed(1)}px`)
    const angle = Math.atan2(y - rect.height / 2, x - rect.width / 2) * (180 / Math.PI) + 90
    el.style.setProperty('--prism-angle', `${angle.toFixed(1)}deg`)
  }
}

export function resetPrismPointer(el: HTMLElement | null): void {
  el?.style.setProperty('--prism-prox', '0')
}

export function createThrottledPrismUpdater(
  getEl: () => HTMLElement | null,
  maxDistancePx = 0,
): {
  schedule: (clientX: number, clientY: number) => void
  onPointerMove: (e: PointerEvent | React.PointerEvent<HTMLElement>) => void
  reset: () => void
  cancel: () => void
} {
  let rafId = 0
  let lastX = 0
  let lastY = 0

  const flush = () => {
    rafId = 0
    applyPrismPointerAtPoint(getEl(), lastX, lastY, maxDistancePx)
  }

  const schedule = (clientX: number, clientY: number) => {
    lastX = clientX
    lastY = clientY
    if (!rafId) rafId = requestAnimationFrame(flush)
  }

  const cancel = () => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  const reset = () => {
    cancel()
    resetPrismPointer(getEl())
  }

  return {
    schedule,
    onPointerMove: (e) => schedule(e.clientX, e.clientY),
    reset,
    cancel,
  }
}
