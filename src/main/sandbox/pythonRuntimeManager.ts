import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { isHttpOrHttpsUrl } from '@shared/constants/workbench'
import type { AgentStreamEvent, PythonRuntimeProgress } from '@shared/types/domain'
import { extractZipBufferSafe } from '../utils/zipArchive'

export interface PythonRuntimeManifestPlatformEntry {
  url: string
  sha256: string
  executableRelPath?: string
}

export interface PythonRuntimeManifest {
  version: string
  platforms: Record<string, PythonRuntimeManifestPlatformEntry>
}

export interface PythonRuntimeManagerOptions {
  userDataPath: string
  platform?: string
  arch?: string
  mirrorBaseUrl?: string
  manifestUrl?: string
  allowSystemPython?: boolean
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
}

export interface ResolvedPythonExecutable {
  path: string
  source: 'managed' | 'bundled' | 'system'
}

export interface PythonInstallResult {
  ok: boolean
  pythonPath: string | null
  cached?: boolean
  version?: string
  errorCode?: 'INVALID_MIRROR' | 'DOWNLOAD_FAILED' | 'CHECKSUM_MISMATCH' | 'UNSUPPORTED_PLATFORM' | 'EXTRACT_FAILED'
  message: string
  messageEn: string
}

interface RuntimeMetaFile {
  version: string
  sha256: string
  executableRelPath: string
  installedAt: string
}

const DEFAULT_PYTHON_MIRROR_URL = 'https://mirror.fly-ui.invalid/runtimes/python'

export class PythonRuntimeManager {
  private readonly userDataPath: string
  private readonly platform: string
  private readonly arch: string
  private readonly mirrorBaseUrl: string
  private readonly manifestUrl?: string
  private readonly allowSystemPython: boolean
  private readonly env: NodeJS.ProcessEnv
  private readonly fetchImpl: typeof fetch

  constructor(options: PythonRuntimeManagerOptions) {
    this.userDataPath = options.userDataPath
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    const env = options.env ?? process.env
    this.env = env
    this.mirrorBaseUrl = (
      options.mirrorBaseUrl ??
      env.FLY_UI_PYTHON_MIRROR_URL ??
      DEFAULT_PYTHON_MIRROR_URL
    ).replace(/\/+$/, '')
    this.manifestUrl = options.manifestUrl
    // When callers explicitly pass an isolated test mirror/manifest URL without opting in,
    // keep host Python fallback disabled so offline fallback tests stay deterministic.
    this.allowSystemPython =
      options.allowSystemPython ??
      (!options.mirrorBaseUrl && !options.manifestUrl)
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  getRuntimeDir(): string {
    return join(this.userDataPath, 'runtimes', 'python', `${this.platform}-${this.arch}`)
  }

  private resolveRuntimeExeInDir(runtimeDir: string): string | null {
    const metaPath = join(runtimeDir, '.flyui-runtime-meta.json')
    let meta: RuntimeMetaFile | null = null
    if (existsSync(metaPath)) {
      try {
        meta = JSON.parse(readFileSync(metaPath, 'utf8')) as RuntimeMetaFile
      } catch {
        return null
      }
    } else {
      return null
    }

    const candidates = [
      meta?.executableRelPath ? join(runtimeDir, meta.executableRelPath) : null,
      join(runtimeDir, 'bin', this.platform === 'win32' ? 'python.exe' : 'python3'),
      join(runtimeDir, this.platform === 'win32' ? 'python.exe' : 'python3'),
    ].filter((p): p is string => Boolean(p))

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return candidate
      }
    }
    return null
  }

  getInstalledPythonPath(): string | null {
    return this.resolveRuntimeExeInDir(this.getRuntimeDir())
  }

  getBundledPythonPath(): string | null {
    const platformArch = `${this.platform}-${this.arch}`
    const bundledRoots = [
      process.resourcesPath ? join(process.resourcesPath, 'runtimes', 'python', platformArch) : '',
      resolve(process.cwd(), 'resources', 'runtimes', 'python', platformArch),
    ].filter(Boolean)

    for (const dir of bundledRoots) {
      const fromMeta = this.resolveRuntimeExeInDir(dir)
      if (fromMeta) return fromMeta
      const directCandidates = [
        join(dir, 'bin', this.platform === 'win32' ? 'python.exe' : 'python3'),
        join(dir, this.platform === 'win32' ? 'python.exe' : 'python3'),
      ]
      for (const exe of directCandidates) {
        if (existsSync(exe)) return exe
      }
    }
    return null
  }

  private resolveSystemPythonPath(): string | null {
    const candidates: string[] = []
    if (this.platform === 'win32') {
      const localAppData = this.env.LOCALAPPDATA
      if (localAppData) {
        const pyRoot = join(localAppData, 'Programs', 'Python')
        if (existsSync(pyRoot)) {
          try {
            for (const entry of readdirSync(pyRoot)) {
              candidates.push(join(pyRoot, entry, 'python.exe'))
            }
          } catch {
            // ignore inaccessible dir
          }
        }
      }
      const whereRes = spawnSync('where.exe', ['python'], {
        encoding: 'utf8',
        timeout: 2000,
        windowsHide: true,
      })
      if (whereRes.status === 0 && whereRes.stdout) {
        for (const line of whereRes.stdout.split(/\r?\n/)) {
          const trimmed = line.trim()
          if (trimmed && !trimmed.toLowerCase().includes('windowsapps')) {
            candidates.push(trimmed)
          }
        }
      }
    } else {
      candidates.push(
        '/opt/homebrew/bin/python3',
        '/usr/local/bin/python3',
        '/usr/bin/python3',
      )
    }

    for (const candidate of candidates) {
      if ((candidate.includes('/') || candidate.includes('\\')) && !existsSync(candidate)) {
        continue
      }
      const probe = spawnSync(candidate, ['--version'], {
        timeout: 2000,
        stdio: 'ignore',
        windowsHide: true,
      })
      if (probe.status === 0) {
        return candidate
      }
    }
    return null
  }

  /**
   * Resolve the best available Python executable without mutating host PATH:
   * 1) Managed portable Python in userDataPath,
   * 2) App-bundled Python runtime in resources/runtimes/python/,
   * 3) Verified read-only system Python executed strictly inside L1 SandboxExecutor.
   */
  resolveAvailablePythonPath(): ResolvedPythonExecutable | null {
    const managed = this.getInstalledPythonPath()
    if (managed) return { path: managed, source: 'managed' }

    const bundled = this.getBundledPythonPath()
    if (bundled) return { path: bundled, source: 'bundled' }

    if (this.allowSystemPython) {
      const system = this.resolveSystemPythonPath()
      if (system) return { path: system, source: 'system' }
    }

    return null
  }

  async ensureInstalled(options?: {
    runId?: string
    emitEvent?: (event: AgentStreamEvent) => void
    signal?: AbortSignal
  }): Promise<PythonInstallResult> {
    const runId = options?.runId ?? 'runtime-python'
    const emitProgress = (progress: PythonRuntimeProgress) => {
      options?.emitEvent?.({
        runId,
        type: 'runtime_progress',
        message: progress.message,
        messageEn: progress.messageEn,
        runtimeProgress: progress,
      })
    }

    const existing = this.getInstalledPythonPath()
    if (existing) {
      emitProgress({
        stage: 'ready',
        percent: 100,
        message: '便携 Python 运行时已就绪',
        messageEn: 'Portable Python runtime ready',
      })
      return {
        ok: true,
        pythonPath: existing,
        cached: true,
        message: '便携 Python 运行时已就绪',
        messageEn: 'Portable Python runtime ready',
      }
    }

    const manifestEndpoint = this.manifestUrl ?? `${this.mirrorBaseUrl}/manifest.json`
    if (!isHttpOrHttpsUrl(manifestEndpoint)) {
      return {
        ok: false,
        pythonPath: null,
        errorCode: 'INVALID_MIRROR',
        message: '便携 Python 镜像地址协议无效（仅允许 http/https）',
        messageEn: 'Invalid portable Python mirror URL (only http/https allowed)',
      }
    }

    emitProgress({
      stage: 'checking',
      percent: 5,
      message: '正在检查便携 Python 镜像清单...',
      messageEn: 'Checking portable Python mirror manifest...',
    })

    const platformRoot = join(this.userDataPath, 'runtimes', 'python')
    mkdirSync(platformRoot, { recursive: true })
    const stagingDir = join(platformRoot, `.staging-${randomUUID().slice(0, 8)}`)

    try {
      const manifestRes = await this.fetchImpl(manifestEndpoint, { signal: options?.signal })
      if (!manifestRes.ok) {
        throw new Error(`Manifest HTTP ${manifestRes.status}`)
      }
      const manifest = (await manifestRes.json()) as PythonRuntimeManifest
      const platformKey = `${this.platform}-${this.arch}`
      const entry = manifest.platforms?.[platformKey] ?? manifest.platforms?.[this.platform]
      if (!entry || !isHttpOrHttpsUrl(entry.url) || !entry.sha256) {
        return {
          ok: false,
          pythonPath: null,
          errorCode: 'UNSUPPORTED_PLATFORM',
          message: `当前平台 (${platformKey}) 暂无便携 Python 包`,
          messageEn: `No portable Python package available for platform (${platformKey})`,
        }
      }

      const archiveRes = await this.fetchImpl(entry.url, { signal: options?.signal })
      if (!archiveRes.ok || !archiveRes.body) {
        throw new Error(`Archive HTTP ${archiveRes.status}`)
      }

      const totalHeader = archiveRes.headers.get('content-length')
      const totalBytes = totalHeader ? Number(totalHeader) : undefined
      const hash = createHash('sha256')
      const chunks: Buffer[] = []
      let downloadedBytes = 0

      const reader = archiveRes.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          const buf = Buffer.from(value)
          chunks.push(buf)
          hash.update(buf)
          downloadedBytes += buf.length
          const pct =
            totalBytes && totalBytes > 0
              ? Math.min(75, Math.max(10, Math.round((downloadedBytes / totalBytes) * 70) + 5))
              : 40
          emitProgress({
            stage: 'downloading',
            percent: pct,
            downloadedBytes,
            totalBytes,
            message: `正在下载便携 Python 运行时 (${Math.round(downloadedBytes / 1024)} KB)...`,
            messageEn: `Downloading portable Python runtime (${Math.round(downloadedBytes / 1024)} KB)...`,
          })
        }
      }

      emitProgress({
        stage: 'verifying',
        percent: 80,
        downloadedBytes,
        totalBytes,
        message: '正在校验便携 Python SHA-256 完整性...',
        messageEn: 'Verifying portable Python SHA-256 checksum...',
      })

      const actualSha256 = hash.digest('hex').toLowerCase()
      if (actualSha256 !== entry.sha256.trim().toLowerCase()) {
        emitProgress({
          stage: 'error',
          percent: 80,
          message: '便携 Python SHA-256 校验失败，已清理临时文件',
          messageEn: 'Portable Python SHA-256 checksum mismatch; staged files cleaned',
        })
        return {
          ok: false,
          pythonPath: null,
          errorCode: 'CHECKSUM_MISMATCH',
          message: '便携 Python 校验和不匹配，已拒绝安装',
          messageEn: 'Portable Python SHA-256 checksum mismatch',
        }
      }

      emitProgress({
        stage: 'extracting',
        percent: 90,
        message: '正在原子解压便携 Python 至应用私有目录...',
        messageEn: 'Atomically extracting portable Python into app-private directory...',
      })

      const archiveBuf = Buffer.concat(chunks)
      extractZipBufferSafe(archiveBuf, stagingDir, {
        maxEntries: 5000,
        maxEntryBytes: 64 * 1024 * 1024,
        maxTotalBytes: 256 * 1024 * 1024,
        preserveExecutableBits: true,
      })

      const defaultRelExe =
        entry.executableRelPath ?? (this.platform === 'win32' ? 'python.exe' : 'bin/python3')
      const stagedExe = join(stagingDir, defaultRelExe)
      if (!existsSync(stagedExe)) {
        return {
          ok: false,
          pythonPath: null,
          errorCode: 'EXTRACT_FAILED',
          message: '便携 Python 压缩包内缺少可执行入口',
          messageEn: 'Portable Python archive missing executable entry',
        }
      }

      if (this.platform !== 'win32') {
        chmodSync(stagedExe, 0o755)
      }

      const meta: RuntimeMetaFile = {
        version: manifest.version,
        sha256: actualSha256,
        executableRelPath: defaultRelExe,
        installedAt: new Date().toISOString(),
      }
      writeFileSync(join(stagingDir, '.flyui-runtime-meta.json'), JSON.stringify(meta, null, 2), 'utf8')

      const finalDir = this.getRuntimeDir()
      const backupDir = join(platformRoot, `.backup-${randomUUID().slice(0, 6)}`)
      let hadOld = false
      if (existsSync(finalDir)) {
        hadOld = true
        renameSync(finalDir, backupDir)
      }
      try {
        renameSync(stagingDir, finalDir)
        if (hadOld && existsSync(backupDir)) {
          rmSync(backupDir, { recursive: true, force: true })
        }
      } catch (err) {
        if (hadOld && existsSync(backupDir) && !existsSync(finalDir)) {
          renameSync(backupDir, finalDir)
        }
        throw err
      }

      const installedPath = join(finalDir, defaultRelExe)
      emitProgress({
        stage: 'ready',
        percent: 100,
        message: `便携 Python ${manifest.version} 已就绪（未修改系统 PATH）`,
        messageEn: `Portable Python ${manifest.version} ready (host PATH untouched)`,
      })
      return {
        ok: true,
        pythonPath: installedPath,
        cached: false,
        version: manifest.version,
        message: `便携 Python ${manifest.version} 安装完成`,
        messageEn: `Installed portable Python ${manifest.version}`,
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      emitProgress({
        stage: 'error',
        percent: 0,
        message: `便携 Python 获取失败，将切换离线兜底：${reason}`,
        messageEn: `Portable Python setup failed; falling back: ${reason}`,
      })
      return {
        ok: false,
        pythonPath: null,
        errorCode: 'DOWNLOAD_FAILED',
        message: `便携 Python 下载或安装失败：${reason}`,
        messageEn: `Portable Python download/install failed: ${reason}`,
      }
    } finally {
      if (existsSync(stagingDir)) {
        rmSync(stagingDir, { recursive: true, force: true })
      }
    }
  }
}
