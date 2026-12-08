export function isMacPlatform(platform: string): boolean {
  return platform === 'darwin'
}

export function formatModKey(platform: string): string {
  return isMacPlatform(platform) ? '⌘' : 'Ctrl+'
}

export function formatShortcut(
  platform: string,
  combo:
    | 'mod+1'
    | 'mod+2'
    | 'mod+3'
    | 'mod+0'
    | 'mod+k'
    | 'mod+shift+e'
    | 'mod+['
    | 'mod+]'
    | 'mod+z'
    | 'mod+shift+z',
): string {
  const mac = isMacPlatform(platform)
  switch (combo) {
    case 'mod+1':
      return mac ? '⌘1' : 'Ctrl+1'
    case 'mod+2':
      return mac ? '⌘2' : 'Ctrl+2'
    case 'mod+3':
      return mac ? '⌘3' : 'Ctrl+3'
    case 'mod+0':
      return mac ? '⌘0' : 'Ctrl+0'
    case 'mod+k':
      return mac ? '⌘K' : 'Ctrl+K'
    case 'mod+shift+e':
      return mac ? '⌘⇧E' : 'Ctrl+Shift+E'
    case 'mod+[':
      return mac ? '⌘[' : 'Ctrl+['
    case 'mod+]':
      return mac ? '⌘]' : 'Ctrl+]'
    case 'mod+z':
      return mac ? '⌘Z' : 'Ctrl+Z'
    case 'mod+shift+z':
      return mac ? '⌘⇧Z' : 'Ctrl+Shift+Z'
  }
}

export interface ShortcutKeyLike {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey?: boolean
}

export interface ShortcutHandlers {
  onTogglePrdEditor: () => void
  onToggleCmdk: () => void
  onSetLayout: (layout: 'dock' | 'split' | 'focus') => void
  onToggleLeft: () => void
  onToggleRight: () => void
  onFitStage: () => void
  onUndo: () => void
  onRedo: () => void
  onEscape: () => void
  onToggleMarqueeMode?: () => void
}

export interface ShortcutDispatchOptions {
  modalOpen?: boolean
  inInput?: boolean
}

export function dispatchGlobalShortcut(
  e: ShortcutKeyLike,
  handlers: ShortcutHandlers,
  options: ShortcutDispatchOptions = {},
): boolean {
  const mod = e.metaKey || e.ctrlKey
  const lower = e.key.toLowerCase()

  if (mod && e.shiftKey && lower === 'e') {
    handlers.onTogglePrdEditor()
    return true
  }
  if (mod && !e.shiftKey && lower === 'k') {
    handlers.onToggleCmdk()
    return true
  }
  if (mod && e.key === '1') {
    handlers.onSetLayout('dock')
    return true
  }
  if (mod && e.key === '2') {
    handlers.onSetLayout('split')
    return true
  }
  if (mod && e.key === '3') {
    handlers.onSetLayout('focus')
    return true
  }
  if (mod && e.key === '[') {
    handlers.onToggleLeft()
    return true
  }
  if (mod && e.key === ']') {
    handlers.onToggleRight()
    return true
  }
  if (mod && e.key === '0') {
    handlers.onFitStage()
    return true
  }
  if (mod && e.shiftKey && lower === 'z') {
    handlers.onRedo()
    return true
  }
  if (mod && !e.shiftKey && lower === 'z') {
    handlers.onUndo()
    return true
  }
  if (mod && !e.shiftKey && lower === 'y') {
    handlers.onRedo()
    return true
  }
  if (!mod && !e.shiftKey && !e.altKey && lower === 'm') {
    if (options.modalOpen || options.inInput) {
      return false
    }
    handlers.onToggleMarqueeMode?.()
    return true
  }
  if (e.key === 'Escape') {
    if (options.modalOpen) {
      return false
    }
    handlers.onEscape()
    return true
  }
  return false
}
