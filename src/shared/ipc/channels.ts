export const IPC_CHANNELS = {
  // project:*
  PROJECT_CREATE: 'project:create',
  PROJECT_OPEN: 'project:open',
  PROJECT_MOUNT_REPO: 'project:mountRepo',
  PROJECT_INSPECT_REPO: 'project:inspectRepo',
  PROJECT_ENSURE_GITIGNORE: 'project:ensureGitignore',
  PROJECT_START_REPO_DEV: 'project:startRepoDev',
  PROJECT_STOP_REPO_DEV: 'project:stopRepoDev',
  PROJECT_GET_REPO_DEV_STATUS: 'project:getRepoDevStatus',
  PROJECT_LIST_RECENT: 'project:listRecent',
  PROJECT_GET_META: 'project:getMeta',
  PROJECT_UPDATE_TOKENS: 'project:updateTokens',
  PROJECT_PICK_DIRECTORY: 'project:pickDirectory',
  PROJECT_PICK_IMAGE: 'project:pickImage',
  PROJECT_IMPORT_ASSET: 'project:importAsset',
  PROJECT_LIST_ASSETS: 'project:listAssets',

  // skill:*
  SKILL_LIST_INSTALLED: 'skill:listInstalled',
  SKILL_SWITCH_ACTIVE: 'skill:switchActive',
  SKILL_SEARCH_HUB: 'skill:searchHub',
  SKILL_INSTALL: 'skill:install',
  SKILL_IMPORT_LOCAL: 'skill:importLocal',
  SKILL_UPDATE: 'skill:update',
  SKILL_UNINSTALL: 'skill:uninstall',
  SKILL_PICK_IMPORT_SOURCE: 'skill:pickImportSource',

  // agent:*
  AGENT_START_BRIEF: 'agent:startBrief',
  AGENT_CONFIRM_BRIEF: 'agent:confirmBrief',
  AGENT_SEND_PROMPT: 'agent:sendPrompt',
  AGENT_RETRY_RUN: 'agent:retryRun',
  AGENT_CANCEL_RUN: 'agent:cancelRun',
  AGENT_RESOLVE_PERMISSION: 'agent:resolvePermission',
  AGENT_GET_SESSION: 'agent:getSession',
  AGENT_RUN_VISUAL_AUDIT: 'agent:runVisualAudit',
  AGENT_RUN_VISUAL_SELF_HEAL: 'agent:runVisualSelfHeal',
  AGENT_STREAM_EVENT: 'agent:onStreamEvent',

  // canvas:*
  CANVAS_LIST_ARTBOARDS: 'canvas:listArtboards',
  CANVAS_FORK_VARIANT: 'canvas:forkVariant',
  CANVAS_ROLLBACK_SNAPSHOT: 'canvas:rollbackSnapshot',
  CANVAS_CREATE_SNAPSHOT: 'canvas:createSnapshot',
  CANVAS_PATCH_ELEMENT: 'canvas:patchElement',
  CANVAS_RESTORE_SOURCE: 'canvas:restoreSource',
  CANVAS_READ_SOURCE_CONTEXT: 'canvas:readSourceContext',
  CANVAS_SELECT_AREA_FOR_AI: 'canvas:selectAreaForAI',
  CANVAS_UPDATE_POSITION: 'canvas:updatePosition',

  // cdp:*
  CDP_CAPTURE_PNG: 'cdp:capturePng',
  CDP_RUN_VISUAL_AUDIT: 'cdp:runVisualAudit',
  CDP_INSPECT_COMPUTED_STYLES: 'cdp:inspectComputedStyles',
  CDP_GET_DIAGNOSTICS: 'cdp:getDiagnostics',

  // mcp:*
  MCP_LIST_SERVERS: 'mcp:listServers',
  MCP_ADD_SERVER: 'mcp:addServer',
  MCP_CONNECT_FIGMA_OAUTH: 'mcp:connectFigmaOAuth',
  MCP_CALL_TOOL: 'mcp:callTool',
  MCP_GET_FIGMA_QUOTA_HINT: 'mcp:getFigmaQuotaHint',

  // export:*
  EXPORT_TO_PNG: 'export:toPng',
  EXPORT_TO_SVG: 'export:toSvg',
  EXPORT_TO_FIGMA_MCP: 'export:toFigmaMcp',
  EXPORT_TO_PROJECT_ZIP: 'export:toProjectZip',
  EXPORT_WRITE_BACK_TO_REPO: 'export:writeBackToRepo',

  // settings:*
  SETTINGS_GET_CONFIG: 'settings:getConfig',
  SETTINGS_SAVE_MODEL_ROUTE: 'settings:saveModelRoute',
  SETTINGS_DELETE_MODEL_ROUTE: 'settings:deleteModelRoute',
  SETTINGS_SET_SECRET: 'settings:setSecret',
  SETTINGS_HAS_SECRET: 'settings:hasSecret',
  SETTINGS_TEST_CONNECTION: 'settings:testConnection',
  SETTINGS_SET_LOCALE: 'settings:setLocale',
  SETTINGS_SET_THEME: 'settings:setTheme',
  SETTINGS_SET_PREFERENCES: 'settings:setPreferences',
  SETTINGS_THEME_SYNC: 'settings:onThemeSync',
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
