import { randomUUID } from 'node:crypto'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { AddMcpServerInputSchema, CallMcpToolInputSchema } from '@shared/ipc/schemas'
import { type MainIpcDependencies, makePhaseStub, parseOrThrow } from './shared'

export function registerMcpHandlers(deps: MainIpcDependencies): void {
  const { ipcMain, database } = deps

  ipcMain.handle(IPC_CHANNELS.MCP_LIST_SERVERS, () => {
    return database.listMcpServers()
  })

  ipcMain.handle(IPC_CHANNELS.MCP_ADD_SERVER, (_e, raw) => {
    const input = parseOrThrow(AddMcpServerInputSchema, raw)
    return database.addMcpServer({
      id: `mcp-${randomUUID().slice(0, 8)}`,
      name: input.name,
      transport: input.transport,
      endpoint: input.endpoint,
      connected: false,
    })
  })

  ipcMain.handle(IPC_CHANNELS.MCP_CONNECT_FIGMA_OAUTH, () => {
    return makePhaseStub(
      5,
      'Phase 1 占位：Figma 官方 MCP OAuth PKCE 授权将在 Phase 5 启用。',
      'Phase 1 stub: Figma Official MCP OAuth PKCE flow arrives in Phase 5.',
    )
  })

  ipcMain.handle(IPC_CHANNELS.MCP_CALL_TOOL, (_e, raw) => {
    const input = parseOrThrow(CallMcpToolInputSchema, raw)
    return makePhaseStub(
      5,
      `Phase 1 占位：MCP 工具 "${input.toolName}" 调用将在 Phase 5 启用。`,
      `Phase 1 stub: MCP tool "${input.toolName}" on "${input.serverId}" arrives in Phase 5.`,
    )
  })

  ipcMain.handle(IPC_CHANNELS.MCP_GET_FIGMA_QUOTA_HINT, () => {
    const figma = database.listMcpServers().find((s) => s.id === 'figma-official')
    return {
      used: figma?.quotaUsed ?? 6,
      limit: figma?.quotaLimit ?? 20,
      plan: 'Starter',
    }
  })
}
