import type {
  ArtifactEngineChoice,
  DesignBriefDraft,
  ProjectTokensPatch,
  RepoFrameworkId,
  SkillPresetQuickControl,
} from '@shared/types/domain'

export interface BriefControlUpdateResult {
  briefPatch: Partial<DesignBriefDraft>
  tokenPatch: ProjectTokensPatch | null
}

const APP_RUNTIME_REPO_FRAMEWORKS = new Set<RepoFrameworkId>([
  'vite-react',
  'react',
  'nextjs',
])

/**
 * Resolve default artifact engine for Design Brief.
 * Mounted React/Next/Vite repositories default to `app-runtime` to match repo stack;
 * standalone projects default to `auto`.
 */
export function resolveDefaultArtifactEngine(
  projectMode: 'standalone' | 'repo' | undefined,
  repoFramework?: RepoFrameworkId,
): ArtifactEngineChoice {
  if (projectMode === 'repo' && repoFramework && APP_RUNTIME_REPO_FRAMEWORKS.has(repoFramework)) {
    return 'app-runtime'
  }
  return 'auto'
}

/**
 * Guarded Design Brief engine switch: updates draft & controlValues only,
 * strictly returning `tokenPatch: null` so `tokens.json` and `pendingTokenReset`
 * remain untouched until explicit brief confirmation.
 */
export function computeBriefEngineUpdate(
  briefDraft: DesignBriefDraft,
  engine: ArtifactEngineChoice,
): BriefControlUpdateResult {
  const nextValues = {
    ...(briefDraft.controlValues ?? {}),
    artifactEngine: engine,
  }
  return {
    briefPatch: {
      artifactEngine: engine,
      controlValues: nextValues,
    },
    tokenPatch: null,
  }
}

/**
 * Compute Design Brief draft updates and optional live Project Tokens sync patch
 * when selecting a palette swatch. In `reset` mode, tokens.json must NOT be mutated
 * until the Design Brief is confirmed.
 */
export function computeBriefPaletteUpdate(
  briefDraft: DesignBriefDraft,
  hex: string,
  paletteName?: string,
  controlKey?: string,
): BriefControlUpdateResult {
  const nextValues = controlKey
    ? { ...(briefDraft.controlValues ?? {}), [controlKey]: hex }
    : briefDraft.controlValues

  const briefPatch: Partial<DesignBriefDraft> = {
    accent: hex,
    ...(nextValues ? { controlValues: nextValues } : {}),
    ...(briefDraft.tokenPlan
      ? {
          tokenPlan: {
            ...briefDraft.tokenPlan,
            accent: hex,
            ...(paletteName ? { paletteName } : {}),
          },
        }
      : {}),
  }

  const tokenPatch: ProjectTokensPatch | null =
    briefDraft.tokenPlan?.mode !== 'reset'
      ? { accent: hex, ...(paletteName ? { paletteName } : {}) }
      : null

  return { briefPatch, tokenPatch }
}

export function computeBriefControlUpdate(
  briefDraft: DesignBriefDraft,
  ctrl: SkillPresetQuickControl,
  val: unknown,
  paletteName?: string,
): BriefControlUpdateResult {
  if (ctrl.type === 'color-palette' && typeof val === 'string') {
    return computeBriefPaletteUpdate(briefDraft, val, paletteName, ctrl.key)
  }

  const nextValues = { ...(briefDraft.controlValues ?? {}), [ctrl.key]: val }
  const briefPatch: Partial<DesignBriefDraft> = { controlValues: nextValues }

  if (ctrl.type === 'variant-count') {
    const n = Number(val)
    if (n === 1 || n === 2 || n === 3) {
      briefPatch.variantCount = n
    }
  } else if (
    ctrl.key === 'aestheticDirection' ||
    ctrl.key === 'styleDirection' ||
    ctrl.key === 'aestheticPosture'
  ) {
    briefPatch.direction = String(val)
  }

  return { briefPatch, tokenPatch: null }
}
