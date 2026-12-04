import { describe, expect, it, vi } from 'vitest'
import { dispatchGlobalShortcut, formatShortcut } from '@renderer/utils/shortcuts'
import {
  computeMcpQuotaStats,
  normalizeCompleteHexColor,
} from '@shared/utils/workbenchMath'

describe('Workbench Shortcuts & Pure UI Helpers', () => {
  it('blocks Escape from leaking to canvas when a modal dialog is open', () => {
    const handlers = {
      onTogglePrdEditor: vi.fn(),
      onToggleCmdk: vi.fn(),
      onSetLayout: vi.fn(),
      onToggleLeft: vi.fn(),
      onToggleRight: vi.fn(),
      onFitStage: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onEscape: vi.fn(),
    }

    const handledWhileOpen = dispatchGlobalShortcut(
      { key: 'Escape', code: 'Escape', metaKey: false, ctrlKey: false, shiftKey: false },
      handlers,
      { modalOpen: true },
    )
    expect(handledWhileOpen).toBe(false)
    expect(handlers.onEscape).not.toHaveBeenCalled()

    const handledWhileClosed = dispatchGlobalShortcut(
      { key: 'Escape', code: 'Escape', metaKey: false, ctrlKey: false, shiftKey: false },
      handlers,
      { modalOpen: false },
    )
    expect(handledWhileClosed).toBe(true)
    expect(handlers.onEscape).toHaveBeenCalledTimes(1)
  })

  it('formats platform-aware shortcut hints for macOS and Windows', () => {
    expect(formatShortcut('darwin', 'mod+k')).toBe('⌘K')
    expect(formatShortcut('win32', 'mod+k')).toBe('Ctrl+K')
    expect(formatShortcut('darwin', 'mod+shift+z')).toBe('⌘⇧Z')
    expect(formatShortcut('win32', 'mod+shift+z')).toBe('Ctrl+Shift+Z')
  })

  it('computes Figma MCP quota stats and validates complete hex colors consistently', () => {
    const stats = computeMcpQuotaStats(
      [
        {
          id: 'figma-official',
          name: 'Figma',
          transport: 'streamable-http',
          endpoint: 'http://127.0.0.1/mcp',
          connected: true,
          quotaUsed: 14,
          quotaLimit: 20,
        },
      ],
      'figma-official',
    )
    expect(stats.used).toBe(14)
    expect(stats.limit).toBe(20)
    expect(stats.remaining).toBe(6)
    expect(stats.remainingPct).toBe(30)

    expect(normalizeCompleteHexColor('#0d9488')).toBe('#0D9488')
    expect(normalizeCompleteHexColor(' 0d9488 ')).toBe('#0D9488')
    expect(normalizeCompleteHexColor('#0d9')).toBeNull()
    expect(normalizeCompleteHexColor('#zzzzzz')).toBeNull()
  })
})
