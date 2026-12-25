import React, { useCallback, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { VIEWPORT_SPECS } from '@shared/constants/workbench'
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
import { NewProjectModal } from '../features/workbench/NewProjectModal'
import { TopBar } from '../features/workbench/TopBar'
import { useAgentStore } from '../stores/useAgentStore'
import { useCanvasStore } from '../stores/useCanvasStore'
import { useHistoryStore } from '../stores/useHistoryStore'
import { useProjectStore } from '../stores/useProjectStore'
import { useSettingsStore } from '../stores/useSettingsStore'
import { useWorkbenchStore } from '../stores/useWorkbenchStore'
import { dispatchGlobalShortcut, type ShortcutKeyLike } from '../utils/shortcuts'

export const App: React.FC = () => {
  const { t } = useTranslation()
  const stageViewportRef = useRef<HTMLElement | null>(null)
  const resizerDraggingRef = useRef(false)

  const layout = useWorkbenchStore((s) => s.layout)
  const leftDrawerOpen = useWorkbenchStore((s) => s.leftDrawerOpen)
  const splitLeftOpen = useWorkbenchStore((s) => s.splitLeftOpen)
  const rightInspectorOpen = useWorkbenchStore((s) => s.rightInspectorOpen)
  const toastMessage = useWorkbenchStore((s) => s.toastMessage)
  const setLayout = useWorkbenchStore((s) => s.setLayout)
  const consumeSkipNextAutoFit = useWorkbenchStore((s) => s.consumeSkipNextAutoFit)
  const toggleLeftPanel = useWorkbenchStore((s) => s.toggleLeftPanel)
  const setRightInspectorOpen = useWorkbenchStore((s) => s.setRightInspectorOpen)
  const setSplitLeftWidth = useWorkbenchStore((s) => s.setSplitLeftWidth)
  const setExpandedPrdOpen = useWorkbenchStore((s) => s.setExpandedPrdOpen)
  const setCmdkOpen = useWorkbenchStore((s) => s.setCmdkOpen)
  const showToast = useWorkbenchStore((s) => s.showToast)

  const hydrate = useSettingsStore((s) => s.hydrate)
  const applySyncedPreferences = useSettingsStore((s) => s.applySyncedPreferences)
  const loadInitialProject = useProjectStore((s) => s.loadInitialProject)
  const artboards = useProjectStore((s) => s.artboards)
  const setActiveArtboardId = useProjectStore((s) => s.setActiveArtboardId)

  const filmstripArtboardId = useCanvasStore((s) => s.filmstripArtboardId)
  const focusArtboardRequest = useCanvasStore((s) => s.focusArtboardRequest)
  const fitStage = useCanvasStore((s) => s.fitStage)
  const setTransform = useCanvasStore((s) => s.setTransform)
  const exitInteractMode = useCanvasStore((s) => s.exitInteractMode)
  const setSelectedElement = useCanvasStore((s) => s.setSelectedElement)
  const setMarqueeSelection = useCanvasStore((s) => s.setMarqueeSelection)
  const setCanvasToolMode = useCanvasStore((s) => s.setCanvasToolMode)
  const toggleCanvasToolMode = useCanvasStore((s) => s.toggleCanvasToolMode)
  const setSpacePressed = useCanvasStore((s) => s.setSpacePressed)
  const setIsPanning = useCanvasStore((s) => s.setIsPanning)

  const handleStreamEvent = useAgentStore((s) => s.handleStreamEvent)
  const syncFastSkipPreference = useAgentStore((s) => s.syncFastSkipPreference)
  const lastIteratedArtboardId = useAgentStore((s) => s.lastIteratedArtboardId)
  const lastIteratedSeq = useAgentStore((s) => s.lastIteratedSeq)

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
      const vpSpec = VIEWPORT_SPECS[useCanvasStore.getState().viewportPreset]
      const availW = Math.max(320, rect.width - 48)
      const availH = Math.max(260, rect.height - 132)
      const zoom = Number(
        Math.min(
          0.85,
          Math.max(0.35, Math.min(availW / vpSpec.width, availH / (vpSpec.height + 38))),
        ).toFixed(2),
      )
      const panX = Math.round(rect.width / 2 - (ab.x + vpSpec.width / 2) * zoom)
      const panY = Math.round((rect.height - 140) / 2 - (ab.y + (vpSpec.height + 38) / 2) * zoom)
      setTransform(zoom, panX, panY)
    },
    [setActiveArtboardId, setTransform],
  )

  const handleGlobalShortcut = useCallback(
    (keyLike: ShortcutKeyLike): boolean => {
      const wb = useWorkbenchStore.getState()
      const hasOpenModal =
        wb.expandedPrdOpen ||
        wb.cmdkOpen ||
        wb.newProjectModalOpen ||
        wb.setupModalOpen ||
        wb.skillModalOpen ||
        wb.exportModalOpen ||
        wb.opticalPopoverOpen ||
        Boolean(document.querySelector('[role="dialog"]'))

      const activeEl = document.activeElement as HTMLElement | null
      const activeTag = activeEl?.tagName ?? ''
      const inInput =
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT' ||
        Boolean(activeEl?.isContentEditable)

      return dispatchGlobalShortcut(
        keyLike,
        {
          onTogglePrdEditor: () =>
            setExpandedPrdOpen(!useWorkbenchStore.getState().expandedPrdOpen),
          onToggleCmdk: () => setCmdkOpen(!useWorkbenchStore.getState().cmdkOpen),
          onSetLayout: (next) => setLayout(next),
          onToggleLeft: () => toggleLeftPanel(),
          onToggleRight: () =>
            setRightInspectorOpen(!useWorkbenchStore.getState().rightInspectorOpen),
          onFitStage: () => runFitStage(),
          onToggleMarqueeMode: () => {
            if (useCanvasStore.getState().interactArtboardId) return
            toggleCanvasToolMode()
            const nextMode = useCanvasStore.getState().canvasToolMode
            showToast(t(nextMode === 'marquee' ? 'toast_marquee_mode_on' : 'toast_marquee_mode_off'))
          },
          onUndo: () => {
            useHistoryStore
              .getState()
              .undo()
              .then((ok) => {
                if (ok) showToast(t('toast_undone'))
              })
              .catch(() => {})
          },
          onRedo: () => {
            useHistoryStore
              .getState()
              .redo()
              .then((ok) => {
                if (ok) showToast(t('toast_redone'))
              })
              .catch(() => {})
          },
          onEscape: () => {
            const canvasState = useCanvasStore.getState()
            if (canvasState.interactArtboardId) {
              exitInteractMode()
              return
            }
            if (canvasState.marqueeSelection || canvasState.canvasToolMode === 'marquee') {
              setMarqueeSelection(null)
              setCanvasToolMode('select')
              postToAllArtboardIframes({ type: 'FLY_CLEAR_SELECTION' })
              return
            }
            setSelectedElement(null)
            postToAllArtboardIframes({ type: 'FLY_CLEAR_SELECTION' })
          },
        },
        { modalOpen: hasOpenModal, inInput },
      )
    },
    [
      exitInteractMode,
      runFitStage,
      setCanvasToolMode,
      setCmdkOpen,
      setExpandedPrdOpen,
      setLayout,
      setMarqueeSelection,
      setRightInspectorOpen,
      setSelectedElement,
      showToast,
      t,
      toggleCanvasToolMode,
      toggleLeftPanel,
    ],
  )

  // Initial hydration from SQLite + safeStorage + preview server + live system theme sync
  useEffect(() => {
    let mounted = true
    ;(async () => {
      const config = await hydrate()
      if (!mounted) return
      setLayout(config.preferences.layout)
      setSplitLeftWidth(config.preferences.splitLeftWidth)
      syncFastSkipPreference(Boolean(config.preferences.fastSkip))
      await loadInitialProject()
      requestAnimationFrame(() => runFitStage())
    })().catch((err) => {
      console.error('[Fly-UI] Renderer hydration failed:', err)
    })

    const unsubAgent = window.flyApi.agent.onStreamEvent(handleStreamEvent)
    const unsubTheme = window.flyApi.settings.onThemeSync(applySyncedPreferences)
    return () => {
      mounted = false
      unsubAgent()
      unsubTheme()
    }
  }, [
    applySyncedPreferences,
    handleStreamEvent,
    hydrate,
    loadInitialProject,
    runFitStage,
    setLayout,
    setSplitLeftWidth,
    syncFastSkipPreference,
  ])

  // Focus iterated Artboard upon completion so updates are immediately observable
  useEffect(() => {
    if (lastIteratedSeq > 0 && lastIteratedArtboardId && layout !== 'focus') {
      const timer = setTimeout(() => focusArtboard(lastIteratedArtboardId), 120)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [focusArtboard, lastIteratedArtboardId, lastIteratedSeq, layout])

  // Focus target Artboard when requested from Run Trace Visual Audit issue locator
  useEffect(() => {
    if (!focusArtboardRequest || layout === 'focus') return undefined
    const rafId = requestAnimationFrame(() => focusArtboard(focusArtboardRequest.artboardId))
    return () => cancelAnimationFrame(rafId)
  }, [focusArtboard, focusArtboardRequest, layout])

  // Re-fit when switching back to Canvas Stage unless explicitly jumping to a specific Artboard
  useEffect(() => {
    if (artboards.length > 0 && layout !== 'focus') {
      if (consumeSkipNextAutoFit()) {
        return undefined
      }
      const timer = setTimeout(runFitStage, 120)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [artboards.length, consumeSkipNextAutoFit, layout, runFitStage])

  // Global keyboard shortcuts & Space-pan blur safety reset
  useEffect(() => {
    let modalConsumedEscTimeStamp = -1

    const isAnyModalOrMenuOpen = (): boolean => {
      const wb = useWorkbenchStore.getState()
      return (
        wb.expandedPrdOpen ||
        wb.cmdkOpen ||
        wb.newProjectModalOpen ||
        wb.setupModalOpen ||
        wb.skillModalOpen ||
        wb.exportModalOpen ||
        wb.opticalPopoverOpen ||
        Boolean(document.querySelector('[role="dialog"], [role="menu"], [data-state="open"][role]'))
      )
    }

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isAnyModalOrMenuOpen()) {
        modalConsumedEscTimeStamp = e.timeStamp
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null
      const activeTag = activeEl?.tagName ?? ''
      const inInput =
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT' ||
        Boolean(activeEl?.isContentEditable)

      if (e.code === 'Space' && !inInput) {
        e.preventDefault()
        setSpacePressed(true)
        return
      }

      if (
        e.key === 'Escape' &&
        (e.defaultPrevented ||
          e.timeStamp === modalConsumedEscTimeStamp ||
          isAnyModalOrMenuOpen())
      ) {
        return
      }

      // Preserve native text undo/redo inside text inputs
      const lower = e.key.toLowerCase()
      if (inInput && (e.metaKey || e.ctrlKey) && (lower === 'z' || lower === 'y')) {
        return
      }

      if (
        handleGlobalShortcut({
          key: e.key,
          code: e.code,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
        })
      ) {
        e.preventDefault()
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false)
    }

    const resetPanState = () => {
      setSpacePressed(false)
      setIsPanning(false)
    }

    const onVisibility = () => {
      if (document.hidden) resetPanState()
    }

    window.addEventListener('keydown', onKeyDownCapture, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', resetPanState)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('keydown', onKeyDownCapture, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', resetPanState)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [handleGlobalShortcut, setIsPanning, setSpacePressed])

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
    filmstripArtboardId ? 'filmstrip-open' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="app-shell">
      <TopBar onFitStage={runFitStage} />

      <div className={workbenchClasses} data-layout={layout} data-testid="workbench-root">
        <LeftFlowPanel onFocusArtboard={focusArtboard} />

        <div
          className="split-resizer"
          title={t('split_resize_hint')}
          onMouseDown={() => {
            resizerDraggingRef.current = true
            document.body.style.cursor = 'col-resize'
          }}
        />

        <CanvasStage
          stageViewportRef={stageViewportRef}
          onFitStage={runFitStage}
          onShortcutFromIframe={handleGlobalShortcut}
        />

        <FocusArtboardRail onFocusArtboard={focusArtboard} />

        <RightInspector />

        <PrismaticComposer />
      </div>

      <ExpandedPrdModal />
      <NewProjectModal />
      <SettingsSetupModal />
      <SkillHubModal />
      <ExportCenterModal />
      <CommandPaletteModal onFitStage={runFitStage} />

      <div className={`toast ${toastMessage ? 'show' : ''}`} role="status">
        {toastMessage ?? ''}
      </div>
    </div>
  )
}
