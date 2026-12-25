import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { FlyApi } from '@shared/ipc/api'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import type { AgentStreamEvent, AppPreferences } from '@shared/types/domain'

const flyApi: FlyApi = {
  project: {
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_CREATE, input),
    open: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_OPEN, input),
    mountRepo: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_MOUNT_REPO, input),
    inspectRepo: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_INSPECT_REPO, input),
    ensureGitignore: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_ENSURE_GITIGNORE, input),
    startRepoDev: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_START_REPO_DEV, input),
    stopRepoDev: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_STOP_REPO_DEV, input),
    getRepoDevStatus: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_GET_REPO_DEV_STATUS, input),
    listRecent: () => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_LIST_RECENT),
    getMeta: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_GET_META, input),
    updateTokens: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_UPDATE_TOKENS, input),
    pickDirectory: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_PICK_DIRECTORY, input),
    pickImage: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_PICK_IMAGE, input),
    importAsset: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_IMPORT_ASSET, input),
    listAssets: (input) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_LIST_ASSETS, input),
  },
  skill: {
    listInstalled: () => ipcRenderer.invoke(IPC_CHANNELS.SKILL_LIST_INSTALLED),
    switchActive: (input) => ipcRenderer.invoke(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, input),
    searchHub: (input) => ipcRenderer.invoke(IPC_CHANNELS.SKILL_SEARCH_HUB, input),
    install: (input) => ipcRenderer.invoke(IPC_CHANNELS.SKILL_INSTALL, input),
    importLocal: (input) => ipcRenderer.invoke(IPC_CHANNELS.SKILL_IMPORT_LOCAL, input),
    update: (input) => ipcRenderer.invoke(IPC_CHANNELS.SKILL_UPDATE, input),
    uninstall: (input) => ipcRenderer.invoke(IPC_CHANNELS.SKILL_UNINSTALL, input),
    pickImportSource: (input) => ipcRenderer.invoke(IPC_CHANNELS.SKILL_PICK_IMPORT_SOURCE, input),
  },
  agent: {
    startBrief: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_START_BRIEF, input),
    confirmBrief: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_CONFIRM_BRIEF, input),
    sendPrompt: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_SEND_PROMPT, input),
    retryRun: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_RETRY_RUN, input),
    cancelRun: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_CANCEL_RUN, input),
    resolvePermission: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_RESOLVE_PERMISSION, input),
    getSession: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_GET_SESSION, input),
    runVisualAudit: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_RUN_VISUAL_AUDIT, input),
    runVisualSelfHeal: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENT_RUN_VISUAL_SELF_HEAL, input),
    onStreamEvent: (listener) => {
      const wrapped = (_event: IpcRendererEvent, payload: AgentStreamEvent) => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.AGENT_STREAM_EVENT, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.AGENT_STREAM_EVENT, wrapped)
      }
    },
  },
  canvas: {
    listArtboards: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_LIST_ARTBOARDS, input),
    forkVariant: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_FORK_VARIANT, input),
    rollbackSnapshot: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_ROLLBACK_SNAPSHOT, input),
    createSnapshot: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_CREATE_SNAPSHOT, input),
    patchElement: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_PATCH_ELEMENT, input),
    restoreSource: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_RESTORE_SOURCE, input),
    readSourceContext: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_READ_SOURCE_CONTEXT, input),
    selectAreaForAI: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_SELECT_AREA_FOR_AI, input),
    updatePosition: (input) => ipcRenderer.invoke(IPC_CHANNELS.CANVAS_UPDATE_POSITION, input),
  },
  cdp: {
    capturePng: (input) => ipcRenderer.invoke(IPC_CHANNELS.CDP_CAPTURE_PNG, input),
    runVisualAudit: (input) => ipcRenderer.invoke(IPC_CHANNELS.CDP_RUN_VISUAL_AUDIT, input),
    inspectComputedStyles: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.CDP_INSPECT_COMPUTED_STYLES, input),
    getDiagnostics: () => ipcRenderer.invoke(IPC_CHANNELS.CDP_GET_DIAGNOSTICS),
  },
  mcp: {
    listServers: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_LIST_SERVERS),
    addServer: (input) => ipcRenderer.invoke(IPC_CHANNELS.MCP_ADD_SERVER, input),
    connectFigmaOAuth: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_CONNECT_FIGMA_OAUTH),
    callTool: (input) => ipcRenderer.invoke(IPC_CHANNELS.MCP_CALL_TOOL, input),
    getFigmaQuotaHint: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_FIGMA_QUOTA_HINT),
  },
  export: {
    toPng: (input) => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_TO_PNG, input),
    toSvg: (input) => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_TO_SVG, input),
    toFigmaMcp: (input) => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_TO_FIGMA_MCP, input),
    toProjectZip: (input) => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_TO_PROJECT_ZIP, input),
    writeBackToRepo: (input) => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_WRITE_BACK_TO_REPO, input),
  },
  settings: {
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_CONFIG),
    saveModelRoute: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, input),
    deleteModelRoute: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_DELETE_MODEL_ROUTE, input),
    setSecret: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, input),
    hasSecret: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_HAS_SECRET, input),
    testConnection: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_TEST_CONNECTION, input),
    setLocale: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_LOCALE, input),
    setTheme: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_THEME, input),
    setPreferences: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, input),
    onThemeSync: (listener) => {
      const wrapped = (_event: IpcRendererEvent, payload: AppPreferences) => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.SETTINGS_THEME_SYNC, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.SETTINGS_THEME_SYNC, wrapped)
      }
    },
  },
}

contextBridge.exposeInMainWorld('flyApi', flyApi)
