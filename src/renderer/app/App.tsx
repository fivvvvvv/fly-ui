import React, { useCallback, useEffect, useRef } from 'react'
import { Tooltip } from 'radix-ui'
import { CanvasStage } from '../features/canvas/CanvasStage'
import { postToAllArtboardIframes } from '../features/canvas/iframeRegistry'
import { ExpandedPrdModal } from '../features/composer/ExpandedPrdModal'
import { PrismaticComposer } from '../features/composer/PrismaticComposer'
import { FocusArtboardRail } from '../features/design-flow/FocusArtboardRail'
import { LeftFlowPanel } from '../features/design-flow/LeftFlowPanel'
import { ExportCenterModal } from '../features/export-modal/ExportCenterModal'
import { RightInspector } from '../features/inspector/RightInspector'
import { SettingsSetupModal } from '../features/settings/SettingsSetupModal'
import { SkillHubModal } from '../features/skill-hub/SkillHubModal'
import { CommandPaletteModal } from '../features/workbench/CommandPaletteModal'
import { TopBar } from '../features/workbench/TopBar'
import { useAgentStore } from '../stores/useAgentStore'
import { useCanvasStore } from '../stores/useCanvasStore'
import { useProjectStore } from '../stores/useProjectStore'
import { useSettingsStore } from '../stores/useSettingsStore'
import { useWorkbenchStore } from '../stores/useWorkbenchStore'

export const App: React.FC = () => {
  const stageViewportRef = useRef<HTMLElement | null>(null)
  const resizerDraggingRef = useRef(false)

  const layout = useWorkbenchStore((s) => s.layout)
  const leftDrawerOpen = useWorkbenchStore((s) => s.leftDrawerOpen)
  const splitLeftOpen = useWorkbenchStore((s) => s.splitLeftOpen)
  const rightInspectorOpen = useWorkbenchStore((s) => s.rightInspectorOpen)
  const toastMessage = useWorkbenchStore((s) => s.toastMessage)
  const setLayout = useWorkbenchStore((s) => s.setLayout)
  const toggleLeftPanel = useWorkbenchStore((s) => s.toggleLeftPanel)
  const setRightInspectorOpen = useWorkbenchStore((s) => s.setRightInspectorOpen)
  const setSplitLeftWidth = useWorkbenchStore((s) => s.setSplitLeftWidth)
  const setExpandedPrdOpen = useWorkbenchStore((s) => s.setExpandedPrdOpen)
  const setCmdkOpen = useWorkbenchStore((s) => s.setCmdkOpen)

  const hydrate = useSettingsStore((s) => s.hydrate)
  const loadInitialProject = useProjectStore((s) => s.loadInitialProject)
  const artboards = useProjectStore((s) => s.artboards)
  const setActiveArtboardId = useProjectStore((s) => s.setActiveArtboardId)

  const fitStage = useCanvasStore((s) => s.fitStage)
  const setTransform = useCanvasStore((s) => s.setTransform)
  const exitInteractMode = useCanvasStore((s) => s.exitInteractMode)
  const setSelectedElement = useCanvasStore((s) => s.setSelectedElement)
  const setSpacePressed = useCanvasStore((s) => s.setSpacePressed)

  const handleStreamEvent = useAgentStore((s) => s.handleStreamEvent)

  const runFitStage = useCallback(() => {
    const vp = stageViewportRef.current
    if (!vp) return
    const rect = vp.getBoundingClientRect()
    const stateLayout = useWorkbenchStore.getState().layout
    const curArtboards = useProjectStore.getState().artboards
    const bottomReserve = stateLayout === 'dock' ? 204 : 32
    fitStage(rect.width, rect.height, curArtboards, bottomReserve)
  }, [fitStage])

  const focusArtboard = useCallback(
    (artboardId: string) => {
      setActiveArtboardId(artboardId)
      const vp = stageViewportRef.current
      const ab = useProjectStore.getState().artboards.find((a) => a.id === artboardId)
      if (!vp || !ab) return
      const rect = vp.getBoundingClientRect()
      const zoom = 0.85
      const panX = Math.round(rect.width / 2 - (ab.x + 280) * zoom)
      const panY = Math.round((rect.height - 140) / 2 - (ab.y + 260) * zoom)
      setTransform(zoom, panX, panY)
    },
    [setActiveArtboardId, setTransform],
  )

  // Initial hydration from SQLite + safeStorage + preview server
  useEffect(() => {
    let mounted = true
    ;(async () => {
      const config = await hydrate()
      if (!mounted) return
      setLayout(config.preferences.layout)
      setSplitLeftWidth(config.preferences.splitLeftWidth)
      await loadInitialProject()
      requestAnimationFrame(() => runFitStage())
    })().catch((err) => {
      console.error('[Fly-UI] Renderer hydration failed:', err)
    })

    const unsubscribe = window.flyApi.agent.onStreamEvent(handleStreamEvent)
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [handleStreamEvent, hydrate, loadInitialProject, runFitStage, setLayout, setSplitLeftWidth])

  // Re-fit gently when artboards initial load finishes
  useEffect(() => {
    if (artboards.length > 0 && layout !== 'focus') {
      const timer = setTimeout(runFitStage, 120)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [artboards.length, layout, runFitStage])

  // Global keyboard shortcuts (DESIGN_SYSTEM.md Sec 4.3)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName ?? ''
      const inInput = activeTag === 'INPUT' || activeTag === 'TEXTAREA'

      if (e.code === 'Space' && !inInput) {
        setSpacePressed(true)
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault()
        setExpandedPrdOpen(!useWorkbenchStore.getState().expandedPrdOpen)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdkOpen(!useWorkbenchStore.getState().cmdkOpen)
      } else if ((e.metaKey || e.ctrlKey) && e.key === '1') {
        e.preventDefault()
        setLayout('dock')
      } else if ((e.metaKey || e.ctrlKey) && e.key === '2') {
        e.preventDefault()
        setLayout('split')
      } else if ((e.metaKey || e.ctrlKey) && e.key === '3') {
        e.preventDefault()
        setLayout('focus')
      } else if ((e.metaKey || e.ctrlKey) && e.key === '[') {
        e.preventDefault()
        toggleLeftPanel()
      } else if ((e.metaKey || e.ctrlKey) && e.key === ']') {
        e.preventDefault()
        setRightInspectorOpen(!useWorkbenchStore.getState().rightInspectorOpen)
      } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault()
        runFitStage()
      } else if (e.key === 'Escape') {
        if (useCanvasStore.getState().interactArtboardId) {
          exitInteractMode()
          return
        }
        setSelectedElement(null)
        postToAllArtboardIframes({ type: 'FLY_CLEAR_SELECTION' })
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [
    exitInteractMode,
    runFitStage,
    setCmdkOpen,
    setExpandedPrdOpen,
    setLayout,
    setRightInspectorOpen,
    setSelectedElement,
    setSpacePressed,
    toggleLeftPanel,
  ])

  // Split sidebar drag resizer (300px–560px)
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!resizerDraggingRef.current) return
      setSplitLeftWidth(e.clientX)
    }
    const onMouseUp = () => {
      if (!resizerDraggingRef.current) return
      resizerDraggingRef.current = false
      document.body.style.cursor = ''
      const w = useWorkbenchStore.getState().splitLeftWidth
      window.flyApi.settings.setPreferences({ splitLeftWidth: w }).catch(() => {})
      runFitStage()
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [runFitStage, setSplitLeftWidth])

  const workbenchClasses = [
    'workbench',
    layout === 'dock' && leftDrawerOpen ? 'drawer-open' : '',
    layout === 'split' && !splitLeftOpen ? 'left-collapsed' : '',
    rightInspectorOpen ? 'inspector-open' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <Tooltip.Provider>
      <div className="app-shell">
        <TopBar onFitStage={runFitStage} />

        <div className={workbenchClasses} data-layout={layout} data-testid="workbench-root">
          <LeftFlowPanel onFocusArtboard={focusArtboard} />

          <div
            className="split-resizer"
            title="Drag to resize sidebar (300px–560px)"
            onMouseDown={() => {
              resizerDraggingRef.current = true
              document.body.style.cursor = 'col-resize'
            }}
          />

          <CanvasStage stageViewportRef={stageViewportRef} onFitStage={runFitStage} />

          <FocusArtboardRail onFocusArtboard={focusArtboard} />

          <RightInspector />

          <PrismaticComposer />
        </div>

        <ExpandedPrdModal />
        <SettingsSetupModal />
        <SkillHubModal />
        <ExportCenterModal />
        <CommandPaletteModal onFitStage={runFitStage} />

        <div className={`toast ${toastMessage ? 'show' : ''}`} role="status">
          {toastMessage ?? ''}
        </div>
      </div>
    </Tooltip.Provider>
  )
}
