import { describe, expect, it, vi } from 'vitest'
import { resources } from '@renderer/i18n'
import {
  computeBriefControlUpdate,
  computeBriefEngineUpdate,
  computeBriefPaletteUpdate,
} from '@renderer/features/design-flow/briefControls'
import { dispatchGlobalShortcut, formatShortcut } from '@renderer/utils/shortcuts'
import {
  ConfirmBriefInputSchema,
  SendPromptInputSchema,
  StartBriefInputSchema,
  UpdateTokensInputSchema,
} from '@shared/ipc/schemas'
import type { DesignBriefDraft, SkillPresetQuickControl } from '@shared/types/domain'
import { VIEWPORT_SPECS } from '@shared/constants/workbench'
import {
  computeMcpQuotaStats,
  computeNonOverlappingVariantPosition,
  mergeProjectTokens,
  normalizeCompleteHexColor,
  resolveDefaultArtifactEngine,
} from '@shared/utils/workbenchMath'

describe('Workbench Shortcuts & Pure UI Helpers', () => {
  it('blocks Escape from leaking to canvas when a modal dialog is open', () => {
    const handlers = {
      onTogglePrdEditor: vi.fn(),
      onToggleCmdk: vi.fn(),
      onSetLayout: vi.fn(),
      onToggleLeft: vi.fn(),
      onToggleRight: vi.fn(),
      onFitStage: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onEscape: vi.fn(),
    }

    const handledWhileOpen = dispatchGlobalShortcut(
      { key: 'Escape', code: 'Escape', metaKey: false, ctrlKey: false, shiftKey: false },
      handlers,
      { modalOpen: true },
    )
    expect(handledWhileOpen).toBe(false)
    expect(handlers.onEscape).not.toHaveBeenCalled()

    const handledWhileClosed = dispatchGlobalShortcut(
      { key: 'Escape', code: 'Escape', metaKey: false, ctrlKey: false, shiftKey: false },
      handlers,
      { modalOpen: false },
    )
    expect(handledWhileClosed).toBe(true)
    expect(handlers.onEscape).toHaveBeenCalledTimes(1)
  })

  it('formats platform-aware shortcut hints for macOS and Windows', () => {
    expect(formatShortcut('darwin', 'mod+k')).toBe('⌘K')
    expect(formatShortcut('win32', 'mod+k')).toBe('Ctrl+K')
    expect(formatShortcut('darwin', 'mod+shift+z')).toBe('⌘⇧Z')
    expect(formatShortcut('win32', 'mod+shift+z')).toBe('Ctrl+Shift+Z')
  })

  it('computes Figma MCP quota stats and validates complete hex colors consistently', () => {
    const stats = computeMcpQuotaStats(
      [
        {
          id: 'figma-official',
          name: 'Figma',
          transport: 'streamable-http',
          endpoint: 'http://127.0.0.1/mcp',
          connected: true,
          quotaUsed: 14,
          quotaLimit: 20,
        },
      ],
      'figma-official',
    )
    expect(stats.used).toBe(14)
    expect(stats.limit).toBe(20)
    expect(stats.remaining).toBe(6)
    expect(stats.remainingPct).toBe(30)

    expect(normalizeCompleteHexColor('#0d9488')).toBe('#0D9488')
    expect(normalizeCompleteHexColor(' 0d9488 ')).toBe('#0D9488')
    expect(normalizeCompleteHexColor('#0d9')).toBeNull()
    expect(normalizeCompleteHexColor('#zzzzzz')).toBeNull()
  })

  it('normalizes legacy tokens and syncs top-level & structured ProjectTokens bidirectionally', () => {
    const normalized = mergeProjectTokens(
      {
        accent: '#0D9488',
        radius: 14,
        fontFamily: 'Inter, sans-serif',
        paletteName: 'Mineral Teal',
      },
      undefined,
      'ui-ux-pro-max',
    )
    expect(normalized.schemaVersion).toBe(1)
    expect(normalized.sourceSkillSlug).toBe('ui-ux-pro-max')
    expect(normalized.colors.accent).toBe('#0D9488')
    expect(normalized.radiusTokens.mdPx).toBe(14)
    expect(normalized.typography.fontFamily).toBe('Inter, sans-serif')
    expect(normalized.spacing.unitPx).toBeGreaterThan(0)
    expect(normalized.shadows.card).toBeTruthy()

    const viaTopLevel = mergeProjectTokens(normalized, { accent: '#EA580C', radius: 6 })
    expect(viaTopLevel.accent).toBe('#EA580C')
    expect(viaTopLevel.colors.accent).toBe('#EA580C')
    expect(viaTopLevel.radius).toBe(6)
    expect(viaTopLevel.radiusTokens.mdPx).toBe(6)

    const viaStructured = mergeProjectTokens(viaTopLevel, {
      sourceSkillSlug: 'frontend-design',
      colors: { accent: '#18181B', surface: '#F8FAFC' },
      radiusTokens: { mdPx: 12 },
      typography: { fontFamily: 'Georgia, serif' },
    })
    expect(viaStructured.sourceSkillSlug).toBe('frontend-design')
    expect(viaStructured.accent).toBe('#18181B')
    expect(viaStructured.colors.surface).toBe('#F8FAFC')
    expect(viaStructured.radius).toBe(12)
    expect(viaStructured.fontFamily).toBe('Georgia, serif')

    expect(
      UpdateTokensInputSchema.safeParse({
        projectId: 'p1',
        tokens: { colors: { accent: '#0D9488' }, spacing: { unitPx: 4 } },
      }).success,
    ).toBe(true)
    expect(
      UpdateTokensInputSchema.safeParse({
        projectId: 'p1',
        tokens: { colors: { accent: 'bad-hex' } },
      }).success,
    ).toBe(false)
  })

  it('maintains 100% zh/en translation key parity including Asset Pipeline keys', () => {
    const zhKeys = Object.keys(resources.zh.translation).sort()
    const enKeys = Object.keys(resources.en.translation).sort()
    expect(zhKeys).toEqual(enKeys)
    expect(resources.zh.translation.assets_import_btn).toBeTruthy()
    expect(resources.en.translation.assets_import_btn).toBeTruthy()
    expect(resources.zh.translation.assets_copy_path).toBeTruthy()
    expect(resources.en.translation.assets_copy_path).toBeTruthy()
  })

  it('never produces ProjectTokens mutation patch in Design Brief reset mode for both quickControls and fallback palette', () => {
    const paletteCtrl: SkillPresetQuickControl = {
      key: 'palette',
      type: 'color-palette',
      label: { zh: '主色', en: 'Palette' },
      defaultValue: '#2563EB',
    }
    const baseBrief: DesignBriefDraft = {
      id: 'brief-1',
      skillSlug: 'ui-ux-pro-max',
      prompt: 'test prompt',
      accent: '#2563EB',
      direction: 'editorial',
      variantCount: 2,
      fastSkip: false,
      confirmed: false,
      quickControls: [paletteCtrl],
      controlValues: { palette: '#2563EB' },
      tokenPlan: {
        mode: 'reset',
        sourceSkillSlug: 'ui-ux-pro-max',
        accent: '#2563EB',
        paletteName: 'Cobalt Paper',
        fontFamily: 'Inter, sans-serif',
        radius: 10,
      },
    }

    const ctrlResult = computeBriefControlUpdate(baseBrief, paletteCtrl, '#0D9488', 'Mineral Teal')
    expect(ctrlResult.tokenPatch).toBeNull()
    expect(ctrlResult.briefPatch.accent).toBe('#0D9488')
    expect(ctrlResult.briefPatch.controlValues?.palette).toBe('#0D9488')
    expect(ctrlResult.briefPatch.tokenPlan?.accent).toBe('#0D9488')

    const fallbackResult = computeBriefPaletteUpdate(baseBrief, '#EA580C', 'Signal Orange')
    expect(fallbackResult.tokenPatch).toBeNull()
    expect(fallbackResult.briefPatch.accent).toBe('#EA580C')

    const inheritBrief: DesignBriefDraft = {
      ...baseBrief,
      tokenPlan: { ...baseBrief.tokenPlan!, mode: 'inherit' },
    }
    const inheritResult = computeBriefControlUpdate(inheritBrief, paletteCtrl, '#0D9488', 'Mineral Teal')
    expect(inheritResult.tokenPatch).toEqual({ accent: '#0D9488', paletteName: 'Mineral Teal' })
    expect(inheritResult.briefPatch.accent).toBe('#0D9488')
  })

  it('computes Variant Tree Bezier links, hover/active highlight state, and DFS tree ordering', async () => {
    const { buildVariantTreeLinks, buildVariantTreeOrder } = await import(
      '@renderer/features/canvas/variantTreeGeometry'
    )
    const base = {
      projectId: 'p1',
      sourceFile: 'artboards/a/index.html',
      previewPath: '/artboard/p1/a/',
      width: 560,
      height: 520,
      snapshots: [],
      activeSnapshotId: 's1',
      themeMode: 'light' as const,
    }
    const nodes = [
      { ...base, id: 'ab-1', title: 'Root 1', titleEn: 'Root 1', parentId: null, x: 64, y: 40 },
      { ...base, id: 'ab-3', title: 'Root 2', titleEn: 'Root 2', parentId: null, x: 706, y: 40 },
      {
        ...base,
        id: 'ab-2',
        title: 'Fork 1',
        titleEn: 'Fork 1',
        parentId: 'ab-1',
        forkedFromSnapshotId: 's1',
        x: 64,
        y: 656,
      },
      {
        ...base,
        id: 'ab-4',
        title: 'Grandchild',
        titleEn: 'Grandchild',
        parentId: 'ab-2',
        x: 706,
        y: 656,
      },
    ]

    const links = buildVariantTreeLinks(nodes, 560, 520, 'ab-2')
    expect(links).toHaveLength(2)
    const link12 = links.find((l) => l.id === 'ab-1-ab-2')!
    const link24 = links.find((l) => l.id === 'ab-2-ab-4')!
    expect(link12.d).toMatch(/^M [\d.-]+ [\d.-]+ C /)
    expect(link12.isHighlighted).toBe(true)
    expect(link24.isHighlighted).toBe(true)

    const linksHoverRoot2 = buildVariantTreeLinks(nodes, 560, 520, 'ab-3')
    expect(linksHoverRoot2.every((l) => !l.isHighlighted)).toBe(true)

    const ordered = buildVariantTreeOrder(nodes)
    expect(ordered.map((o) => [o.artboard.id, o.depth])).toEqual([
      ['ab-1', 0],
      ['ab-2', 1],
      ['ab-4', 2],
      ['ab-3', 0],
    ])
  })

  it('places forked Variants without overlap using standard desktop VIEWPORT_SPECS defaults (1280x800)', () => {
    const parent = { id: 'ab-root', parentId: null, x: 64, y: 40, width: 0, height: 0 }
    const first = computeNonOverlappingVariantPosition([parent], parent)
    expect(first).toEqual({
      x: 64,
      y: 40 + VIEWPORT_SPECS.desktop.height + 96,
    })

    const existing = [
      parent,
      {
        id: 'ab-child-1',
        parentId: 'ab-root',
        x: first.x,
        y: first.y,
        width: VIEWPORT_SPECS.desktop.width,
        height: VIEWPORT_SPECS.desktop.height,
      },
    ]
    const second = computeNonOverlappingVariantPosition(existing, parent)
    expect(second).toEqual({
      x: 64 + VIEWPORT_SPECS.desktop.width + 82,
      y: first.y,
    })
  })

  it('guards Design Brief artifactEngine selection without side-channel token mutation and adapts defaults for Mounted Repo', () => {
    expect(resolveDefaultArtifactEngine('standalone')).toBe('auto')
    expect(resolveDefaultArtifactEngine('repo', 'vite-react')).toBe('app-runtime')
    expect(resolveDefaultArtifactEngine('repo', 'nextjs')).toBe('app-runtime')
    expect(resolveDefaultArtifactEngine('repo', 'unknown')).toBe('auto')

    const resetBrief: DesignBriefDraft = {
      id: 'brief-engine-1',
      skillSlug: 'superdesign',
      prompt: 'Build pricing console',
      accent: '#2563EB',
      direction: 'editorial',
      variantCount: 2,
      fastSkip: false,
      confirmed: false,
      artifactEngine: 'auto',
      controlValues: { palette: '#2563EB' },
      tokenPlan: {
        mode: 'reset',
        sourceSkillSlug: 'superdesign',
        accent: '#2563EB',
        paletteName: 'Cobalt Paper',
      },
    }

    const updated = computeBriefEngineUpdate(resetBrief, 'app-runtime')
    expect(updated.tokenPatch).toBeNull()
    expect(updated.briefPatch.artifactEngine).toBe('app-runtime')
    expect(updated.briefPatch.controlValues?.artifactEngine).toBe('app-runtime')

    expect(
      StartBriefInputSchema.safeParse({
        projectId: 'p1',
        skillSlug: 'superdesign',
        prompt: 'hello',
        artifactEngine: 'app-runtime',
      }).success,
    ).toBe(true)
    expect(
      ConfirmBriefInputSchema.safeParse({
        briefId: 'b1',
        projectId: 'p1',
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 2,
        fastSkip: false,
        artifactEngine: 'static',
      }).success,
    ).toBe(true)
    expect(
      SendPromptInputSchema.safeParse({
        projectId: 'p1',
        prompt: 'hello',
        artifactEngine: 'app-runtime',
      }).success,
    ).toBe(true)
    expect(
      ConfirmBriefInputSchema.safeParse({
        briefId: 'b1',
        projectId: 'p1',
        accent: '#2563EB',
        direction: 'editorial',
        variantCount: 2,
        fastSkip: false,
        artifactEngine: 'invalid-engine',
      }).success,
    ).toBe(false)

    expect(resources.zh.translation.brief_engine_label).toBeTruthy()
    expect(resources.en.translation.brief_engine_label).toBeTruthy()
    expect(resources.zh.translation.brief_engine_app_runtime).toBeTruthy()
    expect(resources.en.translation.brief_engine_app_runtime).toBeTruthy()
    expect(resources.zh.translation.repo_framework_unknown).toBeTruthy()
    expect(resources.en.translation.repo_framework_unknown).toBeTruthy()
  })
})
