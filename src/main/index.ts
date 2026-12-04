import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, nativeTheme, safeStorage, shell } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type { AgentStreamEvent } from '@shared/types/domain'
import { registerIpcHandlers } from './ipc/registerHandlers'
import { StaticPreviewServer } from './preview/staticPreviewServer'
import { AppDatabase } from './storage/database'
import { SafeStorageSecretStore, type SecretCipher } from './storage/secretStore'

// Ensure macOS ~/Library/Application Support/Fly-UI/ & Windows %APPDATA%/Fly-UI/
app.setName('Fly-UI')
if (process.env.FLY_UI_USER_DATA_DIR) {
  app.setPath('userData', process.env.FLY_UI_USER_DATA_DIR)
}

let mainWindow: BrowserWindow | null = null
let database: AppDatabase | null = null
let previewServer: StaticPreviewServer | null = null

function createElectronSafeStorageCipher(): SecretCipher {
  return {
    backendName: safeStorage.isEncryptionAvailable() ? 'safeStorage' : 'unavailable',
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (plaintext: string) => safeStorage.encryptString(plaintext),
    decryptString: (encrypted: Buffer) => safeStorage.decryptString(encrypted),
  }
}

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin'

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111216' : '#EBF0F7',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: nativeTheme.shouldUseDarkColors ? '#111216' : '#EBF0F7',
            symbolColor: nativeTheme.shouldUseDarkColors ? '#F4F4F6' : '#0F172A',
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

  // Prevent arbitrary top-level window navigation; open external http(s) links in OS browser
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
  const defaultTheme = nativeTheme.shouldUseDarkColors ? 'obsidian' : 'crystal'

  database = new AppDatabase({ dbPath, defaultTheme })
  const cipher = createElectronSafeStorageCipher()
  const secretStore = new SafeStorageSecretStore(database.db, cipher)
  previewServer = new StaticPreviewServer()
  await previewServer.start()

  registerIpcHandlers({
    ipcMain,
    database,
    secretStore,
    previewServer,
    platform: process.platform,
    userDataPath,
    encryptionAvailable: cipher.isEncryptionAvailable(),
    emitAgentEvent: (event: AgentStreamEvent) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.AGENT_STREAM_EVENT, event)
      }
    },
  })

  mainWindow = createMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow()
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
  previewServer?.stop().catch(() => {})
  database?.close()
})
