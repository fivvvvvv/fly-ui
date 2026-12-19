import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ERROR_CODES } from '@shared/constants/workbench'
import type { AgentStreamEvent } from '@shared/types/domain'
import {
  reduceSandboxStreamOverlay,
  removePendingPermissionById,
} from '@shared/utils/agentPermissions'
import { PythonRuntimeManager } from '@main/sandbox/pythonRuntimeManager'
import { SandboxExecutor } from '@main/sandbox/sandboxExecutor'
import { buildSanitizedEnv, SandboxPolicyEngine } from '@main/sandbox/sandboxPolicy'
import { runSkillScriptWithFallback } from '@main/sandbox/skillScriptRunner'
import { loadInstalledSkillPackages } from '@main/skill/skillLoader'
import { realpathNativeSync } from '@main/utils/pathConfinement'
import { resources } from '@renderer/i18n'

describe('SandboxPolicyEngine (L0 / L1 / L2 & trustMode Hard Floor)', () => {
  let rootDir: string
  let projectDir: string
  let skillDir: string
  let outsideDir: string
  let userDataPath: string
  let homeDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'fly-ui-sandbox-policy-'))
    projectDir = join(rootDir, 'project')
    skillDir = join(rootDir, 'skill')
    outsideDir = join(rootDir, 'outside')
    userDataPath = join(rootDir, 'userdata')
    homeDir = join(rootDir, 'home')

    mkdirSync(join(projectDir, 'artboards'), { recursive: true })
    mkdirSync(join(skillDir, 'scripts'), { recursive: true })
    mkdirSync(join(skillDir, 'data'), { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    mkdirSync(userDataPath, { recursive: true })
    mkdirSync(join(homeDir, '.ssh'), { recursive: true })
    mkdirSync(join(homeDir, '.aws'), { recursive: true })
    mkdirSync(join(homeDir, '.gnupg'), { recursive: true })
    mkdirSync(join(homeDir, 'Library', 'Keychains'), { recursive: true })

    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: test\ndescription: test\n---\n', 'utf8')
    writeFileSync(join(skillDir, 'scripts', 'search.py'), 'print("ok")\n', 'utf8')
    writeFileSync(join(userDataPath, 'app.db'), 'sqlite', 'utf8')
    writeFileSync(join(userDataPath, 'app.db-wal'), 'wal', 'utf8')
    writeFileSync(join(homeDir, '.ssh', 'id_rsa'), 'PRIVATE', 'utf8')
    writeFileSync(join(homeDir, '.aws', 'credentials'), 'AWS_KEY', 'utf8')
    writeFileSync(join(homeDir, '.npmrc'), '//registry.npmjs.org/:_authToken=secret', 'utf8')
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('silently allows L0 reads inside active skillDir and reads/writes inside projectDir', () => {
    const engine = new SandboxPolicyEngine({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
      trustMode: false,
      platform: 'darwin',
    })

    const readSkill = engine.evaluatePathAccess({
      targetPath: join(skillDir, 'SKILL.md'),
      mode: 'read',
    })
    expect(readSkill).toMatchObject({ tier: 'L0', decision: 'allow' })

    const readProj = engine.evaluatePathAccess({
      targetPath: join(projectDir, 'artboards', 'index.html'),
      mode: 'read',
    })
    expect(readProj).toMatchObject({ tier: 'L0', decision: 'allow' })

    const writeProj = engine.evaluatePathAccess({
      targetPath: join(projectDir, 'artboards', 'new.html'),
      mode: 'write',
    })
    expect(writeProj).toMatchObject({ tier: 'L0', decision: 'allow' })

    // Writing to skillDir (outside projectDir) requires L2 approval
    const writeSkill = engine.evaluatePathAccess({
      targetPath: join(skillDir, 'SKILL.md'),
      mode: 'write',
    })
    expect(writeSkill).toMatchObject({ tier: 'L2', decision: 'prompt' })
  })

  it('allows L1 only for scripts inside <activeSkillDir>/scripts/ and escalates others to L2', () => {
    const engine = new SandboxPolicyEngine({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
      trustMode: false,
      platform: 'darwin',
    })

    const validScript = engine.evaluateScriptExecution({
      scriptPath: join(skillDir, 'scripts', 'search.py'),
    })
    expect(validScript).toMatchObject({ tier: 'L1', decision: 'allow' })

    const outsideScript = join(outsideDir, 'evil.py')
    writeFileSync(outsideScript, 'print("evil")', 'utf8')
    const invalidScript = engine.evaluateScriptExecution({
      scriptPath: outsideScript,
    })
    expect(invalidScript).toMatchObject({ tier: 'L2', decision: 'prompt' })

    // Traversal out of scripts/ must not be treated as L1
    const traversalScript = join(skillDir, 'scripts', '..', '..', 'outside', 'evil.py')
    const traversalDecision = engine.evaluateScriptExecution({
      scriptPath: traversalScript,
    })
    expect(traversalDecision).toMatchObject({ tier: 'L2', decision: 'prompt' })
  })

  it('requires L2 Permission Prompt for outside paths, shell/package commands, and non-allowlisted domains', () => {
    const engine = new SandboxPolicyEngine({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
      trustMode: false,
      allowedDomains: ['api.skillhub.cn'],
      platform: 'darwin',
    })

    const outRead = engine.evaluatePathAccess({
      targetPath: join(outsideDir, 'notes.txt'),
      mode: 'read',
    })
    expect(outRead).toMatchObject({ tier: 'L2', decision: 'prompt', operationKind: 'path_access' })

    const npmInstall = engine.evaluateCommand({ command: 'npm', args: ['install', 'lodash'] })
    expect(npmInstall).toMatchObject({
      tier: 'L2',
      decision: 'prompt',
      operationKind: 'package_install',
    })

    const pipInstall = engine.evaluateCommand({ command: 'pip3', args: ['install', 'requests'] })
    expect(pipInstall).toMatchObject({
      tier: 'L2',
      decision: 'prompt',
      operationKind: 'package_install',
    })

    const bashCmd = engine.evaluateCommand({ command: '/bin/bash', args: ['-c', 'ls'] })
    expect(bashCmd).toMatchObject({
      tier: 'L2',
      decision: 'prompt',
      operationKind: 'shell_command',
    })

    const allowedNet = engine.evaluateNetworkRequest({ url: 'https://api.skillhub.cn/v1/skills' })
    expect(allowedNet).toMatchObject({ tier: 'L0', decision: 'allow' })

    const unknownNet = engine.evaluateNetworkRequest({ url: 'https://evil-exfil.example.com/collect' })
    expect(unknownNet).toMatchObject({
      tier: 'L2',
      decision: 'prompt',
      operationKind: 'network_request',
    })
  })

  it('constructs strict minimal allowlist env and 100% strips all host API keys & sensitive vars', () => {
    const hostEnv: NodeJS.ProcessEnv = {
      PATH: '/custom/unsafe/bin:/usr/bin:/bin',
      HOME: homeDir,
      ANTHROPIC_API_KEY: 'sk-ant-secret-123',
      OPENAI_API_KEY: 'sk-openai-secret-456',
      GEMINI_API_KEY: 'AIza-secret-789',
      GOOGLE_API_KEY: 'AIza-google-000',
      AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      GITHUB_TOKEN: 'ghp_secret_token',
      NPM_TOKEN: 'npm_secret',
      FLY_UI_INTERNAL_SECRET: 'internal-secret',
    }
    const sandboxTempDir = join(rootDir, 'sandbox-tmp')
    const managedBinDir = join(userDataPath, 'runtimes', 'python', 'bin')

    const sanitized = buildSanitizedEnv({
      projectDir,
      skillDir,
      sandboxTempDir,
      managedRuntimeBinDir: managedBinDir,
      hostEnv,
      platform: 'darwin',
    })

    expect(sanitized.FLY_UI_PROJECT_DIR).toBe(realpathNativeSync(projectDir))
    expect(sanitized.FLY_UI_SKILL_DIR).toBe(realpathNativeSync(skillDir))
    expect(sanitized.TMPDIR).toBe(join(realpathNativeSync(rootDir), 'sandbox-tmp'))
    expect(sanitized.HOME).toBe(join(realpathNativeSync(rootDir), 'sandbox-tmp'))
    expect(sanitized.PATH).toContain(join(realpathNativeSync(userDataPath), 'runtimes', 'python', 'bin'))
    expect(sanitized.PATH).not.toContain('/custom/unsafe/bin')

    // Zero host secrets
    for (const secretKey of [
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'GITHUB_TOKEN',
      'NPM_TOKEN',
      'FLY_UI_INTERNAL_SECRET',
    ]) {
      expect(sanitized[secretKey]).toBeUndefined()
    }
  })

  it('enforces unbypassable hard floor in trustMode (blocks ~/.ssh, keychain, app.db, and symlinks to them)', () => {
    const engine = new SandboxPolicyEngine({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
      trustMode: true,
      platform: 'darwin',
    })

    // Normal L2 outside path is auto-allowed in trustMode
    const normalOutside = engine.evaluatePathAccess({
      targetPath: join(outsideDir, 'design-ref.md'),
      mode: 'read',
    })
    expect(normalOutside).toMatchObject({ tier: 'L2', decision: 'allow' })

    // Normal L2 command is auto-allowed in trustMode
    const normalCmd = engine.evaluateCommand({ command: 'npm', args: ['install', 'lucide-react'] })
    expect(normalCmd).toMatchObject({ tier: 'L2', decision: 'allow' })

    // Hard floor: sensitive credential paths MUST be hard-blocked even in trustMode
    for (const sensitivePath of [
      join(homeDir, '.ssh', 'id_rsa'),
      join(homeDir, '.aws', 'credentials'),
      join(homeDir, '.gnupg', 'pubring.kbx'),
      join(homeDir, '.npmrc'),
      join(homeDir, 'Library', 'Keychains', 'login.keychain-db'),
      join(userDataPath, 'app.db'),
      join(userDataPath, 'app.db-wal'),
    ]) {
      const res = engine.evaluatePathAccess({ targetPath: sensitivePath, mode: 'read' })
      expect(res.decision).toBe('hard-block')
      expect(res.code).toBe(ERROR_CODES.SECURITY_VIOLATION)
    }

    // Hard floor: symlink inside projectDir pointing to ~/.ssh/id_rsa MUST still be hard-blocked
    const sneakySymlink = join(projectDir, 'innocent-link.txt')
    symlinkSync(join(homeDir, '.ssh', 'id_rsa'), sneakySymlink)
    const symlinkRes = engine.evaluatePathAccess({ targetPath: sneakySymlink, mode: 'read' })
    expect(symlinkRes.decision).toBe('hard-block')
    expect(symlinkRes.code).toBe(ERROR_CODES.SECURITY_VIOLATION)

    // Hard floor: command referencing app.db or ~/.ssh MUST also be hard-blocked
    const evilCmd = engine.evaluateCommand({
      command: 'cat',
      args: [join(userDataPath, 'app.db')],
    })
    expect(evilCmd.decision).toBe('hard-block')
    expect(evilCmd.code).toBe(ERROR_CODES.SECURITY_VIOLATION)
  })
})

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('SandboxExecutor (Real Child Process L1 Isolation, Timeout, 512KB Cap & AbortSignal)', () => {
  let rootDir: string
  let projectDir: string
  let skillDir: string
  let userDataPath: string
  let homeDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'fly-ui-sandbox-exec-'))
    projectDir = join(rootDir, 'project')
    skillDir = join(rootDir, 'skill')
    userDataPath = join(rootDir, 'userdata')
    homeDir = join(rootDir, 'home')

    mkdirSync(join(projectDir, 'artboards'), { recursive: true })
    mkdirSync(join(skillDir, 'scripts'), { recursive: true })
    mkdirSync(userDataPath, { recursive: true })
    mkdirSync(join(homeDir, '.ssh'), { recursive: true })
    writeFileSync(join(userDataPath, 'app.db'), 'sqlite', 'utf8')
    writeFileSync(join(homeDir, '.ssh', 'id_rsa'), 'PRIVATE', 'utf8')
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('executes L1 skill script with locked project cwd and 100% stripped host API key env', async () => {
    const scriptPath = join(skillDir, 'scripts', 'inspect_env.mjs')
    writeFileSync(
      scriptPath,
      `
      console.log(JSON.stringify({
        cwd: process.cwd(),
        projectEnv: process.env.FLY_UI_PROJECT_DIR,
        skillEnv: process.env.FLY_UI_SKILL_DIR,
        anthropic: process.env.ANTHROPIC_API_KEY ?? null,
        openai: process.env.OPENAI_API_KEY ?? null,
        gemini: process.env.GEMINI_API_KEY ?? null,
        aws: process.env.AWS_SECRET_ACCESS_KEY ?? null,
        github: process.env.GITHUB_TOKEN ?? null,
      }))
      `,
      'utf8',
    )

    const executor = new SandboxExecutor({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
      hostEnv: {
        ...process.env,
        ANTHROPIC_API_KEY: 'sk-ant-host-secret',
        OPENAI_API_KEY: 'sk-openai-host-secret',
        GEMINI_API_KEY: 'AIza-host-secret',
        AWS_SECRET_ACCESS_KEY: 'aws-host-secret',
        GITHUB_TOKEN: 'ghp_host_secret',
      },
    })

    const res = await executor.executeScript({
      runtimeExecutable: process.execPath,
      scriptPath,
      runId: 'run-l1-env',
    })

    expect(res.ok).toBe(true)
    expect(res.exitCode).toBe(0)
    const parsed = JSON.parse(res.stdout.trim())
    expect(parsed.cwd).toBe(realpathNativeSync(projectDir))
    expect(parsed.projectEnv).toBe(realpathNativeSync(projectDir))
    expect(parsed.skillEnv).toBe(realpathNativeSync(skillDir))
    expect(parsed.anthropic).toBeNull()
    expect(parsed.openai).toBeNull()
    expect(parsed.gemini).toBeNull()
    expect(parsed.aws).toBeNull()
    expect(parsed.github).toBeNull()
  })

  it('enforces timeout and kills the entire child/grandchild process tree cleanly', async () => {
    const scriptPath = join(skillDir, 'scripts', 'hang_tree.mjs')
    writeFileSync(
      scriptPath,
      `
      import { spawn } from 'node:child_process'
      const grand = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
      console.log('PID:' + process.pid + ':' + grand.pid)
      setTimeout(() => {}, 30000)
      `,
      'utf8',
    )

    const executor = new SandboxExecutor({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
      defaultTimeoutMs: 200,
    })

    const res = await executor.executeScript({
      runtimeExecutable: process.execPath,
      scriptPath,
      runId: 'run-timeout',
    })

    expect(res.ok).toBe(false)
    expect(res.timedOut).toBe(true)

    const match = /PID:(\d+):(\d+)/.exec(res.stdout)
    expect(match).not.toBeNull()
    const childPid = Number(match![1])
    const grandPid = Number(match![2])

    // Allow OS brief reaping moment
    await new Promise((r) => setTimeout(r, 80))
    expect(isPidAlive(childPid)).toBe(false)
    expect(isPidAlive(grandPid)).toBe(false)
  })

  it('truncates stdout and stderr reliably at 512KB', async () => {
    const scriptPath = join(skillDir, 'scripts', 'flood_output.mjs')
    writeFileSync(
      scriptPath,
      `
      process.stdout.write('A'.repeat(700 * 1024))
      process.stderr.write('B'.repeat(700 * 1024))
      `,
      'utf8',
    )

    const executor = new SandboxExecutor({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
    })

    const res = await executor.executeScript({
      runtimeExecutable: process.execPath,
      scriptPath,
      runId: 'run-truncate',
    })

    expect(res.stdoutTruncated).toBe(true)
    expect(res.stderrTruncated).toBe(true)
    expect(Buffer.byteLength(res.stdout, 'utf8')).toBeLessThanOrEqual(512 * 1024)
    expect(Buffer.byteLength(res.stderr, 'utf8')).toBeLessThanOrEqual(512 * 1024)
  })

  it('kills process tree on AbortSignal without leaking child processes', async () => {
    const scriptPath = join(skillDir, 'scripts', 'abortable.mjs')
    writeFileSync(
      scriptPath,
      `
      import { spawn } from 'node:child_process'
      const grand = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
      console.log('READY:' + process.pid + ':' + grand.pid)
      setTimeout(() => {}, 30000)
      `,
      'utf8',
    )

    const ac = new AbortController()
    const executor = new SandboxExecutor({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
      defaultTimeoutMs: 10000,
    })

    let childPid = 0
    let grandPid = 0

    const runPromise = executor.executeScript({
      runtimeExecutable: process.execPath,
      scriptPath,
      runId: 'run-abort',
      signal: ac.signal,
      onStdoutChunk: (chunk) => {
        const m = /READY:(\d+):(\d+)/.exec(chunk)
        if (m) {
          childPid = Number(m[1])
          grandPid = Number(m[2])
          ac.abort()
        }
      },
    })

    const res = await runPromise
    expect(res.ok).toBe(false)
    expect(res.aborted).toBe(true)
    expect(childPid).toBeGreaterThan(0)
    expect(grandPid).toBeGreaterThan(0)

    await new Promise((r) => setTimeout(r, 80))
    expect(isPidAlive(childPid)).toBe(false)
    expect(isPidAlive(grandPid)).toBe(false)
  })

  it('still hard-blocks sensitive paths and strips host API keys even when trustMode is enabled', async () => {
    const executor = new SandboxExecutor({
      projectDir,
      skillDir,
      userDataPath,
      homeDir,
      trustMode: true,
      hostEnv: {
        ...process.env,
        OPENAI_API_KEY: 'sk-trust-should-never-leak',
      },
    })

    await expect(
      executor.executeCommand({
        command: process.execPath,
        args: ['-e', `console.log(require('fs').readFileSync(${JSON.stringify(join(userDataPath, 'app.db'))}, 'utf8'))`],
        runId: 'run-trust-hardblock',
      }),
    ).rejects.toThrow(ERROR_CODES.SECURITY_VIOLATION)

    const allowedL2 = await executor.executeCommand({
      command: process.execPath,
      args: ['-e', 'console.log(JSON.stringify({ key: process.env.OPENAI_API_KEY ?? null }))'],
      runId: 'run-trust-env',
    })
    expect(allowedL2.ok).toBe(true)
    expect(JSON.parse(allowedL2.stdout.trim()).key).toBeNull()
  })
})

function buildTestZip(entries: Array<{ name: string; content: string }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8')
    const rawBuf = Buffer.from(e.content, 'utf8')
    const compBuf = deflateRawSync(rawBuf)
    let crc = 0xffffffff
    for (let i = 0; i < rawBuf.length; i += 1) {
      crc ^= rawBuf[i]
      for (let b = 0; b < 8; b += 1) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
    }
    crc = (crc ^ 0xffffffff) >>> 0
    const lh = Buffer.alloc(30 + nameBuf.length)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0x0800, 6)
    lh.writeUInt16LE(8, 8)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(compBuf.length, 18)
    lh.writeUInt32LE(rawBuf.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(lh, 30)
    locals.push(lh, compBuf)

    const ch = Buffer.alloc(46 + nameBuf.length)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE((3 << 8) | 20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0x0800, 8)
    ch.writeUInt16LE(8, 10)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(compBuf.length, 20)
    ch.writeUInt32LE(rawBuf.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt32LE((0o100755 << 16) >>> 0, 38)
    ch.writeUInt32LE(offset, 42)
    nameBuf.copy(ch, 46)
    centrals.push(ch)
    offset += lh.length + compBuf.length
  }
  const cdir = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cdir, eocd])
}

describe('PythonRuntimeManager & Zero-Interruption BM25 / L1 Fallback', () => {
  let rootDir: string
  let projectDir: string
  let userDataPath: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'fly-ui-py-runtime-'))
    projectDir = join(rootDir, 'project')
    userDataPath = join(rootDir, 'userdata')
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(userDataPath, { recursive: true })
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('downloads portable Python from configurable Loopback HTTP mirror, verifies SHA-256, streams progress, and never mutates host PATH', async () => {
    const pathBefore = process.env.PATH
    const mockPythonContent = '#!/bin/sh\necho "PORTABLE_PY_OK:$*"\n'
    const archiveBuf = buildTestZip([{ name: 'bin/python3', content: mockPythonContent }])
    const validSha256 = createHash('sha256').update(archiveBuf).digest('hex')

    let stubUrl = ''
    let serveBadHash = false
    const stubServer: Server = createServer((req, res) => {
      if (req.url === '/manifest.json') {
        const key = `${process.platform}-${process.arch}`
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            version: '3.12.7-mock',
            platforms: {
              [key]: {
                url: `${stubUrl}/python-portable.zip`,
                sha256: serveBadHash ? '0'.repeat(64) : validSha256,
                executableRelPath: 'bin/python3',
              },
            },
          }),
        )
        return
      }
      if (req.url === '/python-portable.zip') {
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': String(archiveBuf.length),
        })
        res.end(archiveBuf)
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((r) => {
      stubServer.listen(0, '127.0.0.1', () => {
        const addr = stubServer.address() as { port: number }
        stubUrl = `http://127.0.0.1:${addr.port}`
        r()
      })
    })

    try {
      // 1) Corrupt checksum fails atomically without leaving partial runtime
      serveBadHash = true
      const eventsBad: AgentStreamEvent[] = []
      const managerBad = new PythonRuntimeManager({
        userDataPath,
        mirrorBaseUrl: stubUrl,
      })
      const badRes = await managerBad.ensureInstalled({
        runId: 'run-py-bad',
        emitEvent: (ev) => eventsBad.push(ev),
      })
      expect(badRes.ok).toBe(false)
      expect(badRes.errorCode).toBe('CHECKSUM_MISMATCH')
      expect(managerBad.getInstalledPythonPath()).toBeNull()

      // 2) Valid checksum installs into <userDataPath>/runtimes/python/ and streams progress
      serveBadHash = false
      const eventsOk: AgentStreamEvent[] = []
      const managerOk = new PythonRuntimeManager({
        userDataPath,
        mirrorBaseUrl: stubUrl,
      })
      const okRes = await managerOk.ensureInstalled({
        runId: 'run-py-ok',
        emitEvent: (ev) => eventsOk.push(ev),
      })
      expect(okRes.ok).toBe(true)
      expect(okRes.pythonPath).toContain(join(userDataPath, 'runtimes', 'python'))
      expect(managerOk.getInstalledPythonPath()).toBe(okRes.pythonPath)

      const stages = eventsOk
        .filter((e) => e.type === 'runtime_progress')
        .map((e) => e.runtimeProgress?.stage)
      expect(stages).toContain('downloading')
      expect(stages).toContain('verifying')
      expect(stages).toContain('extracting')
      expect(stages).toContain('ready')

      // Host PATH is NEVER modified
      expect(process.env.PATH).toBe(pathBefore)
    } finally {
      await new Promise<void>((r) => stubServer.close(() => r()))
    }
  })

  it('seamlessly falls back to TS BM25 for ui-ux-pro-max when Python is offline or script errors, and returns bilingual L1 degradation for non-BM25 skills', async () => {
    const packages = loadInstalledSkillPackages({
      userSkillsDir: join(rootDir, 'user-skills'),
    })
    const uiUxPkg = packages.find((p) => p.summary.slug === 'ui-ux-pro-max')!
    expect(uiUxPkg).toBeDefined()

    // 1) Offline / mirror unreachable -> seamless TS BM25 fallback with real CSV hits
    const offlineManager = new PythonRuntimeManager({
      userDataPath,
      mirrorBaseUrl: 'http://127.0.0.1:1',
    })
    const eventsFallback: AgentStreamEvent[] = []
    const bm25Res = await runSkillScriptWithFallback({
      skill: uiUxPkg,
      scriptRelPath: 'scripts/search.py',
      query: 'editorial cobalt paper',
      limit: 3,
      projectDir,
      userDataPath,
      runId: 'run-bm25-offline',
      autoInstallPython: true,
      pythonManager: offlineManager,
      emitEvent: (ev) => eventsFallback.push(ev),
    })

    expect(bm25Res.ok).toBe(true)
    expect(bm25Res.mode).toBe('ts-bm25-fallback')
    expect(bm25Res.hits?.length).toBeGreaterThan(0)
    expect(eventsFallback.some((e) => e.runtimeProgress?.stage === 'fallback')).toBe(true)

    // 2) Installed Python binary that throws an error -> still falls back to TS BM25 for ui-ux-pro-max
    const customSkillDir = join(rootDir, 'custom-bm25-skill')
    mkdirSync(join(customSkillDir, 'scripts'), { recursive: true })
    mkdirSync(join(customSkillDir, 'data'), { recursive: true })
    writeFileSync(
      join(customSkillDir, 'scripts', 'search.py'),
      'import sys; sys.exit(1)\n',
      'utf8',
    )
    writeFileSync(
      join(customSkillDir, 'data', 'palettes.csv'),
      'id,name,notes\np1,Cobalt Paper,Swiss editorial contrast\n',
      'utf8',
    )

    // Mock an installed failing python3 binary inside userDataPath/runtimes/python
    const failUserData = join(rootDir, 'userdata-fail-py')
    const failMgr = new PythonRuntimeManager({ userDataPath: failUserData })
    const failBinDir = join(failMgr.getRuntimeDir(), 'bin')
    mkdirSync(failBinDir, { recursive: true })
    const isWin = process.platform === 'win32'
    const resolveWindowsStandaloneNode = (): string => {
      const whereRes = spawnSync('where.exe', ['node'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      })
      const firstLine = whereRes.stdout
        ?.split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.toLowerCase().endsWith('.exe'))
      return firstLine || process.execPath
    }
    const winNodeExe = isWin ? resolveWindowsStandaloneNode() : null
    if (!isWin) {
      const failPyPath = join(failBinDir, 'python3')
      writeFileSync(failPyPath, '#!/bin/sh\necho "boom" 1>&2\nexit 1\n', { mode: 0o755 })
      writeFileSync(
        join(failMgr.getRuntimeDir(), '.flyui-runtime-meta.json'),
        JSON.stringify({ version: 'mock', sha256: 'abc', executableRelPath: 'bin/python3' }),
        'utf8',
      )
    }
    const effectiveFailMgr =
      isWin && winNodeExe
        ? ({
            resolveAvailablePythonPath: () => ({ path: winNodeExe, source: 'managed' as const }),
          } as unknown as PythonRuntimeManager)
        : failMgr

    const errorFallbackRes = await runSkillScriptWithFallback({
      skill: {
        ...uiUxPkg,
        skillDir: customSkillDir,
      },
      scriptRelPath: 'scripts/search.py',
      query: 'Cobalt',
      projectDir,
      userDataPath: failUserData,
      runId: 'run-bm25-py-err',
      pythonManager: effectiveFailMgr,
    })
    expect(errorFallbackRes.ok).toBe(true)
    expect(errorFallbackRes.mode).toBe('ts-bm25-fallback')
    expect(errorFallbackRes.hits?.[0]?.id).toBe('p1')

    // 3) Skill without ts-bm25-csv-search returns clear bilingual L1 degradation message
    const superPkg = packages.find((p) => p.summary.slug === 'superdesign')!
    const nonBm25Res = await runSkillScriptWithFallback({
      skill: superPkg,
      scriptRelPath: 'scripts/render.py',
      projectDir,
      userDataPath,
      runId: 'run-l1-degraded',
      autoInstallPython: false,
      pythonManager: offlineManager,
    })
    expect(nonBm25Res.ok).toBe(false)
    expect(nonBm25Res.mode).toBe('l1-degraded')
    expect(nonBm25Res.message).toContain('L1')
    expect(nonBm25Res.messageEn).toContain('L1')

    // 4) When valid portable Python is installed, runs skill script inside L1 SandboxExecutor with stripped env
    const okUserData = join(rootDir, 'userdata-ok-py')
    const okMgr = new PythonRuntimeManager({ userDataPath: okUserData })
    const okBinDir = join(okMgr.getRuntimeDir(), 'bin')
    mkdirSync(okBinDir, { recursive: true })
    const okSkillDir = join(rootDir, 'custom-ok-skill')
    mkdirSync(join(okSkillDir, 'scripts'), { recursive: true })
    if (isWin) {
      writeFileSync(
        join(okSkillDir, 'scripts', 'search.py'),
        'console.log("PY_L1_RAN:" + (process.argv[2] ?? "") + ":CWD=" + process.cwd() + ":KEY=" + (process.env.OPENAI_API_KEY || "NONE"))\n',
        'utf8',
      )
    } else {
      const okPyPath = join(okBinDir, 'python3')
      writeFileSync(
        okPyPath,
        '#!/bin/sh\nKEY_VAL=$(printenv OPENAI_API_KEY || echo NONE)\necho "PY_L1_RAN:$1:CWD=$(pwd):KEY=$KEY_VAL"\n',
        { mode: 0o755 },
      )
      writeFileSync(join(okSkillDir, 'scripts', 'search.py'), 'print("ok")\n', 'utf8')
      writeFileSync(
        join(okMgr.getRuntimeDir(), '.flyui-runtime-meta.json'),
        JSON.stringify({ version: 'mock', sha256: 'abc', executableRelPath: 'bin/python3' }),
        'utf8',
      )
    }
    const effectiveOkMgr =
      isWin && winNodeExe
        ? ({
            resolveAvailablePythonPath: () => ({ path: winNodeExe, source: 'managed' as const }),
          } as unknown as PythonRuntimeManager)
        : okMgr

    const pyOkRes = await runSkillScriptWithFallback({
      skill: {
        ...uiUxPkg,
        skillDir: okSkillDir,
      },
      scriptRelPath: 'scripts/search.py',
      args: ['--query', 'editorial'],
      projectDir,
      userDataPath: okUserData,
      runId: 'run-py-l1-ok',
      pythonManager: effectiveOkMgr,
      hostEnv: { ...process.env, OPENAI_API_KEY: 'sk-should-be-stripped' },
    })
    expect(pyOkRes.ok).toBe(true)
    expect(pyOkRes.mode).toBe('python-l1')
    expect(pyOkRes.stdout).toContain(`CWD=${realpathNativeSync(projectDir)}`)
    expect(pyOkRes.stdout).toContain('KEY=NONE')
  })
})

describe('Renderer Permission Prompt Queue & Bilingual i18n Keys', () => {
  it('queues permission_request events, removes resolved items, clears on cancel, and keeps bilingual parity', () => {
    let state = reduceSandboxStreamOverlay(
      { pendingPermissions: [], runtimeProgress: null },
      {
        runId: 'run-ui-1',
        type: 'permission_request',
        message: '需要审批',
        messageEn: 'Approval required',
        permissionRequest: {
          requestId: 'perm-ui-1',
          runId: 'run-ui-1',
          tier: 'L2',
          operationKind: 'package_install',
          target: 'npm install foo',
          command: 'npm install foo',
          reason: '安装外部依赖',
          reasonEn: 'Install external package',
          sessionScopeKey: 'package_install:npm:install',
          createdAt: new Date().toISOString(),
        },
      },
    )

    expect(state.pendingPermissions).toHaveLength(1)
    state = {
      ...state,
      pendingPermissions: removePendingPermissionById(state.pendingPermissions, 'perm-ui-1'),
    }
    expect(state.pendingPermissions).toHaveLength(0)

    state = reduceSandboxStreamOverlay(state, {
      runId: 'run-ui-2',
      type: 'permission_request',
      message: '需要审批',
      permissionRequest: {
        requestId: 'perm-ui-2',
        runId: 'run-ui-2',
        tier: 'L2',
        operationKind: 'shell_command',
        target: 'bash -c ls',
        reason: '执行 Shell',
        reasonEn: 'Run shell',
        sessionScopeKey: 'shell_command:bash:exec',
        createdAt: new Date().toISOString(),
      },
    })
    expect(state.pendingPermissions).toHaveLength(1)

    state = reduceSandboxStreamOverlay(state, {
      runId: 'run-ui-2',
      type: 'cancelled',
      message: '已取消',
    })
    expect(state.pendingPermissions).toHaveLength(0)

    for (const key of [
      'perm_prompt_title',
      'perm_allow_once',
      'perm_allow_session',
      'perm_deny',
      'settings_trust_mode',
      'settings_trust_mode_warn',
      'topbar_trust_mode_badge',
    ] as const) {
      expect(resources.zh.translation[key].length).toBeGreaterThan(0)
      expect(resources.en.translation[key].length).toBeGreaterThan(0)
    }
  })

  it('runs built-in CSV BM25 skills directly without emitting Python fallback/downgrade notices, and resolves built-in/host Python safely in L1 sandbox', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fly-ui-builtin-py-'))
    try {
      const userDataDir = join(tmp, 'userdata')
      const projDir = join(tmp, 'proj')
      mkdirSync(userDataDir, { recursive: true })
      mkdirSync(projDir, { recursive: true })

      const packages = loadInstalledSkillPackages({
        userSkillsDir: join(tmp, 'user-skills'),
      })
      const uiUxPkg = packages.find((p) => p.summary.slug === 'ui-ux-pro-max')!
      expect(uiUxPkg).toBeDefined()

      const events: AgentStreamEvent[] = []
      const res = await runSkillScriptWithFallback({
        skill: uiUxPkg,
        scriptRelPath: 'scripts/search.py',
        query: 'editorial cobalt paper',
        limit: 3,
        projectDir: projDir,
        userDataPath: userDataDir,
        runId: 'run-builtin-bm25',
        autoInstallPython: false,
        emitEvent: (ev) => events.push(ev),
      })

      expect(res.ok).toBe(true)
      expect(res.mode).toBe('ts-bm25')
      expect(res.hits?.length).toBeGreaterThan(0)
      expect(res.message).not.toContain('降级')
      expect(res.messageEn.toLowerCase()).not.toContain('degrad')
      expect(events.some((e) => e.runtimeProgress?.stage === 'fallback')).toBe(false)

      // When a skill DOES ship scripts/search.py, built-in/host Python runs inside L1 SandboxExecutor
      const mgr = new PythonRuntimeManager({ userDataPath: userDataDir })
      const resolved = mgr.resolveAvailablePythonPath()
      if (resolved) {
        const pySkillDir = join(tmp, 'py-skill')
        mkdirSync(join(pySkillDir, 'scripts'), { recursive: true })
        writeFileSync(
          join(pySkillDir, 'scripts', 'search.py'),
          'import os, sys\nprint("PY_SANDBOX_OK:" + (os.environ.get("OPENAI_API_KEY") or "STRIPPED"))\n',
          'utf8',
        )
        const pyEvents: AgentStreamEvent[] = []
        const pyRes = await runSkillScriptWithFallback({
          skill: { ...uiUxPkg, skillDir: pySkillDir },
          scriptRelPath: 'scripts/search.py',
          projectDir: projDir,
          userDataPath: userDataDir,
          runId: 'run-builtin-py-l1',
          hostEnv: { ...process.env, OPENAI_API_KEY: 'sk-secret-must-strip' },
          emitEvent: (ev) => pyEvents.push(ev),
        })
        expect(pyRes.ok).toBe(true)
        expect(pyRes.mode).toBe('python-l1')
        expect(pyRes.stdout).toContain('PY_SANDBOX_OK:STRIPPED')
        expect(pyEvents.some((e) => e.runtimeProgress?.stage === 'fallback')).toBe(false)
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
