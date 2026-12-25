import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage, shell } from 'electron'
import { APP_THEME_METADATA, type AppTheme } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type { AgentStreamEvent } from '@shared/types/domain'
import { registerIpcHandlers, type RegisteredIpcRuntime } from './ipc/registerHandlers'
import { StaticPreviewServer } from './preview/staticPreviewServer'
import { AppDatabase } from './storage/database'
import { createSafeStorageCipher, SafeStorageSecretStore } from './storage/secretStore'

// Ensure macOS ~/Library/Application Support/Fly-UI/ & Windows %APPDATA%/Fly-UI/
app.setName('Fly-UI')
if (process.env.FLY_UI_USER_DATA_DIR) {
  app.setPath('userData', process.env.FLY_UI_USER_DATA_DIR)
}

let mainWindow: BrowserWindow | null = null
let database: AppDatabase | null = null
let previewServer: StaticPreviewServer | null = null
let ipcRuntime: RegisteredIpcRuntime | null = null

function getSystemDefaultTheme(): AppTheme {
  return nativeTheme.shouldUseDarkColors ? 'obsidian' : 'crystal'
}

function applyWindowThemeColors(win: BrowserWindow | null, theme: AppTheme): void {
  if (!win || win.isDestroyed()) return
  const meta = APP_THEME_METADATA[theme]
  win.setBackgroundColor(meta.sidebarBg)
  if (process.platform !== 'darwin' && typeof win.setTitleBarOverlay === 'function') {
    win.setTitleBarOverlay({
      color: meta.sidebarBg,
      symbolColor: meta.symbolColor,
      height: 40,
    })
  }
}

function isAllowedRendererNavigation(targetUrl: string): boolean {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    try {
      return new URL(targetUrl).origin === new URL(devUrl).origin
    } catch {
      return false
    }
  }

  const prodEntryUrl = pathToFileURL(join(__dirname, '../renderer/index.html')).href
  return targetUrl === prodEntryUrl || targetUrl.startsWith(`${prodEntryUrl}#`)
}

function createMainWindow(initialTheme: AppTheme): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const meta = APP_THEME_METADATA[initialTheme]

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: meta.sidebarBg,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: meta.sidebarBg,
            symbolColor: meta.symbolColor,
            height: 40,
          },
        }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  // Prevent arbitrary top-level navigation inside the main Workbench Chrome window
  win.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isAllowedRendererNavigation(navigationUrl)) {
      event.preventDefault()
    }
  })

  // Prevent new Electron windows; open external http(s) links safely in OS browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url).catch(() => {})
    }
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    win.loadURL(devUrl).catch((err) => {
      console.error('[Fly-UI] Failed to load ELECTRON_RENDERER_URL:', err)
    })
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html')).catch((err) => {
      console.error('[Fly-UI] Failed to load renderer index.html:', err)
    })
  }

  return win
}

async function bootstrap(): Promise<void> {
  const userDataPath = app.getPath('userData')
  const dbPath = join(userDataPath, 'app.db')
  const defaultTheme = getSystemDefaultTheme()

  database = new AppDatabase({ dbPath, defaultTheme })
  const { cipher, encryptionAvailable } = await createSafeStorageCipher(safeStorage)
  const secretStore = new SafeStorageSecretStore(database.db, cipher)
  previewServer = new StaticPreviewServer()
  await previewServer.start()

  let documentsPath: string | undefined
  try {
    documentsPath = app.getPath('documents')
  } catch {
    documentsPath = undefined
  }

  ipcRuntime = registerIpcHandlers({
    ipcMain,
    database,
    secretStore,
    previewServer,
    platform: process.platform,
    userDataPath,
    documentsPath,
    env: process.env,
    pickDirectory: async (opts) => {
      const dialogOpts = {
        properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
        defaultPath: opts?.defaultPath ?? documentsPath ?? userDataPath,
        title: opts?.title,
      }
      const res =
        mainWindow && !mainWindow.isDestroyed()
          ? await dialog.showOpenDialog(mainWindow, dialogOpts)
          : await dialog.showOpenDialog(dialogOpts)
      return {
        canceled: res.canceled || res.filePaths.length === 0,
        path: res.filePaths[0] ?? null,
      }
    },
    pickImage: async (opts) => {
      const dialogOpts = {
        properties: ['openFile'] as Array<'openFile'>,
        filters: [
          {
            name: 'Images',
            extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'],
          },
        ],
        defaultPath: opts?.defaultPath ?? documentsPath ?? userDataPath,
        title: opts?.title,
      }
      const res =
        mainWindow && !mainWindow.isDestroyed()
          ? await dialog.showOpenDialog(mainWindow, dialogOpts)
          : await dialog.showOpenDialog(dialogOpts)
      return {
        canceled: res.canceled || res.filePaths.length === 0,
        path: res.filePaths[0] ?? null,
      }
    },
    pickSkillImportSource: async (opts) => {
      const mode = opts?.mode ?? 'auto'
      const properties: Array<'openFile' | 'openDirectory'> =
        mode === 'directory'
          ? ['openDirectory']
          : mode === 'file'
            ? ['openFile']
            : process.platform === 'darwin'
              ? ['openFile', 'openDirectory']
              : ['openFile']
      const dialogOpts = {
        properties,
        filters: [{ name: 'Design Skill Package (.zip)', extensions: ['zip'] }],
        defaultPath: documentsPath ?? userDataPath,
        title: opts?.title,
      }
      const res =
        mainWindow && !mainWindow.isDestroyed()
          ? await dialog.showOpenDialog(mainWindow, dialogOpts)
          : await dialog.showOpenDialog(dialogOpts)
      return {
        canceled: res.canceled || res.filePaths.length === 0,
        path: res.filePaths[0] ?? null,
      }
    },
    encryptionAvailable,
    systemDefaultTheme: defaultTheme,
    emitAgentEvent: (event: AgentStreamEvent) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.AGENT_STREAM_EVENT, event)
      }
    },
    onThemeUpdated: (theme: AppTheme) => {
      applyWindowThemeColors(mainWindow, theme)
    },
  })

  const initialPrefs = database.getPreferences(defaultTheme)
  mainWindow = createMainWindow(initialPrefs.theme)

  nativeTheme.on('updated', () => {
    if (!database) return
    const sysTheme = getSystemDefaultTheme()
    const current = database.getPreferences(sysTheme)
    if (!current.themeExplicit) {
      const synced = database.updatePreferences({ theme: sysTheme, themeExplicit: false })
      applyWindowThemeColors(mainWindow, synced.theme)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.SETTINGS_THEME_SYNC, synced)
      }
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const prefs = database?.getPreferences(getSystemDefaultTheme())
      mainWindow = createMainWindow(prefs?.theme ?? getSystemDefaultTheme())
    }
  })
}

app.whenReady().then(bootstrap).catch((err) => {
  console.error('[Fly-UI] Bootstrap failed:', err)
  app.quit()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  ipcRuntime?.repoDevManager.stopAll()
  void ipcRuntime?.cdpEngine.dispose()
  previewServer?.stop().catch(() => {})
  database?.close()
})

app.on('will-quit', () => {
  ipcRuntime?.repoDevManager.stopAll()
  void ipcRuntime?.cdpEngine.dispose()
})
