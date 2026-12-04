import { ERROR_CODES } from '@shared/constants/workbench'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import {
  ImportLocalSkillInputSchema,
  SearchSkillHubInputSchema,
  SkillSlugInputSchema,
  SwitchSkillInputSchema,
} from '@shared/ipc/schemas'
import type { DesignSkillSummary } from '@shared/types/domain'
import { type MainIpcDependencies, makePhaseStub, parseOrThrow } from './shared'

const BUNDLED_SKILLS: DesignSkillSummary[] = [
  {
    slug: 'superdesign',
    name: 'SuperDesign',
    summary: {
      zh: '代码库上下文感知、Canvas Stage 多 Variant 探索与组件落地。',
      en: 'Repo-context aware multi-variant Canvas Stage exploration and component synthesis.',
    },
    bundled: true,
    installed: true,
    hasPreset: true,
    tags: ['Skill Preset', 'MIT'],
    source: 'bundled',
  },
  {
    slug: 'ui-ux-pro-max',
    name: 'ui-ux-pro-max',
    summary: {
      zh: '内置色板/字体/样式知识库 + BM25 检索（断网 TS 自动兜底）。',
      en: 'Curated palette/typography/style knowledge base + BM25 offline TS fallback.',
    },
    bundled: true,
    installed: true,
    hasPreset: true,
    tags: ['Skill Preset', 'BM25'],
    source: 'bundled',
  },
  {
    slug: 'frontend-design',
    name: 'Frontend Design',
    summary: {
      zh: '强美学方向承诺、防 AI-slop 约束与严格无障碍底线检查。',
      en: 'Distinctive aesthetic commitment, anti-AI-slop rules & A11y baseline checks.',
    },
    bundled: true,
    installed: true,
    hasPreset: true,
    tags: ['Skill Preset', 'A11y'],
    source: 'bundled',
  },
]

const MOCK_MARKET_SKILLS: DesignSkillSummary[] = [
  {
    slug: 'editorial-landing-kit',
    name: 'editorial-landing-kit',
    summary: {
      zh: '面向品牌落地页的瑞士网格与编辑级字阶系统（标准 SKILL.md）。',
      en: 'Swiss grid & editorial typographic scale system for brand landing pages.',
    },
    bundled: false,
    installed: false,
    hasPreset: false,
    tags: ['skillhub.cn', 'SKILL.md'],
    source: 'skillhub.cn',
  },
  {
    slug: 'mobile-ios-craft',
    name: 'mobile-ios-craft',
    summary: {
      zh: '高保真移动端导航与触控热区设计规范，原生兼容视口切换。',
      en: 'High-craft mobile navigation & touch target specifications across viewports.',
    },
    bundled: false,
    installed: false,
    hasPreset: false,
    tags: ['skillhub.cn', 'Mobile'],
    source: 'skillhub.cn',
  },
]

export function registerSkillHandlers(deps: MainIpcDependencies): void {
  const { ipcMain, database } = deps

  ipcMain.handle(IPC_CHANNELS.SKILL_LIST_INSTALLED, () => {
    return BUNDLED_SKILLS
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_SWITCH_ACTIVE, (_e, raw) => {
    const input = parseOrThrow(SwitchSkillInputSchema, raw)
    const updated = database.updateProjectSkill(input.projectId, input.skillSlug)
    if (!updated) throw new Error(`${ERROR_CODES.NOT_FOUND}: Project ${input.projectId} not found`)
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_SEARCH_HUB, (_e, raw) => {
    const input = parseOrThrow(SearchSkillHubInputSchema, raw)
    const q = input.query.toLowerCase()
    if (!q) return MOCK_MARKET_SKILLS
    return MOCK_MARKET_SKILLS.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.summary.zh.toLowerCase().includes(q) ||
        s.summary.en.toLowerCase().includes(q),
    )
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_INSTALL, (_e, raw) => {
    const input = parseOrThrow(SkillSlugInputSchema, raw)
    return makePhaseStub(
      2,
      `Phase 1 Mock 契约：Design Skill "${input.slug}" 在线安装将在 Phase 2 接入。`,
      `Phase 1 mock contract: SkillHub download for "${input.slug}" will execute in Phase 2.`,
    )
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_IMPORT_LOCAL, (_e, raw) => {
    const input = parseOrThrow(ImportLocalSkillInputSchema, raw)
    return makePhaseStub(
      2,
      `Phase 1 Mock 契约：本地 SKILL.md 导入（${input.sourcePath}）将在 Phase 2 接入。`,
      `Phase 1 mock contract: Local SKILL.md import (${input.sourcePath}) will execute in Phase 2.`,
    )
  })

  ipcMain.handle(IPC_CHANNELS.SKILL_UPDATE, (_e, raw) => {
    const input = parseOrThrow(SkillSlugInputSchema, raw)
    return makePhaseStub(
      2,
      `Phase 1 Mock 契约：Design Skill "${input.slug}" 更新将在 Phase 2 接入。`,
      `Phase 1 mock contract: Skill update for "${input.slug}" is scheduled for Phase 2.`,
    )
  })
}
