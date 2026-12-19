import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { type AppTheme, ERROR_CODES } from '@shared/constants/workbench'
import type { PermissionPromptRequest, RepoDevServerStatus } from '@shared/types/domain'
import { assertLoopbackUpstreamUrl, type PreviewEngine } from '../preview/previewEngine'
import { inspectLocalRepo } from '../project/repoInspector'
import type { AppDatabase } from '../storage/database'
import type { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import type { SandboxApprovalManager } from './sandboxApprovalManager'
import { killProcessTree } from './sandboxExecutor'
import {
  buildSanitizedEnv,
  resolveRealOrNormalizedPath,
  SandboxPolicyEngine,
} from './sandboxPolicy'

export interface RepoDevServerManagerOptions {
  workspaceStore: ProjectWorkspaceStore
  previewServer: PreviewEngine
  approvalManager: SandboxApprovalManager
  database: AppDatabase
  userDataPath: string
  platform: string
  systemDefaultTheme?: AppTheme
  hostEnv?: NodeJS.ProcessEnv
  startupTimeoutMs?: number
}

interface ManagedDevServerEntry {
  status: RepoDevServerStatus
  child?: ChildProcess
  sandboxTempDir?: string
  abortController?: AbortController
  manualStop?: boolean
  pendingRunId?: string
  resolveEarlyStop?: (status: RepoDevServerStatus) => void
}

const ANSI_ESCAPE_REGEX = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')
const LOOPBACK_URL_REGEX = /(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d{2,5}))(?:\/[^\s"'`<>]*)?/i

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_REGEX, '')
}

function resolveExecutableBinDir(
  command: string,
  hostEnv: NodeJS.ProcessEnv,
  platform: string,
): string | null {
  if (isAbsolute(command)) {
    return existsSync(command) ? dirname(command) : null
  }
  const rawPath = hostEnv.PATH || hostEnv.Path || ''
  const pathDirs = rawPath.split(delimiter).filter(Boolean)
  const exts =
    platform === 'win32'
      ? (hostEnv.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : ['']

  for (const dir of pathDirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${command}${ext}`)
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          return dir
        }
      } catch {
        // ignore unreadable entries
      }
    }
  }
  return null
}

function resolveWindowsCmdWrapper(
  command: string,
  args: string[],
  hostEnv: NodeJS.ProcessEnv,
  platform: string,
): { executable: string; spawnArgs: string[] } {
  if (platform !== 'win32') {
    return { executable: command, spawnArgs: args }
  }
  const lower = command.toLowerCase()
  const needsCmdWrapper =
    lower === 'npm' ||
    lower === 'pnpm' ||
    lower === 'yarn' ||
    lower === 'npx' ||
    lower.endsWith('.cmd') ||
    lower.endsWith('.bat')
  if (!needsCmdWrapper) {
    return { executable: command, spawnArgs: args }
  }
  const comspec = hostEnv.COMSPEC || hostEnv.ComSpec || 'cmd.exe'
  return {
    executable: comspec,
    spawnArgs: ['/d', '/s', '/c', command, ...args],
  }
}

function collectRuntimeBinDirs(
  command: string,
  hostEnv: NodeJS.ProcessEnv,
  platform: string,
): string[] {
  const dirs: string[] = []
  for (const binName of [command, 'node']) {
    const dir = resolveExecutableBinDir(binName, hostEnv, platform)
    if (dir && !dirs.includes(dir)) {
      dirs.push(dir)
    }
  }
  return dirs
}

function readPackageScript(repoRoot: string, scriptName: string): string | null {
  const pkgPath = join(repoRoot, 'package.json')
  if (!existsSync(pkgPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, unknown>
    }
    const raw = parsed.scripts?.[scriptName]
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null
  } catch {
    return null
  }
}

async function waitForLoopbackTcpReady(
  targetUrl: URL,
  timeoutMs = 4000,
  signal?: AbortSignal,
): Promise<void> {
  const host = targetUrl.hostname.replace(/^\[|\]$/g, '')
  const port = Number(targetUrl.port || 80)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (signal?.aborted) return
    const connected = await new Promise<boolean>((resolve) => {
      const sock = net.connect({ host, port })
      sock.once('connect', () => {
        sock.destroy()
        resolve(true)
      })
      sock.once('error', () => {
        sock.destroy()
        resolve(false)
      })
    })
    if (connected || signal?.aborted) return
    await new Promise<void>((r) => {
      const timer = setTimeout(r, 40)
      if (signal) {
        const onAbort = () => {
          clearTimeout(timer)
          r()
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }
}

/**
 * Manages L2-approval-protected Mounted Repo dev server child processes,
 * enforces SandboxPolicyEngine hard floors + minimal sanitized env,
 * registers loopback reverse proxies on PreviewEngine, and cleans up process trees.
 */
export class RepoDevServerManager {
  private readonly options: RepoDevServerManagerOptions
  private readonly entries = new Map<string, ManagedDevServerEntry>()
  private readonly startupTimeoutMs: number

  constructor(options: RepoDevServerManagerOptions) {
    this.options = options
    this.startupTimeoutMs = options.startupTimeoutMs ?? 25_000
  }

  getStatus(projectId: string): RepoDevServerStatus {
    return this.entries.get(projectId)?.status ?? { projectId, status: 'idle' }
  }

  async startDevServer(input: {
    projectId: string
    scriptName?: string
  }): Promise<RepoDevServerStatus> {
    const { workspaceStore, previewServer, approvalManager, database, userDataPath, platform } =
      this.options
    const hostEnv = this.options.hostEnv ?? process.env

    const meta = workspaceStore.getProjectMeta(input.projectId)
    if (!meta) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    }
    if (meta.mode !== 'repo') {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Dev server control is only available for Mounted Repo projects`,
      )
    }

    const inspection = inspectLocalRepo(meta.rootPath)
    const chosenName = input.scriptName ?? inspection.recommendedScript
    if (!chosenName) {
      throw new Error(`${ERROR_CODES.NOT_FOUND}: No dev script found in repository package.json`)
    }

    const candidate = inspection.candidateScripts.find((s) => s.name === chosenName)
    const scriptBody = candidate?.script ?? readPackageScript(meta.rootPath, chosenName)
    if (!scriptBody) {
      throw new Error(
        `${ERROR_CODES.INVALID_PAYLOAD}: Script "${chosenName}" not found in package.json`,
      )
    }

    const command = candidate?.command ?? inspection.packageManager
    const args = candidate?.args ?? ['run', chosenName]
    const cmdLine = `${command} ${args.join(' ')}`

    const prefs = database.getPreferences(this.options.systemDefaultTheme ?? 'obsidian')
    const policy = new SandboxPolicyEngine({
      projectDir: meta.rootPath,
      userDataPath,
      platform,
      trustMode: prefs.trustMode,
      hostEnv,
    })

    // Hard security floors: trustMode NEVER bypasses sensitive credential path blocks
    const pathEval = policy.evaluatePathAccess({ targetPath: meta.rootPath, mode: 'read' })
    if (pathEval.decision === 'hard-block') {
      throw new Error(`${pathEval.code ?? ERROR_CODES.SECURITY_VIOLATION}: ${pathEval.reasonEn}`)
    }

    const cmdEval = policy.evaluateCommand({ command, args })
    if (cmdEval.decision === 'hard-block') {
      throw new Error(`${cmdEval.code ?? ERROR_CODES.SECURITY_VIOLATION}: ${cmdEval.reasonEn}`)
    }

    const scriptTokens = scriptBody.split(/\s+/).filter(Boolean)
    if (scriptTokens.length > 0) {
      const scriptEval = policy.evaluateCommand({
        command: scriptTokens[0],
        args: scriptTokens.slice(1),
      })
      if (scriptEval.decision === 'hard-block') {
        throw new Error(
          `${scriptEval.code ?? ERROR_CODES.SECURITY_VIOLATION}: ${scriptEval.reasonEn}`,
        )
      }
    }

    // Tear down any existing process for this project before requesting/restarting
    await this.stopDevServer(input.projectId)

    const resolvedRepoDir = resolveRealOrNormalizedPath(meta.rootPath)
    const abortController = new AbortController()
    const sessionScopeKey = `repo-dev:${resolvedRepoDir}:${cmdLine}`

    if (cmdEval.decision === 'prompt') {
      const awaitingStatus: RepoDevServerStatus = {
        projectId: input.projectId,
        status: 'awaiting-approval',
        scriptName: chosenName,
        command: cmdLine,
      }
      const requestRunId = `repo-dev-${randomUUID().slice(0, 8)}`
      const awaitingEntry: ManagedDevServerEntry = {
        status: awaitingStatus,
        abortController,
        pendingRunId: requestRunId,
      }
      this.entries.set(input.projectId, awaitingEntry)

      const request: PermissionPromptRequest = {
        requestId: `perm-${randomUUID().slice(0, 8)}`,
        runId: requestRunId,
        tier: 'L2',
        operationKind: cmdEval.operationKind,
        target: meta.rootPath,
        command: cmdLine,
        reason: `在工作目录 ${meta.rootPath} 启动仓库开发服务：${cmdLine} (${scriptBody})`,
        reasonEn: `Start repo dev server in ${meta.rootPath}: ${cmdLine} (${scriptBody})`,
        sessionScopeKey,
        createdAt: new Date().toISOString(),
      }

      const decision = await approvalManager.requestPermission(request, abortController.signal)
      awaitingEntry.pendingRunId = undefined
      if (awaitingEntry.manualStop || this.entries.get(input.projectId) !== awaitingEntry) {
        return awaitingEntry.status
      }
      if (decision === 'deny' || abortController.signal.aborted) {
        const deniedStatus: RepoDevServerStatus = {
          projectId: input.projectId,
          status: 'denied',
          scriptName: chosenName,
          command: cmdLine,
        }
        this.entries.set(input.projectId, { status: deniedStatus })
        return deniedStatus
      }
    }

    const sandboxTempDir = mkdtempSync(join(tmpdir(), 'fly-ui-repodev-'))
    const env = buildSanitizedEnv({
      projectDir: meta.rootPath,
      sandboxTempDir,
      extraBinDirs: collectRuntimeBinDirs(command, hostEnv, platform),
      platform,
      hostEnv,
      electronRunAsNode:
        command === process.execPath &&
        Boolean(process.versions.electron || hostEnv.ELECTRON_RUN_AS_NODE === '1'),
    })

    const startingStatus: RepoDevServerStatus = {
      projectId: input.projectId,
      status: 'starting',
      scriptName: chosenName,
      command: cmdLine,
    }

    const { executable, spawnArgs } = resolveWindowsCmdWrapper(command, args, hostEnv, platform)
    const child = spawn(executable, spawnArgs, {
      cwd: resolvedRepoDir,
      env,
      detached: platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const entry: ManagedDevServerEntry = {
      status: startingStatus,
      child,
      sandboxTempDir,
      abortController,
      manualStop: false,
    }
    this.entries.set(input.projectId, entry)

    return await new Promise<RepoDevServerStatus>((resolveStart) => {
      let settled = false
      let startResolved = false
      let outputBuffer = ''
      let stderrTail = ''

      const finishStart = (status: RepoDevServerStatus) => {
        if (startResolved) return
        startResolved = true
        entry.resolveEarlyStop = undefined
        resolveStart(status)
      }
      entry.resolveEarlyStop = finishStart

      const startupTimer = setTimeout(() => {
        if (settled) return
        settled = true
        entry.manualStop = true
        killProcessTree(child, platform)
        this.cleanupEntryResources(entry)
        const timeoutStatus: RepoDevServerStatus = {
          projectId: input.projectId,
          status: 'error',
          scriptName: chosenName,
          command: cmdLine,
          error: `Dev server timed out after ${this.startupTimeoutMs}ms without reporting a loopback URL`,
        }
        entry.status = timeoutStatus
        finishStart(timeoutStatus)
      }, this.startupTimeoutMs)

      const onOutputChunk = (chunk: Buffer, isStderr: boolean) => {
        const text = stripAnsi(chunk.toString('utf8'))
        if (isStderr) {
          stderrTail = (stderrTail + text).slice(-1000)
        }
        if (settled) return
        outputBuffer = (outputBuffer + text).slice(-8192)
        const match = LOOPBACK_URL_REGEX.exec(outputBuffer)
        if (!match) return

        const candidateOrigin = match[1]
        let validatedUrl: URL
        try {
          validatedUrl = assertLoopbackUpstreamUrl(candidateOrigin)
        } catch (err) {
          settled = true
          clearTimeout(startupTimer)
          entry.manualStop = true
          killProcessTree(child, platform)
          this.cleanupEntryResources(entry)
          const errStatus: RepoDevServerStatus = {
            projectId: input.projectId,
            status: 'error',
            scriptName: chosenName,
            command: cmdLine,
            error: err instanceof Error ? err.message : String(err),
            errorCode: ERROR_CODES.SECURITY_VIOLATION,
          }
          entry.status = errStatus
          finishStart(errStatus)
          return
        }

        settled = true
        clearTimeout(startupTimer)
        void waitForLoopbackTcpReady(validatedUrl, 4000, abortController.signal)
          .then(() => {
            if (entry.manualStop || this.entries.get(input.projectId) !== entry) {
              finishStart({
                projectId: input.projectId,
                status: 'stopped',
                scriptName: chosenName,
                command: cmdLine,
              })
              return
            }
            const proxyPath = previewServer.registerRepoProxy(input.projectId, validatedUrl.origin)
            const runningStatus: RepoDevServerStatus = {
              projectId: input.projectId,
              status: 'running',
              scriptName: chosenName,
              command: cmdLine,
              targetUrl: validatedUrl.origin,
              proxyPath,
              pid: child.pid,
            }
            entry.status = runningStatus
            finishStart(runningStatus)
          })
          .catch((err) => {
            if (entry.manualStop || this.entries.get(input.projectId) !== entry) {
              finishStart({
                projectId: input.projectId,
                status: 'stopped',
                scriptName: chosenName,
                command: cmdLine,
              })
              return
            }
            const errStatus: RepoDevServerStatus = {
              projectId: input.projectId,
              status: 'error',
              scriptName: chosenName,
              command: cmdLine,
              error: err instanceof Error ? err.message : String(err),
            }
            entry.status = errStatus
            finishStart(errStatus)
          })
      }

      child.stdout?.on('data', (chunk: Buffer) => onOutputChunk(chunk, false))
      child.stderr?.on('data', (chunk: Buffer) => onOutputChunk(chunk, true))

      child.on('error', (err) => {
        clearTimeout(startupTimer)
        this.cleanupEntryResources(entry)
        previewServer.unregisterRepoProxy(input.projectId)
        const errStatus: RepoDevServerStatus = {
          projectId: input.projectId,
          status: 'error',
          scriptName: chosenName,
          command: cmdLine,
          error: err.message,
        }
        entry.status = errStatus
        if (!settled) {
          settled = true
          finishStart(errStatus)
        }
      })

      child.on('close', (code) => {
        clearTimeout(startupTimer)
        this.cleanupEntryResources(entry)
        previewServer.unregisterRepoProxy(input.projectId)
        if (!settled) {
          settled = true
          const exitStatus: RepoDevServerStatus = entry.manualStop
            ? {
                projectId: input.projectId,
                status: 'stopped',
                scriptName: chosenName,
                command: cmdLine,
              }
            : {
                projectId: input.projectId,
                status: 'error',
                scriptName: chosenName,
                command: cmdLine,
                error: stderrTail.trim() || `Dev server exited prematurely with code ${code ?? 'null'}`,
              }
          entry.status = exitStatus
          finishStart(exitStatus)
          return
        }
        if (entry.manualStop) {
          entry.status = {
            projectId: input.projectId,
            status: 'stopped',
            scriptName: chosenName,
            command: cmdLine,
          }
        } else if (entry.status.status === 'running') {
          entry.status = {
            projectId: input.projectId,
            status: code === 0 ? 'stopped' : 'error',
            scriptName: chosenName,
            command: cmdLine,
            ...(code && code !== 0 ? { error: `Process exited with code ${code}` } : {}),
          }
        }
      })
    })
  }

  private cancelPendingApprovalIfAny(entry: ManagedDevServerEntry): void {
    const pendingRunId = entry.pendingRunId
    if (!pendingRunId) return
    entry.pendingRunId = undefined
    this.options.approvalManager.cancelRunPermissions(pendingRunId)
    this.options.approvalManager.emitCancelled(
      pendingRunId,
      '已取消仓库开发服务 L2 审批',
      'Cancelled repository dev server L2 approval',
    )
  }

  async stopDevServer(projectId: string): Promise<RepoDevServerStatus> {
    const entry = this.entries.get(projectId)
    this.options.previewServer.unregisterRepoProxy(projectId)
    if (!entry) {
      return { projectId, status: 'stopped' }
    }

    entry.manualStop = true
    this.cancelPendingApprovalIfAny(entry)
    entry.abortController?.abort()

    const child = entry.child
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolveStop) => {
        const timer = setTimeout(resolveStop, 250)
        child.once('close', () => {
          clearTimeout(timer)
          resolveStop()
        })
        killProcessTree(child, this.options.platform)
      })
    }

    this.cleanupEntryResources(entry)
    const stoppedStatus: RepoDevServerStatus = {
      projectId,
      status: 'stopped',
      scriptName: entry.status.scriptName,
      command: entry.status.command,
    }
    entry.status = stoppedStatus
    entry.child = undefined
    entry.resolveEarlyStop?.(stoppedStatus)
    return stoppedStatus
  }

  stopAllExcept(activeProjectId: string): void {
    for (const [projId] of this.entries) {
      if (projId !== activeProjectId) {
        this.terminateEntrySync(projId)
      }
    }
  }

  stopAll(): void {
    for (const [projId] of this.entries) {
      this.terminateEntrySync(projId)
    }
  }

  private terminateEntrySync(projectId: string): void {
    const entry = this.entries.get(projectId)
    this.options.previewServer.unregisterRepoProxy(projectId)
    if (!entry) return
    entry.manualStop = true
    this.cancelPendingApprovalIfAny(entry)
    entry.abortController?.abort()
    if (entry.child) {
      killProcessTree(entry.child, this.options.platform)
      entry.child = undefined
    }
    this.cleanupEntryResources(entry)
    const stoppedStatus: RepoDevServerStatus = {
      projectId,
      status: 'stopped',
      scriptName: entry.status.scriptName,
      command: entry.status.command,
    }
    entry.status = stoppedStatus
    entry.resolveEarlyStop?.(stoppedStatus)
  }

  private cleanupEntryResources(entry: ManagedDevServerEntry): void {
    if (entry.sandboxTempDir) {
      try {
        rmSync(entry.sandboxTempDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup failure
      }
      entry.sandboxTempDir = undefined
    }
  }
}
