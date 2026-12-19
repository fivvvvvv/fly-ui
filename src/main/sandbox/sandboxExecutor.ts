import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ERROR_CODES } from '@shared/constants/workbench'
import type {
  PermissionDecision,
  PermissionPromptRequest,
  SandboxTier,
} from '@shared/types/domain'
import {
  buildSanitizedEnv,
  resolveRealOrNormalizedPath,
  SandboxPolicyEngine,
  type SandboxPolicyEvaluation,
} from './sandboxPolicy'

export const DEFAULT_SANDBOX_TIMEOUT_MS = 15_000
export const DEFAULT_SANDBOX_MAX_OUTPUT_BYTES = 512 * 1024

export type PermissionRequester = (
  request: PermissionPromptRequest,
  signal?: AbortSignal,
) => Promise<PermissionDecision>

export interface SandboxExecutorOptions {
  projectDir: string
  skillDir?: string | null
  userDataPath?: string
  homeDir?: string
  platform?: string
  trustMode?: boolean
  allowedDomains?: string[]
  hostEnv?: NodeJS.ProcessEnv
  managedRuntimeBinDir?: string
  defaultTimeoutMs?: number
  maxOutputBytes?: number
  requestPermission?: PermissionRequester
}

export interface ExecuteScriptInput {
  runtimeExecutable: string
  scriptPath: string
  args?: string[]
  runId: string
  timeoutMs?: number
  maxOutputBytes?: number
  signal?: AbortSignal
  onStdoutChunk?: (chunk: string) => void
  onStderrChunk?: (chunk: string) => void
}

export interface ExecuteCommandInput {
  command: string
  args?: string[]
  runId: string
  timeoutMs?: number
  maxOutputBytes?: number
  signal?: AbortSignal
  onStdoutChunk?: (chunk: string) => void
  onStderrChunk?: (chunk: string) => void
}

export interface SandboxExecutionResult {
  ok: boolean
  tier: SandboxTier
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  stdout: string
  stderr: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
  timedOut: boolean
  aborted: boolean
  denied: boolean
  durationMs: number
}

export function killProcessTree(child: ChildProcess, platform: string): void {
  const pid = child.pid
  if (!pid) return

  if (platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch {
      // fallback below
    }
    try {
      child.kill('SIGKILL')
    } catch {
      // already exited
    }
    return
  }

  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // process group may already be gone
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // process already gone
  }
}

export class SandboxExecutor {
  private readonly options: SandboxExecutorOptions
  private readonly policy: SandboxPolicyEngine
  private readonly platform: string
  private readonly defaultTimeoutMs: number
  private readonly maxOutputBytes: number

  constructor(options: SandboxExecutorOptions) {
    this.options = options
    this.platform = options.platform ?? process.platform
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_SANDBOX_TIMEOUT_MS
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_SANDBOX_MAX_OUTPUT_BYTES
    this.policy = new SandboxPolicyEngine({
      projectDir: options.projectDir,
      skillDir: options.skillDir,
      userDataPath: options.userDataPath,
      homeDir: options.homeDir,
      platform: this.platform,
      trustMode: options.trustMode,
      allowedDomains: options.allowedDomains,
      hostEnv: options.hostEnv,
    })
  }

  get policyEngine(): SandboxPolicyEngine {
    return this.policy
  }

  private async authorizeEvaluation(
    evaluation: SandboxPolicyEvaluation,
    runId: string,
    commandLabel: string | undefined,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (evaluation.decision === 'hard-block') {
      throw new Error(`${evaluation.code ?? ERROR_CODES.SECURITY_VIOLATION}: ${evaluation.reasonEn}`)
    }
    if (evaluation.decision === 'allow') {
      return true
    }

    if (!this.options.requestPermission) {
      return false
    }

    const request: PermissionPromptRequest = {
      requestId: `perm-${randomUUID().slice(0, 8)}`,
      runId,
      tier: 'L2',
      operationKind: evaluation.operationKind,
      target: evaluation.target,
      ...(commandLabel ? { command: commandLabel } : {}),
      reason: evaluation.reason,
      reasonEn: evaluation.reasonEn,
      sessionScopeKey: evaluation.sessionScopeKey,
      createdAt: new Date().toISOString(),
    }

    const decision = await this.options.requestPermission(request, signal)
    return decision === 'allow-once' || decision === 'allow-session'
  }

  async executeScript(input: ExecuteScriptInput): Promise<SandboxExecutionResult> {
    const args = input.args ?? []
    const evaluation = this.policy.evaluateScriptExecution({ scriptPath: input.scriptPath })
    const cmdLabel = [input.runtimeExecutable, input.scriptPath, ...args].join(' ')
    const allowed = await this.authorizeEvaluation(evaluation, input.runId, cmdLabel, input.signal)
    if (!allowed) {
      return this.makeDeniedResult(evaluation.tier, Boolean(input.signal?.aborted))
    }

    return this.runProcess({
      executable: input.runtimeExecutable,
      args: [resolveRealOrNormalizedPath(input.scriptPath), ...args],
      tier: evaluation.tier,
      timeoutMs: input.timeoutMs ?? this.defaultTimeoutMs,
      maxOutputBytes: input.maxOutputBytes ?? this.maxOutputBytes,
      signal: input.signal,
      onStdoutChunk: input.onStdoutChunk,
      onStderrChunk: input.onStderrChunk,
    })
  }

  async executeCommand(input: ExecuteCommandInput): Promise<SandboxExecutionResult> {
    const args = input.args ?? []
    const evaluation = this.policy.evaluateCommand({ command: input.command, args })
    const cmdLabel = [input.command, ...args].join(' ')
    const allowed = await this.authorizeEvaluation(evaluation, input.runId, cmdLabel, input.signal)
    if (!allowed) {
      return this.makeDeniedResult(evaluation.tier, Boolean(input.signal?.aborted))
    }

    return this.runProcess({
      executable: input.command,
      args,
      tier: evaluation.tier,
      timeoutMs: input.timeoutMs ?? this.defaultTimeoutMs,
      maxOutputBytes: input.maxOutputBytes ?? this.maxOutputBytes,
      signal: input.signal,
      onStdoutChunk: input.onStdoutChunk,
      onStderrChunk: input.onStderrChunk,
    })
  }

  private makeDeniedResult(tier: SandboxTier, aborted: boolean): SandboxExecutionResult {
    return {
      ok: false,
      tier,
      exitCode: null,
      signalCode: null,
      stdout: '',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      timedOut: false,
      aborted,
      denied: true,
      durationMs: 0,
    }
  }

  private runProcess(params: {
    executable: string
    args: string[]
    tier: SandboxTier
    timeoutMs: number
    maxOutputBytes: number
    signal?: AbortSignal
    onStdoutChunk?: (chunk: string) => void
    onStderrChunk?: (chunk: string) => void
  }): Promise<SandboxExecutionResult> {
    const startMs = Date.now()
    if (params.signal?.aborted) {
      return Promise.resolve({
        ok: false,
        tier: params.tier,
        exitCode: null,
        signalCode: null,
        stdout: '',
        stderr: '',
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false,
        aborted: true,
        denied: false,
        durationMs: 0,
      })
    }

    const sandboxTempDir = mkdtempSync(join(tmpdir(), 'fly-ui-sbx-'))
    const lockedCwd = resolveRealOrNormalizedPath(this.options.projectDir)
    const env = buildSanitizedEnv({
      projectDir: this.options.projectDir,
      skillDir: this.options.skillDir,
      sandboxTempDir,
      managedRuntimeBinDir: this.options.managedRuntimeBinDir,
      platform: this.platform,
      hostEnv: this.options.hostEnv,
      electronRunAsNode:
        params.executable === process.execPath &&
        Boolean(process.versions.electron || this.options.hostEnv?.ELECTRON_RUN_AS_NODE === '1'),
    })

    return new Promise((resolvePromise) => {
      let settled = false
      let timedOut = false
      let aborted = false
      let stdoutBytes = 0
      let stderrBytes = 0
      let rawStdoutBytes = 0
      let rawStderrBytes = 0
      let stdoutTruncated = false
      let stderrTruncated = false
      const stdoutChunks: Buffer[] = []
      const stderrChunks: Buffer[] = []
      const floodKillLimit = params.maxOutputBytes * 8
      let timeoutTimer: NodeJS.Timeout | null = null
      let onAbort: (() => void) | null = null

      const cleanup = () => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer)
          timeoutTimer = null
        }
        if (params.signal && onAbort) {
          params.signal.removeEventListener('abort', onAbort)
        }
        try {
          rmSync(sandboxTempDir, { recursive: true, force: true })
        } catch {
          // ignore cleanup failure
        }
      }

      const finish = (exitCode: number | null, signalCode: NodeJS.Signals | null) => {
        if (settled) return
        settled = true
        cleanup()
        const durationMs = Date.now() - startMs
        const ok = !timedOut && !aborted && exitCode === 0
        resolvePromise({
          ok,
          tier: params.tier,
          exitCode,
          signalCode,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          stdoutTruncated,
          stderrTruncated,
          timedOut,
          aborted,
          denied: false,
          durationMs,
        })
      }

      let child: ChildProcess
      try {
        child = spawn(params.executable, params.args, {
          cwd: lockedCwd,
          env,
          detached: this.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        stderrChunks.push(Buffer.from(msg, 'utf8'))
        finish(1, null)
        return
      }

      onAbort = () => {
        aborted = true
        killProcessTree(child, this.platform)
      }

      if (params.signal) {
        params.signal.addEventListener('abort', onAbort, { once: true })
      }

      timeoutTimer = setTimeout(() => {
        timedOut = true
        killProcessTree(child, this.platform)
      }, params.timeoutMs)

      child.stdout?.on('data', (chunk: Buffer) => {
        params.onStdoutChunk?.(chunk.toString('utf8'))
        rawStdoutBytes += chunk.length
        const remaining = params.maxOutputBytes - stdoutBytes
        if (remaining > 0) {
          const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining)
          stdoutChunks.push(slice)
          stdoutBytes += slice.length
          if (chunk.length > remaining) {
            stdoutTruncated = true
          }
        } else {
          stdoutTruncated = true
        }
        if (rawStdoutBytes > floodKillLimit) {
          killProcessTree(child, this.platform)
        }
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        params.onStderrChunk?.(chunk.toString('utf8'))
        rawStderrBytes += chunk.length
        const remaining = params.maxOutputBytes - stderrBytes
        if (remaining > 0) {
          const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining)
          stderrChunks.push(slice)
          stderrBytes += slice.length
          if (chunk.length > remaining) {
            stderrTruncated = true
          }
        } else {
          stderrTruncated = true
        }
        if (rawStderrBytes > floodKillLimit) {
          killProcessTree(child, this.platform)
        }
      })

      child.on('error', (err) => {
        if (!stderrTruncated) {
          const errBuf = Buffer.from(err.message, 'utf8')
          const remaining = params.maxOutputBytes - stderrBytes
          if (remaining > 0) {
            stderrChunks.push(errBuf.subarray(0, remaining))
            stderrBytes += Math.min(errBuf.length, remaining)
          }
        }
        finish(null, null)
      })

      child.on('close', (code, signalCode) => {
        finish(code, signalCode)
      })
    })
  }
}
