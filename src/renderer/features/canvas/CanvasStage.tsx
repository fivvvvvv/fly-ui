import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Clock,
  GitFork,
  Play,
  RotateCw,
  ScanEye,
  Sparkles,
  Square,
  X,
} from 'lucide-react'
import { VIEWPORT_SPECS } from '@shared/constants/workbench'
import type { Artboard, IframeToParentMessage, PreviewRuntimeErrorPayload } from '@shared/types/domain'
import { summarizeSelectedLocs } from '@shared/utils/marqueeSelection'
import { buildApplyTokensPayload } from '@shared/utils/workbenchMath'
import {
  canRunManualVisualAudit,
  computeExpectedSkeletonCount,
  deriveComposerProgressText,
} from '../../utils/runObservability'
import type { ShortcutKeyLike } from '../../utils/shortcuts'
import { useAgentStore } from '../../stores/useAgentStore'
import { useCanvasStore } from '../../stores/useCanvasStore'
import { useHistoryStore } from '../../stores/useHistoryStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import {
  findArtboardByIframeSource,
  getArtboardIframe,
  getPreviewOrigin,
  postToAllArtboardIframes,
  postToArtboardIframe,
  registerArtboardIframe,
} from './iframeRegistry'
import { dispatchRuntimeErrorFix } from './runtimeErrorFix'
import { buildVariantTreeLinks } from './variantTreeGeometry'

interface ArtboardCardShellProps {
  artboardId: string
  x: number
  y: number
  width: number
  height: number
  title: string
  isActive?: boolean
  isInteract: boolean
  iframeSrc?: string
  iframeLoadCount: number
  pointerBlocked: boolean
  interactHint: string
  cardTestId: string
  iframeTestId: string
  tierBadge: React.ReactNode
  originBadge?: React.ReactNode
  toolbarButtons: React.ReactNode
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  onChromeMouseDown?: (e: React.MouseEvent<HTMLDivElement>) => void
  onIframeLoad: () => void
}

const ArtboardCardShell: React.FC<ArtboardCardShellProps> = ({
  artboardId,
  x,
  y,
  width,
  height,
  title,
  isActive,
  isInteract,
  iframeSrc,
  iframeLoadCount,
  pointerBlocked,
  interactHint,
  cardTestId,
  iframeTestId,
  tierBadge,
  originBadge,
  toolbarButtons,
  onMouseEnter,
  onMouseLeave,
  onChromeMouseDown,
  onIframeLoad,
}) => (
  <section
    className={`artboard-node ${isInteract ? 'interact-mode' : ''}`}
    style={{ left: x, top: y }}
    data-testid={cardTestId}
    data-iframe-loads={iframeLoadCount}
    onMouseEnter={onMouseEnter}
    onMouseLeave={onMouseLeave}
  >
    <div className="artboard-chrome" onMouseDown={onChromeMouseDown}>
      <div className="artboard-meta">
        <span style={{ color: isActive ? 'var(--accent)' : undefined }}>{title}</span>
        {tierBadge}
        {originBadge}
        <span className="artboard-dim tabular">
          {width} × {height}
        </span>
      </div>
      <div className="artboard-toolbar">{toolbarButtons}</div>
    </div>

    <div className="artboard-frame" style={{ width, height }}>
      {isInteract && (
        <div className="interact-banner">
          ● <span>{interactHint}</span>
        </div>
      )}

      {iframeSrc && (
        <iframe
          ref={(el) => registerArtboardIframe(artboardId, el)}
          src={iframeSrc}
          title={title}
          className="artboard-iframe"
          sandbox="allow-scripts allow-same-origin"
          style={{
            pointerEvents: pointerBlocked ? 'none' : 'auto',
          }}
          onLoad={onIframeLoad}
          data-testid={iframeTestId}
        />
      )}
    </div>
  </section>
)

interface CanvasStageProps {
  stageViewportRef: React.RefObject<HTMLElement | null>
  onFitStage: () => void
  onShortcutFromIframe: (keyLike: ShortcutKeyLike) => void
}

export const CanvasStage: React.FC<CanvasStageProps> = ({
  stageViewportRef,
  onShortcutFromIframe,
}) => {
  const { t, i18n } = useTranslation()
  const isZh = i18n.language === 'zh'

  const currentProject = useProjectStore((s) => s.currentProject)
  const artboards = useProjectStore((s) => s.artboards)
  const activeArtboardId = useProjectStore((s) => s.activeArtboardId)
  const artboardRevisions = useProjectStore((s) => s.artboardRevisions)
  const setActiveArtboardId = useProjectStore((s) => s.setActiveArtboardId)
  const forkVariant = useProjectStore((s) => s.forkVariant)
  const rollbackSnapshot = useProjectStore((s) => s.rollbackSnapshot)
  const setArtboardLocalPosition = useProjectStore((s) => s.setArtboardLocalPosition)
  const commitArtboardPosition = useProjectStore((s) => s.commitArtboardPosition)
  const reloadArtboardPreview = useProjectStore((s) => s.reloadArtboardPreview)
  const repoDevStatus = useProjectStore((s) => s.repoDevStatus)
  const repoDevRevision = useProjectStore((s) => s.repoDevRevision)
  const startRepoDev = useProjectStore((s) => s.startRepoDev)
  const stopRepoDev = useProjectStore((s) => s.stopRepoDev)
  const reloadRepoDevPreview = useProjectStore((s) => s.reloadRepoDevPreview)

  const zoom = useCanvasStore((s) => s.zoom)
  const isGenerating = useAgentStore((s) => s.isGenerating)
  const activeRunTrace = useAgentStore((s) => s.activeRunTrace)
  const activeTargetMode = useAgentStore((s) => s.activeTargetMode)
  const expectedVariantCount = useAgentStore((s) => s.expectedVariantCount)
  const liveStatusMessage = useAgentStore((s) => s.liveStatusMessage)
  const liveStatusMessageEn = useAgentStore((s) => s.liveStatusMessageEn)
  const briefDraft = useAgentStore((s) => s.briefDraft)
  const panX = useCanvasStore((s) => s.panX)
  const panY = useCanvasStore((s) => s.panY)
  const viewportPreset = useCanvasStore((s) => s.viewportPreset)
  const interactArtboardId = useCanvasStore((s) => s.interactArtboardId)
  const selectedElement = useCanvasStore((s) => s.selectedElement)
  const marqueeSelection = useCanvasStore((s) => s.marqueeSelection)
  const inlineAiOpen = useCanvasStore((s) => s.inlineAiOpen)
  const filmstripArtboardId = useCanvasStore((s) => s.filmstripArtboardId)
  const spacePressed = useCanvasStore((s) => s.spacePressed)
  const isPanning = useCanvasStore((s) => s.isPanning)
  const iframeLoadCounts = useCanvasStore((s) => s.iframeLoadCounts)

  const setTransform = useCanvasStore((s) => s.setTransform)
  const toggleInteractMode = useCanvasStore((s) => s.toggleInteractMode)
  const exitInteractMode = useCanvasStore((s) => s.exitInteractMode)
  const setSelectedElement = useCanvasStore((s) => s.setSelectedElement)
  const setMarqueeSelection = useCanvasStore((s) => s.setMarqueeSelection)
  const setCanvasToolMode = useCanvasStore((s) => s.setCanvasToolMode)
  const setInlineAiOpen = useCanvasStore((s) => s.setInlineAiOpen)
  const toggleFilmstrip = useCanvasStore((s) => s.toggleFilmstrip)
  const setSpacePressed = useCanvasStore((s) => s.setSpacePressed)
  const setIsPanning = useCanvasStore((s) => s.setIsPanning)
  const recordIframeLoad = useCanvasStore((s) => s.recordIframeLoad)

  const modelRoutes = useSettingsStore((s) => s.modelRoutes)
  const previewBaseUrl = useSettingsStore((s) => s.runtime.previewBaseUrl)

  const onboardingBannerVisible = useWorkbenchStore((s) => s.onboardingBannerVisible)
  const dismissOnboardingBanner = useWorkbenchStore((s) => s.dismissOnboardingBanner)
  const setSetupModalOpen = useWorkbenchStore((s) => s.setSetupModalOpen)
  const setRightInspectorOpen = useWorkbenchStore((s) => s.setRightInspectorOpen)
  const setInspectorTab = useWorkbenchStore((s) => s.setInspectorTab)
  const showToast = useWorkbenchStore((s) => s.showToast)
  const setCompanionMood = useWorkbenchStore((s) => s.setCompanionMood)

  const [inlinePrompt, setInlinePrompt] = useState('')
  const [marqueePrompt, setMarqueePrompt] = useState('')
  const [hoveredArtboardId, setHoveredArtboardId] = useState<string | null>(null)
  const [runtimeErrors, setRuntimeErrors] = useState<Record<string, PreviewRuntimeErrorPayload>>({})
  const panStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 })
  const dragArtboardRef = useRef<{
    id: string
    startX: number
    startY: number
    abX: number
    abY: number
    curX: number
    curY: number
  } | null>(null)

  const vpSpec = VIEWPORT_SPECS[viewportPreset]
  const hasConfiguredKey = modelRoutes.some((r) => r.hasSecret)
  const repoBaselineId = currentProject ? `repo-baseline-${currentProject.id}` : 'repo-baseline'
  const repoBaselineRunning =
    currentProject?.mode === 'repo' &&
    repoDevStatus?.status === 'running' &&
    Boolean(repoDevStatus.proxyPath) &&
    Boolean(previewBaseUrl)
  const repoBaselinePos = useMemo(() => {
    if (artboards.length === 0) return { x: 64, y: 40 }
    const maxRight = Math.max(...artboards.map((a) => a.x + vpSpec.width + 64))
    return { x: maxRight, y: 40 }
  }, [artboards, vpSpec.width])

  const processWheelGesture = useCallback(
    (
      deltaX: number,
      deltaY: number,
      ctrlKey: boolean,
      metaKey: boolean,
      clientX: number,
      clientY: number,
    ) => {
      const vp = stageViewportRef.current
      if (!vp) return
      const state = useCanvasStore.getState()

      // Pinch-to-zoom (ctrl/meta) or mouse-wheel vertical step zooms around cursor;
      // Trackpad two-finger scroll pans smoothly.
      const shouldZoom = ctrlKey || metaKey || (deltaX === 0 && Math.abs(deltaY) >= 40)
      if (!shouldZoom) {
        setTransform(state.zoom, state.panX - deltaX, state.panY - deltaY)
        return
      }

      const rect = vp.getBoundingClientRect()
      const factor = deltaY < 0 ? 1.07 : 0.935
      const nextZoom = Math.min(2.0, Math.max(0.35, state.zoom * factor))
      const relX = clientX - rect.left
      const relY = clientY - rect.top
      const worldX = (relX - state.panX) / state.zoom
      const worldY = (relY - state.panY) / state.zoom
      const nextPanX = relX - worldX * nextZoom
      const nextPanY = relY - worldY * nextZoom
      setTransform(nextZoom, nextPanX, nextPanY)
    },
    [setTransform, stageViewportRef],
  )

  // Native non-passive wheel listener (eliminates React synthetic passive wheel warnings)
  useEffect(() => {
    const vp = stageViewportRef.current
    if (!vp) return
    const onNativeWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.artboard-node.interact-mode, .filmstrip')) return
      e.preventDefault()
      processWheelGesture(e.deltaX, e.deltaY, e.ctrlKey, e.metaKey, e.clientX, e.clientY)
    }
    vp.addEventListener('wheel', onNativeWheel, { passive: false })
    return () => vp.removeEventListener('wheel', onNativeWheel)
  }, [processWheelGesture, stageViewportRef])

  const handleFixRuntimeError = useCallback(
    async (artboardId: string, errorPayload: PreviewRuntimeErrorPayload) => {
      const projState = useProjectStore.getState()
      const proj = projState.currentProject
      if (!proj) return
      const targetAb = projState.artboards.find((a) => a.id === artboardId)
      const res = await dispatchRuntimeErrorFix({
        projectId: proj.id,
        artboardId,
        artifactTier: targetAb?.artifactTier,
        error: errorPayload,
      })
      if (!res.code) {
        setRuntimeErrors((prev) => {
          if (!(artboardId in prev)) return prev
          const next = { ...prev }
          delete next[artboardId]
          return next
        })
        showToast(
          isZh
            ? '已携带错误栈启动 AI 定点修复（自动留存前置 Snapshot）'
            : 'Started AI scoped fix with captured error stack (pre-edit Snapshot preserved)',
        )
      }
    },
    [isZh, showToast],
  )

  // Listen for postMessage events ONLY from registered isolated Artboard iframes
  useEffect(() => {
    const onMessage = (ev: MessageEvent<IframeToParentMessage>) => {
      const expectedOrigin = getPreviewOrigin()
      if (!expectedOrigin || ev.origin !== expectedOrigin) return
      const matchedArtboardId = findArtboardByIframeSource(ev.source)
      if (!matchedArtboardId) return

      const data = ev.data
      if (!data || typeof data !== 'object' || !('type' in data)) return

      if (data.type === 'FLY_IFRAME_READY') {
        setRuntimeErrors((prev) => {
          if (!(matchedArtboardId in prev)) return prev
          const next = { ...prev }
          delete next[matchedArtboardId]
          return next
        })
        const proj = useProjectStore.getState().currentProject
        if (proj) {
          postToArtboardIframe(matchedArtboardId, {
            type: 'FLY_APPLY_TOKENS',
            tokens: buildApplyTokensPayload(proj.tokens),
          })
        }
        const curState = useCanvasStore.getState()
        postToArtboardIframe(matchedArtboardId, {
          type: 'FLY_SET_MODE',
          mode: curState.interactArtboardId === matchedArtboardId ? 'interact' : 'design',
        })
        postToArtboardIframe(matchedArtboardId, {
          type: 'FLY_SET_TOOL_MODE',
          toolMode: curState.canvasToolMode,
        })
        const pendingLoc = useCanvasStore.getState().pendingSelectLocs[matchedArtboardId]
        if (pendingLoc) {
          useCanvasStore.getState().setPendingSelectLoc(matchedArtboardId, null)
          postToArtboardIframe(matchedArtboardId, {
            type: 'FLY_SELECT_LOC',
            loc: pendingLoc,
          })
        }
      } else if (data.type === 'FLY_IFRAME_POINTER_ENTER') {
        window.dispatchEvent(new CustomEvent('fly:reset-prism-proximity'))
      } else if (data.type === 'FLY_ELEMENT_SELECTED') {
        setActiveArtboardId(matchedArtboardId)
        setSelectedElement({ ...data.element, artboardId: matchedArtboardId })
        setRightInspectorOpen(true)
      } else if (data.type === 'FLY_REGION_SELECTED') {
        if (data.locs.length === 0) {
          setMarqueeSelection(null)
          return
        }
        const resolvedSummary =
          data.regionSummary && data.regionSummary.count > 0
            ? data.regionSummary
            : summarizeSelectedLocs(data.locs)
        setActiveArtboardId(matchedArtboardId)
        setMarqueeSelection({
          artboardId: matchedArtboardId,
          locs: data.locs,
          rect: data.rect,
          regionSummary: resolvedSummary,
        })
      } else if (data.type === 'FLY_DESELECT') {
        setSelectedElement(null)
        setMarqueeSelection(null)
      } else if (data.type === 'FLY_EXIT_INTERACT') {
        exitInteractMode()
        showToast(t('toast_exit_interact'))
      } else if (data.type === 'FLY_WHEEL') {
        const iframeEl = getArtboardIframe(matchedArtboardId)
        if (!iframeEl) return
        const iframeRect = iframeEl.getBoundingClientRect()
        const scaleRatio = iframeRect.width / (iframeEl.offsetWidth || iframeRect.width || 1)
        const globalX = iframeRect.left + data.clientX * scaleRatio
        const globalY = iframeRect.top + data.clientY * scaleRatio
        processWheelGesture(
          data.deltaX,
          data.deltaY,
          data.ctrlKey,
          data.metaKey,
          globalX,
          globalY,
        )
      } else if (data.type === 'FLY_SPACE_KEY') {
        setSpacePressed(data.pressed)
      } else if (data.type === 'FLY_SHORTCUT') {
        onShortcutFromIframe(data)
      } else if (data.type === 'FLY_RUNTIME_ERROR') {
        const normalizedErr: PreviewRuntimeErrorPayload = {
          ...data.error,
          artboardId: matchedArtboardId,
        }
        setRuntimeErrors((prev) => ({ ...prev, [matchedArtboardId]: normalizedErr }))
        const briefMsg = normalizedErr.message.replace(/\s+/g, ' ').slice(0, 100)
        showToast(
          isZh ? `预览捕获报错：${briefMsg}` : `Preview error captured: ${briefMsg}`,
        )
      } else if (data.type === 'FLY_FIX_RUNTIME_ERROR') {
        void handleFixRuntimeError(matchedArtboardId, {
          ...data.error,
          artboardId: matchedArtboardId,
        })
      } else if (data.type === 'FLY_RETRY_PREVIEW') {
        setRuntimeErrors((prev) => {
          if (!(matchedArtboardId in prev)) return prev
          const next = { ...prev }
          delete next[matchedArtboardId]
          return next
        })
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [
    exitInteractMode,
    handleFixRuntimeError,
    isZh,
    onShortcutFromIframe,
    processWheelGesture,
    setActiveArtboardId,
    setMarqueeSelection,
    setRightInspectorOpen,
    setSelectedElement,
    setSpacePressed,
    showToast,
    t,
  ])

  const handleStageMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement
    const isBg =
      target === stageViewportRef.current ||
      target.classList.contains('stage-world') ||
      Boolean(target.closest('.lineage-svg'))

    if (spacePressed || isBg) {
      if (isBg && !spacePressed) {
        setSelectedElement(null)
        setMarqueeSelection(null)
        postToAllArtboardIframes({ type: 'FLY_CLEAR_SELECTION' })
      }
      setIsPanning(true)
      panStartRef.current = { x: e.clientX, y: e.clientY, panX, panY }
    }
  }

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (isPanning) {
        const dx = e.clientX - panStartRef.current.x
        const dy = e.clientY - panStartRef.current.y
        setTransform(zoom, panStartRef.current.panX + dx, panStartRef.current.panY + dy)
      } else if (dragArtboardRef.current) {
        const d = dragArtboardRef.current
        const dx = (e.clientX - d.startX) / zoom
        const dy = (e.clientY - d.startY) / zoom
        const nextX = Math.round(d.abX + dx)
        const nextY = Math.round(d.abY + dy)
        d.curX = nextX
        d.curY = nextY
        setArtboardLocalPosition(d.id, nextX, nextY)
      }
    }
    const onMouseUp = () => {
      if (isPanning) setIsPanning(false)
      if (dragArtboardRef.current) {
        const d = dragArtboardRef.current
        dragArtboardRef.current = null
        if (d.curX !== d.abX || d.curY !== d.abY) {
          const proj = useProjectStore.getState().currentProject
          if (proj) {
            useHistoryStore.getState().push({
              kind: 'artboard-move',
              projectId: proj.id,
              artboardId: d.id,
              before: { x: d.abX, y: d.abY },
              after: { x: d.curX, y: d.curY },
            })
          }
          commitArtboardPosition(d.id, d.curX, d.curY).catch(() => {})
        }
      }
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [commitArtboardPosition, isPanning, setArtboardLocalPosition, setIsPanning, setTransform, zoom])

  const selectedArtboard = useMemo(
    () => artboards.find((a) => a.id === selectedElement?.artboardId) ?? null,
    [artboards, selectedElement?.artboardId],
  )

  const marqueeArtboard = useMemo(
    () => artboards.find((a) => a.id === marqueeSelection?.artboardId) ?? null,
    [artboards, marqueeSelection?.artboardId],
  )

  const marqueeSummaryText = useMemo(() => {
    if (!marqueeSelection) return ''
    const fallback = summarizeSelectedLocs(marqueeSelection.locs)
    const summary =
      marqueeSelection.regionSummary?.count > 0 ? marqueeSelection.regionSummary : fallback
    const relPath = summary.relPath ?? fallback.relPath
    const startLine = summary.startLine ?? fallback.startLine
    const endLine = summary.endLine ?? fallback.endLine
    if (relPath && startLine && endLine) {
      return t('marquee_summary_file', {
        count: summary.count,
        path: relPath,
        start: startLine,
        end: endLine,
      })
    }
    return t('marquee_summary_multi', { count: summary.count })
  }, [marqueeSelection, t])

  const filmstripArtboard: Artboard | null = useMemo(
    () => artboards.find((a) => a.id === filmstripArtboardId) ?? null,
    [artboards, filmstripArtboardId],
  )

  const lineagePaths = useMemo(
    () =>
      buildVariantTreeLinks(
        artboards,
        vpSpec.width,
        vpSpec.height,
        hoveredArtboardId ?? activeArtboardId,
      ),
    [activeArtboardId, artboards, hoveredArtboardId, vpSpec.height, vpSpec.width],
  )

  const handleRunInlineAi = async () => {
    if (!currentProject || !selectedElement || !inlinePrompt.trim()) return
    const text = inlinePrompt.trim()
    setInlinePrompt('')
    setInlineAiOpen(false)
    const res = await useAgentStore
      .getState()
      .runScopedEdit(currentProject.id, selectedElement.artboardId, selectedElement.loc, text)
    if (!res.code) {
      showToast(t('toast_inline_ai_queued', { loc: selectedElement.loc }))
    }
  }

  const handleCancelMarquee = () => {
    setMarqueePrompt('')
    setMarqueeSelection(null)
    setCanvasToolMode('select')
    postToAllArtboardIframes({ type: 'FLY_CLEAR_SELECTION' })
  }

  const handleRunMarqueeAi = async () => {
    if (!currentProject || !marqueeSelection || marqueeSelection.locs.length === 0 || !marqueePrompt.trim()) {
      return
    }
    const text = marqueePrompt.trim()
    const summaryDisplay = marqueeSummaryText
    const selectionSnapshot = marqueeSelection
    setMarqueePrompt('')
    setMarqueeSelection(null)
    setCanvasToolMode('select')
    postToAllArtboardIframes({ type: 'FLY_CLEAR_SELECTION' })

    const res = await useAgentStore
      .getState()
      .runScopedEdit(
        currentProject.id,
        selectionSnapshot.artboardId,
        selectionSnapshot.locs[0],
        text,
        {
          locs: selectionSnapshot.locs,
          regionSummary: selectionSnapshot.regionSummary,
        },
      )
    if (!res.code) {
      showToast(t('toast_marquee_ai_queued', { summary: summaryDisplay }))
    }
  }

  const skeletonCount = computeExpectedSkeletonCount({
    isGenerating,
    activeTargetMode,
    expectedVariantCount,
    activeRunTrace,
    briefDraft,
  })
  const skeletonProgressText = deriveComposerProgressText(
    activeRunTrace,
    isZh ? liveStatusMessage : liveStatusMessageEn || liveStatusMessage,
    i18n.language,
  )
  const skeletonStartX =
    artboards.length > 0
      ? Math.max(...artboards.map((a) => a.x + vpSpec.width)) + 72
      : 64
  const skeletonStartY = artboards.length > 0 ? Math.min(...artboards.map((a) => a.y)) : 40

  return (
    <main
      ref={stageViewportRef as React.RefObject<HTMLElement>}
      className={`stage-viewport ${isPanning || spacePressed ? 'panning' : ''}`}
      data-testid="canvas-stage"
      onMouseDown={handleStageMouseDown}
    >
      {onboardingBannerVisible && !hasConfiguredKey && (
        <div className="onboarding-strip" data-testid="onboarding-strip">
          <span style={{ color: 'var(--accent)', flexShrink: 0 }}>✦</span>
          <span className="onboarding-strip-text">{t('onboard_tip')}</span>
          <button
            type="button"
            className="primary-btn"
            style={{ height: 24, fontSize: 11, padding: '0 10px', flexShrink: 0 }}
            onClick={() => setSetupModalOpen(true)}
          >
            {t('onboard_btn')}
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 20, height: 20, flexShrink: 0 }}
            onClick={dismissOnboardingBanner}
            aria-label={t('aria_dismiss_tip')}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {artboards.length === 0 && !repoBaselineRunning && skeletonCount === 0 && (
        <div className="stage-empty-state" data-testid="canvas-empty-state">
          <div className="stage-empty-card">
            <Sparkles size={16} style={{ color: 'var(--text-muted)' }} />
            <strong>{t('canvas_empty_title')}</strong>
            <p>{t('canvas_empty_desc')}</p>
          </div>
        </div>
      )}

      <div
        className="stage-world"
        style={{
          transform: `translate(${panX}px, ${panY}px) scale(${zoom})`,
        }}
      >
        <svg className="lineage-svg" aria-hidden="true">
          {lineagePaths.map((p) => (
            <g key={p.id}>
              <path
                className={`lineage-path ${p.isHighlighted ? 'highlighted' : ''}`}
                d={p.d}
              />
              <circle
                className={`lineage-dot ${p.isHighlighted ? 'highlighted' : ''}`}
                cx={p.x1}
                cy={p.y1}
                r={p.isHighlighted ? 3 : 2.25}
              />
              <circle
                className={`lineage-dot ${p.isHighlighted ? 'highlighted' : ''}`}
                cx={p.x2}
                cy={p.y2}
                r={p.isHighlighted ? 3 : 2.25}
              />
            </g>
          ))}
        </svg>

        {artboards.map((ab) => {
          const isInteract = interactArtboardId === ab.id
          const isActive = activeArtboardId === ab.id
          const rev = artboardRevisions[ab.id] ?? 0
          const iframeSrc = previewBaseUrl
            ? `${previewBaseUrl}${ab.previewPath}${rev > 0 ? `?v=${rev}` : ''}`
            : undefined
          const originDisplay = isZh ? ab.originLabel : (ab.originLabelEn ?? ab.originLabel)
          const tier = ab.artifactTier ?? 'static'
          const tierLabel =
            tier === 'app-runtime'
              ? t('tier_app_runtime')
              : tier === 'source-tree'
                ? t('tier_source_tree')
                : t('tier_static')
          const tierTitle =
            tier === 'app-runtime'
              ? t('tier_badge_title_app_runtime')
              : tier === 'source-tree'
                ? t('tier_badge_title_source_tree')
                : t('tier_badge_title_static')
          const abTitle = isZh ? ab.title : ab.titleEn

          return (
            <ArtboardCardShell
              key={ab.id}
              artboardId={ab.id}
              x={ab.x}
              y={ab.y}
              width={vpSpec.width}
              height={vpSpec.height}
              title={abTitle}
              isActive={isActive}
              isInteract={isInteract}
              iframeSrc={iframeSrc}
              iframeLoadCount={iframeLoadCounts[ab.id] ?? 0}
              pointerBlocked={spacePressed || isPanning}
              interactHint={t('interact_hint')}
              cardTestId={`artboard-node-${ab.id}`}
              iframeTestId={`artboard-iframe-${ab.id}`}
              onMouseEnter={() => setHoveredArtboardId(ab.id)}
              onMouseLeave={() => setHoveredArtboardId((cur) => (cur === ab.id ? null : cur))}
              onChromeMouseDown={(e) => {
                if ((e.target as HTMLElement).closest('button')) return
                e.stopPropagation()
                setActiveArtboardId(ab.id)
                dragArtboardRef.current = {
                  id: ab.id,
                  startX: e.clientX,
                  startY: e.clientY,
                  abX: ab.x,
                  abY: ab.y,
                  curX: ab.x,
                  curY: ab.y,
                }
              }}
              onIframeLoad={() => recordIframeLoad(ab.id)}
              tierBadge={
                <span
                  className="artboard-tier-badge"
                  title={tierTitle}
                  data-testid={`artboard-tier-badge-${ab.id}`}
                >
                  {tierLabel}
                </span>
              }
              originBadge={
                originDisplay ? (
                  <span className="artboard-origin" title={originDisplay}>
                    {originDisplay}
                  </span>
                ) : undefined
              }
              toolbarButtons={
                <>
                  {runtimeErrors[ab.id] && (
                    <button
                      type="button"
                      className="ab-btn"
                      style={{ color: 'var(--status-danger)', borderColor: 'var(--status-danger)' }}
                      title={runtimeErrors[ab.id].message}
                      onClick={() => {
                        void handleFixRuntimeError(ab.id, runtimeErrors[ab.id])
                      }}
                      data-testid={`fix-runtime-error-btn-${ab.id}`}
                    >
                      <AlertTriangle size={10} />
                      <span>{t('btn_fix_with_ai')}</span>
                    </button>
                  )}
                  {(tier === 'app-runtime' || Boolean(runtimeErrors[ab.id])) && (
                    <button
                      type="button"
                      className="ab-btn"
                      title={t('title_reload_preview')}
                      onClick={() => {
                        setRuntimeErrors((prev) => {
                          if (!(ab.id in prev)) return prev
                          const next = { ...prev }
                          delete next[ab.id]
                          return next
                        })
                        reloadArtboardPreview(ab.id)
                        showToast(t('toast_preview_reloaded', { name: abTitle }))
                      }}
                      data-testid={`reload-preview-btn-${ab.id}`}
                    >
                      <RotateCw size={10} />
                      <span>{t('btn_reload_preview')}</span>
                    </button>
                  )}
                  {canRunManualVisualAudit(ab) && (
                    <button
                      type="button"
                      className="ab-btn"
                      disabled={isGenerating}
                      title={t('title_visual_audit')}
                      onClick={() => {
                        if (!currentProject || isGenerating) return
                        void useAgentStore
                          .getState()
                          .runVisualAudit(currentProject.id, ab.id, viewportPreset)
                      }}
                      data-testid={`visual-audit-btn-${ab.id}`}
                    >
                      <ScanEye size={10} />
                      <span>{t('btn_visual_audit')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className={`ab-btn ${isInteract ? 'live-active' : ''}`}
                    onClick={() => {
                      const entering = interactArtboardId !== ab.id
                      toggleInteractMode(ab.id)
                      if (entering) {
                        showToast(t('toast_enter_interact'))
                      }
                    }}
                    data-testid={`interact-toggle-${ab.id}`}
                  >
                    {isInteract ? <Square size={10} /> : <Play size={10} />}
                    <span>{isInteract ? t('btn_exit_interact') : t('btn_interact')}</span>
                  </button>

                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => toggleFilmstrip(ab.id)}
                    data-testid={`history-btn-${ab.id}`}
                  >
                    <Clock size={10} />
                    <span>
                      {t('btn_history')}({ab.snapshots.length})
                    </span>
                  </button>

                  <button
                    type="button"
                    className="ab-btn"
                    onClick={async () => {
                      const forked = await forkVariant(ab.id)
                      if (forked) {
                        setCompanionMood(
                          'happy',
                          t('companion_forked', {
                            name: isZh ? forked.title : forked.titleEn,
                          }),
                          2600,
                        )
                      }
                    }}
                    data-testid={`fork-btn-${ab.id}`}
                  >
                    <GitFork size={10} />
                    <span>Fork</span>
                  </button>
                </>
              }
            />
          )
        })}

        {skeletonCount > 0 &&
          Array.from({ length: skeletonCount }).map((_, idx) => (
            <section
              key={`skeleton-${idx}`}
              className="artboard-node artboard-skeleton-card"
              style={{
                left: skeletonStartX + idx * (vpSpec.width + 72),
                top: skeletonStartY,
              }}
              data-testid="canvas-generating-skeleton"
              data-skeleton-index={idx}
            >
              <div className="artboard-chrome">
                <div className="artboard-meta">
                  <span style={{ color: 'var(--accent)' }}>
                    {t('canvas_skeleton_title', { index: idx + 1 })}
                  </span>
                  <span className="artboard-tier-badge">LIVE</span>
                  <span className="artboard-dim tabular">
                    {vpSpec.width} × {vpSpec.height}
                  </span>
                </div>
              </div>
              <div
                className="artboard-frame artboard-skeleton-frame"
                style={{ width: vpSpec.width, height: vpSpec.height }}
              >
                <div className="skeleton-pulse-bar wide" />
                <div className="skeleton-pulse-bar medium" />
                <div className="skeleton-pulse-grid">
                  <div className="skeleton-pulse-block" />
                  <div className="skeleton-pulse-block" />
                </div>
                <div className="skeleton-pulse-status">
                  <Sparkles size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <span>{skeletonProgressText || t('canvas_skeleton_subtitle')}</span>
                </div>
              </div>
            </section>
          ))}

        {repoBaselineRunning && repoDevStatus?.proxyPath && (
          <ArtboardCardShell
            key={repoBaselineId}
            artboardId={repoBaselineId}
            x={repoBaselinePos.x}
            y={repoBaselinePos.y}
            width={vpSpec.width}
            height={vpSpec.height}
            title={t('repo_baseline_title')}
            isInteract={interactArtboardId === repoBaselineId}
            iframeSrc={`${previewBaseUrl}${repoDevStatus.proxyPath}${repoDevRevision > 0 ? `?v=${repoDevRevision}` : ''}`}
            iframeLoadCount={iframeLoadCounts[repoBaselineId] ?? 0}
            pointerBlocked={spacePressed || isPanning}
            interactHint={t('interact_hint')}
            cardTestId="repo-baseline-artboard"
            iframeTestId="repo-baseline-iframe"
            onIframeLoad={() => recordIframeLoad(repoBaselineId)}
            tierBadge={<span className="artboard-tier-badge">{t('repo_baseline_badge')}</span>}
            toolbarButtons={
              <>
                <button
                  type="button"
                  className="ab-btn"
                  title={t('title_reload_preview')}
                  onClick={() => reloadRepoDevPreview()}
                  data-testid="repo-baseline-reload-btn"
                >
                  <RotateCw size={10} />
                  <span>{t('btn_reload_preview')}</span>
                </button>
                <button
                  type="button"
                  className={`ab-btn ${interactArtboardId === repoBaselineId ? 'live-active' : ''}`}
                  onClick={() => {
                    const entering = interactArtboardId !== repoBaselineId
                    toggleInteractMode(repoBaselineId)
                    if (entering) {
                      showToast(t('toast_enter_interact'))
                    }
                  }}
                  data-testid="repo-baseline-interact-btn"
                >
                  {interactArtboardId === repoBaselineId ? <Square size={10} /> : <Play size={10} />}
                  <span>
                    {interactArtboardId === repoBaselineId
                      ? t('btn_exit_interact')
                      : t('btn_interact')}
                  </span>
                </button>
                <button
                  type="button"
                  className="ab-btn"
                  onClick={() => {
                    stopRepoDev()
                      .then(() => showToast(t('toast_repo_dev_stopped')))
                      .catch(() => {})
                  }}
                  data-testid="repo-baseline-stop-btn"
                >
                  <Square size={10} />
                  <span>{t('repo_dev_stop_btn')}</span>
                </button>
              </>
            }
          />
        )}

        {/* Floating In-Place Action Bar */}
        {selectedElement && selectedArtboard && (
          <div
            className="floating-bar"
            style={{
              left: Math.max(0, selectedArtboard.x + selectedElement.rect.left),
              top: Math.max(0, selectedArtboard.y + 32 + selectedElement.rect.top - 40),
            }}
            data-testid="floating-action-bar"
          >
            <div className="floating-pills">
              <span className="f-loc-tag">
                {selectedElement.loc.split(':').slice(0, 2).join(':')}
              </span>
              <button
                type="button"
                className="f-btn ai-cta"
                onClick={() => setInlineAiOpen(!inlineAiOpen)}
                data-testid="floating-ai-btn"
              >
                <Sparkles size={11} />
                <span>{t('fl_ai')}</span>
              </button>
              <button
                type="button"
                className="f-btn"
                onClick={() => {
                  setRightInspectorOpen(true)
                  setInspectorTab('style')
                }}
              >
                {t('fl_text')}
              </button>
              <button
                type="button"
                className="f-btn"
                onClick={() => {
                  setRightInspectorOpen(true)
                  setInspectorTab('code')
                }}
              >
                {t('fl_code')}
              </button>
            </div>

            {inlineAiOpen && (
              <div className="inline-ai-box" data-testid="inline-ai-box">
                <input
                  className="inline-ai-input"
                  data-testid="inline-ai-input"
                  autoFocus
                  value={inlinePrompt}
                  onChange={(e) => setInlinePrompt(e.target.value)}
                  placeholder={t('inline_ai_ph')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleRunInlineAi()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      e.stopPropagation()
                      setInlineAiOpen(false)
                    }
                  }}
                />
                <button
                  type="button"
                  className="accent-btn"
                  data-testid="inline-ai-run-btn"
                  style={{ height: 24, padding: '0 9px', fontSize: 11 }}
                  onClick={() => {
                    void handleRunInlineAi()
                  }}
                >
                  {t('btn_run')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Marquee Region Inline AI Bar */}
        {marqueeSelection && marqueeArtboard && (
          <div
            className="floating-bar marquee-floating-bar"
            style={{
              left: Math.max(0, marqueeArtboard.x + marqueeSelection.rect.left),
              top: Math.max(
                0,
                marqueeArtboard.y +
                  32 +
                  marqueeSelection.rect.top +
                  marqueeSelection.rect.height +
                  8,
              ),
            }}
            data-testid="marquee-inline-ai-bar"
          >
            <div className="floating-pills">
              <span className="f-loc-tag" data-testid="marquee-summary-tag">
                {marqueeSummaryText}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                title={t('marquee_ai_cancel')}
                aria-label={t('marquee_ai_cancel')}
                onClick={handleCancelMarquee}
                data-testid="marquee-ai-cancel-btn"
              >
                <X size={12} />
              </button>
            </div>
            <div className="inline-ai-box marquee-ai-box">
              <Sparkles size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <input
                className="inline-ai-input"
                autoFocus
                value={marqueePrompt}
                onChange={(e) => setMarqueePrompt(e.target.value)}
                placeholder={t('marquee_ai_ph', { summary: marqueeSummaryText })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleRunMarqueeAi()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    handleCancelMarquee()
                  }
                }}
                data-testid="marquee-ai-input"
              />
              <button
                type="button"
                className="accent-btn"
                style={{ height: 24, padding: '0 9px', fontSize: 11, flexShrink: 0 }}
                onClick={() => {
                  void handleRunMarqueeAi()
                }}
                data-testid="marquee-ai-run-btn"
              >
                {t('btn_run')}
              </button>
            </div>
          </div>
        )}
      </div>

      {currentProject?.mode === 'repo' && artboards.length === 0 && !repoBaselineRunning && (
        <div className="repo-empty-stage-card" data-testid="repo-empty-stage-card">
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
            {t('repo_stage_empty_title')}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
            {t('repo_stage_empty_desc')}
          </div>
          {repoDevStatus?.status === 'denied' && (
            <div style={{ fontSize: 11, color: 'var(--status-warn)' }}>
              {t('repo_dev_denied')}
            </div>
          )}
          {repoDevStatus?.status === 'error' && repoDevStatus.error && (
            <div style={{ fontSize: 11, color: 'var(--status-danger)' }}>
              {t('repo_dev_error', { reason: repoDevStatus.error })}
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
            {repoDevStatus?.status === 'awaiting-approval' ||
            repoDevStatus?.status === 'starting' ? (
              <button
                type="button"
                className="outline-btn"
                onClick={() => {
                  stopRepoDev()
                    .then(() => showToast(t('toast_repo_dev_stopped')))
                    .catch(() => {})
                }}
                data-testid="repo-stage-stop-dev-btn"
              >
                <Square size={12} />
                <span>{t('repo_dev_starting')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  startRepoDev()
                    .then((res) => {
                      if (!res) return
                      if (res.status === 'running') {
                        showToast(t('toast_repo_dev_started'))
                      } else if (res.status === 'denied') {
                        showToast(t('toast_repo_dev_denied'))
                      } else if (res.status === 'error') {
                        showToast(t('repo_dev_error', { reason: res.error ?? t('err_unknown') }))
                      }
                    })
                    .catch(() => {})
                }}
                data-testid="repo-stage-start-dev-btn"
              >
                <Play size={12} />
                <span>{t('repo_dev_start_btn')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bottom On-Demand Snapshot Filmstrip */}
      {filmstripArtboard && (
        <div className="filmstrip" data-testid="snapshot-filmstrip">
          <div className="filmstrip-head">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Clock size={13} />
              <span>
                {t('snap_title', {
                  name: isZh ? filmstripArtboard.title : filmstripArtboard.titleEn,
                })}
              </span>
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              aria-label={t('aria_close')}
              onClick={() => toggleFilmstrip(null)}
            >
              <X size={13} />
            </button>
          </div>
          <div className="filmstrip-list">
            {filmstripArtboard.snapshots.map((snap) => {
              const isCurrent = filmstripArtboard.activeSnapshotId === snap.id
              const snapLabel = isZh ? snap.label : (snap.labelEn ?? snap.label)
              return (
                <div key={snap.id} className={`snap-card ${isCurrent ? 'active' : ''}`}>
                  <div className="snap-thumb">
                    <div className="snap-bar accent" style={{ background: snap.accentHex }} />
                    <div className="snap-bar" />
                  </div>
                  <div className="snap-meta">
                    <strong className="truncate">{snapLabel}</strong>
                    <span className="tabular" style={{ color: 'var(--text-muted)' }}>
                      {snap.timestamp}
                    </span>
                  </div>
                  <div className="snap-actions">
                    <button
                      type="button"
                      className="ab-btn"
                      onClick={async () => {
                        await rollbackSnapshot(filmstripArtboard.id, snap.id)
                        showToast(t('toast_snapshot_restored', { label: snapLabel }))
                      }}
                    >
                      {t('snap_restore')}
                    </button>
                    <button
                      type="button"
                      className="ab-btn"
                      onClick={async () => {
                        await forkVariant(filmstripArtboard.id, snap.id)
                        showToast(t('toast_snapshot_forked'))
                      }}
                    >
                      ⑂ {t('snap_fork')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </main>
  )
}
