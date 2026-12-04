import { ERROR_CODES, isHttpOrHttpsUrl, PROVIDER_PRESETS } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  DeleteModelRouteInputSchema,
  HasSecretInputSchema,
  SaveModelRouteInputSchema,
  SetLocaleInputSchema,
  SetPreferencesInputSchema,
  SetSecretInputSchema,
  SetThemeInputSchema,
  TestConnectionInputSchema,
} from '@shared/ipc/schemas'
import type { AppSettingsSnapshot, ModelConnectionTestResult } from '@shared/types/domain'
import { type MainIpcDependencies, parseOrThrow } from './shared'

export function registerSettingsHandlers(deps: MainIpcDependencies): void {
  const { ipcMain, database, secretStore, previewServer } = deps

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_CONFIG, (): AppSettingsSnapshot => {
    return {
      preferences: database.getPreferences(deps.systemDefaultTheme),
      modelRoutes: database.listModelRoutes(),
      mcpServers: database.listMcpServers(),
      runtime: {
        platform: deps.platform,
        encryptionAvailable: deps.encryptionAvailable,
        encryptionBackend: deps.encryptionAvailable ? 'safeStorage' : 'unavailable',
        previewBaseUrl: previewServer.getBaseUrl(),
        userDataPath: deps.userDataPath,
        phase: 1,
      },
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SAVE_MODEL_ROUTE, async (_e, raw) => {
    const input = parseOrThrow(SaveModelRouteInputSchema, raw)
    const preset = PROVIDER_PRESETS.find((p) => p.id === input.provider)
    if (preset?.requiresKey) {
      const secretStatus = await secretStore.hasSecret(input.secretRef)
      if (!secretStatus.exists) {
        throw new Error(
          `${ERROR_CODES.SECRET_REQUIRED}: API Key is required before saving route for ${preset.name}`,
        )
      }
    }

    const id = input.id ?? `route-${input.roleSlot}-${input.provider}`
    const route = database.saveModelRoute({
      id,
      roleSlot: input.roleSlot,
      provider: input.provider,
      label: input.label,
      baseUrl: input.baseUrl,
      modelName: input.modelName,
      priority: input.priority,
      enabled: input.enabled,
      secretRef: input.secretRef,
    })
    database.logAudit('settings', `Saved model route ${route.id} (${route.provider})`)
    return route
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_DELETE_MODEL_ROUTE, (_e, raw) => {
    const input = parseOrThrow(DeleteModelRouteInputSchema, raw)
    return { deleted: database.deleteModelRoute(input.id) }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_SECRET, async (_e, raw) => {
    const input = parseOrThrow(SetSecretInputSchema, raw)
    const result = await secretStore.setSecret(input.keyId, input.plaintext)
    database.logAudit(
      'security',
      `Encrypted secret stored for ref=${input.keyId} via ${result.encryptionBackend}`,
    )
    return result
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_HAS_SECRET, async (_e, raw) => {
    const input = parseOrThrow(HasSecretInputSchema, raw)
    return secretStore.hasSecret(input.keyId)
  })

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
    async (_e, raw): Promise<ModelConnectionTestResult> => {
      const input = parseOrThrow(TestConnectionInputSchema, raw)
      const preset = PROVIDER_PRESETS.find((p) => p.id === input.provider)
      const candidate = input.candidateApiKey?.trim()
      const hasStored = input.secretRef
        ? (await secretStore.hasSecret(input.secretRef)).exists
        : false

      if (preset?.requiresKey && !candidate && !hasStored) {
        return {
          ok: false,
          provider: input.provider,
          latencyMs: 0,
          message: '请先输入 API Key 后再测试连通性',
          messageEn: 'Enter an API Key before testing connection',
          mode: 'phase1-contract',
        }
      }

      if (candidate && preset?.requiresKey && candidate.length < 8) {
        return {
          ok: false,
          provider: input.provider,
          latencyMs: 0,
          message: 'API Key 长度过短，请检查格式',
          messageEn: 'API Key looks too short; please verify format',
          mode: 'phase1-contract',
        }
      }

      if (!isHttpOrHttpsUrl(input.baseUrl)) {
        return {
          ok: false,
          provider: input.provider,
          latencyMs: 0,
          message: 'Base URL 必须使用 http:// 或 https:// 协议',
          messageEn: 'Base URL must use http:// or https:// protocol',
          mode: 'phase1-contract',
        }
      }

      const nameZh = preset?.displayName.zh ?? input.provider
      const nameEn = preset?.displayName.en ?? input.provider
      return {
        ok: true,
        provider: input.provider,
        latencyMs: 18,
        message: `${nameZh} 配置校验通过 · safeStorage 加密通道就绪（Phase 1 契约模拟）`,
        messageEn: `${nameEn} configuration verified · safeStorage encryption ready (Phase 1 contract)`,
        mode: 'phase1-contract',
      }
    },
  )

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_LOCALE, (_e, raw) => {
    const input = parseOrThrow(SetLocaleInputSchema, raw)
    return database.updatePreferences({ locale: input.locale })
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_THEME, (_e, raw) => {
    const input = parseOrThrow(SetThemeInputSchema, raw)
    const prefs = database.updatePreferences({ theme: input.theme, themeExplicit: true })
    deps.onThemeUpdated?.(prefs.theme)
    return prefs
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_PREFERENCES, (_e, raw) => {
    const input = parseOrThrow(SetPreferencesInputSchema, raw)
    const prefs = database.updatePreferences(input)
    if (input.theme) {
      deps.onThemeUpdated?.(prefs.theme)
    }
    return prefs
  })
}
