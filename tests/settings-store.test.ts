import { describe, expect, it } from 'vitest'
import type { ModelRouteConfig } from '@shared/types/domain'
import {
  buildModelRouteSavePayload,
  buildReorderedSlotPayloads,
  buildToggleRoutePayload,
} from '@shared/utils/modelRoutes'
import { resources } from '@renderer/i18n'

function toConfig(
  payload: ReturnType<typeof buildModelRouteSavePayload>['payload'],
  hasSecret = true,
): ModelRouteConfig {
  return {
    ...payload,
    hasSecret,
    maskedSecret: hasSecret ? 'sk-t••••123' : null,
    updatedAt: new Date().toISOString(),
  }
}

describe('Model Route Pure Helpers & Bilingual Settings i18n', () => {
  it('generates independent UUIDs and secretRefs under the same provider and roleSlot', () => {
    let seq = 0
    const gen = () => `uuid-${++seq}`

    const first = buildModelRouteSavePayload(
      [],
      {
        provider: 'anthropic',
        roleSlot: 'architect',
        label: 'Anthropic Primary',
        baseUrl: 'https://api.anthropic.com',
        modelName: 'claude-sonnet-4-5',
        apiKey: 'sk-ant-primary-111',
      },
      gen,
    )
    expect(first.payload.id).toBe('route-uuid-1')
    expect(first.payload.secretRef).toBe('route:route-uuid-1')
    expect(first.payload.priority).toBe(1)
    expect(first.secretPlaintext).toBe('sk-ant-primary-111')

    const second = buildModelRouteSavePayload(
      [toConfig(first.payload)],
      {
        provider: 'anthropic',
        roleSlot: 'architect',
        label: 'Anthropic Backup',
        baseUrl: 'https://proxy.example.com',
        modelName: 'claude-sonnet-4-5',
        apiKey: 'sk-ant-backup-222',
      },
      gen,
    )
    expect(second.payload.id).toBe('route-uuid-2')
    expect(second.payload.secretRef).toBe('route:route-uuid-2')
    expect(second.payload.priority).toBe(2)
    expect(second.secretPlaintext).toBe('sk-ant-backup-222')
  })

  it('preserves id and secretRef when editing an existing route and reorders/toggles slot routes cleanly', () => {
    const r1 = toConfig({
      id: 'route-1',
      roleSlot: 'vision',
      provider: 'openai',
      label: 'Vision 1',
      baseUrl: 'https://api.openai.com/v1',
      modelName: 'gpt-4.1',
      priority: 1,
      enabled: true,
      secretRef: 'route:route-1',
    })
    const r2 = toConfig({
      id: 'route-2',
      roleSlot: 'vision',
      provider: 'gemini',
      label: 'Vision 2',
      baseUrl: 'https://generativelanguage.googleapis.com',
      modelName: 'gemini-2.5-flash',
      priority: 2,
      enabled: true,
      secretRef: 'route:route-2',
    })

    const edited = buildModelRouteSavePayload([r1, r2], {
      id: 'route-1',
      provider: 'openai',
      roleSlot: 'vision',
      label: 'Vision 1 Edited',
      baseUrl: 'https://api.openai.com/v1',
      modelName: 'gpt-4.1-mini',
    })
    expect(edited.payload.id).toBe('route-1')
    expect(edited.payload.secretRef).toBe('route:route-1')
    expect(edited.secretPlaintext).toBeUndefined()

    const reordered = buildReorderedSlotPayloads([r1, r2], 'route-2', 'up')
    expect(reordered.map((r) => ({ id: r.id, priority: r.priority }))).toEqual([
      { id: 'route-2', priority: 1 },
      { id: 'route-1', priority: 2 },
    ])

    const toggled = buildToggleRoutePayload(r1)
    expect(toggled.enabled).toBe(false)
  })

  it('maintains 100% bilingual parity between zh and en with zero Chinese characters in en', () => {
    const zhKeys = Object.keys(resources.zh.translation).sort()
    const enKeys = Object.keys(resources.en.translation).sort()
    expect(enKeys).toEqual(zhKeys)

    for (const [key, val] of Object.entries(resources.en.translation)) {
      expect(val, `Chinese character leaked in en.${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})
