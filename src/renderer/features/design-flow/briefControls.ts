import type {
  DesignBriefDraft,
  ProjectTokensPatch,
  SkillPresetQuickControl,
} from '@shared/types/domain'

export interface BriefControlUpdateResult {
  briefPatch: Partial<DesignBriefDraft>
  tokenPatch: ProjectTokensPatch | null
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
