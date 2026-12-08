import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AgentStreamEvent } from '@shared/types/domain'
import { Bm25Index, type Bm25SearchHit, parseCsvRecords } from '../skill/bm25Search'
import type { LoadedSkillPackage } from '../skill/skillLoader'
import { PythonRuntimeManager } from './pythonRuntimeManager'
import type { SandboxApprovalManager } from './sandboxApprovalManager'
import { SandboxExecutor } from './sandboxExecutor'

export interface RunSkillScriptOptions {
  skill: LoadedSkillPackage
  scriptRelPath: string
  args?: string[]
  query?: string
  category?: string
  limit?: number
  projectDir: string
  userDataPath: string
  runId: string
  trustMode?: boolean
  autoInstallPython?: boolean
  allowSystemPython?: boolean
  pythonMirrorUrl?: string
  pythonManager?: PythonRuntimeManager
  approvalManager?: SandboxApprovalManager
  emitEvent?: (event: AgentStreamEvent) => void
  signal?: AbortSignal
  timeoutMs?: number
  hostEnv?: NodeJS.ProcessEnv
}

export interface SkillScriptRunResult {
  ok: boolean
  mode: 'python-l1' | 'ts-bm25' | 'ts-bm25-fallback' | 'l1-degraded'
  stdout?: string
  stderr?: string
  hits?: Bm25SearchHit[]
  fallbackReason?: string
  message: string
  messageEn: string
}

function extractQueryFromArgs(args?: string[]): string {
  if (!args || args.length === 0) return ''
  const terms: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--query' || arg === '-q') {
      if (args[i + 1]) {
        terms.push(args[i + 1])
        i += 1
      }
      continue
    }
    if (!arg.startsWith('-')) {
      terms.push(arg)
    }
  }
  return terms.join(' ').trim()
}

export function searchSkillDataWithBm25(
  skillDir: string,
  query: string,
  limit = 5,
  categoryFilter?: string,
): Bm25SearchHit[] {
  const dataDir = join(skillDir, 'data')
  if (!existsSync(dataDir)) return []

  const index = new Bm25Index()
  const files = readdirSync(dataDir).filter((f) => f.toLowerCase().endsWith('.csv'))
  for (const file of files) {
    const category = file.replace(/\.csv$/i, '')
    const records = parseCsvRecords(readFileSync(join(dataDir, file), 'utf8'))
    if (records.length > 0) {
      index.addRecords(category, records)
    }
  }

  return index.search(query, limit, categoryFilter)
}

/**
 * Execute built-in TypeScript BM25 knowledge search directly as a first-class engine
 * (used when a Design Skill ships CSV knowledge bases without a Python script).
 */
export function runBuiltinBm25Search(options: {
  skillDir: string
  query?: string
  args?: string[]
  category?: string
  limit?: number
}): SkillScriptRunResult {
  const query = (options.query ?? extractQueryFromArgs(options.args)) || 'design'
  const hits = searchSkillDataWithBm25(
    options.skillDir,
    query,
    options.limit ?? 5,
    options.category,
  )
  return {
    ok: true,
    mode: 'ts-bm25',
    hits,
    message: `已在内置 TypeScript BM25 引擎完成检索（命中 ${hits.length} 条记录）`,
    messageEn: `Completed knowledge search with built-in TypeScript BM25 engine (${hits.length} hit(s))`,
  }
}

/**
 * Execute a Design Skill's local Python script inside L1 SandboxExecutor,
 * automatically falling back to isomorphic TypeScript BM25 when supported or
 * returning a clear bilingual L1 degradation result otherwise.
 */
export async function runSkillScriptWithFallback(
  options: RunSkillScriptOptions,
): Promise<SkillScriptRunResult> {
  const supportsBm25 =
    options.skill.preset?.fallbackCapabilities?.includes('ts-bm25-csv-search') ?? false
  const scriptPath = join(options.skill.skillDir, options.scriptRelPath)

  // Built-in Design Skills (such as ui-ux-pro-max) ship CSV data with native TS BM25
  // and no scripts/*.py; execute TS BM25 directly without spurious Python fallback notices.
  if (!options.pythonManager && !existsSync(scriptPath) && supportsBm25) {
    return runBuiltinBm25Search({
      skillDir: options.skill.skillDir,
      query: options.query,
      args: options.args,
      category: options.category,
      limit: options.limit,
    })
  }

  const pythonManager =
    options.pythonManager ??
    new PythonRuntimeManager({
      userDataPath: options.userDataPath,
      mirrorBaseUrl: options.pythonMirrorUrl?.trim() || undefined,
      allowSystemPython: options.allowSystemPython ?? true,
      env: options.hostEnv,
    })

  let pythonPath = pythonManager.resolveAvailablePythonPath()?.path ?? null
  let failureReason = ''

  if (!pythonPath && options.autoInstallPython) {
    const installRes = await pythonManager.ensureInstalled({
      runId: options.runId,
      emitEvent: options.emitEvent,
      signal: options.signal,
    })
    if (installRes.ok && installRes.pythonPath) {
      pythonPath = installRes.pythonPath
    } else {
      failureReason = installRes.messageEn
    }
  } else if (!pythonPath) {
    failureReason = 'Portable Python runtime is not installed'
  }

  if (pythonPath) {
    const executor = new SandboxExecutor({
      projectDir: options.projectDir,
      skillDir: options.skill.skillDir,
      userDataPath: options.userDataPath,
      trustMode: options.trustMode,
      managedRuntimeBinDir:
        pythonPath.includes('/') || pythonPath.includes('\\') ? dirname(pythonPath) : undefined,
      defaultTimeoutMs: options.timeoutMs,
      hostEnv: options.hostEnv,
      requestPermission: options.approvalManager
        ? (req, sig) => options.approvalManager!.requestPermission(req, sig)
        : undefined,
    })

    if (existsSync(scriptPath)) {
      const execRes = await executor.executeScript({
        runtimeExecutable: pythonPath,
        scriptPath,
        args: options.args,
        runId: options.runId,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
      })
      if (execRes.ok) {
        return {
          ok: true,
          mode: 'python-l1',
          stdout: execRes.stdout,
          stderr: execRes.stderr,
          message: '已在 L1 受控沙箱中完成 Python 脚本执行',
          messageEn: 'Completed Python script execution inside L1 sandbox',
        }
      }
      failureReason =
        execRes.stderr.trim() ||
        (execRes.timedOut ? 'Python script timed out' : 'Python script exited with failure')
    } else {
      failureReason = `Skill script not found: ${options.scriptRelPath}`
    }
  }

  if (supportsBm25) {
    const query = (options.query ?? extractQueryFromArgs(options.args)) || 'design'
    const hits = searchSkillDataWithBm25(
      options.skill.skillDir,
      query,
      options.limit ?? 5,
      options.category,
    )

    options.emitEvent?.({
      runId: options.runId,
      type: 'runtime_progress',
      message: '便携 Python 不可用或执行异常，已无缝切换内置 TypeScript BM25 检索',
      messageEn:
        'Portable Python unavailable or errored; seamlessly switched to built-in TypeScript BM25 search',
      runtimeProgress: {
        stage: 'fallback',
        percent: 100,
        message: '已无缝降级至内置 TS BM25 检索',
        messageEn: 'Seamlessly degraded to built-in TS BM25 search',
      },
    })

    return {
      ok: true,
      mode: 'ts-bm25-fallback',
      hits,
      fallbackReason: failureReason,
      message: `已自动无缝降级至内置 TypeScript BM25 引擎（命中 ${hits.length} 条记录）`,
      messageEn: `Seamlessly fell back to built-in TypeScript BM25 engine (${hits.length} hit(s))`,
    }
  }

  options.emitEvent?.({
    runId: options.runId,
    type: 'runtime_progress',
    message: `L1 脚本受限降级：${failureReason}`,
    messageEn: `L1 script degraded: ${failureReason}`,
    runtimeProgress: {
      stage: 'fallback',
      percent: 100,
      message: 'L1 脚本不可用，已降级继续',
      messageEn: 'L1 script unavailable; degraded gracefully',
    },
  })

  return {
    ok: false,
    mode: 'l1-degraded',
    fallbackReason: failureReason,
    message: `L1 受控脚本降级：便携 Python 不可用或脚本异常（${failureReason}）`,
    messageEn: `L1 sandboxed script degraded: portable Python unavailable or script error (${failureReason})`,
  }
}
