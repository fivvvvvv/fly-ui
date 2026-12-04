import {
  ERROR_CODES,
  isHttpOrHttpsUrl,
  SKILL_REGISTRY_DEFAULTS,
  type SkillRegistryId,
} from '@shared/constants/workbench'
import type {
  DesignSkillSummary,
  SkillHubSearchResult,
  SkillOperationResult,
} from '@shared/types/domain'
import { installSkillFromZipBuffer, normalizeSafeSkillSlug } from './skillArchive'
import { loadInstalledSkillPackages } from './skillLoader'

export interface SkillRegistryClientOptions {
  userSkillsDir: string
  bundledSkillsDir?: string
  env?: NodeJS.ProcessEnv
  getConfiguredBaseUrl?: (registry: SkillRegistryId) => string | undefined
}

interface RawHubItem {
  slug?: string
  name?: string
  displayName?: string
  summary?: string | { zh?: string; en?: string }
  description?: string
  version?: string
  latestVersion?: { version?: string }
  tags?: string[]
  downloadUrl?: string
  archiveUrl?: string
  zipUrl?: string
  license?: string
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

function resolveGitHubRepoArchiveCandidates(rawUrl: string): {
  slug: string
  archiveUrls: string[]
} | null {
  try {
    const parsed = new URL(rawUrl.trim())
    if (!isHttpOrHttpsUrl(rawUrl)) return null
    if (parsed.pathname.endsWith('.zip')) {
      const slug = normalizeSafeSkillSlug(
        parsed.pathname.split('/').filter(Boolean).pop()?.replace(/\.zip$/i, '') ?? 'github-skill',
      )
      return { slug: slug || 'github-skill', archiveUrls: [parsed.toString()] }
    }

    const parts = parsed.pathname.split('/').filter(Boolean)
    if (parts.length >= 2) {
      const owner = parts[0]
      const repo = parts[1].replace(/\.git$/i, '')
      const branch = parts[2] === 'tree' && parts[3] ? parts[3] : null
      const base = `${parsed.origin}/${owner}/${repo}`
      const archiveUrls = branch
        ? [`${base}/archive/refs/heads/${branch}.zip`]
        : [
            `${base}/archive/refs/heads/main.zip`,
            `${base}/archive/refs/heads/master.zip`,
          ]
      return {
        slug: normalizeSafeSkillSlug(repo) || 'github-skill',
        archiveUrls,
      }
    }
  } catch {
    return null
  }
  return null
}

function normalizeHubSummary(
  item: RawHubItem,
  registry: SkillRegistryId,
  installedSlugs: Set<string>,
): DesignSkillSummary | null {
  const slug = normalizeSafeSkillSlug(item.slug ?? item.name ?? '')
  if (!slug) return null
  const name = (item.displayName ?? item.name ?? slug).trim()
  const zhSummary =
    typeof item.summary === 'object' && item.summary?.zh
      ? item.summary.zh
      : typeof item.summary === 'string' && item.summary
        ? item.summary
        : item.description || `${name} (${registry})`
  const enSummary =
    typeof item.summary === 'object' && item.summary?.en
      ? item.summary.en
      : typeof item.summary === 'string' && item.summary
        ? item.summary
        : item.description || `${name} (${registry})`
  const version = item.version ?? item.latestVersion?.version
  const downloadUrl = item.downloadUrl ?? item.archiveUrl ?? item.zipUrl

  return {
    slug,
    name,
    summary: { zh: zhSummary, en: enSummary },
    bundled: false,
    installed: installedSlugs.has(slug),
    hasPreset: false,
    tags: Array.from(new Set([registry, ...(item.tags ?? [])])),
    source: registry,
    ...(version ? { version } : {}),
    ...(item.license ? { license: item.license } : {}),
    ...(downloadUrl && isHttpOrHttpsUrl(downloadUrl) ? { downloadUrl } : {}),
  }
}

export class SkillRegistryClient {
  private readonly userSkillsDir: string
  private readonly bundledSkillsDir?: string
  private readonly env: NodeJS.ProcessEnv
  private readonly getConfiguredBaseUrl?: (registry: SkillRegistryId) => string | undefined

  constructor(options: SkillRegistryClientOptions) {
    this.userSkillsDir = options.userSkillsDir
    this.bundledSkillsDir = options.bundledSkillsDir
    this.env = options.env ?? process.env
    this.getConfiguredBaseUrl = options.getConfiguredBaseUrl
  }

  resolveBaseUrl(registry: SkillRegistryId, overrideBaseUrl?: string): string {
    const candidates = [
      overrideBaseUrl,
      registry === 'skillhub.cn' ? this.env.FLY_UI_SKILLHUB_BASE_URL : undefined,
      registry === 'clawhub' ? this.env.FLY_UI_CLAWHUB_BASE_URL : undefined,
      registry === 'github' ? this.env.FLY_UI_GITHUB_BASE_URL : undefined,
      this.getConfiguredBaseUrl?.(registry),
      SKILL_REGISTRY_DEFAULTS[registry],
    ]
    for (const candidate of candidates) {
      if (candidate && candidate.trim().length > 0 && isHttpOrHttpsUrl(candidate)) {
        return stripTrailingSlash(candidate.trim())
      }
    }
    return SKILL_REGISTRY_DEFAULTS[registry]
  }

  async searchHub(input: {
    query: string
    registry: SkillRegistryId
    baseUrl?: string
  }): Promise<SkillHubSearchResult> {
    const installedSlugs = new Set(
      loadInstalledSkillPackages({
        bundledSkillsDir: this.bundledSkillsDir,
        userSkillsDir: this.userSkillsDir,
      }).map((p) => p.summary.slug),
    )

    // If user typed a GitHub URL directly into search while on github mode, offer a direct installable card
    if (input.registry === 'github' && isHttpOrHttpsUrl(input.query)) {
      const gh = resolveGitHubRepoArchiveCandidates(input.query)
      if (gh) {
        return {
          ok: true,
          items: [
            {
              slug: gh.slug,
              name: gh.slug,
              summary: {
                zh: `从 GitHub 归档导入：${input.query.trim()}`,
                en: `Import from GitHub archive: ${input.query.trim()}`,
              },
              bundled: false,
              installed: installedSlugs.has(gh.slug),
              hasPreset: false,
              tags: ['github', 'archive'],
              source: 'github',
              downloadUrl: gh.archiveUrls[0],
            },
          ],
        }
      }
    }

    const base = this.resolveBaseUrl(input.registry, input.baseUrl)
    if (input.registry === 'github' && base === SKILL_REGISTRY_DEFAULTS.github) {
      return {
        ok: true,
        items: [],
      }
    }

    const searchUrl = `${base}/api/v1/search?q=${encodeURIComponent(input.query.trim())}&limit=20`
    try {
      const res = await fetch(searchUrl, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      })
      if (!res.ok) {
        return {
          ok: false,
          items: [],
          error: {
            code: ERROR_CODES.REGISTRY_ERROR,
            message: `Skill Registry (${input.registry}) 返回 HTTP ${res.status}`,
            messageEn: `Skill Registry (${input.registry}) returned HTTP ${res.status}`,
          },
        }
      }
      const payload = (await res.json()) as
        | RawHubItem[]
        | { results?: RawHubItem[]; skills?: RawHubItem[]; items?: RawHubItem[] }
      const rawList = Array.isArray(payload)
        ? payload
        : payload.results ?? payload.skills ?? payload.items ?? []
      const items = rawList
        .map((item) => normalizeHubSummary(item, input.registry, installedSlugs))
        .filter((item): item is DesignSkillSummary => item !== null)
      return { ok: true, items }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        items: [],
        error: {
          code: ERROR_CODES.REGISTRY_ERROR,
          message: `无法连接 ${input.registry}（${detail}），请检查网络或切换镜像。`,
          messageEn: `Unable to reach ${input.registry} (${detail}). Check network or switch registry mirror.`,
        },
      }
    }
  }

  async installSkill(input: {
    slug: string
    registry?: SkillRegistryId
    baseUrl?: string
    downloadUrl?: string
  }): Promise<SkillOperationResult> {
    const registry: SkillRegistryId = input.registry ?? 'skillhub.cn'
    const base = this.resolveBaseUrl(registry, input.baseUrl)

    let targetSlug = normalizeSafeSkillSlug(input.slug)
    let candidateUrls: string[] = []
    let remoteVersion: string | undefined
    let summaryZh: string | undefined
    let summaryEn: string | undefined

    if (input.downloadUrl) {
      if (!isHttpOrHttpsUrl(input.downloadUrl)) {
        return {
          ok: false,
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: '下载地址仅支持 http: 或 https: 协议',
          messageEn: 'Download URL must use http: or https: protocol',
        }
      }
      if (registry === 'github') {
        const gh = resolveGitHubRepoArchiveCandidates(input.downloadUrl)
        if (gh) {
          targetSlug = targetSlug || gh.slug
          candidateUrls = gh.archiveUrls
        } else {
          candidateUrls = [input.downloadUrl]
        }
      } else {
        candidateUrls = [input.downloadUrl]
      }
    } else if (registry === 'github' && isHttpOrHttpsUrl(input.slug)) {
      const gh = resolveGitHubRepoArchiveCandidates(input.slug)
      if (!gh) {
        return {
          ok: false,
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: '无效的 GitHub 仓库或压缩包地址',
          messageEn: 'Invalid GitHub repository or archive URL',
        }
      }
      targetSlug = gh.slug
      candidateUrls = gh.archiveUrls
    } else {
      if (!targetSlug) {
        return {
          ok: false,
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: '非法的技能标识',
          messageEn: 'Invalid skill slug',
        }
      }
      // Query skill metadata first to obtain canonical downloadUrl and version
      try {
        const metaRes = await fetch(`${base}/api/v1/skills/${encodeURIComponent(targetSlug)}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(12000),
        })
        if (!metaRes.ok) {
          return {
            ok: false,
            code: ERROR_CODES.REGISTRY_ERROR,
            message: `获取技能「${targetSlug}」信息失败（HTTP ${metaRes.status}）`,
            messageEn: `Failed to fetch metadata for "${targetSlug}" (HTTP ${metaRes.status})`,
          }
        }
        const detail = (await metaRes.json()) as RawHubItem & {
          skill?: RawHubItem
        }
        const item = detail.skill ?? detail
        remoteVersion = item.version ?? item.latestVersion?.version
        if (typeof item.summary === 'object') {
          summaryZh = item.summary.zh
          summaryEn = item.summary.en
        } else if (typeof item.summary === 'string') {
          summaryZh = item.summary
          summaryEn = item.summary
        } else if (item.description) {
          summaryZh = item.description
          summaryEn = item.description
        }

        const resolvedUrl =
          item.downloadUrl ??
          item.archiveUrl ??
          item.zipUrl ??
          `${base}/api/v1/download?slug=${encodeURIComponent(targetSlug)}`
        if (!isHttpOrHttpsUrl(resolvedUrl)) {
          return {
            ok: false,
            code: ERROR_CODES.SECURITY_VIOLATION,
            message: '远端返回了非法的下载协议地址',
            messageEn: 'Registry returned an unsafe download URL protocol',
          }
        }
        candidateUrls = [resolvedUrl]
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          code: ERROR_CODES.REGISTRY_ERROR,
          message: `连接 ${registry} 失败：${detail}`,
          messageEn: `Failed to connect to ${registry}: ${detail}`,
        }
      }
    }

    let archiveBuffer: Buffer | null = null
    let chosenUrl: string | undefined
    let lastStatus = 0
    let lastErr = ''

    for (const url of candidateUrls) {
      try {
        const dlRes = await fetch(url, { signal: AbortSignal.timeout(20000) })
        if (dlRes.ok) {
          archiveBuffer = Buffer.from(await dlRes.arrayBuffer())
          chosenUrl = url
          break
        }
        lastStatus = dlRes.status
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err)
      }
    }

    if (!archiveBuffer) {
      return {
        ok: false,
        code: ERROR_CODES.REGISTRY_ERROR,
        message: lastStatus
          ? `下载技能「${targetSlug}」失败（HTTP ${lastStatus}）`
          : `下载技能「${targetSlug}」失败：${lastErr || '网络异常'}`,
        messageEn: lastStatus
          ? `Failed to download "${targetSlug}" (HTTP ${lastStatus})`
          : `Failed to download "${targetSlug}": ${lastErr || 'Network error'}`,
      }
    }

    const result = installSkillFromZipBuffer({
      zipBuffer: archiveBuffer,
      userSkillsDir: this.userSkillsDir,
      bundledSkillsDir: this.bundledSkillsDir,
      targetSlug,
      meta: {
        source: registry,
        version: remoteVersion,
        summaryZh,
        summaryEn,
        registryBaseUrl: base,
        downloadUrl: chosenUrl,
      },
    })

    if (!result.ok) {
      return result
    }

    return {
      ...result,
      message: `已从 ${registry} 安装 Design Skill「${result.skill?.name ?? targetSlug}」`,
      messageEn: `Installed Design Skill "${result.skill?.name ?? targetSlug}" from ${registry}`,
    }
  }

  async updateSkill(input: {
    slug: string
    registry?: SkillRegistryId
    baseUrl?: string
  }): Promise<SkillOperationResult> {
    const installedPkg = loadInstalledSkillPackages({
      bundledSkillsDir: this.bundledSkillsDir,
      userSkillsDir: this.userSkillsDir,
    }).find((p) => p.summary.slug === input.slug)

    const resolvedRegistry: SkillRegistryId =
      input.registry ??
      (installedPkg?.meta?.source &&
      installedPkg.meta.source !== 'bundled' &&
      installedPkg.meta.source !== 'local'
        ? installedPkg.meta.source
        : 'skillhub.cn')

    const resolvedBase = input.baseUrl ?? installedPkg?.meta?.registryBaseUrl
    const directDownload =
      resolvedRegistry === 'github' ? installedPkg?.meta?.downloadUrl : undefined

    const res = await this.installSkill({
      slug: input.slug,
      registry: resolvedRegistry,
      baseUrl: resolvedBase,
      downloadUrl: directDownload,
    })

    if (!res.ok) return res
    return {
      ...res,
      message: `已更新 Design Skill「${res.skill?.name ?? input.slug}」`,
      messageEn: `Updated Design Skill "${res.skill?.name ?? input.slug}"`,
    }
  }
}
