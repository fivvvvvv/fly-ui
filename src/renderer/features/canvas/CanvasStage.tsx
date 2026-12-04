import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock, GitFork, Play, Sparkles, Square, X } from 'lucide-react'
import { VIEWPORT_SPECS } from '@shared/constants/workbench'
import type { Artboard, IframeToParentMessage } from '@shared/types/domain'
import { useAgentStore } from '../../stores/useAgentStore'
import { useCanvasStore } from '../../stores/useCanvasStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import {
  getArtboardIframe,
  postToAllArtboardIframes,
  postToArtboardIframe,
  registerArtboardIframe,
} from './iframeRegistry'

interface CanvasStageProps {
  stageViewportRef: React.RefObject<HTMLElement | null>
  onFitStage: () => void
}

export const CanvasStage: React.FC<CanvasStageProps> = ({ stageViewportRef }) => {
  const { t, i18n } = useTranslation()
  const isZh = i18n.language === 'zh'

  const currentProject = useProjectStore((s) => s.currentProject)
  const artboards = useProjectStore((s) => s.artboards)
  const activeArtboardId = useProjectStore((s) => s.activeArtboardId)
  const setActiveArtboardId = useProjectStore((s) => s.setActiveArtboardId)
  const forkVariant = useProjectStore((s) => s.forkVariant)
  const rollbackSnapshot = useProjectStore((s) => s.rollbackSnapshot)
  const updateArtboardPosition = useProjectStore((s) => s.updateArtboardPosition)

  const zoom = useCanvasStore((s) => s.zoom)
  const panX = useCanvasStore((s) => s.panX)
  const panY = useCanvasStore((s) => s.panY)
  const viewportPreset = useCanvasStore((s) => s.viewportPreset)
  const interactArtboardId = useCanvasStore((s) => s.interactArtboardId)
  const selectedElement = useCanvasStore((s) => s.selectedElement)
  const inlineAiOpen = useCanvasStore((s) => s.inlineAiOpen)
  const filmstripArtboardId = useCanvasStore((s) => s.filmstripArtboardId)
  const spacePressed = useCanvasStore((s) => s.spacePressed)
  const isPanning = useCanvasStore((s) => s.isPanning)
  const iframeLoadCounts = useCanvasStore((s) => s.iframeLoadCounts)

  const setTransform = useCanvasStore((s) => s.setTransform)
  const toggleInteractMode = useCanvasStore((s) => s.toggleInteractMode)
  const exitInteractMode = useCanvasStore((s) => s.exitInteractMode)
  const setSelectedElement = useCanvasStore((s) => s.setSelectedElement)
  const updateSelectedElementComputed = useCanvasStore((s) => s.updateSelectedElementComputed)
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
  const setExpandedPrdOpen = useWorkbenchStore((s) => s.setExpandedPrdOpen)
  const setCmdkOpen = useWorkbenchStore((s) => s.setCmdkOpen)
  const setLayout = useWorkbenchStore((s) => s.setLayout)
  const showToast = useWorkbenchStore((s) => s.showToast)
  const setCompanionMood = useWorkbenchStore((s) => s.setCompanionMood)

  const sendPrompt = useAgentStore((s) => s.sendPrompt)

  const [inlinePrompt, setInlinePrompt] = useState('')
  const panStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 })
  const dragArtboardRef = useRef<{ id: string; startX: number; startY: number; abX: number; abY: number } | null>(
    null,
  )

  const vpSpec = VIEWPORT_SPECS[viewportPreset]
  const hasConfiguredKey = modelRoutes.some((r) => r.hasSecret)

  const zoomAtClientPoint = useCallback(
    (deltaY: number, clientX: number, clientY: number) => {
      const vp = stageViewportRef.current
      if (!vp) return
      const rect = vp.getBoundingClientRect()
      const factor = deltaY < 0 ? 1.07 : 0.935
      const state = useCanvasStore.getState()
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

  // Listen for postMessage events from isolated Artboard iframes
  useEffect(() => {
    const onMessage = (ev: MessageEvent<IframeToParentMessage>) => {
      const data = ev.data
      if (!data || typeof data !== 'object' || !('type' in data)) return

      if (data.type === 'FLY_IFRAME_READY') {
        const proj = useProjectStore.getState().currentProject
        if (proj) {
          postToArtboardIframe(data.artboardId, {
            type: 'FLY_APPLY_TOKENS',
            tokens: {
              accent: proj.tokens.accent,
              radius: proj.tokens.radius,
              fontFamily: proj.tokens.fontFamily,
            },
          })
        }
        const curInteract = useCanvasStore.getState().interactArtboardId
        postToArtboardIframe(data.artboardId, {
          type: 'FLY_SET_MODE',
          mode: curInteract === data.artboardId ? 'interact' : 'design',
        })
      } else if (data.type === 'FLY_ELEMENT_SELECTED') {
        setActiveArtboardId(data.element.artboardId)
        setSelectedElement(data.element)
        setRightInspectorOpen(true)
      } else if (data.type === 'FLY_DESELECT') {
        setSelectedElement(null)
      } else if (data.type === 'FLY_EXIT_INTERACT') {
        exitInteractMode()
        showToast(isZh ? '已退出 Interact Mode，回到 Design Mode' : 'Returned to Design Mode')
      } else if (data.type === 'FLY_WHEEL') {
        const iframeEl = getArtboardIframe(data.artboardId)
        if (!iframeEl) return
        const iframeRect = iframeEl.getBoundingClientRect()
        const scaleRatio = iframeRect.width / (iframeEl.offsetWidth || iframeRect.width || 1)
        const globalX = iframeRect.left + data.clientX * scaleRatio
        const globalY = iframeRect.top + data.clientY * scaleRatio
        zoomAtClientPoint(data.deltaY, globalX, globalY)
      } else if (data.type === 'FLY_SPACE_KEY') {
        setSpacePressed(data.pressed)
      } else if (data.type === 'FLY_SHORTCUT') {
        if ((data.metaKey || data.ctrlKey) && data.shiftKey && data.key.toLowerCase() === 'e') {
          setExpandedPrdOpen(true)
        } else if ((data.metaKey || data.ctrlKey) && data.key.toLowerCase() === 'k') {
          setCmdkOpen(true)
        } else if ((data.metaKey || data.ctrlKey) && data.key === '1') {
          setLayout('dock')
        } else if ((data.metaKey || data.ctrlKey) && data.key === '2') {
          setLayout('split')
        } else if ((data.metaKey || data.ctrlKey) && data.key === '3') {
          setLayout('focus')
        }
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [
    exitInteractMode,
    isZh,
    setActiveArtboardId,
    setCmdkOpen,
    setExpandedPrdOpen,
    setLayout,
    setRightInspectorOpen,
    setSelectedElement,
    setSpacePressed,
    showToast,
    zoomAtClientPoint,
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
        updateArtboardPosition(d.id, Math.round(d.abX + dx), Math.round(d.abY + dy))
      }
    }
    const onMouseUp = () => {
      if (isPanning) setIsPanning(false)
      if (dragArtboardRef.current) dragArtboardRef.current = null
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [isPanning, setIsPanning, setTransform, updateArtboardPosition, zoom])

  const selectedArtboard = useMemo(
    () => artboards.find((a) => a.id === selectedElement?.artboardId) ?? null,
    [artboards, selectedElement?.artboardId],
  )

  const filmstripArtboard: Artboard | null = useMemo(
    () => artboards.find((a) => a.id === filmstripArtboardId) ?? null,
    [artboards, filmstripArtboardId],
  )

  const lineagePaths = useMemo(() => {
    const paths: Array<{ id: string; d: string }> = []
    for (const child of artboards) {
      if (!child.parentId) continue
      const parent = artboards.find((a) => a.id === child.parentId)
      if (!parent) continue
      const sameRow = Math.abs(parent.y - child.y) < 120
      if (sameRow && child.x > parent.x) {
        const x1 = parent.x + vpSpec.width
        const y1 = parent.y + 160
        const x2 = child.x
        const y2 = child.y + 160
        const mx = (x1 + x2) / 2
        paths.push({
          id: `${parent.id}-${child.id}`,
          d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`,
        })
      } else {
        const x1 = parent.x + vpSpec.width / 2
        const y1 = parent.y + vpSpec.height + 34
        const x2 = child.x + vpSpec.width / 2
        const y2 = child.y
        const my = (y1 + y2) / 2
        paths.push({
          id: `${parent.id}-${child.id}`,
          d: `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`,
        })
      }
    }
    return paths
  }, [artboards, vpSpec.height, vpSpec.width])

  const handleRunInlineAi = async () => {
    if (!currentProject || !selectedElement || !inlinePrompt.trim()) return
    const text = inlinePrompt.trim()
    setInlinePrompt('')
    setInlineAiOpen(false)
    if (selectedElement.kind !== 'dynamic') {
      const nextText = text.slice(0, 28)
      postToArtboardIframe(selectedElement.artboardId, {
        type: 'FLY_PATCH_ELEMENT',
        loc: selectedElement.loc,
        patch: { text: nextText },
      })
      updateSelectedElementComputed({ text: nextText })
    }
    await sendPrompt(
      currentProject.id,
      `[${selectedElement.loc}] ${text}`,
      useSettingsStore.getState().preferences.cdpAuditEnabled,
    )
    setCompanionMood(
      'happy',
      isZh
        ? `已就地改写 ${selectedElement.loc} ✓`
        : `Patched ${selectedElement.loc} ✓`,
      2400,
    )
  }

  return (
    <main
      ref={stageViewportRef as React.RefObject<HTMLElement>}
      className={`stage-viewport ${isPanning || spacePressed ? 'panning' : ''}`}
      data-testid="canvas-stage"
      onWheel={(e) => {
        const target = e.target as HTMLElement
        if (target.closest('.artboard-node.interact-mode')) return
        e.preventDefault()
        zoomAtClientPoint(e.deltaY, e.clientX, e.clientY)
      }}
      onMouseDown={handleStageMouseDown}
    >
      {onboardingBannerVisible && !hasConfiguredKey && (
        <div className="onboarding-strip" data-testid="onboarding-strip">
          <span style={{ color: 'var(--accent)' }}>✦</span>
          <span>{t('onboard_tip')}</span>
          <button
            type="button"
            className="primary-btn"
            style={{ height: 24, fontSize: 11, padding: '0 10px' }}
            onClick={() => setSetupModalOpen(true)}
          >
            {t('onboard_btn')}
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 20, height: 20 }}
            onClick={dismissOnboardingBanner}
            aria-label="Dismiss tip"
          >
            <X size={12} />
          </button>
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
            <path key={p.id} className="lineage-path" d={p.d} />
          ))}
        </svg>

        {artboards.map((ab) => {
          const isInteract = interactArtboardId === ab.id
          const isActive = activeArtboardId === ab.id
          const iframeSrc = previewBaseUrl ? `${previewBaseUrl}${ab.previewPath}` : undefined

          return (
            <section
              key={ab.id}
              className={`artboard-node ${isInteract ? 'interact-mode' : ''}`}
              style={{ left: ab.x, top: ab.y }}
              data-testid={`artboard-node-${ab.id}`}
              data-iframe-loads={iframeLoadCounts[ab.id] ?? 0}
            >
              <div
                className="artboard-chrome"
                onMouseDown={(e) => {
                  if ((e.target as HTMLElement).closest('button')) return
                  e.stopPropagation()
                  setActiveArtboardId(ab.id)
                  dragArtboardRef.current = {
                    id: ab.id,
                    startX: e.clientX,
                    startY: e.clientY,
                    abX: ab.x,
                    abY: ab.y,
                  }
                }}
              >
                <div className="artboard-meta">
                  <span style={{ color: isActive ? 'var(--accent)' : undefined }}>
                    {isZh ? ab.title : ab.titleEn}
                  </span>
                  {ab.originLabel && <span className="artboard-origin">{ab.originLabel}</span>}
                  <span className="artboard-dim tabular">
                    {vpSpec.width} × {vpSpec.height}
                  </span>
                </div>

                <div className="artboard-toolbar">
                  <button
                    type="button"
                    className={`ab-btn ${isInteract ? 'live-active' : ''}`}
                    onClick={() => {
                      const entering = interactArtboardId !== ab.id
                      toggleInteractMode(ab.id)
                      if (entering) {
                        showToast(
                          isZh
                            ? '已进入 Interact Mode：可真实点击内部 Tab 与按钮（按 Esc 返回）'
                            : 'Entered Interact Mode (Press Esc for Design Mode)',
                        )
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
                          isZh
                            ? `已 Fork 新 Variant「${forked.title}」并加载隔离 iframe`
                            : `Forked Variant "${forked.titleEn}"`,
                          2600,
                        )
                      }
                    }}
                    data-testid={`fork-btn-${ab.id}`}
                  >
                    <GitFork size={10} />
                    <span>Fork</span>
                  </button>
                </div>
              </div>

              <div
                className="artboard-frame"
                style={{ width: vpSpec.width, height: vpSpec.height }}
              >
                {isInteract && (
                  <div className="interact-banner">
                    ● <span>{t('interact_hint')}</span>
                  </div>
                )}

                {iframeSrc && (
                  <iframe
                    ref={(el) => registerArtboardIframe(ab.id, el)}
                    src={iframeSrc}
                    title={isZh ? ab.title : ab.titleEn}
                    className="artboard-iframe"
                    sandbox="allow-scripts allow-same-origin"
                    style={{
                      pointerEvents: spacePressed || isPanning ? 'none' : 'auto',
                    }}
                    onLoad={() => recordIframeLoad(ab.id)}
                    data-testid={`artboard-iframe-${ab.id}`}
                  />
                )}
              </div>
            </section>
          )
        })}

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
              <div className="inline-ai-box">
                <input
                  className="inline-ai-input"
                  autoFocus
                  value={inlinePrompt}
                  onChange={(e) => setInlinePrompt(e.target.value)}
                  placeholder={t('inline_ai_ph')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleRunInlineAi().catch(() => {})
                  }}
                />
                <button
                  type="button"
                  className="accent-btn"
                  style={{ height: 24, padding: '0 9px', fontSize: 11 }}
                  onClick={() => handleRunInlineAi().catch(() => {})}
                >
                  {t('btn_run')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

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
              onClick={() => toggleFilmstrip(null)}
            >
              <X size={13} />
            </button>
          </div>
          <div className="filmstrip-list">
            {filmstripArtboard.snapshots.map((snap) => {
              const isCurrent = filmstripArtboard.activeSnapshotId === snap.id
              return (
                <div
                  key={snap.id}
                  className={`snap-card ${isCurrent ? 'active' : ''}`}
                >
                  <div className="snap-thumb">
                    <div className="snap-bar accent" style={{ background: snap.accentHex }} />
                    <div className="snap-bar" />
                  </div>
                  <div className="snap-meta">
                    <strong className="truncate">{snap.label}</strong>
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
                        showToast(
                          isZh
                            ? `已恢复 Snapshot「${snap.label}」`
                            : `Restored Snapshot "${snap.label}"`,
                        )
                      }}
                    >
                      {t('snap_restore')}
                    </button>
                    <button
                      type="button"
                      className="ab-btn"
                      onClick={async () => {
                        await forkVariant(filmstripArtboard.id)
                        showToast(isZh ? '已从 Snapshot Fork 新 Variant 上画布' : 'Forked Variant to stage')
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
