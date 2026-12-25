import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ERROR_CODES } from '@shared/constants/workbench'
import {
  importLocalSkill,
  installSkillFromZipBuffer,
  uninstallSkill,
} from '@main/skill/skillArchive'
import { SkillRegistryClient } from '@main/skill/skillRegistry'
import {
  Bm25Index,
  parseCsvRecords,
  tokenizeBilingual,
} from '@main/skill/bm25Search'
import { runBuiltinBm25Search } from '@main/sandbox/skillScriptRunner'
import {
  loadInstalledSkills,
  parsePresetManifest,
  parseSkillMarkdown,
  resolveBundledSkillsDir,
} from '@main/skill/skillLoader'

describe('Design Skill Loader & Bundled Snapshots', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-skill-loader-'))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('parses standard SKILL.md YAML frontmatter and Markdown body', () => {
    const parsed = parseSkillMarkdown(`---
name: editorial-kit
description: Swiss editorial grid layout system
triggers:
  - editorial
  - landing-page
version: 1.2.0
license: MIT
metadata:
  author: Fly Studio
  category: layout
---

# Editorial Kit

Use crisp typographic hierarchy and 12-column grids.
`)

    expect(parsed.frontmatter.name).toBe('editorial-kit')
    expect(parsed.frontmatter.description).toBe('Swiss editorial grid layout system')
    expect(parsed.frontmatter.triggers).toEqual(['editorial', 'landing-page'])
    expect(parsed.frontmatter.version).toBe('1.2.0')
    expect(parsed.frontmatter.license).toBe('MIT')
    expect(parsed.frontmatter.metadata).toEqual({
      author: 'Fly Studio',
      category: 'layout',
    })
    expect(parsed.body).toContain('# Editorial Kit')
    expect(parsed.body).toContain('12-column grids.')
  })

  it('rejects SKILL.md missing valid frontmatter name or description', () => {
    expect(() => parseSkillMarkdown('# No Frontmatter')).toThrow()
    expect(() =>
      parseSkillMarkdown(`---
name: only-name
---
Body`),
    ).toThrow()
  })

  it('parses preset.flyui.json with quickControls, designSystemBridge, fallbackCapabilities, and attribution', () => {
    const manifest = parsePresetManifest(
      JSON.stringify({
        id: 'ui-ux-pro-max-preset',
        skillSlug: 'ui-ux-pro-max',
        displayName: { zh: 'UI/UX Pro Max', en: 'UI/UX Pro Max' },
        summary: { zh: '色板与字体 BM25 检索', en: 'Palette & typography BM25 search' },
        quickControls: [
          {
            key: 'paletteMood',
            label: { zh: '色板基调', en: 'Palette Mood' },
            type: 'chips',
            options: [{ value: 'editorial', label: { zh: '编辑感', en: 'Editorial' } }],
            defaultValue: 'editorial',
          },
        ],
        designSystemBridge: {
          sourceFileGlob: 'design-system/**/MASTER.md',
          parser: 'markdown-tokens',
        },
        fallbackCapabilities: ['ts-bm25-csv-search'],
        attribution: {
          upstreamRepo: 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill',
          license: 'MIT',
          bundledVersion: '1.0.0',
        },
      }),
    )

    expect(manifest.skillSlug).toBe('ui-ux-pro-max')
    expect(manifest.quickControls).toHaveLength(1)
    expect(manifest.designSystemBridge?.parser).toBe('markdown-tokens')
    expect(manifest.fallbackCapabilities).toEqual(['ts-bm25-csv-search'])
    expect(manifest.attribution.license).toBe('MIT')
  })

  it('loads the 3 compliant bundled Design Skills offline with LICENSE, SKILL.md, and preset.flyui.json', () => {
    const bundledDir = resolveBundledSkillsDir()
    const skills = loadInstalledSkills({
      bundledSkillsDir: bundledDir,
      userSkillsDir: join(tempDir, 'user-skills'),
    })

    const slugs = skills.map((s) => s.slug).sort()
    expect(slugs).toEqual(['frontend-design', 'superdesign', 'ui-ux-pro-max'])

    for (const sk of skills) {
      expect(sk.bundled).toBe(true)
      expect(sk.installed).toBe(true)
      expect(sk.hasPreset).toBe(true)
      expect(sk.source).toBe('bundled')
      expect(sk.preset?.attribution.upstreamRepo).toMatch(/^https:\/\//)
      expect(sk.preset?.attribution.license.length).toBeGreaterThan(0)
    }

    const uiUx = skills.find((s) => s.slug === 'ui-ux-pro-max')!
    expect(uiUx.license).toBe('MIT')
    expect(uiUx.preset?.fallbackCapabilities).toContain('ts-bm25-csv-search')

    const fe = skills.find((s) => s.slug === 'frontend-design')!
    expect(fe.license).toBe('Apache-2.0')
  })

  it('prioritizes user skills directory over bundled skills directory when slugs collide', () => {
    const bundledDir = resolveBundledSkillsDir()
    const userDir = join(tempDir, 'user-skills')
    const overrideDir = join(userDir, 'superdesign')
    mkdirSync(overrideDir, { recursive: true })
    writeFileSync(
      join(overrideDir, 'SKILL.md'),
      `---
name: SuperDesign Custom Override
description: User customized SuperDesign instructions
version: 2.5.0
license: MIT
---

Custom body
`,
      'utf8',
    )

    const customDir = join(userDir, 'custom-editorial')
    mkdirSync(customDir, { recursive: true })
    writeFileSync(
      join(customDir, 'SKILL.md'),
      `---
name: Custom Editorial
description: Third-party local editorial skill
triggers: [editorial]
---

Body
`,
      'utf8',
    )

    const skills = loadInstalledSkills({
      bundledSkillsDir: bundledDir,
      userSkillsDir: userDir,
    })

    const overridden = skills.find((s) => s.slug === 'superdesign')!
    expect(overridden.name).toBe('SuperDesign Custom Override')
    expect(overridden.version).toBe('2.5.0')
    expect(overridden.bundled).toBe(true)

    const custom = skills.find((s) => s.slug === 'custom-editorial')!
    expect(custom.bundled).toBe(false)
    expect(custom.source).toBe('local')
  })
})

describe('Isomorphic TS BM25 Design Knowledge Search', () => {
  function loadBundledCsvIndex(): Bm25Index {
    const dataDir = join(resolveBundledSkillsDir(), 'ui-ux-pro-max', 'data')
    const index = new Bm25Index()
    for (const file of readdirSync(dataDir).filter((f) => f.endsWith('.csv'))) {
      const category = file.replace(/\.csv$/, '')
      const records = parseCsvRecords(readFileSync(join(dataDir, file), 'utf8'))
      index.addRecords(category, records)
    }
    return index
  }

  it('parses quoted CSV fields and tokenizes English and Chinese text', () => {
    const rows = parseCsvRecords(
      'id,name,notes\nrow-1,"Cobalt, Paper","clean editorial 钴蓝 纸感"\n',
    )
    expect(rows).toEqual([
      { id: 'row-1', name: 'Cobalt, Paper', notes: 'clean editorial 钴蓝 纸感' },
    ])

    const tokens = tokenizeBilingual('Cobalt 暗黑音频')
    expect(tokens).toContain('cobalt')
    expect(tokens).toContain('暗黑')
    expect(tokens).toContain('音频')
  })

  it('ranks bundled CSV palettes, typography, styles, and UX rules for English queries', () => {
    const index = loadBundledCsvIndex()

    const fintechHits = index.search('fintech teal analytics restrained', 3)
    expect(fintechHits.length).toBeGreaterThan(0)
    expect(fintechHits[0].id).toBe('pal-mineral-teal')
    expect(fintechHits[0].category).toBe('palettes')
    expect(fintechHits[0].score).toBeGreaterThan(0)

    const a11yHits = index.search('wcag contrast accessibility', 3)
    expect(a11yHits.length).toBeGreaterThan(0)
    expect(a11yHits[0].id).toBe('ux-wcag-contrast')
    expect(a11yHits[0].category).toBe('ux-guidelines')
  })

  it('ranks bundled CSV design knowledge bases for Chinese queries', () => {
    const index = loadBundledCsvIndex()

    const audioHits = index.search('暗房 音频 信号橙', 3)
    expect(audioHits.length).toBeGreaterThan(0)
    expect(audioHits[0].id).toBe('pal-obsidian-audio')

    const swissHits = index.search('瑞士网格 留白 细线', 3)
    expect(swissHits.length).toBeGreaterThan(0)
    expect(swissHits[0].id).toBe('sty-swiss-grid')

    const typoHits = index.search('等宽数字 仪表盘', 3)
    expect(typoHits.length).toBeGreaterThan(0)
    expect(existsSync(join(resolveBundledSkillsDir(), 'ui-ux-pro-max', 'data', 'ux-guidelines.csv'))).toBe(true)
    expect(typoHits.some((h) => h.id === 'ux-tabular-nums')).toBe(true)
  })

  it('matches domain palettes, desktop layouts, typography, and UX craft guidelines via runBuiltinBm25Search across expanded bilingual CSV datasets', () => {
    const uiUxDir = join(resolveBundledSkillsDir(), 'ui-ux-pro-max')
    const dataDir = join(uiUxDir, 'data')

    // Verify all 4 CSV knowledge tables are rich (>= 18 entries each) while preserving legacy IDs
    const palettes = parseCsvRecords(readFileSync(join(dataDir, 'palettes.csv'), 'utf8'))
    const styles = parseCsvRecords(readFileSync(join(dataDir, 'styles.csv'), 'utf8'))
    const typography = parseCsvRecords(readFileSync(join(dataDir, 'typography.csv'), 'utf8'))
    const uxRules = parseCsvRecords(readFileSync(join(dataDir, 'ux-guidelines.csv'), 'utf8'))
    expect(palettes.length).toBeGreaterThanOrEqual(18)
    expect(styles.length).toBeGreaterThanOrEqual(18)
    expect(typography.length).toBeGreaterThanOrEqual(18)
    expect(uxRules.length).toBeGreaterThanOrEqual(18)
    expect(palettes.some((r) => r.id === 'pal-cobalt-paper')).toBe(true)
    expect(palettes.some((r) => r.id === 'pal-obsidian-audio')).toBe(true)

    // 1) Personal finance & monthly budget (Chinese + English)
    const budgetPalZh = runBuiltinBm25Search({
      skillDir: uiUxDir,
      query: '个人记账与月度预算应用',
      category: 'palettes',
      limit: 3,
    })
    expect(budgetPalZh.ok).toBe(true)
    expect(budgetPalZh.mode).toBe('ts-bm25')
    expect(budgetPalZh.hits?.[0]?.id).toBe('pal-warm-ledger-sage')

    const budgetStyleZh = runBuiltinBm25Search({
      skillDir: uiUxDir,
      query: '个人记账与月度预算应用',
      category: 'styles',
      limit: 3,
    })
    expect(budgetStyleZh.hits?.[0]?.id).toBe('sty-sidebar-finance-cockpit')

    const budgetPalEn = runBuiltinBm25Search({
      skillDir: uiUxDir,
      query: 'personal finance monthly budget expense tracker',
      category: 'palettes',
      limit: 3,
    })
    expect(budgetPalEn.hits?.[0]?.id).toBe('pal-warm-ledger-sage')

    // 2) AI Studio / Agent Workbench (Chinese + English)
    const aiPalZh = runBuiltinBm25Search({
      skillDir: uiUxDir,
      query: 'AI 智能体工作台控制台',
      category: 'palettes',
      limit: 3,
    })
    expect(aiPalZh.hits?.[0]?.id).toBe('pal-obsidian-ai-studio')

    const aiStyleEn = runBuiltinBm25Search({
      skillDir: uiUxDir,
      query: 'AI studio agent workspace prompt console',
      category: 'styles',
      limit: 3,
    })
    expect(aiStyleEn.hits?.[0]?.id).toBe('sty-three-pane-ai-workbench')

    // 3) Specialty Coffee Brand (Chinese + English)
    const coffeePalZh = runBuiltinBm25Search({
      skillDir: uiUxDir,
      query: '精品手冲咖啡品牌官网',
      category: 'palettes',
      limit: 3,
    })
    expect(coffeePalZh.hits?.[0]?.id).toBe('pal-espresso-roastery')

    const coffeeStyleEn = runBuiltinBm25Search({
      skillDir: uiUxDir,
      query: 'specialty coffee roastery brand editorial showroom',
      category: 'styles',
      limit: 3,
    })
    expect(['sty-editorial-magazine-split', 'sty-warm-commerce-showroom']).toContain(
      coffeeStyleEn.hits?.[0]?.id,
    )

    // 4) Data visualization & desktop 1280x800 craft guidelines
    const vizRule = runBuiltinBm25Search({
      skillDir: uiUxDir,
      query: '预算 折线图 环形图 数据可视化',
      category: 'ux-guidelines',
      limit: 3,
    })
    expect(vizRule.hits?.some((h) => h.id === 'ux-inline-svg-charts')).toBe(true)
  })
})

function buildTestZipBuffer(
  entries: Array<{ name: string; content: string | Buffer; unixMode?: number; compressed?: boolean }>,
): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawBuf = typeof entry.content === 'string' ? Buffer.from(entry.content, 'utf8') : entry.content
    const useDeflate = entry.compressed !== false
    const payloadBuf = useDeflate ? deflateRawSync(rawBuf) : rawBuf
    const method = useDeflate ? 8 : 0

    // Compute simple CRC32
    let crc = 0xffffffff
    for (let i = 0; i < rawBuf.length; i += 1) {
      crc ^= rawBuf[i]
      for (let b = 0; b < 8; b += 1) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
    }
    crc = (crc ^ 0xffffffff) >>> 0

    const localHeader = Buffer.alloc(30 + nameBuf.length)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(payloadBuf.length, 18)
    localHeader.writeUInt32LE(rawBuf.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)
    nameBuf.copy(localHeader, 30)

    localParts.push(localHeader, payloadBuf)

    const centralHeader = Buffer.alloc(46 + nameBuf.length)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE((3 << 8) | 20, 4) // Unix version made by
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(payloadBuf.length, 20)
    centralHeader.writeUInt32LE(rawBuf.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    const unixMode = entry.unixMode ?? 0o100644
    centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38)
    centralHeader.writeUInt32LE(offset, 42)
    nameBuf.copy(centralHeader, 46)
    centralParts.push(centralHeader)

    offset += localHeader.length + payloadBuf.length
  }

  const centralDirBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDirBuf, eocd])
}

describe('Safe Skill Archive / Directory Importer & Uninstall', () => {
  let tempDir: string
  let userSkillsDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-skill-import-'))
    userSkillsDir = join(tempDir, 'user-skills')
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('imports a valid wrapped .zip archive atomically and supports uninstalling third-party skills', () => {
    const zipBuf = buildTestZipBuffer([
      {
        name: 'my-nordic-skill-main/SKILL.md',
        content: `---
name: nordic-grid
description: Minimal Nordic editorial design skill
triggers: [nordic, editorial]
version: 1.1.0
license: MIT
---

# Nordic Grid
`,
      },
      {
        name: 'my-nordic-skill-main/references/notes.md',
        content: '# Notes\nUse generous margins.',
      },
    ])

    const zipFile = join(tempDir, 'nordic.zip')
    writeFileSync(zipFile, zipBuf)

    const imported = importLocalSkill({
      sourcePath: zipFile,
      userSkillsDir,
      bundledSkillsDir: resolveBundledSkillsDir(),
    })

    expect(imported.ok).toBe(true)
    expect(imported.slug).toBe('nordic-grid')
    expect(existsSync(join(userSkillsDir, 'nordic-grid', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(userSkillsDir, 'nordic-grid', 'references', 'notes.md'))).toBe(true)

    const removed = uninstallSkill({
      slug: 'nordic-grid',
      userSkillsDir,
      bundledSkillsDir: resolveBundledSkillsDir(),
    })
    expect(removed.ok).toBe(true)
    expect(existsSync(join(userSkillsDir, 'nordic-grid'))).toBe(false)
  })

  it('rejects Zip Slip path traversal, absolute paths, and symlink entries in .zip', () => {
    const traversalZip = buildTestZipBuffer([
      { name: 'SKILL.md', content: '---\nname: evil\ndescription: bad\n---\n' },
      { name: '../../escape.txt', content: 'pwned' },
    ])
    const res1 = installSkillFromZipBuffer({
      zipBuffer: traversalZip,
      userSkillsDir,
      bundledSkillsDir: resolveBundledSkillsDir(),
    })
    expect(res1.ok).toBe(false)
    expect(res1.code).toBe(ERROR_CODES.SECURITY_VIOLATION)
    expect(existsSync(join(tempDir, 'escape.txt'))).toBe(false)
    expect(existsSync(join(userSkillsDir, 'evil'))).toBe(false)

    const absZip = buildTestZipBuffer([
      { name: '/tmp/evil.txt', content: 'pwned' },
      { name: 'SKILL.md', content: '---\nname: abs-evil\ndescription: bad\n---\n' },
    ])
    const res2 = installSkillFromZipBuffer({ zipBuffer: absZip, userSkillsDir })
    expect(res2.ok).toBe(false)
    expect(res2.code).toBe(ERROR_CODES.SECURITY_VIOLATION)

    const symlinkZip = buildTestZipBuffer([
      { name: 'SKILL.md', content: '---\nname: sym-evil\ndescription: bad\n---\n' },
      { name: 'leak-link', content: '/etc/passwd', unixMode: 0o120777 },
    ])
    const res3 = installSkillFromZipBuffer({ zipBuffer: symlinkZip, userSkillsDir })
    expect(res3.ok).toBe(false)
    expect(res3.code).toBe(ERROR_CODES.SECURITY_VIOLATION)
    expect(existsSync(join(userSkillsDir, 'sym-evil'))).toBe(false)
  })

  it('rejects local directories containing symlinks or missing SKILL.md', () => {
    const badDir = join(tempDir, 'no-skill-dir')
    mkdirSync(badDir, { recursive: true })
    writeFileSync(join(badDir, 'README.md'), 'Not a skill', 'utf8')
    const missingRes = importLocalSkill({ sourcePath: badDir, userSkillsDir })
    expect(missingRes.ok).toBe(false)
    expect(missingRes.code).toBe(ERROR_CODES.INVALID_SKILL)

    const symDir = join(tempDir, 'sym-skill-dir')
    mkdirSync(symDir, { recursive: true })
    writeFileSync(
      join(symDir, 'SKILL.md'),
      '---\nname: sym-dir\ndescription: has symlink\n---\n',
      'utf8',
    )
    const outsideTarget = join(tempDir, 'secret.txt')
    writeFileSync(outsideTarget, 'secret', 'utf8')
    symlinkSync(outsideTarget, join(symDir, 'outside-link.txt'))

    const symRes = importLocalSkill({ sourcePath: symDir, userSkillsDir })
    expect(symRes.ok).toBe(false)
    expect(symRes.code).toBe(ERROR_CODES.SECURITY_VIOLATION)
    expect(existsSync(join(userSkillsDir, 'sym-dir'))).toBe(false)
  })

  it('refuses to uninstall bundled protected Design Skills', () => {
    for (const slug of ['ui-ux-pro-max', 'superdesign', 'frontend-design']) {
      const res = uninstallSkill({
        slug,
        userSkillsDir,
        bundledSkillsDir: resolveBundledSkillsDir(),
      })
      expect(res.ok).toBe(false)
      expect(res.code).toBe(ERROR_CODES.PROTECTED_SKILL)
      expect(res.messageEn.toLowerCase()).toContain('protected')
    }
  })
})

describe('Online SkillRegistryProvider (Loopback HTTP Stub)', () => {
  let tempDir: string
  let userSkillsDir: string
  let server: Server
  let baseUrl: string
  let remoteVersion = '1.0.0'
  let failMode: 'none' | 'http500' | 'zipSlip' = 'none'

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fly-ui-skill-registry-'))
    userSkillsDir = join(tempDir, 'user-skills')
    remoteVersion = '1.0.0'
    failMode = 'none'

    server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', baseUrl || 'http://127.0.0.1')
      if (failMode === 'http500') {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Registry unavailable' }))
        return
      }

      if (reqUrl.pathname === '/api/v1/search') {
        const q = (reqUrl.searchParams.get('q') ?? '').toLowerCase()
        const catalog = [
          {
            slug: 'editorial-landing-kit',
            displayName: 'Editorial Landing Kit',
            summary: {
              zh: '瑞士网格与编辑级字阶系统',
              en: 'Swiss grid & editorial typographic scale system.',
            },
            version: remoteVersion,
            tags: ['editorial', 'SKILL.md'],
          },
          {
            slug: 'mobile-ios-craft',
            displayName: 'Mobile iOS Craft',
            summary: {
              zh: '移动端触控热区设计规范',
              en: 'High-craft mobile navigation & touch targets.',
            },
            version: '1.0.0',
            tags: ['mobile', 'a11y'],
          },
        ]
        const filtered = q
          ? catalog.filter(
              (c) =>
                c.slug.includes(q) ||
                c.displayName.toLowerCase().includes(q) ||
                c.summary.en.toLowerCase().includes(q),
            )
          : catalog
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ results: filtered }))
        return
      }

      if (reqUrl.pathname === '/api/v1/skills/editorial-landing-kit') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            slug: 'editorial-landing-kit',
            displayName: 'Editorial Landing Kit',
            version: remoteVersion,
            downloadUrl: `${baseUrl}/downloads/editorial-landing-kit-${remoteVersion}.zip`,
          }),
        )
        return
      }

      if (reqUrl.pathname.startsWith('/downloads/editorial-landing-kit-')) {
        const zipBuf =
          failMode === 'zipSlip'
            ? buildTestZipBuffer([
                {
                  name: 'SKILL.md',
                  content: '---\nname: editorial-landing-kit\ndescription: bad\n---\n',
                },
                { name: '../evil.txt', content: 'escape' },
              ])
            : buildTestZipBuffer([
                {
                  name: 'editorial-landing-kit/SKILL.md',
                  content: `---
name: editorial-landing-kit
description: Swiss grid & editorial typographic scale system.
triggers: [editorial]
version: ${remoteVersion}
license: MIT
---

# Editorial Landing Kit v${remoteVersion}
`,
                },
              ])
        res.writeHead(200, { 'Content-Type': 'application/zip' })
        res.end(zipBuf)
        return
      }

      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Not found' }))
    })

    await new Promise<void>((resolveReady) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number }
        baseUrl = `http://127.0.0.1:${addr.port}`
        resolveReady()
      })
    })
  })

  afterEach(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('searches, installs, and updates a Design Skill via ClawHub-compatible HTTP API', async () => {
    const client = new SkillRegistryClient({
      userSkillsDir,
      bundledSkillsDir: resolveBundledSkillsDir(),
    })

    const searchRes = await client.searchHub({
      query: 'editorial',
      registry: 'skillhub.cn',
      baseUrl,
    })
    expect(searchRes.ok).toBe(true)
    expect(searchRes.items).toHaveLength(1)
    expect(searchRes.items[0].slug).toBe('editorial-landing-kit')
    expect(searchRes.items[0].source).toBe('skillhub.cn')

    const installRes = await client.installSkill({
      slug: 'editorial-landing-kit',
      registry: 'skillhub.cn',
      baseUrl,
    })
    expect(installRes.ok).toBe(true)
    expect(installRes.skill?.version).toBe('1.0.0')
    expect(readFileSync(join(userSkillsDir, 'editorial-landing-kit', 'SKILL.md'), 'utf8')).toContain(
      'v1.0.0',
    )

    // Publish remote v1.2.0 and update
    remoteVersion = '1.2.0'
    const updateRes = await client.updateSkill({
      slug: 'editorial-landing-kit',
      registry: 'skillhub.cn',
      baseUrl,
    })
    expect(updateRes.ok).toBe(true)
    expect(updateRes.skill?.version).toBe('1.2.0')
    expect(readFileSync(join(userSkillsDir, 'editorial-landing-kit', 'SKILL.md'), 'utf8')).toContain(
      'v1.2.0',
    )
  })

  it('supports direct archive / GitHub archive URL install and rejects offline or HTTP error cleanly', async () => {
    const client = new SkillRegistryClient({
      userSkillsDir,
      bundledSkillsDir: resolveBundledSkillsDir(),
    })

    const directRes = await client.installSkill({
      slug: 'editorial-landing-kit',
      registry: 'github',
      downloadUrl: `${baseUrl}/downloads/editorial-landing-kit-1.0.0.zip`,
    })
    expect(directRes.ok).toBe(true)
    expect(directRes.skill?.source).toBe('github')

    // HTTP 500 error must return ok: false and never fake success
    failMode = 'http500'
    const errSearch = await client.searchHub({ query: 'editorial', registry: 'skillhub.cn', baseUrl })
    expect(errSearch.ok).toBe(false)
    expect(errSearch.error?.message.length).toBeGreaterThan(0)
    expect(errSearch.error?.messageEn.length).toBeGreaterThan(0)

    const errInstall = await client.installSkill({
      slug: 'mobile-ios-craft',
      registry: 'skillhub.cn',
      baseUrl,
    })
    expect(errInstall.ok).toBe(false)
    expect(existsSync(join(userSkillsDir, 'mobile-ios-craft'))).toBe(false)

    // Zip Slip from remote archive must also be blocked
    failMode = 'zipSlip'
    const slipInstall = await client.installSkill({
      slug: 'editorial-landing-kit',
      registry: 'skillhub.cn',
      baseUrl,
    })
    expect(slipInstall.ok).toBe(false)
    expect(slipInstall.code).toBe(ERROR_CODES.SECURITY_VIOLATION)

    // Offline unreachable port
    const offlineInstall = await client.installSkill({
      slug: 'offline-skill',
      registry: 'skillhub.cn',
      baseUrl: 'http://127.0.0.1:1',
    })
    expect(offlineInstall.ok).toBe(false)
    expect(offlineInstall.code).toBe(ERROR_CODES.REGISTRY_ERROR)
    expect(existsSync(join(userSkillsDir, 'offline-skill'))).toBe(false)
  })
})
