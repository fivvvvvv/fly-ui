import { isHttpOrHttpsUrl, PROVIDER_PRESETS, type ModelProviderId } from '@shared/constants/workbench'
import type { ModelConnectionTestResult, ModelRouteConfig } from '@shared/types/domain'
import { buildOllamaTagsEndpoint, invokeModelAdapter, ModelAdapterError } from './llmAdapter'

export interface ConnectionProbeInput {
  provider: ModelProviderId
  baseUrl: string
  modelName: string
  apiKey: string | null
  timeoutMs?: number
}

function buildProbeDiagnostics(
  provider: ModelProviderId,
  modelName: string,
  err: unknown,
  latencyMs: number,
): ModelConnectionTestResult {
  if (err instanceof ModelAdapterError) {
    if (err.kind === 'auth') {
      return {
        ok: false,
        provider,
        latencyMs,
        mode: 'live',
        message: `鉴权失败 (HTTP ${err.statusCode ?? 401})：API Key 无效或权限不足`,
        messageEn: `Authentication failed (HTTP ${err.statusCode ?? 401}): Invalid API Key or insufficient permissions`,
      }
    }
    if (err.statusCode === 404) {
      return {
        ok: false,
        provider,
        latencyMs,
        mode: 'live',
        message: `未找到模型 "${modelName}" 或接口路径错误 (HTTP 404)`,
        messageEn: `Model "${modelName}" not found or invalid endpoint path (HTTP 404)`,
      }
    }
    if (err.kind === 'rate_limit') {
      return {
        ok: false,
        provider,
        latencyMs,
        mode: 'live',
        message: '请求频率受限 (HTTP 429)：服务商可连通但当前限流，建议配置备用 Model Route',
        messageEn:
          'Rate limited (HTTP 429): Endpoint reachable but throttled; consider adding a backup Model Route',
      }
    }
    if (err.kind === 'server_error') {
      return {
        ok: false,
        provider,
        latencyMs,
        mode: 'live',
        message: `服务端异常 (HTTP ${err.statusCode ?? 503})：上游服务暂不可用`,
        messageEn: `Upstream server error (HTTP ${err.statusCode ?? 503}): Service temporarily unavailable`,
      }
    }
    if (err.kind === 'timeout') {
      return {
        ok: false,
        provider,
        latencyMs,
        mode: 'live',
        message: '连接超时：请检查网络代理或 Base URL 是否可达',
        messageEn: 'Connection timed out: Verify network proxy or Base URL reachability',
      }
    }
    if (err.kind === 'network') {
      return {
        ok: false,
        provider,
        latencyMs,
        mode: 'live',
        message: `无法连接端点 (${err.message})：请检查 Base URL 与本地服务状态`,
        messageEn: `Endpoint unreachable (${err.message}): Check Base URL and local service status`,
      }
    }
    return {
      ok: false,
      provider,
      latencyMs,
      mode: 'live',
      message: `探测失败 (${err.statusCode ?? err.kind})：${err.message}`,
      messageEn: `Probe failed (${err.statusCode ?? err.kind}): ${err.message}`,
    }
  }

  const msg = err instanceof Error ? err.message : String(err)
  return {
    ok: false,
    provider,
    latencyMs,
    mode: 'live',
    message: `无法连接端点 (${msg})：请检查 Base URL 与网络配置`,
    messageEn: `Endpoint unreachable (${msg}): Verify Base URL and network configuration`,
  }
}

async function probeOllamaTags(
  input: ConnectionProbeInput,
  timeoutMs: number,
  startMs: number,
): Promise<ModelConnectionTestResult | null> {
  const tagsUrl = buildOllamaTagsEndpoint(input.baseUrl)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(tagsUrl, { method: 'GET', signal: controller.signal })
    if (res.status === 404 || res.status === 405) {
      return null // Fall back to /api/chat probe
    }
    const latencyMs = Math.max(1, Math.round(performance.now() - startMs))
    if (!res.ok) {
      return {
        ok: false,
        provider: 'ollama',
        latencyMs,
        mode: 'live',
        message: `Ollama 服务响应异常 (HTTP ${res.status})`,
        messageEn: `Ollama service error (HTTP ${res.status})`,
      }
    }
    const data = (await res.json().catch(() => ({}))) as {
      error?: string | { message?: string }
      models?: Array<{ name?: string; model?: string }>
    }
    if (data.error) {
      const errMsg =
        typeof data.error === 'string'
          ? data.error
          : (data.error.message ?? 'Ollama error payload')
      return {
        ok: false,
        provider: 'ollama',
        latencyMs,
        mode: 'live',
        message: `Ollama 返回错误：${errMsg}`,
        messageEn: `Ollama returned error: ${errMsg}`,
      }
    }
    if (Array.isArray(data.models)) {
      const target = input.modelName.trim()
      const found = data.models.some((m) => {
        const candidate = (m.name ?? m.model ?? '').trim()
        return candidate === target || candidate === `${target}:latest`
      })
      if (!found) {
        return {
          ok: false,
          provider: 'ollama',
          latencyMs,
          mode: 'live',
          message: `Ollama 服务已连通 (${latencyMs}ms)，但未找到模型 "${target}"（请先执行 ollama pull ${target}）`,
          messageEn: `Ollama reachable (${latencyMs}ms), but model "${target}" was not found (run "ollama pull ${target}")`,
        }
      }
    }
    return {
      ok: true,
      provider: 'ollama',
      latencyMs,
      mode: 'live',
      message: `本地 Ollama 实时探测成功 (${latencyMs}ms) · 模型 ${input.modelName} 就绪`,
      messageEn: `Local Ollama live probe succeeded (${latencyMs}ms) · Model ${input.modelName} ready`,
    }
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startMs))
    if (controller.signal.aborted) {
      return buildProbeDiagnostics(
        'ollama',
        input.modelName,
        new ModelAdapterError('Timed out', { kind: 'timeout', retryable: true }),
        latencyMs,
      )
    }
    return buildProbeDiagnostics(
      'ollama',
      input.modelName,
      new ModelAdapterError(err instanceof Error ? err.message : 'Network error', {
        kind: 'network',
        retryable: true,
      }),
      latencyMs,
    )
  } finally {
    clearTimeout(timer)
  }
}

export async function probeModelConnection(
  input: ConnectionProbeInput,
): Promise<ModelConnectionTestResult> {
  if (!isHttpOrHttpsUrl(input.baseUrl)) {
    return {
      ok: false,
      provider: input.provider,
      latencyMs: 0,
      mode: 'live',
      message: 'Base URL 必须使用 http:// 或 https:// 协议',
      messageEn: 'Base URL must use http:// or https:// protocol',
    }
  }

  const preset = PROVIDER_PRESETS.find((p) => p.id === input.provider)
  const nameZh = preset?.displayName.zh ?? input.provider
  const nameEn = preset?.displayName.en ?? input.provider
  const timeoutMs = input.timeoutMs ?? 10_000
  const startMs = performance.now()

  if (input.provider === 'ollama') {
    const tagsResult = await probeOllamaTags(input, timeoutMs, startMs)
    if (tagsResult) return tagsResult
  }

  const probeRoute: ModelRouteConfig = {
    id: 'probe',
    roleSlot: 'architect',
    provider: input.provider,
    label: nameEn,
    baseUrl: input.baseUrl,
    modelName: input.modelName,
    priority: 1,
    enabled: true,
    secretRef: 'probe',
    hasSecret: Boolean(input.apiKey),
    maskedSecret: null,
    updatedAt: new Date().toISOString(),
  }

  try {
    const res = await invokeModelAdapter(probeRoute, input.apiKey, {
      messages: [{ role: 'user', content: 'ping' }],
      maxTokens: 16,
      stream: false,
      timeoutMs,
    })
    const latencyMs = Math.max(1, Math.round(performance.now() - startMs))
    if (!res.text.trim() && !res.reasoning?.trim() && res.toolCalls.length === 0) {
      return {
        ok: false,
        provider: input.provider,
        latencyMs,
        mode: 'live',
        message: `${nameZh} 探测返回空响应，请检查模型名、配额或兼容中转配置`,
        messageEn: `${nameEn} probe returned an empty response; verify model name, quota, or proxy configuration`,
      }
    }
    return {
      ok: true,
      provider: input.provider,
      latencyMs,
      mode: 'live',
      message: `${nameZh} 实时探测成功 (${latencyMs}ms) · 模型 ${input.modelName} 就绪`,
      messageEn: `${nameEn} live probe succeeded (${latencyMs}ms) · Model ${input.modelName} ready`,
    }
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startMs))
    return buildProbeDiagnostics(input.provider, input.modelName, err, latencyMs)
  }
}
