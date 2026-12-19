import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { registerArtboardIframe, setPreviewOrigin } from '@renderer/features/canvas/iframeRegistry'
import {
  formatCleanAssetPath,
  TokensTabPanel,
} from '@renderer/features/inspector/RightInspector'
import i18n from '@renderer/i18n'
import { useHistoryStore } from '@renderer/stores/useHistoryStore'
import { useProjectStore } from '@renderer/stores/useProjectStore'
import { DEFAULT_PROJECT_TOKENS } from '@shared/constants/workbench'
import type { Artboard, ProjectMeta, ProjectTokensPatch } from '@shared/types/domain'
import { mergeProjectTokens } from '@shared/utils/workbenchMath'

describe('Phase 4 Renderer Project Tokens UI, Debounced Undo/Redo & Clean Asset Copy (#17)', () => {
  it('broadcasts full tokens to all iframes and coalesces rapid token edits for lossless Undo/Redo', async () => {
    const initialProject: ProjectMeta = {
      id: 'proj-tok-hist',
      name: 'Token History',
      mode: 'standalone',
      rootPath: '/tmp/tok-hist',
      activeSkillSlug: 'superdesign',
      tokens: mergeProjectTokens(DEFAULT_PROJECT_TOKENS),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const updateTokensSpy = vi.fn(
      async (input: { projectId: string; tokens: ProjectTokensPatch }) => {
        const cur = useProjectStore.getState().currentProject ?? initialProject
        return {
          ...cur,
          tokens: mergeProjectTokens(cur.tokens, input.tokens, cur.activeSkillSlug),
        }
      },
    )
    const iframeAPost = vi.fn()
    const iframeBPost = vi.fn()
    const docVars = new Map<string, string>()

    const prevWindow = (globalThis as { window?: unknown }).window
    const prevDocument = (globalThis as { document?: unknown }).document
    ;(globalThis as unknown as { window: unknown }).window = {
      flyApi: {
        project: { updateTokens: updateTokensSpy },
      },
    }
    ;(globalThis as unknown as { document: unknown }).document = {
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => docVars.set(k, v),
        },
      },
    }

    setPreviewOrigin('http://127.0.0.1:43210')
    registerArtboardIframe('ab-static-1', {
      contentWindow: { postMessage: iframeAPost },
    } as unknown as HTMLIFrameElement)
    registerArtboardIframe('ab-runtime-2', {
      contentWindow: { postMessage: iframeBPost },
    } as unknown as HTMLIFrameElement)

    const abStub: Artboard = {
      id: 'ab-static-1',
      projectId: initialProject.id,
      title: 'Static',
      titleEn: 'Static',
      parentId: null,
      artifactTier: 'static',
      sourceFile: 'artboards/ab-static-1/index.html',
      previewPath: `/artboard/${initialProject.id}/ab-static-1/`,
      x: 0,
      y: 0,
      width: 560,
      height: 520,
      snapshots: [],
      activeSnapshotId: '',
      themeMode: 'light',
    }

    useHistoryStore.getState().clear()
    useProjectStore.setState({
      currentProject: initialProject,
      recentProjects: [initialProject],
      artboards: [abStub, { ...abStub, id: 'ab-runtime-2', artifactTier: 'app-runtime' }],
      assets: [],
    })

    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:01.000Z'))
      await useProjectStore.getState().updateProjectTokens({ radius: 12 })

      vi.setSystemTime(new Date('2026-01-01T00:00:01.180Z'))
      await useProjectStore.getState().updateProjectTokens({ radius: 16 })

      vi.setSystemTime(new Date('2026-01-01T00:00:01.350Z'))
      await useProjectStore.getState().updateProjectTokens({
        radius: 20,
        colors: { background: '#FEF3C7' },
        shadows: { card: '0 6px 18px rgba(0, 0, 0, 0.14)' },
      })

      expect(useHistoryStore.getState().past).toHaveLength(1)
      const coalesced = useHistoryStore.getState().past[0]
      expect(coalesced.kind).toBe('tokens')
      if (coalesced.kind === 'tokens') {
        expect(coalesced.before.radius).toBe(10)
        expect(coalesced.before.colors.background).toBe('#FAF9F6')
        expect(coalesced.after.radius).toBe(20)
        expect(coalesced.after.colors.background).toBe('#FEF3C7')
      }

      expect(iframeAPost).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: 'FLY_APPLY_TOKENS',
          tokens: expect.objectContaining({
            radius: 20,
            colors: expect.objectContaining({ background: '#FEF3C7' }),
            shadows: expect.objectContaining({ card: '0 6px 18px rgba(0, 0, 0, 0.14)' }),
          }),
        }),
        'http://127.0.0.1:43210',
      )
      expect(iframeBPost).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'FLY_APPLY_TOKENS' }),
        'http://127.0.0.1:43210',
      )
      expect(docVars.get('--proj-bg')).toBe('#FEF3C7')
      expect(docVars.get('--proj-shadow-card')).toBe('0 6px 18px rgba(0, 0, 0, 0.14)')

      // Edit after > 600ms creates a second distinct history entry
      vi.setSystemTime(new Date('2026-01-01T00:00:02.100Z'))
      await useProjectStore
        .getState()
        .updateProjectTokens({ accent: '#EA580C', colors: { accent: '#EA580C' } })
      expect(useHistoryStore.getState().past).toHaveLength(2)

      // Undo restores accent back to #2563EB while keeping radius 20
      expect(await useHistoryStore.getState().undo()).toBe(true)
      expect(useProjectStore.getState().currentProject?.tokens.accent).toBe('#2563EB')
      expect(useProjectStore.getState().currentProject?.tokens.radius).toBe(20)

      // Second Undo restores entire coalesced batch back to radius 10 & original background
      expect(await useHistoryStore.getState().undo()).toBe(true)
      expect(useProjectStore.getState().currentProject?.tokens.radius).toBe(10)
      expect(useProjectStore.getState().currentProject?.tokens.colors.background).toBe('#FAF9F6')
      expect(docVars.get('--proj-bg')).toBe('#FAF9F6')

      // Redo reapplies coalesced batch
      expect(await useHistoryStore.getState().redo()).toBe(true)
      expect(useProjectStore.getState().currentProject?.tokens.radius).toBe(20)
      expect(useProjectStore.getState().currentProject?.tokens.colors.background).toBe('#FEF3C7')
    } finally {
      vi.useRealTimers()
      useHistoryStore.getState().clear()
      registerArtboardIframe('ab-static-1', null)
      registerArtboardIframe('ab-runtime-2', null)
      setPreviewOrigin('')
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
      ;(globalThis as unknown as { document?: unknown }).document = prevDocument
    }
  })

  it('renders full structured Tokens controls and clean ./assets/<fileName> path in RightInspector in both zh and en', () => {
    const project: ProjectMeta = {
      id: 'proj-tok-ui',
      name: 'Inspector Tokens UI',
      mode: 'repo',
      rootPath: '/tmp/tok-ui',
      activeSkillSlug: 'superdesign',
      tokens: mergeProjectTokens(DEFAULT_PROJECT_TOKENS, {
        accent: '#0D9488',
        radius: 14,
        colors: {
          accent: '#0D9488',
          background: '#F8FAFC',
          surface: '#FFFFFF',
          text: '#0F172A',
          muted: '#64748B',
          border: '#CBD5E1',
        },
        typography: {
          fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
          headingFamily: "'Newsreader', Georgia, serif",
          baseSizePx: 15,
        },
        radiusTokens: {
          smPx: 8,
          mdPx: 14,
          lgPx: 22,
        },
        shadows: {
          card: '0 2px 8px rgba(15, 23, 42, 0.08)',
          elevated: '0 16px 36px -10px rgba(15, 23, 42, 0.22)',
        },
      }),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    const assets = [
      {
        fileName: 'hero-banner.png',
        relativePath: '.fly-ui/assets/hero-banner.png',
        previewUrl: '/assets/proj-tok-ui/hero-banner.png',
        mimeType: 'image/png',
        sizeBytes: 2048,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]

    const html = renderToStaticMarkup(
      React.createElement(TokensTabPanel, {
        currentProject: project,
        assets,
        previewBaseUrl: 'http://127.0.0.1:43210',
        importingAsset: false,
        onImportAsset: () => {},
        onCopyAssetPath: () => {},
        onUpdateTokens: () => {},
      }),
    )

    for (const id of [
      'token-color-accent',
      'token-color-background',
      'token-color-surface',
      'token-color-text',
      'token-color-muted',
      'token-color-border',
    ]) {
      expect(html).toContain(`data-testid="${id}"`)
    }
    expect(html).toContain('#0D9488')
    expect(html).toContain('#F8FAFC')
    expect(html).toContain('#0F172A')
    expect(html).toContain('#CBD5E1')

    expect(html).toContain('data-testid="token-font-body"')
    expect(html).toContain('data-testid="token-font-heading"')
    expect(html).toContain('data-testid="token-base-size"')
    expect(html).toContain('Newsreader')

    expect(html).toContain('data-testid="token-radius-range"')
    expect(html).toContain('data-testid="token-radius-sm"')
    expect(html).toContain('data-testid="token-radius-md"')
    expect(html).toContain('data-testid="token-radius-lg"')
    expect(html).toContain('data-testid="token-shadow-card"')
    expect(html).toContain('data-testid="token-shadow-elevated"')

    expect(formatCleanAssetPath('hero-banner.png')).toBe('./assets/hero-banner.png')
    expect(html).toContain('./assets/hero-banner.png')
    expect(html).not.toContain('· /assets/proj-tok-ui/hero-banner.png')

    const prevLng = i18n.language
    void i18n.changeLanguage('en')
    try {
      const enHtml = renderToStaticMarkup(
        React.createElement(TokensTabPanel, {
          currentProject: project,
          assets,
          previewBaseUrl: 'http://127.0.0.1:43210',
          importingAsset: false,
          onImportAsset: () => {},
          onCopyAssetPath: () => {},
          onUpdateTokens: () => {},
        }),
      )
      expect(enHtml).toContain('Semantic Colors')
      expect(enHtml).toContain('Card Shadow')
      expect(enHtml).toContain('Copy Path')
      expect(/[\u4e00-\u9fff]/.test(enHtml)).toBe(false)
    } finally {
      void i18n.changeLanguage(prevLng)
    }
  })
})
