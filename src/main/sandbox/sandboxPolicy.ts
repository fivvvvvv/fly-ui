import { existsSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { PermissionOperationKind, SandboxTier } from '@shared/types/domain'

export type PolicyDecisionKind = 'allow' | 'prompt' | 'hard-block'

export interface SandboxPolicyEvaluation {
  tier: SandboxTier
  decision: PolicyDecisionKind
  operationKind: PermissionOperationKind
  target: string
  sessionScopeKey: string
  code?: string
  reason: string
  reasonEn: string
}

export interface SandboxPolicyOptions {
  projectDir: string
  skillDir?: string | null
  userDataPath?: string
  homeDir?: string
  platform?: string
  trustMode?: boolean
  allowedDomains?: string[]
  hostEnv?: NodeJS.ProcessEnv
}

export interface SanitizedEnvOptions {
  projectDir: string
  skillDir?: string | null
  sandboxTempDir?: string
  managedRuntimeBinDir?: string
  extraBinDirs?: string[]
  platform?: string
  hostEnv?: NodeJS.ProcessEnv
  electronRunAsNode?: boolean
}

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'uv', 'npx', 'bunx'])
const PACKAGE_INSTALL_SUBCOMMANDS = new Set(['install', 'i', 'add', 'ci', 'dlx', 'exec'])

const SENSITIVE_COMMAND_MARKERS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.npmrc',
  '.kube',
  '.netrc',
  '.git-credentials',
  '.pypirc',
  'keychains',
  'keyrings',
  'app.db',
]

/**
 * Resolve symlinks safely even when the target leaf file does not exist yet.
 */
export function resolveRealOrNormalizedPath(rawPath: string): string {
  const abs = resolve(rawPath)
  const pendingSegments: string[] = []
  let current = abs

  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) {
      return abs
    }
    pendingSegments.unshift(basename(current))
    current = parent
  }

  let realBase: string
  try {
    realBase = realpathSync(current)
  } catch {
    realBase = current
  }
  return pendingSegments.length > 0 ? join(realBase, ...pendingSegments) : realBase
}

export function isPathWithin(
  targetPath: string,
  parentDir: string,
  platform: string = process.platform,
): boolean {
  const resolvedTarget = resolveRealOrNormalizedPath(targetPath)
  const resolvedParent = resolveRealOrNormalizedPath(parentDir)
  const cmpTarget = platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget
  const cmpParent = platform === 'win32' ? resolvedParent.toLowerCase() : resolvedParent
  const rel = relative(cmpParent, cmpTarget)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Construct a strict minimal allowlist environment for child processes.
 * Host API keys, cloud tokens, and user secrets are 100% excluded by construction.
 */
export function buildSanitizedEnv(options: SanitizedEnvOptions): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform
  const hostEnv = options.hostEnv ?? process.env
  const sandboxTemp = resolveRealOrNormalizedPath(
    options.sandboxTempDir ?? join(tmpdir(), 'fly-ui-sandbox-tmp'),
  )
  const resolvedProject = resolveRealOrNormalizedPath(options.projectDir)

  const pathEntries: string[] = []
  if (options.managedRuntimeBinDir) {
    pathEntries.push(resolveRealOrNormalizedPath(options.managedRuntimeBinDir))
  }
  if (options.extraBinDirs) {
    for (const dir of options.extraBinDirs) {
      const resolvedDir = resolveRealOrNormalizedPath(dir)
      if (!pathEntries.includes(resolvedDir)) {
        pathEntries.push(resolvedDir)
      }
    }
  }
  if (platform === 'win32') {
    const sysRoot = hostEnv.SYSTEMROOT || hostEnv.SystemRoot || 'C:\\Windows'
    pathEntries.push(join(sysRoot, 'System32'), sysRoot)
  } else {
    pathEntries.push('/usr/local/bin', '/usr/bin', '/bin')
  }

  const sanitized: NodeJS.ProcessEnv = {
    PATH: pathEntries.join(delimiter),
    HOME: sandboxTemp,
    TMPDIR: sandboxTemp,
    TEMP: sandboxTemp,
    TMP: sandboxTemp,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    FLY_UI_PROJECT_DIR: resolvedProject,
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
  }

  if (options.skillDir) {
    sanitized.FLY_UI_SKILL_DIR = resolveRealOrNormalizedPath(options.skillDir)
  }

  if (options.electronRunAsNode) {
    sanitized.ELECTRON_RUN_AS_NODE = '1'
  }

  if (platform === 'win32') {
    if (hostEnv.SYSTEMROOT || hostEnv.SystemRoot) {
      sanitized.SYSTEMROOT = hostEnv.SYSTEMROOT || hostEnv.SystemRoot
    }
    if (hostEnv.COMSPEC || hostEnv.ComSpec) {
      sanitized.COMSPEC = hostEnv.COMSPEC || hostEnv.ComSpec
    }
    if (hostEnv.PATHEXT) {
      sanitized.PATHEXT = hostEnv.PATHEXT
    }
  }

  return sanitized
}

export class SandboxPolicyEngine {
  private readonly projectDir: string
  private readonly skillDir: string | null
  private readonly userDataPath: string | null
  private readonly homeDir: string
  private readonly platform: string
  private readonly trustMode: boolean
  private readonly allowedDomains: Set<string>
  private readonly sensitiveDirs: string[]
  private readonly sensitiveFiles: string[]

  constructor(options: SandboxPolicyOptions) {
    this.platform = options.platform ?? process.platform
    this.projectDir = resolveRealOrNormalizedPath(options.projectDir)
    this.skillDir = options.skillDir ? resolveRealOrNormalizedPath(options.skillDir) : null
    this.userDataPath = options.userDataPath
      ? resolveRealOrNormalizedPath(options.userDataPath)
      : null
    this.homeDir = resolveRealOrNormalizedPath(options.homeDir ?? homedir())
    this.trustMode = Boolean(options.trustMode)
    this.allowedDomains = new Set(
      ['127.0.0.1', 'localhost', ...(options.allowedDomains ?? [])].map((d) => d.toLowerCase()),
    )

    const hostEnv = options.hostEnv ?? process.env
    this.sensitiveDirs = [
      join(this.homeDir, '.ssh'),
      join(this.homeDir, '.gnupg'),
      join(this.homeDir, '.aws'),
      join(this.homeDir, '.kube'),
      join(this.homeDir, 'Library', 'Keychains'),
      join(this.homeDir, '.local', 'share', 'keyrings'),
      join(this.homeDir, '.pki'),
      '/Library/Keychains',
      join(this.homeDir, 'AppData', 'Roaming', 'Microsoft', 'Protect'),
      join(this.homeDir, 'AppData', 'Local', 'Microsoft', 'Credentials'),
      join(this.homeDir, 'AppData', 'Local', 'Microsoft', 'Vault'),
    ]
    if (hostEnv.APPDATA) {
      this.sensitiveDirs.push(join(hostEnv.APPDATA, 'Microsoft', 'Protect'))
    }
    if (hostEnv.LOCALAPPDATA) {
      this.sensitiveDirs.push(
        join(hostEnv.LOCALAPPDATA, 'Microsoft', 'Credentials'),
        join(hostEnv.LOCALAPPDATA, 'Microsoft', 'Vault'),
      )
    }

    this.sensitiveFiles = [
      join(this.homeDir, '.npmrc'),
      join(this.homeDir, '.netrc'),
      join(this.homeDir, '.git-credentials'),
      join(this.homeDir, '.pypirc'),
      join(this.homeDir, '.docker', 'config.json'),
    ]
  }

  private isSensitivePath(rawTarget: string): boolean {
    const expanded = rawTarget.startsWith('~/')
      ? join(this.homeDir, rawTarget.slice(2))
      : rawTarget
    const resolvedTarget = resolveRealOrNormalizedPath(expanded)
    const cmpTarget = this.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget

    for (const dir of this.sensitiveDirs) {
      if (isPathWithin(resolvedTarget, dir, this.platform)) {
        return true
      }
    }

    for (const file of this.sensitiveFiles) {
      const resolvedFile = resolveRealOrNormalizedPath(file)
      const cmpFile = this.platform === 'win32' ? resolvedFile.toLowerCase() : resolvedFile
      if (cmpTarget === cmpFile) {
        return true
      }
    }

    if (this.userDataPath) {
      const parent = dirname(resolvedTarget)
      const base = basename(resolvedTarget)
      const cmpParent = this.platform === 'win32' ? parent.toLowerCase() : parent
      const cmpUserData =
        this.platform === 'win32' ? this.userDataPath.toLowerCase() : this.userDataPath
      const cmpBase = base.toLowerCase()
      if (
        cmpParent === cmpUserData &&
        (cmpBase.startsWith('app.db') || cmpBase.startsWith('secrets'))
      ) {
        return true
      }
    }

    return false
  }

  private makeHardBlock(operationKind: PermissionOperationKind, target: string): SandboxPolicyEvaluation {
    return {
      tier: 'L2',
      decision: 'hard-block',
      operationKind,
      target,
      sessionScopeKey: `hard-block:${operationKind}`,
      code: ERROR_CODES.SECURITY_VIOLATION,
      reason: `安全底线阻断：禁止访问系统敏感凭据或应用数据库 (${target})`,
      reasonEn: `Hard security floor blocked access to sensitive credentials or app database (${target})`,
    }
  }

  evaluatePathAccess(input: {
    targetPath: string
    mode: 'read' | 'write'
  }): SandboxPolicyEvaluation {
    const resolvedTarget = resolveRealOrNormalizedPath(input.targetPath)

    if (this.isSensitivePath(input.targetPath) || this.isSensitivePath(resolvedTarget)) {
      return this.makeHardBlock('path_access', resolvedTarget)
    }

    if (isPathWithin(resolvedTarget, this.projectDir, this.platform)) {
      return {
        tier: 'L0',
        decision: 'allow',
        operationKind: 'path_access',
        target: resolvedTarget,
        sessionScopeKey: `path:${this.projectDir}`,
        reason: '项目工作区目录内读写（L0 静默放行）',
        reasonEn: 'Read/write inside active project directory (L0 silent allow)',
      }
    }

    if (
      input.mode === 'read' &&
      this.skillDir &&
      isPathWithin(resolvedTarget, this.skillDir, this.platform)
    ) {
      return {
        tier: 'L0',
        decision: 'allow',
        operationKind: 'path_access',
        target: resolvedTarget,
        sessionScopeKey: `path:${this.skillDir}`,
        reason: '当前激活 Design Skill 目录内只读（L0 静默放行）',
        reasonEn: 'Read inside active Design Skill directory (L0 silent allow)',
      }
    }

    return {
      tier: 'L2',
      decision: this.trustMode ? 'allow' : 'prompt',
      operationKind: 'path_access',
      target: resolvedTarget,
      sessionScopeKey: `path_access:${input.mode}:${dirname(resolvedTarget)}`,
      reason: `越界路径${input.mode === 'write' ? '写入' : '读取'}：${resolvedTarget}`,
      reasonEn: `Outside-boundary path ${input.mode}: ${resolvedTarget}`,
    }
  }

  evaluateScriptExecution(input: { scriptPath: string }): SandboxPolicyEvaluation {
    const resolvedScript = resolveRealOrNormalizedPath(input.scriptPath)

    if (this.isSensitivePath(input.scriptPath) || this.isSensitivePath(resolvedScript)) {
      return this.makeHardBlock('script_exec', resolvedScript)
    }

    if (this.skillDir) {
      const scriptsDir = resolveRealOrNormalizedPath(join(this.skillDir, 'scripts'))
      const cmpScript = this.platform === 'win32' ? resolvedScript.toLowerCase() : resolvedScript
      const cmpScriptsDir = this.platform === 'win32' ? scriptsDir.toLowerCase() : scriptsDir
      if (cmpScript !== cmpScriptsDir && isPathWithin(resolvedScript, scriptsDir, this.platform)) {
        return {
          tier: 'L1',
          decision: 'allow',
          operationKind: 'script_exec',
          target: resolvedScript,
          sessionScopeKey: `script:${scriptsDir}`,
          reason: '当前激活 Design Skill scripts/ 受控脚本（L1 沙箱放行）',
          reasonEn: 'Active Design Skill scripts/ execution (L1 sandboxed allow)',
        }
      }
    }

    return {
      tier: 'L2',
      decision: this.trustMode ? 'allow' : 'prompt',
      operationKind: 'script_exec',
      target: resolvedScript,
      sessionScopeKey: `script_exec:${resolvedScript}`,
      reason: `执行 Design Skill scripts/ 目录外脚本：${resolvedScript}`,
      reasonEn: `Execute script outside active Design Skill scripts/: ${resolvedScript}`,
    }
  }

  evaluateCommand(input: { command: string; args?: string[] }): SandboxPolicyEvaluation {
    const args = input.args ?? []
    const cmdLine = [input.command, ...args].join(' ').trim()

    // Hard floor: block if any token references sensitive paths or credential markers
    for (const token of [input.command, ...args]) {
      if (this.isSensitivePath(token)) {
        return this.makeHardBlock('shell_command', cmdLine)
      }
      const lowerTok = token.toLowerCase()
      if (SENSITIVE_COMMAND_MARKERS.some((marker) => lowerTok.includes(marker))) {
        return this.makeHardBlock('shell_command', cmdLine)
      }
    }

    const baseCmd = basename(input.command).toLowerCase()
    const firstArg = (args[0] ?? '').toLowerCase()

    const isPackageInstall =
      PACKAGE_MANAGERS.has(baseCmd) &&
      (baseCmd === 'npx' ||
        baseCmd === 'bunx' ||
        PACKAGE_INSTALL_SUBCOMMANDS.has(firstArg) ||
        (baseCmd === 'uv' && firstArg === 'pip'))

    const operationKind: PermissionOperationKind = isPackageInstall
      ? 'package_install'
      : 'shell_command'

    return {
      tier: 'L2',
      decision: this.trustMode ? 'allow' : 'prompt',
      operationKind,
      target: cmdLine,
      sessionScopeKey: `${operationKind}:${baseCmd}:${firstArg || 'exec'}`,
      reason: isPackageInstall
        ? `第三方包安装命令请求审批：${cmdLine}`
        : `系统 Shell / 外部命令请求审批：${cmdLine}`,
      reasonEn: isPackageInstall
        ? `Package installation requires approval: ${cmdLine}`
        : `Shell / external command requires approval: ${cmdLine}`,
    }
  }

  evaluateNetworkRequest(input: { url: string }): SandboxPolicyEvaluation {
    let parsed: URL
    try {
      parsed = new URL(input.url)
    } catch {
      return this.makeHardBlock('network_request', input.url)
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return this.makeHardBlock('network_request', input.url)
    }

    const hostname = parsed.hostname.toLowerCase()
    if (this.allowedDomains.has(hostname)) {
      return {
        tier: 'L0',
        decision: 'allow',
        operationKind: 'network_request',
        target: input.url,
        sessionScopeKey: `network:${hostname}`,
        reason: `白名单域名请求放行：${hostname}`,
        reasonEn: `Allowlisted domain request: ${hostname}`,
      }
    }

    return {
      tier: 'L2',
      decision: this.trustMode ? 'allow' : 'prompt',
      operationKind: 'network_request',
      target: input.url,
      sessionScopeKey: `network_request:${hostname}`,
      reason: `非白名单外网请求：${parsed.origin}`,
      reasonEn: `External non-allowlisted network request: ${parsed.origin}`,
    }
  }
}
