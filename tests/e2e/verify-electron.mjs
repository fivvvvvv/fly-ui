import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { verifyStandaloneReactArtboard } from '../../scripts/verify-standalone-react.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../..')
const SCREENSHOTS_DIR = process.env.FLY_UI_E2E_SCREENSHOTS || ''
if (SCREENSHOTS_DIR) {
  mkdirSync(SCREENSHOTS_DIR, { recursive: true })
}

const userDataDir = mkdtempSync(join(tmpdir(), 'fly-ui-e2e-'))
const sampleAttachPath = join(userDataDir, 'sample-spec.md')
writeFileSync(sampleAttachPath, '# Attached Spec\n- Keep zero AI-slop\n- Use tabular-nums\n', 'utf8')
const CDP_PORT = Number(process.env.FLY_UI_CDP_PORT || 9231)

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function startLoopbackLlmStub() {
  const stats = {
    primary429Hits: 0,
    backupHits: 0,
    probeHits: 0,
    l2Calls: 0,
    obsFailAttempts: 0,
    obsRuntimeFixCalls: 0,
    visionAuditCalls: 0,
    visionAuditHadImage: 0,
    visionDegradeHits: 0,
    architectHealCalls: 0,
    architectRollbackCalls: 0,
  }

  const extractMessageText = (content) => {
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      return content
        .filter((part) => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n')
    }
    return ''
  }

  const hasImagePart = (content) =>
    Array.isArray(content) &&
    content.some(
      (part) =>
        part &&
        typeof part === 'object' &&
        part.type === 'image_url' &&
        typeof part.image_url?.url === 'string' &&
        part.image_url.url.startsWith('data:image/png;base64,'),
    )

  const buildGeneratedHtml = (title, isDark) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <style>
    :root {
      --proj-accent: #0D9488;
      --proj-radius: 10px;
      --proj-font: 'Inter', sans-serif;
    }
    body {
      margin: 0;
      padding: 24px;
      background: ${isDark ? '#111215' : '#FAF9F6'};
      color: ${isDark ? '#F4F4F5' : '#141413'};
      font-family: var(--proj-font);
    }
    .cta {
      background: var(--proj-accent);
      color: #ffffff;
      border: none;
      border-radius: var(--proj-radius);
      padding: 10px 18px;
      font-weight: 600;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <!-- Preserved Static Header Comment -->
  <main>
    <svg width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="var(--proj-accent)" /></svg>
    <h1>${title}</h1>
    <button class="cta">Explore Studio</button>
    <img src="https://offline-blocked.example.com/static-hero.png" alt="Static Hero" width="240" height="100" />
  </main>
</body>
</html>`

  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const rawBody = Buffer.concat(chunks).toString('utf8')
    let parsed = {}
    try {
      parsed = JSON.parse(rawBody)
    } catch {
      parsed = {}
    }

    const auth = String(req.headers.authorization || '')
    const rawSysContent = (parsed.messages || []).find((m) => m.role === 'system')?.content || ''
    const rawUserContent = (parsed.messages || []).find((m) => m.role === 'user')?.content || ''
    const sysMsg = extractMessageText(rawSysContent)
    const userMsg = extractMessageText(rawUserContent)

    // Phase 5A: Multimodal Vision Review (uses stream: false + PNG image_url)
    if (String(sysMsg).includes('Visual Audit Specialist')) {
      stats.visionAuditCalls += 1
      if (hasImagePart(rawUserContent)) {
        stats.visionAuditHadImage += 1
      }
      if (
        auth.includes('sk-vision-degrade-no-img') ||
        userMsg.includes('p5a-missing-degrade.png') ||
        userMsg.includes('p5a-degrade-overflow')
      ) {
        stats.visionDegradeHits += 1
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            error: {
              message: 'Active model does not support image_url multimodal inputs',
            },
          }),
        )
        return
      }

      let detReport = null
      const jsonIdx = userMsg.indexOf('Deterministic Audit JSON:\n')
      if (jsonIdx !== -1) {
        try {
          detReport = JSON.parse(userMsg.slice(jsonIdx + 'Deterministic Audit JSON:\n'.length).trim())
        } catch {
          detReport = null
        }
      }
      const detFaults = Number(detReport?.hardFaultCount ?? 0)
      const detIssues = Array.isArray(detReport?.deterministicIssues) ? detReport.deterministicIssues : []
      const firstLoc =
        detIssues.find((i) => typeof i?.loc === 'string' && i.loc)?.loc ??
        (Array.isArray(detReport?.matchedLocs) ? detReport.matchedLocs[0] : undefined)
      const firstCategory = detIssues[0]?.category || 'horizontal_overflow'

      const visionPayload =
        detFaults > 0
          ? {
              passed: false,
              issues: [
                {
                  severity: 'high',
                  category: firstCategory,
                  message: '多模态视觉审诊确认存在横向溢出或失效资源缺陷，需立即修复',
                  messageEn: 'Vision review confirmed horizontal overflow or broken asset defect; repair required',
                  ...(firstLoc ? { loc: firstLoc } : {}),
                  suggestion: '约束容器宽度并替换为有效内联图形',
                  suggestionEn: 'Constrain container width and replace broken image with inline vector graphic',
                },
              ],
              summary: '多模态视觉审诊发现布局或资源缺陷',
              summaryEn: 'Multimodal vision review detected layout or asset defect(s)',
            }
          : {
              passed: true,
              issues: [],
              summary: '多模态视觉审诊通过，无明显缺陷',
              summaryEn: 'Multimodal vision review passed cleanly with no defects',
            }

      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'vision-audit-ok',
          choices: [{ message: { content: JSON.stringify(visionPayload) } }],
        }),
      )
      return
    }

    // Live connection probe uses stream: false
    if (parsed.stream === false) {
      stats.probeHits += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'probe-ok', choices: [{ message: { content: 'pong' } }] }))
      return
    }

    // Primary route triggers 429 rate limit on streaming design flow calls
    if (auth.includes('sk-primary-e2e-429')) {
      stats.primary429Hits += 1
      res.writeHead(429, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Primary route rate limited (429)' } }))
      return
    }

    stats.backupHits += 1
    const hasToolReply = (parsed.messages || []).some((m) => m.role === 'tool')

    // Slow stream for cancel test
    if (String(userMsg).includes('Test cancel run flow')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"title":"Cancelling' } }] })}\n\n`)
      req.on('close', () => {
        try {
          res.end()
        } catch {
          // ignore
        }
      })
      return
    }

    // Obs T4 (#25): Intentional 401 failure with synthetic Bearer token on 1st attempt -> succeeds immediately on retry (cooldown cleared)
    if (String(userMsg).includes('OBS_FAIL_THEN_RETRY') && String(sysMsg).includes('Stage 1 Design Brief Planner')) {
      stats.obsFailAttempts += 1
      if (stats.obsFailAttempts === 1) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            error: {
              message: 'Invalid auth Bearer sk-e2e-secret-99999999 rejected by upstream',
            },
          }),
        )
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  title: '重试恢复成功 Brief',
                  titleEn: 'Recovered After Retry Brief',
                  summary: '清冷却一键重试成功恢复',
                  summaryEn: 'Recovered cleanly after one-click retry cleared cooldown',
                  accent: '#2563EB',
                  direction: 'editorial',
                  variantCount: 1,
                  artifactEngine: 'app-runtime',
                }),
              },
              finish_reason: 'stop',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    // Obs T4 (#25): Chunked Thinking Stream (OpenAI reasoning_content + inline <think> with broken JSON)
    if (String(userMsg).includes('OBS_THINKING_E2E') && String(sysMsg).includes('Stage 1 Design Brief Planner')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const thinkChunks = [
        'Evaluating layout rhythm and typography hierarchy... ',
        'Selecting single high-craft React app-runtime workspace... ',
        'Finalizing clean structured Design Brief payload.',
      ]
      for (const tc of thinkChunks) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: tc } }] })}\n\n`)
        await sleep(260)
      }
      const briefPayload = JSON.stringify({
        title: '思考流可视化控制台',
        titleEn: 'Thinking Stream Observability Console',
        summary: '验证 Thinking Stream 隔离与全布局可观测进度',
        summaryEn: 'Verifies isolated Thinking Stream and multi-layout Run Pill progress',
        accent: '#0D9488',
        direction: 'editorial',
        variantCount: 1,
        artifactEngine: 'app-runtime',
      })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: `<think>Internal noisy {broken: json} must never break parser</think>\n${briefPayload}`,
              },
              finish_reason: 'stop',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream' })

    // Stage 1 with L2 Permission Prompt check
    if (String(sysMsg).includes('Stage 1 Design Brief Planner')) {
      if (String(userMsg).includes('TRIGGER_L2_SANDBOX') && !hasToolReply) {
        stats.l2Calls += 1
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_e2e_l2',
                      function: {
                        name: 'run_sandbox_command',
                        arguments: JSON.stringify({
                          command: process.execPath,
                          args: ['-e', 'console.log("E2E_L2_APPROVED")'],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      const isPhase3App = String(userMsg).includes('PHASE3_APP_RUNTIME')
      const isPhase3Repo = String(userMsg).includes('PHASE3_MOUNTED_REPO_BRIEF')
      const isPhase3SourceTreeBrief = String(userMsg).includes('PHASE3_SOURCE_TREE')
      const isPhase4StaticBrief = String(userMsg).includes('PHASE4_STATIC_SYNC')
      const isObsCrashBrief = String(userMsg).includes('OBS_RUNTIME_CRASH_FIX')
      const isP5aCleanStatic = String(userMsg).includes('P5A_CLEAN_STATIC')
      const isP5aCleanApp = String(userMsg).includes('P5A_CLEAN_APP')
      const isP5aFaultyStatic = String(userMsg).includes('P5A_FAULTY_STATIC')
      const isP5aAutoHeal = String(userMsg).includes('P5A_AUTO_HEAL_APP')
      const isP5aDegradeHeal = String(userMsg).includes('P5A_DEGRADE_HEAL_APP')
      const isP5aRollbackHeal = String(userMsg).includes('P5A_ROLLBACK_HEAL_APP')
      const isP5aManualAudit = String(userMsg).includes('P5A_MANUAL_AUDIT_APP')
      const briefJson = JSON.stringify(
        isP5aCleanStatic
          ? {
              title: 'P5A 静态截屏靶板',
              titleEn: 'P5A Clean Static Capture Board',
              summary: '用于验证多倍率 PNG 截屏与计算样式采集',
              summaryEn: 'Verifies multi-scale PNG capture and computed style inspection',
              accent: '#0D9488',
              direction: 'editorial',
              variantCount: 1,
              artifactEngine: 'static',
            }
          : isP5aCleanApp
            ? {
                title: 'P5A React 截屏靶板',
                titleEn: 'P5A Clean React Capture Board',
                summary: '用于验证 React 工程多倍率截屏与计算样式采集',
                summaryEn: 'Verifies app-runtime multi-scale PNG capture and style inspection',
                accent: '#2563EB',
                direction: 'editorial',
                variantCount: 1,
                artifactEngine: 'app-runtime',
              }
            : isP5aFaultyStatic
              ? {
                  title: 'P5A 故障体检靶板',
                  titleEn: 'P5A Deterministic Audit Target',
                  summary: '包含故意注入的故障与合法豁免容器',
                  summaryEn: 'Contains intentional hard faults alongside exempt containers',
                  accent: '#DC2626',
                  direction: 'editorial',
                  variantCount: 1,
                  artifactEngine: 'static',
                }
              : isP5aAutoHeal
                ? {
                    title: 'P5A 自动自愈页',
                    titleEn: 'P5A Auto Self-Heal Artboard',
                    summary: '验证双阶段视觉自愈闭环',
                    summaryEn: 'Verifies two-stage Visual Self-Heal loop',
                    accent: '#0D9488',
                    direction: 'editorial',
                    variantCount: 1,
                    artifactEngine: 'app-runtime',
                  }
                : isP5aDegradeHeal
                  ? {
                      title: 'P5A 纯文本降级自愈页',
                      titleEn: 'P5A Degraded Self-Heal Artboard',
                      summary: '验证视觉不可用时纯确定性降级修复闭环',
                      summaryEn: 'Verifies deterministic-only degradation self-heal loop',
                      accent: '#0D9488',
                      direction: 'editorial',
                      variantCount: 1,
                      artifactEngine: 'app-runtime',
                    }
                  : isP5aRollbackHeal
                    ? {
                        title: 'P5A 回归回滚页',
                        titleEn: 'P5A Regression Rollback Artboard',
                        summary: '验证恶化补丁触发自动回滚守卫',
                        summaryEn: 'Verifies regression rollback guard on worsening patch',
                        accent: '#E11D48',
                        direction: 'editorial',
                        variantCount: 1,
                        artifactEngine: 'app-runtime',
                      }
                    : isP5aManualAudit
                      ? {
                          title: 'P5A 手动自检页',
                          titleEn: 'P5A Manual Audit Artboard',
                          summary: '验证顶栏手动 Visual Audit 与定位一键修复',
                          summaryEn: 'Verifies manual Visual Audit, loc highlight, and one-click heal',
                          accent: '#2563EB',
                          direction: 'editorial',
                          variantCount: 1,
                          artifactEngine: 'app-runtime',
                        }
                      : isObsCrashBrief
          ? {
              title: '运行时崩溃自愈测试页',
              titleEn: 'Runtime Crash Self-Heal Artboard',
              summary: '用于验证 React 运行时错误覆盖层与让 AI 修复闭环',
              summaryEn: 'Verifies React runtime crash overlay and Fix-with-AI Scoped Iteration loop',
              accent: '#2563EB',
              direction: 'editorial',
              variantCount: 1,
              artifactEngine: 'app-runtime',
            }
          : isPhase3App
          ? {
              title: 'Phase 3 React 遥测控制台',
              titleEn: 'Phase 3 React Telemetry Console',
              summary: '基于 React + Tailwind + Lucide 生成多文件工程',
              summaryEn: 'Multi-file React + Tailwind + Lucide workspace brief',
              accent: '#0D9488',
              direction: 'hardware',
              variantCount: 2,
            }
          : isPhase4StaticBrief
            ? {
                title: 'Phase 4 静态同步页',
                titleEn: 'Phase 4 Static Sync Page',
                summary: '生成零污染静态 HTML 测试页面',
                summaryEn: 'Zero-pollution static HTML Artboard for Phase 4 verification',
                accent: '#2563EB',
                direction: 'editorial',
                variantCount: 1,
              }
          : isPhase3SourceTreeBrief
            ? {
                title: 'SwiftUI 音频控制卡',
                titleEn: 'SwiftUI Audio Control Card',
                summary: '生成原生 SwiftUI 代码树与设计说明文档',
                summaryEn: 'Native SwiftUI source tree and design spec',
                accent: '#2563EB',
                direction: 'hardware',
                variantCount: 1,
              }
            : isPhase3Repo
            ? {
                title: 'Mounted Repo 组件方案',
                titleEn: 'Mounted Repo Component Brief',
                summary: '贴合代码仓技术栈生成组件方案',
                summaryEn: 'Matched to repository React + Vite stack',
                accent: '#E11D48',
                direction: 'editorial',
                variantCount: 1,
              }
            : {
                title: 'Kino E2E 音频工作台',
                titleEn: 'Kino E2E Audio Workstation',
                summary: '基于 Skill 规则生成双方案界面',
                summaryEn: 'Generated dual-variant workstation brief from active Design Skill',
                accent: '#0D9488',
                direction: 'editorial',
                variantCount: 2,
              },
      )
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: briefJson }, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    // Phase 5A: Architect Visual Self-Heal Specialist tool call
    const isVisualSelfHealStage = String(sysMsg).includes('Architect Visual Self-Heal Specialist')
    if (isVisualSelfHealStage) {
      if (!hasToolReply) {
        stats.architectHealCalls += 1
        let healPatchArgs
        if (String(userMsg).includes('P5A_ROLLBACK_HEAL_APP')) {
          stats.architectRollbackCalls += 1
          healPatchArgs = {
            patches: [
              {
                filePath: 'src/App.tsx',
                targetText: '  const triggerRegression = false',
                replacementText: '  const triggerRegression = true',
              },
            ],
            summary: '模拟引入运行时回归以验证自动回滚守卫',
            summaryEn: 'Injected synthetic runtime regression to test automatic rollback guard',
          }
        } else if (String(userMsg).includes('P5A_AUTO_HEAL_APP')) {
          healPatchArgs = {
            patches: [
              {
                filePath: 'src/App.tsx',
                targetText:
                  '      <div className="p5a-overflow-box bg-rose-100 p-4" style={{ width: \'2400px\' }}>P5A_AUTO_HEAL_APP</div>\n      <img src="./assets/p5a-missing-auto.png" alt="Auto Broken" width={200} height={80} />',
                replacementText:
                  '      <div className="p5a-overflow-box bg-emerald-100 p-4 rounded-lg" style={{ maxWidth: \'100%\' }}>P5A_AUTO_HEALED_OK</div>',
              },
            ],
            summary: '已修复横向溢出容器并移除失效图片引用',
            summaryEn: 'Fixed horizontal overflow container and removed broken image reference',
          }
        } else if (String(userMsg).includes('P5A_DEGRADE_HEAL_APP')) {
          healPatchArgs = {
            patches: [
              {
                filePath: 'src/App.tsx',
                targetText:
                  '      <div className="p5a-degrade-overflow bg-amber-100 p-4" style={{ width: \'2400px\' }}>P5A_DEGRADE_HEAL_APP</div>\n      <img src="./assets/p5a-missing-degrade.png" alt="Degrade Broken" width={200} height={80} />',
                replacementText:
                  '      <div className="p5a-degrade-overflow bg-emerald-100 p-4 rounded-lg" style={{ maxWidth: \'100%\' }}>P5A_DEGRADE_HEALED_OK</div>',
              },
            ],
            summary: '已依据确定性诊断完成降级自愈修复',
            summaryEn: 'Resolved layout and asset faults via deterministic-only degraded self-heal',
          }
        } else if (String(userMsg).includes('P5A_MANUAL_AUDIT_APP')) {
          healPatchArgs = {
            patches: [
              {
                filePath: 'src/App.tsx',
                targetText:
                  '      <section className="p5a-manual-overflow bg-sky-100 p-4 rounded" style={{ width: \'2400px\' }}>P5A_MANUAL_AUDIT_APP</section>',
                replacementText:
                  '      <section className="p5a-manual-overflow bg-emerald-100 p-4 rounded" style={{ maxWidth: \'100%\' }}>P5A_MANUAL_HEALED_OK</section>',
              },
            ],
            summary: '已通过手动一键修复消除横向溢出缺陷',
            summaryEn: 'Fixed horizontal overflow via manual one-click Visual Self-Heal',
          }
        } else {
          healPatchArgs = {
            patches: [],
            summary: '无需修改',
            summaryEn: 'No changes required',
          }
        }

        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_e2e_visual_heal',
                      function: {
                        name: 'patch_artboard_source',
                        arguments: JSON.stringify(healPatchArgs),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  summary: 'Visual Self-Heal 源码补丁已提交',
                  summaryEn: 'Visual Self-Heal source patch applied',
                }),
              },
              finish_reason: 'stop',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    // Stage 2: patch_artboard_source / write_artboard_files tool call -> final summary
    const isScopedIterationStage2 = String(sysMsg).includes('ITERATE MODE (SCOPED ITERATION')
    const isIterateStage2 = String(sysMsg).includes('ITERATE MODE')
    const isPhase3IterReact =
      isIterateStage2 &&
      (String(userMsg).includes('PHASE3_ITERATE_REACT') || String(sysMsg).includes('tier=app-runtime'))
    const isPhase3SourceTree = String(userMsg).includes('PHASE3_SOURCE_TREE')
    const isPhase4StaticStage2 = String(userMsg).includes('PHASE4_STATIC_SYNC')
    const isPhase3AppStage2 =
      !isPhase4StaticStage2 &&
      (String(sysMsg).includes('Artifact Engine: app-runtime') ||
        String(userMsg).includes('PHASE3_APP_RUNTIME'))

    if (!hasToolReply && isScopedIterationStage2) {
      let patchArgs
      if (String(userMsg).includes('E2E_RUNTIME_BOOM') || String(userMsg).includes('Fix the preview')) {
        stats.obsRuntimeFixCalls += 1
        patchArgs = {
          patches: [
            {
              filePath: 'src/App.tsx',
              targetText: '  const shouldCrash = true\n  if (shouldCrash) throw new Error("E2E_RUNTIME_BOOM")',
              replacementText: '  const shouldCrash = false\n  if (shouldCrash) throw new Error("E2E_RUNTIME_BOOM")',
            },
          ],
          summary: '已根据错误栈修复 React 运行时渲染崩溃',
          summaryEn: 'Fixed React runtime render crash from captured error stack',
        }
      } else if (String(userMsg).includes('PHASE4_DELEGATE_SCOPED_PATCH')) {
        patchArgs = {
          patches: [
            {
              filePath: 'src/App.tsx',
              targetText:
                '<p data-testid="dyn-metric" className="text-sm font-medium">{metricLabel}</p>',
              replacementText:
                '<p data-testid="dyn-metric" className="text-sm font-semibold text-emerald-600">{metricLabel} · LIVE</p>',
            },
          ],
          summary: '已完成动态表达式节点定点改写',
          summaryEn: 'Patched dynamic expression node via Scoped Iteration',
        }
      } else {
        patchArgs = {
          patches: [
            {
              filePath: 'src/App.tsx',
              targetText:
                '<h1 className="text-xl font-bold bg-blue-500 text-white p-4 rounded-lg border border-slate-200 shadow-sm">PHASE3_REACT_HERO</h1>',
              replacementText:
                '<h1 className="text-xl font-bold bg-blue-500 text-white p-4 rounded-lg border border-slate-200 shadow-sm">PHASE4_MARQUEE_REWRITTEN_HERO</h1>',
            },
          ],
          summary: '已完成框选区域局部迭代',
          summaryEn: 'Completed marquee scoped region rewrite',
        }
      }
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_e2e_patch',
                    function: {
                      name: 'patch_artboard_source',
                      arguments: JSON.stringify(patchArgs),
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    if (!hasToolReply) {
      let toolArgs
      if (String(userMsg).includes('P5A_CLEAN_STATIC')) {
        toolArgs = {
          artboards: [
            {
              title: 'P5A 静态截屏靶板',
              titleEn: 'P5A Clean Static Capture Board',
              themeMode: 'light',
              artifactTier: 'static',
              html: [
                '<!DOCTYPE html>',
                '<html lang="en">',
                '<head>',
                '  <meta charset="UTF-8" />',
                '  <title>P5A Clean Static</title>',
                '  <style>',
                '    html, body { margin: 0; padding: 32px; background: transparent; color: #0F172A; font-family: Inter, sans-serif; }',
                '    .p5a-card { max-width: 640px; padding: 24px; border-radius: 12px; background: #FFFFFF; border: 1px solid #CBD5E1; }',
                '    .p5a-hero { margin: 0 0 12px; font-size: 28px; font-weight: 700; color: #0F172A; }',
                '    .p5a-cta { display: inline-block; padding: 10px 20px; border-radius: 8px; background: #0D9488; color: #FFFFFF; border: none; font-size: 14px; }',
                '  </style>',
                '</head>',
                '<body>',
                '  <main class="p5a-card">',
                '    <h1 class="p5a-hero">P5A_CLEAN_STATIC_HERO</h1>',
                '    <p class="p5a-copy" style="font-size: 15px; color: #334155;">Clean static surface for multi-scale PNG capture and computed styles inspection.</p>',
                '    <button type="button" class="p5a-cta">Inspect Static Node</button>',
                '  </main>',
                '</body>',
                '</html>',
              ].join('\n'),
            },
          ],
        }
      } else if (String(userMsg).includes('P5A_CLEAN_APP')) {
        toolArgs = {
          artboards: [
            {
              title: 'P5A React 截屏靶板',
              titleEn: 'P5A Clean React Capture Board',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'src/index.css':
                  '@import "tailwindcss" source("../");\nhtml, body, #root { margin: 0; background: transparent; }\n',
                'src/App.tsx': [
                  "import { Sparkles } from 'lucide-react'",
                  'export default function App() {',
                  '  return (',
                  '    <main className="p-8 space-y-4 text-slate-900" style={{ background: "transparent" }}>',
                  '      <div className="max-w-xl rounded-xl border border-slate-200 bg-white p-6 space-y-3">',
                  '        <div className="flex items-center gap-2 text-teal-600"><Sparkles className="w-5 h-5" /><span className="text-xs font-semibold">PHASE 5A CDP</span></div>',
                  '        <h1 className="p5a-app-hero text-2xl font-bold text-slate-900">P5A_CLEAN_APP_HERO</h1>',
                  '        <p className="text-sm text-slate-600">Clean React app-runtime surface for multi-scale capture and computed style inspection.</p>',
                  '        <button type="button" className="p5a-app-cta px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium">Inspect React Node</button>',
                  '      </div>',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else if (String(userMsg).includes('P5A_FAULTY_STATIC')) {
        toolArgs = {
          artboards: [
            {
              title: 'P5A 故障体检靶板',
              titleEn: 'P5A Deterministic Audit Target',
              themeMode: 'light',
              artifactTier: 'static',
              html: [
                '<!DOCTYPE html>',
                '<html lang="en">',
                '<head>',
                '  <meta charset="UTF-8" />',
                '  <title>P5A Faulty Audit Target</title>',
                '  <style>',
                '    body { margin: 0; padding: 24px; background: #FAF9F6; color: #0F172A; font-family: Inter, sans-serif; }',
                '    .p5a-legal-scroll { width: 320px; overflow-x: auto; border: 1px solid #CBD5E1; padding: 8px; margin-bottom: 12px; }',
                '    .p5a-scroll-inner { width: 1800px; height: 32px; background: #E0F2FE; }',
                '    .p5a-ellipsis-title { width: 140px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 16px; }',
                '  </style>',
                '</head>',
                '<body>',
                '  <main>',
                '    <h1>P5A_FAULTY_AUDIT_TARGET</h1>',
                '    <h2 class="p5a-ellipsis-title truncate">Intentionally truncated editorial heading that must never trigger a false positive</h2>',
                '    <div class="p5a-legal-scroll"><div class="p5a-scroll-inner">Legal horizontally scrollable rail inside overflow-x: auto</div></div>',
                '    <div class="p5a-illegal-overflow" style="width: 2400px; height: 48px; background: #FEE2E2;">Illegal non-scrolling 2400px overflow box</div>',
                '    <img class="p5a-broken-img" src="./assets/missing-broken.png" alt="Missing Broken Image" width="220" height="90" />',
                '  </main>',
                '  <script>',
                '    console.error("P5A_SYNTHETIC_CONSOLE_FAULT");',
                '    throw new Error("P5A_SYNTHETIC_RUNTIME_FAULT");',
                '  </script>',
                '</body>',
                '</html>',
              ].join('\n'),
            },
          ],
        }
      } else if (String(userMsg).includes('P5A_AUTO_HEAL_APP')) {
        toolArgs = {
          artboards: [
            {
              title: 'P5A 自动自愈页',
              titleEn: 'P5A Auto Self-Heal Artboard',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'src/App.tsx': [
                  "import { Sparkles } from 'lucide-react'",
                  'export default function App() {',
                  '  return (',
                  '    <main className="min-h-screen p-6 space-y-4 bg-white text-slate-900">',
                  '      <header className="flex items-center gap-2"><Sparkles className="w-5 h-5 text-teal-600" /><h1 className="text-xl font-bold">Auto Self-Heal Studio</h1></header>',
                  '      <div className="p5a-overflow-box bg-rose-100 p-4" style={{ width: \'2400px\' }}>P5A_AUTO_HEAL_APP</div>',
                  '      <img src="./assets/p5a-missing-auto.png" alt="Auto Broken" width={200} height={80} />',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else if (String(userMsg).includes('P5A_DEGRADE_HEAL_APP')) {
        toolArgs = {
          artboards: [
            {
              title: 'P5A 纯文本降级自愈页',
              titleEn: 'P5A Degraded Self-Heal Artboard',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'src/App.tsx': [
                  "import { Sparkles } from 'lucide-react'",
                  'export default function App() {',
                  '  return (',
                  '    <main className="min-h-screen p-6 space-y-4 bg-white text-slate-900">',
                  '      <header className="flex items-center gap-2"><Sparkles className="w-5 h-5 text-amber-600" /><h1 className="text-xl font-bold">Degraded Self-Heal Studio</h1></header>',
                  '      <div className="p5a-degrade-overflow bg-amber-100 p-4" style={{ width: \'2400px\' }}>P5A_DEGRADE_HEAL_APP</div>',
                  '      <img src="./assets/p5a-missing-degrade.png" alt="Degrade Broken" width={200} height={80} />',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else if (String(userMsg).includes('P5A_ROLLBACK_HEAL_APP')) {
        toolArgs = {
          artboards: [
            {
              title: 'P5A 回归回滚页',
              titleEn: 'P5A Regression Rollback Artboard',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'src/App.tsx': [
                  "import { Sparkles } from 'lucide-react'",
                  'export default function App() {',
                  '  const triggerRegression = false',
                  '  if (triggerRegression) throw new Error("P5A_REGRESSION_BOOM")',
                  '  return (',
                  '    <main className="min-h-screen p-6 space-y-4 bg-white text-slate-900">',
                  '      <header className="flex items-center gap-2"><Sparkles className="w-5 h-5 text-rose-600" /><h1 className="text-xl font-bold">Regression Guard Studio</h1></header>',
                  '      <div className="p5a-rollback-overflow bg-rose-100 p-4" style={{ width: \'2400px\' }}>P5A_ROLLBACK_HEAL_APP</div>',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else if (String(userMsg).includes('P5A_MANUAL_AUDIT_APP')) {
        toolArgs = {
          artboards: [
            {
              title: 'P5A 手动自检页',
              titleEn: 'P5A Manual Audit Artboard',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'src/App.tsx': [
                  "import { Sparkles } from 'lucide-react'",
                  'export default function App() {',
                  '  return (',
                  '    <main className="min-h-screen p-6 space-y-4 bg-white text-slate-900">',
                  '      <header className="flex items-center gap-2"><Sparkles className="w-5 h-5 text-blue-600" /><h1 className="text-xl font-bold">Manual Visual Audit Studio</h1></header>',
                  '      <section className="p5a-manual-overflow bg-sky-100 p-4 rounded" style={{ width: \'2400px\' }}>P5A_MANUAL_AUDIT_APP</section>',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else if (String(userMsg).includes('OBS_RUNTIME_CRASH_FIX')) {
        toolArgs = {
          artboards: [
            {
              title: '运行时崩溃自愈测试页',
              titleEn: 'Runtime Crash Self-Heal Artboard',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'src/App.tsx': [
                  "import { useState } from 'react'",
                  "import { Sparkles } from 'lucide-react'",
                  'export default function App() {',
                  '  const [count, setCount] = useState(0)',
                  '  const shouldCrash = true',
                  '  if (shouldCrash) throw new Error("E2E_RUNTIME_BOOM")',
                  '  return (',
                  '    <main className="min-h-screen p-6 space-y-4 bg-slate-50 text-slate-900">',
                  '      <div className="flex items-center gap-2"><Sparkles className="w-5 h-5" /><h1>RUNTIME_CRASH_RECOVERED_OK</h1></div>',
                  '      <button type="button" data-testid="obs-recover-btn" className="px-3 py-1.5 rounded bg-blue-600 text-white" onClick={() => setCount((c) => c + 1)}>Clicks: {count}</button>',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else if (String(userMsg).includes('OBS_THINKING_E2E')) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  reasoning_content: 'Stage 2 thinking: composing accessible React 19 dashboard with Tailwind v4...',
                },
              },
            ],
          })}\n\n`,
        )
        await sleep(320)
        toolArgs = {
          artboards: [
            {
              title: '思考流可视化控制台',
              titleEn: 'Thinking Stream Observability Console',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'src/App.tsx': [
                  "import { useState } from 'react'",
                  "import { Sparkles } from 'lucide-react'",
                  'export default function App() {',
                  '  const [activeTab, setActiveTab] = useState<"overview" | "detail">("overview")',
                  '  return (',
                  '    <main className="min-h-screen p-6 space-y-4 bg-white text-slate-900">',
                  '      <header className="flex items-center gap-2"><Sparkles className="w-5 h-5 text-teal-600" /><h1 className="text-xl font-bold">OBS_THINKING_RENDER_OK</h1></header>',
                  '      <p className="text-sm text-slate-600">Current tab: {activeTab}</p>',
                  '      <button type="button" data-testid="obs-tab-btn" className="px-3 py-1.5 rounded bg-teal-600 text-white text-xs" onClick={() => setActiveTab((t) => (t === "overview" ? "detail" : "overview"))}>Toggle Tab</button>',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else if (isPhase4StaticStage2) {
        toolArgs = {
          artboards: [
            {
              title: 'Phase 4 静态同步页',
              titleEn: 'Phase 4 Static Sync Page',
              themeMode: 'light',
              artifactTier: 'static',
              html: [
                '<!DOCTYPE html>',
                '<html lang="en">',
                '<head>',
                '  <meta charset="UTF-8" />',
                '  <title>Phase 4 Static Sync</title>',
                '  <style>',
                '    :root {',
                '      --proj-accent: #2563EB;',
                '      --proj-bg: #FAF9F6;',
                '      --proj-radius: 10px;',
                "      --proj-font: 'Inter', sans-serif;",
                '    }',
                '    body { margin: 0; padding: 24px; background: var(--proj-bg); color: #141413; font-family: var(--proj-font); }',
                '    .hero-btn { background: var(--proj-accent); color: #ffffff; border-radius: var(--proj-radius); padding: 10px 18px; border: none; }',
                '  </style>',
                '</head>',
                '<body>',
                '  <!-- Preserved Static Header Comment -->',
                '  <main style="padding: 16px;">',
                '    <h1 class="hero-title" style="color: #141413; font-size: 24px;">PHASE4_STATIC_HERO</h1>',
                '    <button class="hero-btn" type="button">Launch Static</button>',
                '    <img src="https://offline-blocked.example.com/static-hero.png" alt="Static Cover" width="240" height="100" />',
                '  </main>',
                '</body>',
                '</html>',
              ].join('\n'),
            },
          ],
        }
      } else if (isPhase3SourceTree) {
        toolArgs = {
          artboards: [
            {
              title: 'SwiftUI 音频控制卡',
              titleEn: 'SwiftUI Audio Control Card',
              themeMode: 'dark',
              artifactTier: 'source-tree',
              files: {
                'Sources/AudioCardView.swift':
                  'import SwiftUI\n\nstruct AudioCardView: View {\n  var body: some View {\n    Text("SWIFTUI_SOURCE_TREE_OK")\n  }\n}\n',
                'README.md': '# Audio Card Spec\n\nSOURCE_TREE_MARKDOWN_OK\n',
              },
            },
          ],
        }
      } else if (isPhase3IterReact) {
        toolArgs = {
          artboards: [
            {
              title: 'React 遥测台 v1',
              titleEn: 'React Telemetry v1',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'index.html':
                  '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
                'src/components/TelemetryBadge.tsx':
                  'export function TelemetryBadge({ text }: { text: string }) { return <span className="px-2 py-1 text-xs rounded border">{text}</span> }\n',
                'src/App.tsx': [
                  "import { Sparkles } from 'lucide-react'",
                  "import { TelemetryBadge } from './components/TelemetryBadge'",
                  'export default function App() {',
                  '  return (',
                  '    <main className="min-h-screen p-6 space-y-4 bg-[var(--proj-bg)] text-[var(--proj-text)]">',
                  '      <div className="flex items-center gap-2">',
                  '        <Sparkles className="w-5 h-5" style={{ color: "var(--proj-accent)" }} />',
                  '        <TelemetryBadge text="V2 LIVE" />',
                  '      </div>',
                  '      <h1 className="text-xl font-semibold">PHASE3_REACT_V2</h1>',
                  '      <img src="https://offline-blocked.example.com/v2.png" alt="Telemetry V2" width={280} height={120} />',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else if (isPhase3AppStage2) {
        toolArgs = {
          artboards: [
            {
              title: 'React 遥测台 v1',
              titleEn: 'React Telemetry v1',
              themeMode: 'light',
              artifactTier: 'app-runtime',
              files: {
                'index.html':
                  '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
                'src/components/TelemetryBadge.tsx':
                  'export function TelemetryBadge({ text }: { text: string }) { return <span className="px-2 py-1 text-xs rounded border">{text}</span> }\n',
                'src/App.tsx': [
                  "import { useState } from 'react'",
                  "import { Sparkles } from 'lucide-react'",
                  "import { TelemetryBadge } from './components/TelemetryBadge'",
                  '',
                  '// Preserved Phase 4 header comment',
                  'const metricLabel = "99.4% Uptime"',
                  'const telemetryRows = [',
                  '  { id: "r1", label: "CoreAudio Bus" },',
                  '  { id: "r2", label: "DSP Pipeline" },',
                  ']',
                  '',
                  'export default function App() {',
                  '  const [viewMode, setViewMode] = useState<"monthly" | "quarterly">("monthly")',
                  '  return (',
                  '    <main className="min-h-screen p-6 space-y-4 bg-[var(--proj-bg)] text-[var(--proj-text)]">',
                  '      <div className="flex items-center gap-2">',
                  '        <Sparkles className="w-5 h-5" style={{ color: "var(--proj-accent)" }} />',
                  '        <TelemetryBadge text="OFFLINE READY" />',
                  '      </div>',
                  '      <h1 className="text-xl font-bold bg-blue-500 text-white p-4 rounded-lg border border-slate-200 shadow-sm">PHASE3_REACT_HERO</h1>',
                  '      <p data-testid="dyn-metric" className="text-sm font-medium">{metricLabel}</p>',
                  '      <ul data-testid="telemetry-list" className="space-y-1">',
                  '        {telemetryRows.map((row) => (',
                  '          <li key={row.id} className="text-xs">{row.label}</li>',
                  '        ))}',
                  '      </ul>',
                  '      <img src="https://offline-blocked.example.com/hero.png" alt="Studio Cover" width={280} height={120} />',
                  '      <h2 data-testid="br-subtitle" className="text-base font-medium">LINE_ONE<br />LINE_TWO</h2>',
                  '      <div className="flex items-center gap-3">',
                  '        <button type="button" data-testid="e2e-view-toggle" className="px-3 py-1.5 rounded bg-slate-900 text-white text-xs" onClick={() => setViewMode((m) => (m === "monthly" ? "quarterly" : "monthly"))}>Switch View</button>',
                  '        <span data-testid="e2e-view-status" className="text-xs font-medium">{viewMode === "monthly" ? "VIEW_MONTHLY" : "VIEW_QUARTERLY"}</span>',
                  '      </div>',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
            {
              title: 'React 暗房 Variant',
              titleEn: 'React Darkroom Variant',
              variantLabel: 'Variant',
              themeMode: 'dark',
              artifactTier: 'app-runtime',
              files: {
                'src/App.tsx': [
                  "import { Terminal } from 'lucide-react'",
                  'export default function App() {',
                  '  return (',
                  '    <main className="min-h-screen p-6 bg-slate-950 text-slate-100">',
                  '      <Terminal className="w-5 h-5" />',
                  '      <h1 className="text-xl font-semibold">PHASE3_REACT_DARK_VARIANT</h1>',
                  '    </main>',
                  '  )',
                  '}',
                ].join('\n'),
              },
            },
          ],
        }
      } else {
        const files = isIterateStage2
          ? [
              {
                relativePath: 'artboards/e2e-1/index.html',
                title: 'Iterated E2E Hero V2',
                titleEn: 'Iterated E2E Hero V2',
                themeMode: 'light',
                content: buildGeneratedHtml('Iterated E2E Hero V2', false),
              },
            ]
          : [
              {
                relativePath: 'artboards/e2e-1/index.html',
                title: 'Generated E2E Hero',
                titleEn: 'Generated E2E Hero',
                themeMode: 'light',
                content: buildGeneratedHtml('Generated E2E Hero', false),
              },
              {
                relativePath: 'artboards/e2e-2/index.html',
                title: 'Generated E2E Dark Variant',
                titleEn: 'Generated E2E Dark Variant',
                variantLabel: 'Variant',
                themeMode: 'dark',
                content: buildGeneratedHtml('Generated E2E Dark Variant', true),
              },
            ]
        toolArgs = { files }
      }
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_e2e_write',
                    function: {
                      name: 'write_artboard_files',
                      arguments: JSON.stringify(toolArgs),
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    res.write(
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content: JSON.stringify(
                isIterateStage2
                  ? {
                      summary: '已完成 E2E 原地迭代并留存前置 Snapshot',
                      summaryEn: 'Completed E2E in-place iteration with pre-edit Snapshot',
                    }
                  : {
                      summary: '已生成 2 个 E2E 自包含 Artboard',
                      summaryEn: 'Generated 2 E2E self-contained Artboards',
                    },
              ),
            },
            finish_reason: 'stop',
          },
        ],
      })}\n\n`,
    )
    res.write('data: [DONE]\n\n')
    res.end()
  })

  return new Promise((resolveReady) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolveReady({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        stats,
      })
    })
  })
}

async function listCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!res.ok) throw new Error('Failed to fetch CDP targets')
  return res.json()
}

async function waitForMainTarget(port, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await listCdpTargets(port)
      const mainPage = list.find(
        (t) =>
          t.type === 'page' &&
          t.url &&
          t.url !== 'about:blank' &&
          !t.url.startsWith('http://127.0.0.1:'),
      )
      if (mainPage?.webSocketDebuggerUrl) {
        return { mainPage, allTargets: list }
      }
    } catch {
      // retry until renderer initializes
    }
    await sleep(250)
  }
  throw new Error('Timed out waiting for Electron CDP target')
}

async function waitForCondition(cdp, expr, timeoutMs = 10000, label = expr) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.eval(expr)
    if (val) return val
    await sleep(100)
  }
  throw new Error(`Timed out waiting for condition (${label})`)
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.errors = []
    this.warnings = []
    this.ready = new Promise((resolveReady, rejectReady) => {
      this.ws.addEventListener('open', resolveReady, { once: true })
      this.ws.addEventListener('error', rejectReady, { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: resFn, reject: rejFn } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rejFn(new Error(msg.error.message))
        else resFn(msg.result)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(JSON.stringify(msg.params))
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          this.errors.push(JSON.stringify(msg.params.args))
        } else if (msg.params?.type === 'warning') {
          this.warnings.push(JSON.stringify(msg.params.args))
        }
      }
    })
  }

  async connect() {
    await this.ready
    await this.call('Runtime.enable')
    await this.call('Page.enable')
    await this.call('DOM.enable')
  }

  call(method, params = {}) {
    const id = this.nextId++
    return new Promise((resFn, rejFn) => {
      this.pending.set(id, { resolve: resFn, reject: rejFn })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${JSON.stringify(res.exceptionDetails)}`)
    }
    return res.result?.value
  }

  async screenshot(filename) {
    if (!SCREENSHOTS_DIR) return null
    const res = await this.call('Page.captureScreenshot', { format: 'png' })
    const outPath = join(SCREENSHOTS_DIR, filename)
    writeFileSync(outPath, Buffer.from(res.data, 'base64'))
    return outPath
  }

  async clickAt(x, y) {
    await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await this.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    })
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    })
  }

  async pressKey(key, code, windowsVirtualKeyCode, modifiers = 0) {
    await this.call('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      modifiers,
    })
    await this.call('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      modifiers,
    })
  }

  async clickSelector(selector) {
    const rect = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`)
    assert.ok(rect, `Selector not found for clickSelector: ${selector}`)
    await this.clickAt(rect.x, rect.y)
  }

  async rightClickSelector(selector) {
    const rect = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`)
    assert.ok(rect, `Selector not found for rightClickSelector: ${selector}`)
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el?.dispatchEvent(new MouseEvent('contextmenu', { clientX: ${rect.x}, clientY: ${rect.y}, bubbles: true, cancelable: true }));
    })()`)
  }

  async setInputValue(selector, value) {
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Input not found: ' + ${JSON.stringify(selector)});
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
  }

  async setSelectValue(selector, value) {
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Select not found: ' + ${JSON.stringify(selector)});
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
  }

  close() {
    this.ws.close()
  }
}

function launchElectron() {
  const electronBin = join(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron',
  )
  const proc = spawn(
    electronBin,
    [
      '.',
      `--remote-debugging-port=${CDP_PORT}`,
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
    ],
    {
      cwd: REPO_ROOT,
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        FLY_UI_USER_DATA_DIR: userDataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let stderrLogs = ''
  let stdoutLogs = ''
  proc.stdout.on('data', (d) => (stdoutLogs += d.toString()))
  proc.stderr.on('data', (d) => (stderrLogs += d.toString()))
  return { proc, getStdout: () => stdoutLogs, getStderr: () => stderrLogs }
}

async function assertTopBarZeroOverlap(cdp, label, opts = {}) {
  const report = await cdp.eval(`(() => {
    const tb = document.querySelector('[data-testid="workbench-topbar"]');
    if (!tb) return { ok: false, reason: 'missing workbench-topbar' };
    const tbRect = tb.getBoundingClientRect();
    const sections = ['.topbar-left', '.topbar-center', '.topbar-right'].map(sel => {
      const el = tb.querySelector(sel);
      const r = el ? el.getBoundingClientRect() : null;
      return {
        sel,
        found: Boolean(el),
        rect: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null,
        scrollWidth: el ? el.scrollWidth : 0,
        clientWidth: el ? el.clientWidth : 0,
      };
    });
    if (sections.some(s => !s.found)) {
      return { ok: false, reason: 'missing topbar sections', sections };
    }

    const controls = [];
    for (const sec of sections) {
      const secEl = tb.querySelector(sec.sel);
      const directChildren = Array.from(secEl.children).filter(el => {
        if (
          el.classList.contains('macos-traffic-spacer') ||
          el.classList.contains('win-controls-spacer') ||
          el.classList.contains('divider-v')
        ) {
          return false;
        }
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      for (const el of directChildren) {
        const r = el.getBoundingClientRect();
        const id =
          el.getAttribute('data-testid') ||
          el.getAttribute('aria-label') ||
          String(el.className || '').split(/\\s+/)[0] ||
          el.tagName;
        controls.push({
          section: sec.sel,
          id,
          text: (el.textContent || '').replace(/\\s+/g, ' ').trim(),
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          secLeft: sec.rect.left,
          secRight: sec.rect.right,
        });
      }
    }

    const segButtonOverlaps = [];
    for (const seg of tb.querySelectorAll('.segmented')) {
      const segRect = seg.getBoundingClientRect();
      const segBtns = Array.from(seg.querySelectorAll('.seg-btn'))
        .map(b => ({
          val: b.getAttribute('data-value') || (b.textContent || '').trim(),
          r: b.getBoundingClientRect(),
        }))
        .filter(x => x.r.width > 0 && x.r.height > 0)
        .sort((a, b) => a.r.left - b.r.left);
      for (let i = 0; i < segBtns.length; i++) {
        const cur = segBtns[i];
        if (cur.r.left < segRect.left - 1 || cur.r.right > segRect.right + 1) {
          segButtonOverlaps.push({
            kind: 'seg-overflow',
            val: cur.val,
            left: Number(cur.r.left.toFixed(1)),
            right: Number(cur.r.right.toFixed(1)),
            segLeft: Number(segRect.left.toFixed(1)),
            segRight: Number(segRect.right.toFixed(1)),
          });
        }
        if (i > 0 && segBtns[i - 1].r.right > cur.r.left + 0.5) {
          segButtonOverlaps.push({
            kind: 'seg-overlap',
            prev: segBtns[i - 1].val,
            prevRight: Number(segBtns[i - 1].r.right.toFixed(1)),
            cur: cur.val,
            curLeft: Number(cur.r.left.toFixed(1)),
          });
        }
      }
    }

    const sorted = [...controls].sort((a, b) => a.left - b.left);
    const overlaps = [];
    let minGap = Infinity;
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      const gap = cur.left - prev.right;
      if (gap < minGap) minGap = gap;
      if (prev.right > cur.left + 0.5) {
        overlaps.push({
          prev: prev.id,
          prevRight: Number(prev.right.toFixed(1)),
          cur: cur.id,
          curLeft: Number(cur.left.toFixed(1)),
          overlapPx: Number((prev.right - cur.left).toFixed(1)),
        });
      }
    }

    const sectionOverlaps = [];
    for (let i = 1; i < sections.length; i++) {
      const prev = sections[i - 1];
      const cur = sections[i];
      if (prev.rect.right > cur.rect.left + 0.5) {
        sectionOverlaps.push({
          prev: prev.sel,
          prevRight: Number(prev.rect.right.toFixed(1)),
          cur: cur.sel,
          curLeft: Number(cur.rect.left.toFixed(1)),
        });
      }
    }

    const outOfBounds = [];
    for (const c of controls) {
      if (c.left < tbRect.left - 1 || c.right > tbRect.right + 1) {
        outOfBounds.push({
          id: c.id,
          kind: 'topbar-bounds',
          left: Number(c.left.toFixed(1)),
          right: Number(c.right.toFixed(1)),
          tbLeft: Number(tbRect.left.toFixed(1)),
          tbRight: Number(tbRect.right.toFixed(1)),
        });
      }
      if (c.left < c.secLeft - 1 || c.right > c.secRight + 1) {
        outOfBounds.push({
          id: c.id,
          kind: 'section-bounds',
          section: c.section,
          left: Number(c.left.toFixed(1)),
          right: Number(c.right.toFixed(1)),
          secLeft: Number(c.secLeft.toFixed(1)),
          secRight: Number(c.secRight.toFixed(1)),
        });
      }
    }

    const scrollOverflows = [];
    if (tb.scrollWidth > tb.clientWidth + 1) {
      scrollOverflows.push({
        sel: '[data-testid="workbench-topbar"]',
        scrollWidth: tb.scrollWidth,
        clientWidth: tb.clientWidth,
      });
    }
    for (const s of sections) {
      if (s.scrollWidth > s.clientWidth + 1) {
        scrollOverflows.push({ sel: s.sel, scrollWidth: s.scrollWidth, clientWidth: s.clientWidth });
      }
    }

    const runPillEl = tb.querySelector('[data-testid="topbar-run-pill"]');
    const runPillInfo = runPillEl
      ? {
          status: runPillEl.getAttribute('data-status'),
          kind: runPillEl.getAttribute('data-kind'),
          text: (runPillEl.textContent || '').replace(/\\s+/g, ' ').trim(),
          width: Math.round(runPillEl.getBoundingClientRect().width),
        }
      : null;

    const ok =
      overlaps.length === 0 &&
      sectionOverlaps.length === 0 &&
      segButtonOverlaps.length === 0 &&
      outOfBounds.length === 0 &&
      scrollOverflows.length === 0;

    return {
      ok,
      windowWidth: window.innerWidth,
      topbarWidth: Math.round(tbRect.width),
      scrollWidth: tb.scrollWidth,
      clientWidth: tb.clientWidth,
      controlCount: controls.length,
      minGapPx: Number.isFinite(minGap) ? Number(minGap.toFixed(1)) : null,
      sectionWidths: sections.map(s => ({
        sel: s.sel,
        w: Math.round(s.rect.width),
        sw: s.scrollWidth,
        cw: s.clientWidth,
      })),
      runPill: runPillInfo,
      overlaps,
      sectionOverlaps,
      segButtonOverlaps,
      outOfBounds,
      scrollOverflows,
    };
  })()`)

  if (opts.expectRunPillStatus) {
    assert.equal(
      report.runPill?.status,
      opts.expectRunPillStatus,
      `Expected TopBar Run Pill status="${opts.expectRunPillStatus}" in ${label}, got: ${JSON.stringify(report.runPill)}`,
    )
  }
  assert.equal(
    report.ok,
    true,
    `TopBar overlap/overflow detected in ${label}: ${JSON.stringify(report)}`,
  )
  console.log(
    `   [TopBar Zero-Overlap OK · ${label}] win=${report.windowWidth}px tb=${report.topbarWidth}px (sw=${report.scrollWidth}/cw=${report.clientWidth}) controls=${report.controlCount} minGap=${report.minGapPx}px sections=${report.sectionWidths.map((s) => `${s.sel.replace('.topbar-', '')}:${s.w}px`).join('/')} runPill=${report.runPill ? `${report.runPill.status}:"${report.runPill.text}"(${report.runPill.width}px)` : 'none'}`,
  )
  return report
}

async function run() {
  console.log('1) Checking production bundle size convergence...')
  const assetDir = join(REPO_ROOT, 'out/renderer/assets')
  const jsAsset = readdirSync(assetDir).find((f) => f.endsWith('.js'))
  assert.ok(jsAsset, 'Missing minified renderer bundle in out/renderer/assets; run npm run build first')
  const jsSizeKb = Math.round(statSync(join(assetDir, jsAsset)).size / 1024)
  console.log(`   Minified renderer bundle ${jsAsset}: ${jsSizeKb} kB`)
  assert.ok(jsSizeKb < 720, `Expected minified renderer JS < 720kB, got ${jsSizeKb}kB`)

  const stub = await startLoopbackLlmStub()
  console.log('2) Started Loopback LLM Stub at', stub.baseUrl)
  console.log('3) Launching built Electron app with isolated userData:', userDataDir)
  let instance = launchElectron()
  let cdp = null
  let iframeCdp = null

  try {
    const { mainPage } = await waitForMainTarget(CDP_PORT)
    cdp = new CdpClient(mainPage.webSocketDebuggerUrl)
    await cdp.connect()
    await sleep(1600)

    // ========================================================================
    // PHASE 1 REGRESSION SUITE (A–H)
    // ========================================================================
    await assertTopBarZeroOverlap(cdp, 'Initial Chinese Canvas Dock')
    const prismCheck = await cdp.eval(`(async () => {
      const shell = document.querySelector('[data-testid="prism-shell"]');
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 250, clientY: 780, bubbles: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const bg1 = getComputedStyle(shell, '::before').backgroundImage;
      const ang1 = shell.style.getPropertyValue('--prism-angle');

      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 1120, clientY: 780, bubbles: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const bg2 = getComputedStyle(shell, '::before').backgroundImage;
      const ang2 = shell.style.getPropertyValue('--prism-angle');

      const idleDeadline = Date.now() + 1200;
      let idleAnims = 0;
      let idleCssAnims = 0;
      while (Date.now() < idleDeadline) {
        const running = shell.getAnimations({ subtree: true }).filter(a => a.playState === 'running');
        idleAnims = running.length;
        idleCssAnims = running.filter(a => a instanceof CSSAnimation).length;
        if (idleAnims === 0) break;
        await new Promise(r => setTimeout(r, 60));
      }
      return { bg1, bg2, ang1, ang2, idleAnims, idleCssAnims };
    })()`)
    assert.notEqual(prismCheck.ang1, prismCheck.ang2)
    assert.notEqual(prismCheck.bg1, prismCheck.bg2)
    assert.equal(prismCheck.idleAnims, 0)
    assert.equal(prismCheck.idleCssAnims, 0)

    const wheelRes = await cdp.eval(`(async () => {
      const vp = document.querySelector('[data-testid="canvas-stage"]');
      const zoomBefore = document.querySelector('[data-testid="zoom-reset-btn"]').textContent;
      vp.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, deltaX: 0, clientX: 500, clientY: 400, bubbles: true, cancelable: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const zoomAfter = document.querySelector('[data-testid="zoom-reset-btn"]').textContent;
      const worldBeforePan = document.querySelector('.stage-world').style.transform;
      vp.dispatchEvent(new WheelEvent('wheel', { deltaY: -18, deltaX: -24, clientX: 500, clientY: 400, bubbles: true, cancelable: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const worldAfterPan = document.querySelector('.stage-world').style.transform;
      return { zoomBefore, zoomAfter, worldBeforePan, worldAfterPan };
    })()`)
    assert.notEqual(wheelRes.zoomBefore, wheelRes.zoomAfter)
    assert.notEqual(wheelRes.worldBeforePan, wheelRes.worldAfterPan)

    await cdp.eval(`document.querySelector('[data-testid="toggle-left-btn"]').click()`)
    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(300)
    const overlapCheck = await cdp.eval(`(() => {
      const strip = document.querySelector('[data-testid="onboarding-strip"]').getBoundingClientRect();
      const closeBtn = document.querySelector('[data-testid="close-drawer-btn"]').getBoundingClientRect();
      const overlaps = !(strip.right <= closeBtn.left || strip.left >= closeBtn.right || strip.bottom <= closeBtn.top || strip.top >= closeBtn.bottom);
      return { overlaps };
    })()`)
    assert.equal(overlapCheck.overlaps, false)
    await cdp.screenshot('e2e_1_dock_drawer_inspector.png')
    await cdp.eval(`document.querySelector('[data-testid="close-drawer-btn"]').click()`)
    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(250)

    await cdp.eval(`document.querySelector('[data-testid="history-btn-ab-v1"]').click()`)
    await waitForCondition(
      cdp,
      `(() => {
        const comp = document.querySelector('[data-testid="prismatic-composer"]');
        return Boolean(document.querySelector('[data-testid="snapshot-filmstrip"]') && comp && Number(getComputedStyle(comp).opacity) < 0.01);
      })()`,
      3000,
      'composer faded out when snapshot filmstrip opens',
    )
    const filmstripDockCheck = await cdp.eval(`(() => {
      const fs = document.querySelector('[data-testid="snapshot-filmstrip"]');
      const list = fs.querySelector('.filmstrip-list');
      const wheelEv = new WheelEvent('wheel', { deltaY: 40, deltaX: 40, bubbles: true, cancelable: true });
      const notCancelled = list.dispatchEvent(wheelEv);
      const comp = document.querySelector('[data-testid="prismatic-composer"]');
      return {
        filmstripVisible: Boolean(fs),
        wheelAllowedOnFilmstrip: notCancelled,
        composerPointerEvents: getComputedStyle(comp).pointerEvents,
        composerOpacity: getComputedStyle(comp).opacity
      };
    })()`)
    assert.equal(filmstripDockCheck.filmstripVisible, true)
    assert.equal(filmstripDockCheck.wheelAllowedOnFilmstrip, true)
    assert.equal(filmstripDockCheck.composerPointerEvents, 'none')
    assert.ok(
      Number(filmstripDockCheck.composerOpacity) < 0.01,
      `Expected composerOpacity < 0.01 after fade-out, got ${filmstripDockCheck.composerOpacity}`,
    )
    await cdp.screenshot('e2e_2_snapshot_filmstrip.png')

    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Studio Split'))?.click()`)
    await sleep(200)
    await cdp.eval(`document.querySelector('[data-testid="toggle-left-btn"]').click()`)
    await sleep(320)
    const filmstripSplitCollapsed = await cdp.eval(`(() => {
      const comp = document.querySelector('[data-testid="prismatic-composer"]');
      return {
        opacity: getComputedStyle(comp).opacity,
        pointerEvents: getComputedStyle(comp).pointerEvents,
      };
    })()`)
    assert.equal(filmstripSplitCollapsed.opacity, '0')
    assert.equal(filmstripSplitCollapsed.pointerEvents, 'none')
    await cdp.eval(`document.querySelector('[data-testid="snapshot-filmstrip"] button')?.click()`)
    await sleep(150)

    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Dialogue Focus'))?.click()`)
    await sleep(250)
    await cdp.eval(`document.querySelector('[data-testid="focus-rail-card-ab-v2"]')?.click()`)
    await sleep(320)
    const focusJump = await cdp.eval(`({
      layout: document.querySelector('[data-testid="workbench-root"]').getAttribute('data-layout'),
      zoom: document.querySelector('[data-testid="zoom-reset-btn"]').textContent,
      loads: Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]')).map(n => Number(n.getAttribute('data-iframe-loads')))
    })`)
    assert.equal(focusJump.layout, 'dock')
    assert.equal(focusJump.zoom, '85%')
    assert.deepEqual(focusJump.loads, [1, 1, 1])

    const allTargets = await listCdpTargets(CDP_PORT)
    const ab1Target = allTargets.find((t) => t.url && t.url.includes('/ab-v1/'))
    if (ab1Target?.webSocketDebuggerUrl) {
      iframeCdp = new CdpClient(ab1Target.webSocketDebuggerUrl)
      await iframeCdp.connect()

      await cdp.eval(`window.postMessage({ type: 'FLY_ELEMENT_SELECTED', element: { artboardId: 'ab-v1', loc: 'Spoof.tsx:1:1', kind: 'text', computed: { text: 'HACK', color: '#000000', backgroundColor: '#ffffff', fontSize: 12, borderRadius: 0, paddingTop: 0, tagName: 'div' }, rect: { left: 0, top: 0, width: 10, height: 10 } } }, '*')`)
      await sleep(100)
      assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`), false)

      const ab1Loc = await iframeCdp.eval(`document.querySelector('#ctaMainBtn')?.getAttribute('data-fly-loc')`)
      assert.match(ab1Loc || '', /^index\.html:\d+:\d+$/)
      await iframeCdp.eval(`document.querySelector('#ctaMainBtn')?.click()`)
      await sleep(250)
      assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`), true)

      await cdp.eval(`document.querySelector('[data-testid="cmdk-trigger"]').click()`)
      await sleep(150)
      assert.equal(await cdp.eval(`Boolean(document.querySelector('[role="dialog"]'))`), true)
      await cdp.pressKey('Escape', 'Escape', 27)
      await sleep(200)
      assert.equal(await cdp.eval(`Boolean(document.querySelector('[role="dialog"]'))`), false)
      assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`), true)

      await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(2)')
      await sleep(150)
      const accentEdit = await cdp.eval(`(async () => {
        const accentInput = document.querySelector('[data-testid="token-color-accent"]');
        accentInput.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(accentInput, '#0D9');
        accentInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        const midDraft = accentInput.value;
        setter.call(accentInput, '#0D9488');
        accentInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        const liveProjAccent = getComputedStyle(document.documentElement).getPropertyValue('--proj-accent').trim();
        return { midDraft, liveProjAccent };
      })()`)
      assert.equal(accentEdit.midDraft, '#0D9')
      assert.equal(accentEdit.liveProjAccent, '#0D9488')
      await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(1)')
      await sleep(100)

      await iframeCdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', code: 'Digit0', metaKey: true, bubbles: true, cancelable: true }))`)
      await sleep(150)
      await iframeCdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true }))`)
      await sleep(150)
      assert.equal(await cdp.eval(`document.querySelector('[data-testid="workbench-root"]').classList.contains('drawer-open')`), true)
      await iframeCdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true }))`)
      await sleep(150)
      await iframeCdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`)
      await sleep(150)
      assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`), false)

      await iframeCdp.eval(`document.querySelector('#ctaMainBtn')?.click()`)
      await waitForCondition(
        cdp,
        `Boolean(document.querySelector('[data-testid="inspector-text-input"]'))`,
        3000,
        'inspector-text-input visible',
      )
      const origText = await cdp.eval(`document.querySelector('[data-testid="inspector-text-input"]').value`)
      await cdp.setInputValue('[data-testid="inspector-text-input"]', 'Updated CTA Label')
      await sleep(200)
      assert.equal(await cdp.eval(`document.querySelector('[data-testid="inspector-text-input"]').value`), 'Updated CTA Label')
      await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }))`)
      await waitForCondition(
        cdp,
        `document.querySelector('[data-testid="inspector-text-input"]')?.value === ${JSON.stringify(origText)}`,
        4000,
        'Phase 1 static undo restores text',
      )
      await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))`)
      await waitForCondition(
        cdp,
        `document.querySelector('[data-testid="inspector-text-input"]')?.value === 'Updated CTA Label'`,
        4000,
        'Phase 1 static redo restores Updated CTA Label',
      )

      await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
      await sleep(150)
      iframeCdp.close()
      iframeCdp = null
    }

    await cdp.eval(`(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const activePan = document.querySelector('[data-testid="canvas-stage"]').classList.contains('panning');
      window.dispatchEvent(new Event('blur'));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const afterBlur = document.querySelector('[data-testid="canvas-stage"]').classList.contains('panning');
      if (!activePan || afterBlur) throw new Error('Space blur reset failed: ' + activePan + '/' + afterBlur);
    })()`)

    await cdp.eval(`document.querySelector('[data-testid="expand-composer-btn"]').click()`)
    await sleep(200)
    await cdp.setInputValue('[data-testid="expanded-prd-textarea"]', 'UNSAVED_PRD_DRAFT_KEEP_ME')
    await sleep(100)
    const modalDoc = await cdp.call('DOM.getDocument')
    const modalFileInput = await cdp.call('DOM.querySelector', {
      nodeId: modalDoc.root.nodeId,
      selector: '[data-testid="prd-modal-file-input"]',
    })
    await cdp.call('DOM.setFileInputFiles', {
      nodeId: modalFileInput.nodeId,
      files: [sampleAttachPath],
    })
    await sleep(200)
    assert.equal(
      await cdp.eval(`document.querySelector('[data-testid="expanded-prd-textarea"]').value`),
      'UNSAVED_PRD_DRAFT_KEEP_ME',
    )
    await cdp.eval(`document.querySelector('.modal-card.wide-editor .chip-del')?.click()`)
    await sleep(100)
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label]')?.click()`)
    await sleep(150)

    // Paste fold + in-place edit + file attach
    const pasteFold = await cdp.eval(`(async () => {
      const ta = document.querySelector('.composer-textarea');
      const ev = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', {
        value: { getData: (t) => (t === 'text/plain' ? 'P'.repeat(620) : '') }
      });
      ta.dispatchEvent(ev);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return document.querySelectorAll('[data-testid="composer-attachment-chips"] .attach-chip').length;
    })()`)
    assert.equal(pasteFold, 1)

    await cdp.eval(`document.querySelector('[data-testid="composer-attachment-chips"] .attach-chip')?.click()`)
    await sleep(250)
    const modalWidth = await cdp.eval(`document.querySelector('.modal-card.wide-editor')?.getBoundingClientRect().width`)
    assert.ok(modalWidth <= 760 && modalWidth >= 700, `Expected wide editor <= 760px, got ${modalWidth}`)
    await cdp.setInputValue('[data-testid="expanded-prd-textarea"]', `UNIQUE_FULL_PRD_BODY_${'A'.repeat(680)}`)
    await sleep(100)
    await cdp.eval(`document.querySelector('[data-testid="fold-to-chip-btn"]')?.click()`)
    await sleep(200)

    const docNode2 = await cdp.call('DOM.getDocument')
    const fileInputNode = await cdp.call('DOM.querySelector', {
      nodeId: docNode2.root.nodeId,
      selector: '[data-testid="composer-file-input"]',
    })
    await cdp.call('DOM.setFileInputFiles', {
      nodeId: fileInputNode.nodeId,
      files: [sampleAttachPath],
    })
    await sleep(250)
    assert.equal(
      await cdp.eval(`document.querySelectorAll('[data-testid="composer-attachment-chips"] .attach-chip').length`),
      2,
    )

    // ========================================================================
    // PHASE 2A: MISSING-KEY GUARD PRESERVES DRAFT & CHIPS + GUIDANCE CARD
    // ========================================================================
    console.log('4) Testing Phase 2 missing-key guard (draft/chip preservation + guidance card)...')
    await cdp.setInputValue('.composer-textarea', 'KEEP_MY_DRAFT_ON_NO_KEY')
    await sleep(80)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="missing-key-guidance-card"]'))`,
      4000,
      'missing-key guidance card',
    )
    assert.equal(
      await cdp.eval(`document.querySelector('.composer-textarea').value`),
      'KEEP_MY_DRAFT_ON_NO_KEY',
      'Missing-key guard must preserve composer draft text',
    )
    assert.equal(
      await cdp.eval(`document.querySelectorAll('[data-testid="composer-attachment-chips"] .attach-chip').length`),
      2,
      'Missing-key guard must preserve attachment chips',
    )
    // ContextMenu toggles Studio Companion
    await cdp.rightClickSelector('[data-testid="prism-shell"]')
    await sleep(200)
    await cdp.clickSelector('[data-testid="ctx-toggle-companion"]')
    await sleep(200)
    assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="studio-companion"]'))`), false)
    await cdp.rightClickSelector('[data-testid="prism-shell"]')
    await sleep(200)
    await cdp.clickSelector('[data-testid="ctx-toggle-companion"]')
    await sleep(200)
    assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="studio-companion"]'))`), true)

    // Click 1-click "Connect AI (2 steps)" button in guidance card to open Settings
    await cdp.eval(`document.querySelector('[data-testid="missing-key-connect-btn"]').click()`)
    await sleep(250)

    // ========================================================================
    // PHASE 2B: CONFIGURE DUAL PRIMARY/BACKUP ROUTES + REAL LIVE PROBE
    // ========================================================================
    console.log('5) Configuring dual Primary (429) & Backup (OK) routes + real live probe...')
    // Empty key must still be blocked
    await cdp.eval(`document.querySelector('[data-testid="save-model-btn"]').click()`)
    await sleep(150)
    assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-testid="save-model-btn"]'))`), true)

    await cdp.eval(`document.querySelector('[data-testid="provider-tile-openai"]').click()`)
    await sleep(100)
    // Open Advanced options to point Base URL to Loopback stub
    await cdp.eval(`Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent.includes('高级选项') || b.textContent.includes('Advanced'))?.click()`)
    await sleep(120)

    const primarySecret = 'sk-primary-e2e-429-key-111'
    const backupSecret = 'sk-backup-e2e-ok-key-222'

    // Set Base URL, Model, API Key for Primary route
    await cdp.eval(`(() => {
      const inputs = Array.from(document.querySelectorAll('[role="dialog"] input.prop-input'));
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      // inputs: [apiKey, label, baseUrl, modelName]
      setter.call(inputs[0], ${JSON.stringify(primarySecret)});
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(inputs[1], 'Primary 429 Stub');
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(inputs[2], ${JSON.stringify(`${stub.baseUrl}/v1`)});
      inputs[2].dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(inputs[3], 'gpt-4.1-primary');
      inputs[3].dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(100)

    // Real live probe
    await cdp.eval(`document.querySelector('[data-testid="test-connection-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="setup-test-status"]')?.textContent?.includes('探测成功') || document.querySelector('[data-testid="setup-test-status"]')?.textContent?.includes('live probe succeeded')`,
      5000,
      'live probe success for primary',
    )
    assert.ok(stub.stats.probeHits >= 1)
    await cdp.eval(`document.querySelector('[data-testid="save-model-btn"]').click()`)
    await sleep(350)

    // Re-open Settings and add Backup route
    await cdp.eval(`document.querySelector('[data-testid="open-settings-btn"]').click()`)
    await sleep(250)
    await cdp.eval(`document.querySelector('[data-testid="add-backup-route-btn"]').click()`)
    await sleep(150)
    await cdp.eval(`document.querySelector('[data-testid="provider-tile-openai"]').click()`)
    await sleep(100)
    await cdp.eval(`(() => {
      const inputs = Array.from(document.querySelectorAll('[role="dialog"] input.prop-input'));
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inputs[0], ${JSON.stringify(backupSecret)});
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(inputs[1], 'Backup OK Stub');
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(inputs[2], ${JSON.stringify(`${stub.baseUrl}/v1`)});
      inputs[2].dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(inputs[3], 'gpt-4.1-backup');
      inputs[3].dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(100)
    await cdp.eval(`document.querySelector('[data-testid="test-connection-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="setup-test-status"]')?.textContent?.includes('探测成功') || document.querySelector('[data-testid="setup-test-status"]')?.textContent?.includes('live probe succeeded')`,
      5000,
      'live probe success for backup',
    )
    await cdp.eval(`document.querySelector('[data-testid="save-model-btn"]').click()`)
    await sleep(350)

    // ========================================================================
    // PHASE 2C: FULL 2-STAGE DESIGN FLOW + 429 FAILOVER + BRIEF + DISK/IFRAME + CANCEL
    // ========================================================================
    console.log('6) Running full 2-stage Design Flow (429 failover -> dynamic Brief -> Stage 2 Artboards)...')
    // Clear previous draft and send our folded PRD + file chips
    await cdp.setInputValue('.composer-textarea', '')
    await sleep(80)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="studio-companion"]')?.getAttribute('data-mood') === 'working'`,
      3000,
      'companion working mood',
    )

    // Wait for Stage 1 Design Brief card (after 429 failover to Backup route)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="brief-card"]'))`,
      8000,
      'dynamic Stage 1 brief-card',
    )
    assert.ok(stub.stats.primary429Hits >= 1, 'Expected primary route to hit 429 before failover')
    assert.ok(stub.stats.backupHits >= 1, 'Expected backup route to handle failover')
    assert.equal(
      await cdp.eval(`document.body.innerText.includes('FAILOVER') || document.body.innerText.includes('容灾切备')`),
      true,
      'Expected failover notification/capsule in flow feed',
    )

    // Adjust Brief (confirm 2 Variants) and launch Stage 2
    await cdp.eval(`document.querySelector('[data-testid="brief-confirm-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelectorAll('[data-testid^="artboard-node-"]').length === 5`,
      8000,
      '5 artboards on Canvas Stage after Stage 2',
    )

    // Verify new Artboard/Variant files on disk & clickable inside isolated iframe!
    const artboardsOnDisk = JSON.parse(
      readFileSync(join(userDataDir, 'demo-workspace', 'demo-kino', '.fly-ui', 'artboards.json'), 'utf8'),
    ).artboards
    assert.equal(artboardsOnDisk.length, 5)
    const genPrimary = artboardsOnDisk[3]
    const genVariant = artboardsOnDisk[4]
    assert.equal(genPrimary.parentId, null)
    assert.equal(genVariant.parentId, genPrimary.id)
    assert.ok(existsSync(join(userDataDir, 'demo-workspace', 'demo-kino', genPrimary.sourceFile)))

    await sleep(300)
    const targetsAfterGen = await listCdpTargets(CDP_PORT)
    const genTarget = targetsAfterGen.find((t) => t.url && t.url.includes(`/${genPrimary.id}/`))
    assert.ok(genTarget?.webSocketDebuggerUrl, `Missing iframe CDP target for ${genPrimary.id}`)
    const genIframeCdp = new CdpClient(genTarget.webSocketDebuggerUrl)
    await genIframeCdp.connect()
    const genHeadingLoc = await genIframeCdp.eval(
      `document.querySelector('main h1')?.getAttribute('data-fly-loc')`,
    )
    assert.match(genHeadingLoc || '', /^index\.html:\d+:\d+$/)
    const genHeadingText = await genIframeCdp.eval(
      `document.querySelector('main h1')?.textContent?.trim()`,
    )
    assert.equal(genHeadingText, 'Generated E2E Hero')
    await genIframeCdp.eval(`document.querySelector('main h1')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`,
      3000,
      'floating-action-bar on newly generated Artboard click',
    )
    genIframeCdp.close()
    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(150)

    // Iterate Mode on newly generated Artboard -> verify Pre-edit Snapshot -> Snapshot Filmstrip Rollback
    console.log('6b) Testing Iterate Mode & Snapshot Filmstrip Rollback on generated Artboard...')
    await cdp.eval(`document.querySelector('[data-testid="composer-target-mode-toggle"]').click()`)
    await sleep(100)
    assert.equal(
      await cdp.eval(
        `document.querySelector('[data-testid="composer-target-mode-toggle"]')?.textContent?.trim()`,
      ),
      '迭代当前',
    )
    await cdp.setInputValue('.composer-textarea', 'Iterate generated hero headline to V2')
    await sleep(80)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    await waitForCondition(
      cdp,
      `(() => {
        const btn = document.querySelector('[data-testid="brief-confirm-btn"]');
        return Boolean(btn) && !btn.disabled && btn.textContent.includes('1');
      })()`,
      8000,
      'iterate brief-card ready with 1 variant',
    )
    await cdp.eval(`document.querySelector('[data-testid="brief-confirm-btn"]').click()`)

    const genPrimaryHtmlPath = join(userDataDir, 'demo-workspace', 'demo-kino', genPrimary.sourceFile)
    const startWaitIter = Date.now()
    while (Date.now() - startWaitIter < 8000) {
      if (readFileSync(genPrimaryHtmlPath, 'utf8').includes('Iterated E2E Hero V2')) break
      await sleep(100)
    }
    assert.ok(
      readFileSync(genPrimaryHtmlPath, 'utf8').includes('Iterated E2E Hero V2'),
      'Expected iterated HTML on disk after Stage 2 Iterate Mode',
    )
    const artboardsAfterIter = JSON.parse(
      readFileSync(join(userDataDir, 'demo-workspace', 'demo-kino', '.fly-ui', 'artboards.json'), 'utf8'),
    ).artboards
    assert.equal(artboardsAfterIter.length, 5, 'Iterate mode must update in-place without adding Artboard')
    const iteratedPrimary = artboardsAfterIter.find((a) => a.id === genPrimary.id)
    assert.ok(
      iteratedPrimary?.snapshots?.some((s) => s.reason === 'Pre-edit Snapshot'),
      'Expected Pre-edit Snapshot recorded before iterate overwrite',
    )

    await waitForCondition(
      cdp,
      `document.body.innerText.includes('已完成 E2E 原地迭代并留存前置 Snapshot') || document.body.innerText.includes('Completed E2E in-place iteration')`,
      8000,
      'iterate complete phase capsule in flow feed',
    )
    const waitForIframeText = async (artboardId, selector, expectedText, timeoutMs = 6000) => {
      const deadline = Date.now() + timeoutMs
      let lastVal = null
      while (Date.now() < deadline) {
        try {
          const targets = await listCdpTargets(CDP_PORT)
          const target = targets.find(
          (t) => t.url && t.url.includes(`/${artboardId}/`) && !t.url.includes('fly_cdp=1'),
        )
          if (target?.webSocketDebuggerUrl) {
            const client = new CdpClient(target.webSocketDebuggerUrl)
            await client.connect()
            try {
              lastVal = await client.eval(
                `document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`,
              )
              if (lastVal === expectedText) {
                return
              }
            } finally {
              client.close()
            }
          }
        } catch {
          // retry across iframe reload
        }
        await sleep(120)
      }
      assert.equal(lastVal, expectedText)
    }

    await waitForIframeText(genPrimary.id, 'main h1', 'Iterated E2E Hero V2')

    // Open Snapshot Filmstrip for genPrimary and restore the Pre-edit Snapshot
    await cdp.eval(`document.querySelector('[data-testid="history-btn-${genPrimary.id}"]').click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="snapshot-filmstrip"]'))`,
      3000,
      'snapshot-filmstrip open for iterated artboard',
    )
    const preEditClicked = await cdp.eval(`(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="snapshot-filmstrip"] .snap-card'));
      const targetCard = cards.find(c => c.textContent.includes('迭代前留存') || c.textContent.includes('Pre-edit Snapshot'));
      if (!targetCard) return false;
      const restoreBtn = targetCard.querySelector('.ab-btn');
      restoreBtn?.click();
      return Boolean(restoreBtn);
    })()`)
    assert.equal(preEditClicked, true, 'Expected Pre-edit Snapshot card & Restore button in filmstrip')

    const startWaitRollback = Date.now()
    while (Date.now() - startWaitRollback < 5000) {
      if (readFileSync(genPrimaryHtmlPath, 'utf8').includes('Generated E2E Hero')) break
      await sleep(80)
    }
    assert.ok(
      readFileSync(genPrimaryHtmlPath, 'utf8').includes('Generated E2E Hero'),
      'Expected original Generated E2E Hero HTML restored on disk after Snapshot rollback',
    )

    await waitForIframeText(genPrimary.id, 'main h1', 'Generated E2E Hero')

    // Close Snapshot filmstrip and return composer target mode back to New Artboard
    await cdp.eval(`document.querySelector('[data-testid="snapshot-filmstrip"] .icon-btn')?.click()`)
    await cdp.eval(`document.querySelector('[data-testid="composer-target-mode-toggle"]').click()`)
    await sleep(150)

    // Cancel run resets to idle (never happy)
    await cdp.setInputValue('.composer-textarea', 'Test cancel run flow')
    await sleep(80)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="prism-shell"]').getAnimations().some(a => a.playState === 'running' && a.animationName === 'prismSpin')`,
      3000,
      'prismSpin during run',
    )
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await sleep(250)
    assert.equal(await cdp.eval(`document.querySelector('[data-testid="studio-companion"]')?.getAttribute('data-mood')`), 'idle')

    // ========================================================================
    // PHASE 2D: SKILL SWITCH (INHERIT TOKENS) + L2 PERMISSION PROMPT INTERACTION
    // ========================================================================
    console.log('7) Testing Design Skill switch (inherit tokens) & L2 Permission Prompt interaction...')
    await cdp.eval(`document.querySelector('[title*="Skill"]')?.click()`)
    await sleep(200)
    await cdp.eval(`Array.from(document.querySelectorAll('.select-tile button')).find(b => b.textContent.includes('ui-ux-pro-max'))?.click()`)
    await sleep(200)
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label]')?.click()`)
    await sleep(150)

    await cdp.setInputValue('.composer-textarea', 'TRIGGER_L2_SANDBOX inspect palette')
    await sleep(60)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid^="permission-prompt-card-"]'))`,
      6000,
      'L2 permission prompt card',
    )
    await cdp.eval(`document.querySelector('[data-testid^="perm-allow-once-"]')?.click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="brief-card"]')?.textContent?.includes('ui-ux-pro-max')`,
      6000,
      'brief-card updated to ui-ux-pro-max controls after L2 approval',
    )
    assert.equal(
      await cdp.eval(`Boolean(document.querySelector('[data-testid="brief-control-styleDirection"]'))`),
      true,
      'Expected ui-ux-pro-max preset quickControl styleDirection',
    )
    assert.equal(
      await cdp.eval(`Boolean(document.querySelector('[data-testid="brief-token-mode-badge"]'))`),
      true,
    )

    // ========================================================================
    // PHASE 2E: ENGLISH MODE ZERO-CHINESE CHECK (INCLUDING PHASE 2 CARDS)
    // ========================================================================
    console.log('8) Running English mode zero-Chinese check across Phase 1 & Phase 2 UI...')
    await sleep(600)
    await cdp.eval(`document.querySelector('[data-testid="lang-toggle-btn"]').click()`)
    await sleep(300)

    const checkNoChinese = async (label) => {
      const text = await cdp.eval(`(() => {
        const clone = document.body.cloneNode(true);
        clone.querySelectorAll('[data-testid="lang-toggle-btn"], .msg-user').forEach(el => el.remove());
        return clone.innerText;
      })()`)
      const matches = text.match(/[\u4e00-\u9fff]+/g)
      assert.equal(matches, null, `Chinese character leak in ${label}: ${JSON.stringify(matches)}`)
    }

    await checkNoChinese('Main Workbench (with Phase 2 Flow & Brief)')
    await assertTopBarZeroOverlap(cdp, 'English Mode (Main Workbench)')

    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(200)
    await checkNoChinese('Right Inspector (Style)')
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(2)')
    await sleep(120)
    await checkNoChinese('Right Inspector (Project Tokens)')
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(3)')
    await sleep(120)
    await checkNoChinese('Right Inspector (Code)')
    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await sleep(150)

    await cdp.eval(`document.querySelector('[title*="Router"]')?.click()`)
    await sleep(150)
    await checkNoChinese('Optical Telemetry Popover')
    await cdp.eval(`document.querySelector('[title*="Router"]')?.click()`)
    await sleep(100)

    await cdp.eval(`document.querySelector('[data-testid="open-export-btn"]').click()`)
    await sleep(200)
    await checkNoChinese('Export Modal (Figma)')
    await cdp.screenshot('e2e_3_english_export_modal.png')
    for (let i = 1; i <= 3; i++) {
      await cdp.clickSelector(`.export-tab:nth-child(${i + 1})`)
      await sleep(100)
      await checkNoChinese(`Export Modal tab ${i}`)
    }
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)

    await cdp.eval(`document.querySelector('[title*="Skill"]')?.click()`)
    await sleep(200)
    await checkNoChinese('Skill Hub Modal')
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)

    await cdp.eval(`document.querySelector('[data-testid="open-settings-btn"]').click()`)
    await sleep(200)
    await checkNoChinese('Settings Modal')
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)

    await cdp.eval(`document.querySelector('[data-testid="cmdk-trigger"]').click()`)
    await sleep(200)
    await checkNoChinese('Command Palette')
    await cdp.pressKey('Escape', 'Escape', 27)
    await sleep(150)

    await cdp.clickSelector('[data-testid="composer-add-btn"]')
    await sleep(200)
    await cdp.clickSelector('[data-testid="composer-add-menu"] .studio-menu-item:nth-child(2)')
    await sleep(150)
    await cdp.eval(`document.querySelector('[data-testid="composer-attachment-chips"] .attach-chip')?.click()`)
    await sleep(200)
    const samplePrdEn = await cdp.eval(`document.querySelector('[data-testid="expanded-prd-textarea"]').value`)
    assert.equal(samplePrdEn.match(/[\u4e00-\u9fff]+/g), null, 'English Sample Long PRD contains Chinese')
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)

    const passiveWarnings = cdp.warnings.filter((w) => w.toLowerCase().includes('passive'))
    console.log('   Console errors:', cdp.errors.length, 'Passive warnings:', passiveWarnings.length)
    assert.equal(cdp.errors.length, 0, `Console errors detected: ${cdp.errors.join('; ')}`)
    assert.equal(passiveWarnings.length, 0, `Passive warnings detected: ${passiveWarnings.join('; ')}`)

    cdp.close()
    cdp = null

    instance.proc.kill('SIGTERM')
    await sleep(900)

    const stderr = instance.getStderr()
    assert.equal(
      stderr.toLowerCase().includes('safestorage') && stderr.toLowerCase().includes('deprecated'),
      false,
      `Electron safeStorage deprecation warning detected in stderr: ${stderr}`,
    )

    const dbPath = join(userDataDir, 'app.db')
    const walPath = `${dbPath}-wal`
    assert.equal(readFileSync(dbPath).includes(Buffer.from(primarySecret, 'utf8')), false)
    assert.equal(readFileSync(dbPath).includes(Buffer.from(backupSecret, 'utf8')), false)
    if (existsSync(walPath)) {
      assert.equal(readFileSync(walPath).includes(Buffer.from(primarySecret, 'utf8')), false)
      assert.equal(readFileSync(walPath).includes(Buffer.from(backupSecret, 'utf8')), false)
    }

    // ========================================================================
    // PHASE 2F: FULL RESTART RECOVERY OF PROJECT, ROUTES, SESSION & ARTBOARDS
    // ========================================================================
    console.log('9) Relaunching Electron to verify full disk project, session & Artboard recovery...')
    instance = launchElectron()
    const { mainPage: mainPage2 } = await waitForMainTarget(CDP_PORT)
    cdp = new CdpClient(mainPage2.webSocketDebuggerUrl)
    await cdp.connect()
    await sleep(1200)

    const persisted = await cdp.eval(`window.flyApi.settings.getConfig()`)
    const recentProjects = await cdp.eval(`window.flyApi.project.listRecent()`)
    const restoredArtboardCount = await cdp.eval(
      `document.querySelectorAll('[data-testid^="artboard-node-"]').length`,
    )
    const restoredBriefVisible = await cdp.eval(
      `Boolean(document.querySelector('[data-testid="brief-card"]'))`,
    )
    assert.equal(persisted.runtime.phase, 2)
    assert.equal(persisted.preferences.locale, 'en')
    assert.equal(persisted.modelRoutes.length, 2)
    assert.equal(persisted.modelRoutes.every((r) => r.hasSecret), true)
    assert.equal(recentProjects[0]?.tokens?.accent, '#0D9488')
    assert.equal(recentProjects[0]?.activeSkillSlug, 'ui-ux-pro-max')
    assert.equal(restoredArtboardCount, 5)
    assert.equal(restoredBriefVisible, true)
    assert.equal(cdp.errors.length, 0)

    // ========================================================================
    // PHASE 3A: APP-RUNTIME REACT + TAILWIND MULTI-FILE GENERATION (<3s RENDER)
    // ========================================================================
    console.log('10) Testing Phase 3 app-runtime (React + Tailwind + Lucide) multi-file generation & Design Mode...')
    await cdp.eval(`document.querySelector('[data-testid="project-switcher-trigger"]').click()`)
    await sleep(150)
    await cdp.eval(`document.querySelector('[data-testid="new-project-open-btn"]').click()`)
    await sleep(200)
    await cdp.setInputValue('[data-testid="new-project-name-input"]', 'Phase 3 Telemetry Studio')
    await cdp.eval(`document.querySelector('[data-testid="create-project-submit-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="project-switcher-trigger"]')?.textContent?.includes('Phase 3 Telemetry Studio')`,
      5000,
      'Phase 3 Telemetry Studio active',
    )
    // Newly created standalone project MUST start completely empty (0 Demo Artboards, 0 stale messages)
    await waitForCondition(
      cdp,
      `document.querySelectorAll('[data-testid^="artboard-node-"]').length === 0 && Boolean(document.querySelector('[data-testid="canvas-empty-state"]'))`,
      4000,
      'clean empty standalone project state',
    )
    const freshEmptyFlow = await cdp.eval(`Boolean(document.querySelector('[data-testid="flow-empty-hint"]'))`)
    assert.equal(freshEmptyFlow, true, 'Expected newly created project to have zero stale Design Flow messages')

    // Verify Prismatic Composer footer layout geometry (zero wrapping, zero overlap, zero clipping) in Dock & Split
    const assertComposerFooterGeometry = async (contextLabel) => {
      const geom = await cdp.eval(`(() => {
        const inner = document.querySelector('.prism-inner')?.getBoundingClientRect();
        const footer = document.querySelector('.composer-footer');
        if (!inner || !footer) return { ok: false, reason: 'missing composer elements' };
        const items = Array.from(footer.querySelectorAll('button'))
          .map(btn => ({
            cls: btn.className,
            text: (btn.textContent || '').trim(),
            rect: btn.getBoundingClientRect(),
            display: getComputedStyle(btn).display,
          }))
          .filter(x => x.display !== 'none' && x.rect.width > 0 && x.rect.height > 0);
        items.sort((a, b) => a.rect.left - b.rect.left);
        const overlaps = [];
        const overflows = [];
        const tallButtons = [];
        for (let i = 0; i < items.length; i++) {
          const cur = items[i];
          if (cur.rect.left < inner.left - 1 || cur.rect.right > inner.right + 1) {
            overflows.push({ cls: cur.cls, text: cur.text, left: cur.rect.left, right: cur.rect.right, innerRight: inner.right });
          }
          if (cur.rect.height > 32) {
            tallButtons.push({ cls: cur.cls, text: cur.text, height: cur.rect.height });
          }
          if (i > 0) {
            const prev = items[i - 1];
            if (prev.rect.right > cur.rect.left + 1.5) {
              overlaps.push({ prev: prev.text || prev.cls, prevRight: prev.rect.right, cur: cur.text || cur.cls, curLeft: cur.rect.left });
            }
          }
        }
        return { ok: overlaps.length === 0 && overflows.length === 0 && tallButtons.length === 0, count: items.length, overlaps, overflows, tallButtons };
      })()`)
      assert.equal(geom.ok, true, `Composer footer layout broken in ${contextLabel}: ${JSON.stringify(geom)}`)
    }
    await assertComposerFooterGeometry('Canvas Dock (drawer state before toggle)')
    // Open Left Flow Panel if collapsed in dock mode & re-check geometry
    const drawerOpenNow = await cdp.eval(
      `document.querySelector('[data-testid="workbench-root"]').classList.contains('drawer-open')`,
    )
    if (!drawerOpenNow) {
      await cdp.eval(`document.querySelector('[data-testid="toggle-left-btn"]').click()`)
      await sleep(220)
    }
    await assertComposerFooterGeometry('Canvas Dock (drawer open)')
    // Check Studio Split compact composer geometry then return to Canvas Dock
    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Studio Split'))?.click()`)
    await sleep(220)
    await assertComposerFooterGeometry('Studio Split')
    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Canvas Dock'))?.click()`)
    await sleep(220)

    await cdp.setInputValue('.composer-textarea', 'PHASE3_APP_RUNTIME telemetry dashboard')
    await sleep(60)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="brief-engine-control"]'))`,
      6000,
      'brief-engine-control visible',
    )

    // Verify all 3 artifactEngine options exist and select React + Tailwind (`app-runtime`)
    const engineLabels = await cdp.eval(
      `Array.from(document.querySelectorAll('[data-testid="brief-engine-control"] .seg-btn')).map(b => b.textContent.trim())`,
    )
    assert.equal(engineLabels.length, 3, `Expected 3 engine options, got ${JSON.stringify(engineLabels)}`)
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="brief-engine-control"] .seg-btn'));
      btns[2]?.click();
    })()`)
    await sleep(100)

    const confirmStartMs = Date.now()
    await cdp.eval(`document.querySelector('[data-testid="brief-confirm-btn"]').click()`)
    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('[data-testid^="artboard-tier-badge-"]')).filter(el => el.textContent.includes('App Runtime') || el.textContent.includes('React')).length >= 2`,
      8000,
      '2 app-runtime artboard badges rendered',
    )

    const appRuntimeBoards = await cdp.eval(`(() => {
      const badges = Array.from(document.querySelectorAll('[data-testid^="artboard-tier-badge-"]'));
      return badges
        .filter(b => b.textContent.includes('App Runtime') || b.textContent.includes('React'))
        .map(b => b.getAttribute('data-testid').replace('artboard-tier-badge-', ''));
    })()`)
    assert.ok(appRuntimeBoards.length >= 2)
    const primaryAppId = appRuntimeBoards[0]

    // Wait for Vite hot render inside app-runtime iframe (<3s) & verify offline Lucide + vector placeholder img + Design Mode
    let appRendered = null
    const renderDeadline = Date.now() + 6000
    while (Date.now() < renderDeadline) {
      const targets = await listCdpTargets(CDP_PORT)
      const appTarget = targets.find((t) => t.url && t.url.includes(`/${primaryAppId}/`))
      if (appTarget?.webSocketDebuggerUrl) {
        const tmpCdp = new CdpClient(appTarget.webSocketDebuggerUrl)
        try {
          await tmpCdp.connect()
          const check = await tmpCdp.eval(`(() => {
            const h1 = document.querySelector('main h1');
            const img = document.querySelector('img');
            const svgs = Array.from(document.querySelectorAll('svg'));
            const maxSvgWidth = svgs.reduce((acc, s) => Math.max(acc, s.getBoundingClientRect().width), 0);
            if (!h1 || !h1.textContent.includes('PHASE3_REACT_HERO')) return null;
            return {
              loc: h1.getAttribute('data-fly-loc') || '',
              text: h1.textContent.trim(),
              imgComplete: Boolean(img && img.complete),
              imgNaturalWidth: img ? img.naturalWidth : 0,
              imgSrc: img ? img.getAttribute('src') : '',
              maxSvgWidth,
            };
          })()`)
          if (check && check.imgComplete && check.imgNaturalWidth > 0 && check.maxSvgWidth > 0) {
            appRendered = check
            iframeCdp = tmpCdp
            break
          }
          tmpCdp.close()
        } catch {
          try {
            tmpCdp.close()
          } catch {
            // ignore
          }
        }
      }
      await sleep(100)
    }
    const renderElapsedMs = Date.now() - confirmStartMs
    console.log(`   app-runtime hot render elapsed: ${renderElapsedMs}ms`)
    assert.ok(appRendered, 'Expected app-runtime iframe to hot-render React + Tailwind content')
    assert.ok(renderElapsedMs < 5000, `Expected fast hot render, took ${renderElapsedMs}ms`)
    assert.match(appRendered.loc, /^src\/App\.tsx:\d+:\d+$/)
    assert.ok(appRendered.imgNaturalWidth > 0, 'Expected Token-linked vector placeholder image naturalWidth > 0')
    assert.ok(appRendered.imgSrc.startsWith('data:image/svg+xml'), 'Expected sanitized offline SVG data URI')
    assert.ok(appRendered.maxSvgWidth > 0, 'Expected offline Lucide icon SVG rendered with width > 0')

    // Design Mode click inside app-runtime iframe
    await iframeCdp.eval(`document.querySelector('main h1')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`,
      3000,
      'Design Mode floating action bar on app-runtime element',
    )
    const floatingLoc = await cdp.eval(`document.querySelector('.f-loc-tag')?.textContent?.trim()`)
    assert.match(floatingLoc || '', /^src\/App\.tsx:\d+$/)

    // Interact Mode verification inside app-runtime iframe -> click React state toggle -> back to Design Mode
    await cdp.eval(`document.querySelector('[data-testid="interact-toggle-${primaryAppId}"]')?.click()`)
    await waitForCondition(
      iframeCdp,
      `document.documentElement.getAttribute('data-fly-mode') === 'interact'`,
      3000,
      'app-runtime entered interact mode',
    )
    const statusBeforeClick = await iframeCdp.eval(
      `document.querySelector('[data-testid="e2e-view-status"]')?.textContent?.trim()`,
    )
    assert.equal(statusBeforeClick, 'VIEW_MONTHLY')
    await iframeCdp.eval(`document.querySelector('[data-testid="e2e-view-toggle"]')?.click()`)
    await waitForCondition(
      iframeCdp,
      `document.querySelector('[data-testid="e2e-view-status"]')?.textContent?.trim() === 'VIEW_QUARTERLY'`,
      3000,
      'React useState toggle updated inside Interact Mode',
    )
    await cdp.eval(`document.querySelector('[data-testid="interact-toggle-${primaryAppId}"]')?.click()`)
    await waitForCondition(
      iframeCdp,
      `document.documentElement.getAttribute('data-fly-mode') === 'design'`,
      3000,
      'app-runtime returned to design mode',
    )
    iframeCdp.close()
    iframeCdp = null

    // Standalone React project verification (detached from Fly-UI Preview Engine)
    console.log('10b) Verifying generated app-runtime Artboard builds and runs standalone outside Fly-UI...')
    const phase3RootPath = await cdp.eval(`(async () => {
      const recent = await window.flyApi.project.listRecent();
      const active = recent.find(p => p.name === 'Phase 3 Telemetry Studio');
      return active ? active.rootPath : null;
    })()`)
    assert.ok(phase3RootPath, 'Expected Phase 3 Telemetry Studio rootPath for standalone check')
    const standaloneRes = await verifyStandaloneReactArtboard({
      artboardDir: join(phase3RootPath, 'artboards', primaryAppId),
      repoRoot: REPO_ROOT,
      cdpPort: CDP_PORT,
      mainCdp: cdp,
      expectedText: 'PHASE3_REACT_HERO',
      interactiveSelector: '[data-testid="e2e-view-toggle"]',
      expectedAfterClickText: 'VIEW_QUARTERLY',
    })
    console.log('   Standalone build & preview OK:', JSON.stringify(standaloneRes.domStats))
    assert.ok(standaloneRes.ok)

    // ========================================================================
    // PHASE 3B: ITERATION + SNAPSHOT ROLLBACK (WITH PROTECTION SNAPSHOT) + FORK + VARIANT TREE + SOURCE-TREE
    // ========================================================================
    console.log('11) Testing app-runtime Snapshot rollback (with protection snapshot), Snapshot Fork Variant Tree & source-tree card...')
    // Click Artboard to make primaryAppId active & switch composer to iterate mode
    await cdp.eval(`document.querySelector('[data-testid="artboard-node-${primaryAppId}"] .artboard-chrome')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`)
    await sleep(100)
    await cdp.eval(`document.querySelector('[data-testid="composer-target-mode-toggle"]').click()`)
    await sleep(100)
    // Ensure fastSkip is enabled so iterate runs directly
    await cdp.eval(`(() => {
      const cb = document.querySelector('[data-testid="brief-fast-skip"]');
      if (cb && !cb.checked) cb.click();
    })()`)
    await cdp.setInputValue('.composer-textarea', 'PHASE3_ITERATE_REACT update hero to v2')
    await sleep(60)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="history-btn-${primaryAppId}"]')?.textContent?.includes('(3)')`,
      8000,
      'app-runtime artboard history count >= 3 after iteration',
    )

    // Simulate an unsaved local edit on disk so rolling back triggers Pre-rollback Protection Snapshot
    const primaryAppPath = await cdp.eval(`(async () => {
      const recent = await window.flyApi.project.listRecent();
      const active = recent.find(p => p.name === 'Phase 3 Telemetry Studio');
      return active ? active.rootPath : null;
    })()`)
    assert.ok(primaryAppPath, 'Expected Phase 3 Telemetry Studio rootPath')
    const primaryAppSrcFile = join(primaryAppPath, 'artboards', primaryAppId, 'src', 'App.tsx')
    assert.equal(existsSync(primaryAppSrcFile), true)
    writeFileSync(
      primaryAppSrcFile,
      readFileSync(primaryAppSrcFile, 'utf8').replace('PHASE3_REACT_V2', 'PHASE3_REACT_UNSAVED_EDIT'),
      'utf8',
    )

    // Open Snapshot filmstrip -> Restore #1 Initial Generation -> Verify Pre-rollback Protection Snapshot created
    await cdp.eval(`document.querySelector('[data-testid="history-btn-${primaryAppId}"]').click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="snapshot-filmstrip"]'))`,
      3000,
      'snapshot-filmstrip open for app-runtime artboard',
    )
    await cdp.eval(`(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="snapshot-filmstrip"] .snap-card'));
      const firstCard = cards[0];
      firstCard?.querySelector('.snap-actions .ab-btn:first-child')?.click();
    })()`)

    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('[data-testid="snapshot-filmstrip"] .snap-card')).some(c => c.textContent.includes('Pre-rollback Protection') || c.textContent.includes('回滚前保护存档'))`,
      5000,
      'Pre-rollback Protection Snapshot recorded on rollback',
    )
    assert.ok(
      readFileSync(primaryAppSrcFile, 'utf8').includes('PHASE3_REACT_HERO'),
      'Expected rollback to restore #1 Initial Generation PHASE3_REACT_HERO on disk',
    )

    // Fork a new Variant from the historical AI Iteration Snapshot
    const countBeforeFork = await cdp.eval(
      `document.querySelectorAll('[data-testid^="artboard-node-"]').length`,
    )
    await cdp.eval(`(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="snapshot-filmstrip"] .snap-card'));
      const iterCard = cards.find(c => c.textContent.includes('AI Iteration') || c.textContent.includes('AI 迭代')) || cards[1];
      iterCard?.querySelector('.snap-actions .ab-btn:nth-child(2)')?.click();
    })()`)
    await waitForCondition(
      cdp,
      `document.querySelectorAll('[data-testid^="artboard-node-"]').length === ${countBeforeFork + 1}`,
      5000,
      'Snapshot Fork added new Variant node to Canvas Stage',
    )
    await cdp.eval(`document.querySelector('[data-testid="snapshot-filmstrip"] .icon-btn')?.click()`)
    // Allow 120ms CSS transitions on highlighted Variant Tree paths to settle, then verify 0fps idle
    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('.lineage-svg .lineage-path')).reduce((acc, p) => acc + p.getAnimations().filter(a => a.playState === 'running').length, 0) === 0`,
      2000,
      'Variant Tree links settle to 0fps idle without continuous animation',
    )

    // Verify neutral SVG Bezier Variant Tree links & 0fps idle guarantee
    const treeCheck = await cdp.eval(`(() => {
      const paths = Array.from(document.querySelectorAll('.lineage-svg .lineage-path'));
      const dList = paths.map(p => p.getAttribute('d') || '');
      const runningAnims = paths.reduce((acc, p) => acc + p.getAnimations().filter(a => a.playState === 'running').length, 0);
      return { count: paths.length, dList, runningAnims };
    })()`)
    assert.ok(treeCheck.count >= 2, `Expected >=2 Variant Tree SVG Bezier paths, got ${treeCheck.count}`)
    assert.ok(treeCheck.dList.every((d) => /^M [\d.-]+ [\d.-]+ C /.test(d)), 'Expected cubic Bezier paths')
    assert.equal(treeCheck.runningAnims, 0, 'Expected 0fps idle Variant Tree links without continuous animation')

    // Return composer target mode to New Artboard and test source-tree preview card
    await cdp.eval(`document.querySelector('[data-testid="composer-target-mode-toggle"]').click()`)
    await sleep(100)
    await cdp.setInputValue('.composer-textarea', 'PHASE3_SOURCE_TREE swiftui audio card')
    await sleep(60)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('[data-testid^="artboard-tier-badge-"]')).some(el => el.textContent.includes('Source Tree') || el.textContent.includes('源码树'))`,
      8000,
      'source-tree artboard badge rendered',
    )
    const sourceTreeId = await cdp.eval(`(() => {
      const b = Array.from(document.querySelectorAll('[data-testid^="artboard-tier-badge-"]'))
        .find(el => el.textContent.includes('Source Tree') || el.textContent.includes('源码树'));
      return b ? b.getAttribute('data-testid').replace('artboard-tier-badge-', '') : null;
    })()`)
    assert.ok(sourceTreeId)

    let sourceTreeVerified = false
    const stDeadline = Date.now() + 5000
    while (Date.now() < stDeadline) {
      const targets = await listCdpTargets(CDP_PORT)
      const stTarget = targets.find((t) => t.url && t.url.includes(`/${sourceTreeId}/`))
      if (stTarget?.webSocketDebuggerUrl) {
        const tmpCdp = new CdpClient(stTarget.webSocketDebuggerUrl)
        try {
          await tmpCdp.connect()
          const stInfo = await tmpCdp.eval(`(() => {
            const isSt = document.documentElement.getAttribute('data-fly-source-tree') === 'true';
            const items = Array.from(document.querySelectorAll('.tree-item'));
            const mdBtn = items.find(i => i.textContent.includes('README.md'));
            mdBtn?.click();
            const activePanelText = document.querySelector('.file-panel.active')?.textContent || '';
            return { isSt, fileCount: items.length, activePanelText };
          })()`)
          if (stInfo.isSt && stInfo.fileCount >= 2 && stInfo.activePanelText.includes('SOURCE_TREE_MARKDOWN_OK')) {
            sourceTreeVerified = true
            tmpCdp.close()
            break
          }
          tmpCdp.close()
        } catch {
          try {
            tmpCdp.close()
          } catch {
            // ignore
          }
        }
      }
      await sleep(100)
    }
    assert.equal(sourceTreeVerified, true, 'Expected source-tree read-only file tree & Markdown preview card')

    // ========================================================================
    // PHASE 4: ZERO-POLLUTION AST DIRECT PATCH, BYTE-LEVEL UNDO/REDO, TOKENS/CODE/ASSETS,
    //          DYNAMIC GUARD & .MAP() PROTECTION, M / SHIFT+DRAG MARQUEE SCOPED ITERATION
    // ========================================================================
    console.log('12) Testing Phase 4 zero-pollution AST Direct Patch, Undo/Redo, Tokens/Code/Assets, Dynamic Guard & Marquee Scoped Iteration...')
    const activePhase4Proj = await cdp.eval(`(async () => {
      const recent = await window.flyApi.project.listRecent();
      const active = recent.find(p => p.name === 'Phase 3 Telemetry Studio');
      return active ? { id: active.id, rootPath: active.rootPath } : null;
    })()`)
    assert.ok(activePhase4Proj, 'Expected Phase 3 Telemetry Studio project metadata')

    // Prepare a real 1x1 PNG local asset and import it into the active project, then reopen project via UI switcher so RightInspector lists it
    const coverPngPath = join(userDataDir, 'e2e-cover.png')
    writeFileSync(
      coverPngPath,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64',
      ),
    )
    const importedCover = await cdp.eval(`window.flyApi.project.importAsset({
      projectId: ${JSON.stringify(activePhase4Proj.id)},
      sourcePath: ${JSON.stringify(coverPngPath)}
    })`)
    assert.equal(importedCover.fileName, 'e2e-cover.png')
    assert.equal(importedCover.relativePath, 'assets/e2e-cover.png')

    // Re-open project through Project Switcher so Zustand assets list & preview state hydrate cleanly
    await cdp.eval(`document.querySelector('[data-testid="project-switcher-trigger"]').click()`)
    await sleep(120)
    await cdp.eval(`document.querySelector('[data-testid="project-item-kino-audio-studio"]')?.click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="project-switcher-trigger"]')?.textContent?.includes('Kino Audio Studio')`,
      4000,
      'switched briefly to Kino Audio Studio',
    )
    await cdp.eval(`document.querySelector('[data-testid="project-switcher-trigger"]').click()`)
    await sleep(120)
    await cdp.eval(`document.querySelector('[data-testid="project-item-${activePhase4Proj.id}"]')?.click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="project-switcher-trigger"]')?.textContent?.includes('Phase 3 Telemetry Studio')`,
      5000,
      'switched back to Phase 3 Telemetry Studio',
    )

    // Helper to connect to an Artboard iframe by id when loaded
    const connectArtboardIframe = async (artboardId, readyCheckExpr = 'true', timeoutMs = 8000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const targets = await listCdpTargets(CDP_PORT)
        const target = targets.find(
          (t) => t.url && t.url.includes(`/${artboardId}/`) && !t.url.includes('fly_cdp=1'),
        )
        if (target?.webSocketDebuggerUrl) {
          const client = new CdpClient(target.webSocketDebuggerUrl)
          try {
            await client.connect()
            const ok = await client.eval(readyCheckExpr)
            if (ok) return client
            client.close()
          } catch {
            try {
              client.close()
            } catch {
              // ignore
            }
          }
        }
        await sleep(120)
      }
      throw new Error(`Timed out connecting to iframe for ${artboardId} (${readyCheckExpr})`)
    }

    // 12a) Generate a clean static HTML Artboard (zero manual data-fly-loc) and verify static Direct Patch + ./assets/ img + Undo/Redo
    await cdp.setInputValue('.composer-textarea', 'PHASE4_STATIC_SYNC clean static landing')
    await sleep(60)
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]')).some(n => n.textContent.includes('Phase 4 Static Sync Page'))`,
      8000,
      'Phase 4 Static Sync Page generated',
    )
    const staticBoardId = await cdp.eval(`(() => {
      const n = Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]'))
        .find(el => el.textContent.includes('Phase 4 Static Sync Page'));
      return n ? n.getAttribute('data-testid').replace('artboard-node-', '') : null;
    })()`)
    assert.ok(staticBoardId, 'Expected staticBoardId for Phase 4 Static Sync Page')

    const staticIndexHtmlPath = join(activePhase4Proj.rootPath, 'artboards', staticBoardId, 'index.html')
    assert.equal(existsSync(staticIndexHtmlPath), true)
    const initialStaticDisk = readFileSync(staticIndexHtmlPath, 'utf8')
    assert.equal(initialStaticDisk.includes('data-fly-loc'), false, 'Static source on disk must have 0 data-fly-loc')
    assert.equal(initialStaticDisk.includes('data-fly-bridge'), false, 'Static source on disk must have 0 bridge scripts')

    let staticIframeCdp = await connectArtboardIframe(
      staticBoardId,
      `Boolean(document.querySelector('h1.hero-title')?.getAttribute('data-fly-loc'))`,
    )
    const staticH1Loc = await staticIframeCdp.eval(`document.querySelector('h1.hero-title')?.getAttribute('data-fly-loc')`)
    assert.match(staticH1Loc || '', /^index\.html:\d+:\d+$/)

    await staticIframeCdp.eval(`document.querySelector('h1.hero-title')?.click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="inspector-text-input"]')?.value === 'PHASE4_STATIC_HERO'`,
      4000,
      'static h1 selected in RightInspector',
    )
    await sleep(600)
    await cdp.setInputValue('[data-testid="inspector-text-input"]', 'PHASE4_STATIC_PATCHED')
    await cdp.setInputValue('[data-testid="inspector-bg-input"]', '#EEF2FF')
    await cdp.setInputValue('[data-testid="inspector-radius-input"]', '12')
    await sleep(300)

    const patchedStaticDisk = readFileSync(staticIndexHtmlPath, 'utf8')
    assert.ok(patchedStaticDisk.includes('<!-- Preserved Static Header Comment -->'), 'Static patch must preserve comments')
    assert.ok(patchedStaticDisk.includes('PHASE4_STATIC_PATCHED'), 'Static patch must write updated text to disk')
    assert.ok(patchedStaticDisk.includes('#EEF2FF') || patchedStaticDisk.includes('background-color: #EEF2FF'))
    assert.equal(patchedStaticDisk.includes('data-fly-loc'), false, 'Patched static disk must have 0 data-fly-loc')
    assert.equal(patchedStaticDisk.includes('data-fly-bridge'), false, 'Patched static disk must have 0 bridge script')

    // Replace <img> in static Artboard with local ./assets/e2e-cover.png
    await staticIframeCdp.eval(`document.querySelector('main img')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="inspector-img-asset-select"]'))`,
      4000,
      'static img selected in RightInspector',
    )
    await cdp.setSelectValue('[data-testid="inspector-img-asset-select"]', 'e2e-cover.png')
    await waitForCondition(
      staticIframeCdp,
      `(() => {
        const img = document.querySelector('main img');
        return Boolean(img && img.getAttribute('src') === './assets/e2e-cover.png' && img.complete && img.naturalWidth > 0);
      })()`,
      4000,
      'static img replaced with ./assets/e2e-cover.png and rendered without broken image',
    )
    assert.ok(readFileSync(staticIndexHtmlPath, 'utf8').includes('src="./assets/e2e-cover.png"'))
    staticIframeCdp.close()
    staticIframeCdp = null

    // 12b) app-runtime auto-instrumentation + full Direct Patch + Vite HMR flicker-free refresh + optimistic style cleanup + Undo/Redo
    assert.equal(readFileSync(primaryAppSrcFile, 'utf8').includes('data-fly-loc'), false)
    assert.equal(readFileSync(primaryAppSrcFile, 'utf8').includes('data-fly-bridge'), false)

    let appIframeCdp = await connectArtboardIframe(
      primaryAppId,
      `Boolean(document.querySelector('main h1')?.textContent?.includes('PHASE3_REACT_HERO') && document.querySelector('main h1')?.getAttribute('data-fly-loc') && document.documentElement.getAttribute('data-fly-mode') === 'design')`,
    )

    // First verify single-step byte-level Cmd+Z / Cmd+Shift+Z restores original Tailwind class (bg-blue-500)
    await appIframeCdp.eval(`document.querySelector('main h1')?.click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="inspector-text-input"]')?.value === 'PHASE3_REACT_HERO'`,
      4000,
      'app-runtime h1 selected in RightInspector',
    )
    await sleep(600)
    const appIframeLoadsBefore = await cdp.eval(
      `Number(document.querySelector('[data-testid="artboard-node-${primaryAppId}"]')?.getAttribute('data-iframe-loads') || 0)`,
    )
    await cdp.setInputValue('[data-testid="inspector-bg-input"]', '#DC2626')
    const waitDiskContains = async (filePath, needle, present = true, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const content = readFileSync(filePath, 'utf8')
        if (present ? content.includes(needle) : !content.includes(needle)) return content
        await sleep(80)
      }
      throw new Error(`Timed out waiting for ${filePath} ${present ? 'to contain' : 'not to contain'} "${needle}"`)
    }
    await waitDiskContains(primaryAppSrcFile, 'bg-[#DC2626]', true)
    assert.equal(readFileSync(primaryAppSrcFile, 'utf8').includes('bg-blue-500'), false)

    // Blur focused input so global Cmd+Z triggers byte-level source undo
    await cdp.eval(`document.activeElement?.blur()`)
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }))`)
    await waitDiskContains(primaryAppSrcFile, 'bg-blue-500', true)
    assert.equal(readFileSync(primaryAppSrcFile, 'utf8').includes('bg-[#DC2626]'), false)
    await waitForCondition(
      appIframeCdp,
      `Boolean(document.querySelector('main h1')?.className?.includes('bg-blue-500'))`,
      4000,
      'app-runtime iframe restored bg-blue-500 via Vite HMR on Cmd+Z',
    )

    // Redo (Cmd+Shift+Z) -> re-applies bg-[#DC2626] -> Undo back to clean bg-blue-500
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))`)
    await waitDiskContains(primaryAppSrcFile, 'bg-[#DC2626]', true)
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }))`)
    await waitDiskContains(primaryAppSrcFile, 'bg-blue-500', true)
    await waitForCondition(
      appIframeCdp,
      `Boolean(document.querySelector('main h1')?.className?.includes('bg-blue-500'))`,
      4000,
      'app-runtime iframe restored bg-blue-500 again',
    )

    // Now exercise ALL Direct Patch properties on app-runtime <h1> in one coalesced burst
    await sleep(600)
    await cdp.setInputValue('[data-testid="inspector-text-input"]', 'PHASE4_DIRECT_PATCHED_HERO')
    await cdp.setInputValue('[data-testid="inspector-color-input"]', '#F8FAFC')
    await cdp.setInputValue('[data-testid="inspector-bg-input"]', '#1E293B')
    await cdp.setSelectValue('[data-testid="inspector-font-family-select"]', 'Inter, sans-serif')
    await cdp.setInputValue('[data-testid="inspector-font-size-input"]', '28')
    await cdp.setSelectValue('[data-testid="inspector-font-weight-select"]', '600')
    await cdp.setInputValue('[data-testid="inspector-padding-input"]', '20')
    await cdp.setInputValue('[data-testid="inspector-margin-input"]', '12')
    await cdp.setInputValue('[data-testid="inspector-radius-input"]', '14')
    await cdp.setInputValue('[data-testid="inspector-border-width-input"]', '2')
    await cdp.setInputValue('[data-testid="inspector-border-color-input"]', '#0D9488')
    await cdp.eval(`document.querySelectorAll('[data-testid="inspector-shadow-control"] .seg-btn')[3]?.click()`)

    const diskAfterFullPatch = await waitDiskContains(primaryAppSrcFile, 'PHASE4_DIRECT_PATCHED_HERO', true, 5000)
    assert.ok(diskAfterFullPatch.includes('// Preserved Phase 4 header comment'), 'Must preserve comments on TSX patch')
    assert.ok(diskAfterFullPatch.includes('bg-[#1E293B]'))
    assert.equal(diskAfterFullPatch.includes('bg-blue-500'), false)
    assert.ok(diskAfterFullPatch.includes('text-[#F8FAFC]'))
    assert.ok(diskAfterFullPatch.includes('text-[28px]'))
    assert.ok(diskAfterFullPatch.includes('font-semibold'))
    assert.ok(diskAfterFullPatch.includes('p-[20px]'))
    assert.ok(diskAfterFullPatch.includes('m-[12px]'))
    assert.ok(diskAfterFullPatch.includes('rounded-[14px]'))
    assert.ok(diskAfterFullPatch.includes('border-2'))
    assert.ok(diskAfterFullPatch.includes('border-[#0D9488]'))
    assert.ok(diskAfterFullPatch.includes('shadow-lg'))
    assert.equal(diskAfterFullPatch.includes('data-fly-loc'), false, 'Zero data-fly-loc on disk after TSX patch')
    assert.equal(diskAfterFullPatch.includes('data-fly-bridge'), false, 'Zero bridge script on disk after TSX patch')

    // Verify Vite HMR flicker-free update: iframeLoadCounts unchanged + optimistic inline style cleaned + selection rebound
    await waitForCondition(
      appIframeCdp,
      `(() => {
        const h1 = document.querySelector('main h1');
        return Boolean(
          h1 &&
          h1.textContent?.trim() === 'PHASE4_DIRECT_PATCHED_HERO' &&
          !h1.getAttribute('style') &&
          h1.classList.contains('fly-bridge-selected')
        );
      })()`,
      5000,
      'app-runtime Vite HMR updated h1, cleared optimistic inline style, and rebound selection',
    )
    const appIframeLoadsAfterPatch = await cdp.eval(
      `Number(document.querySelector('[data-testid="artboard-node-${primaryAppId}"]')?.getAttribute('data-iframe-loads') || 0)`,
    )
    assert.equal(appIframeLoadsAfterPatch, appIframeLoadsBefore, 'app-runtime Vite HMR must NOT trigger full iframe reload')

    // Undo back to clean PHASE3_REACT_HERO (handle potential split across 500ms coalesce window during 12-prop burst)
    await cdp.eval(`document.activeElement?.blur()`)
    for (let i = 0; i < 6; i++) {
      if (readFileSync(primaryAppSrcFile, 'utf8').includes('PHASE3_REACT_HERO') &&
          readFileSync(primaryAppSrcFile, 'utf8').includes('bg-blue-500')) {
        break
      }
      await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }))`)
      await sleep(220)
    }
    await waitDiskContains(primaryAppSrcFile, 'PHASE3_REACT_HERO', true)
    assert.ok(readFileSync(primaryAppSrcFile, 'utf8').includes('bg-blue-500'))
    await waitForCondition(
      appIframeCdp,
      `document.querySelector('main h1')?.textContent?.trim() === 'PHASE3_REACT_HERO'`,
      4000,
      'app-runtime h1 restored to PHASE3_REACT_HERO after undo',
    )

    // Verify real-LLM edge case: root-absolute /src/main.tsx was normalized on disk & <br /> heading Direct Patch + Undo causes zero React HMR removeChild errors
    const primaryIndexHtml = readFileSync(join(activePhase4Proj.rootPath, 'artboards', primaryAppId, 'index.html'), 'utf8')
    assert.ok(primaryIndexHtml.includes('./src/main.tsx'), 'Root-absolute /src/main.tsx must be normalized to ./src/main.tsx on disk')
    assert.equal(primaryIndexHtml.includes('src="/src/main.tsx"'), false, 'No root-absolute /src/main.tsx should remain on disk')

    await appIframeCdp.eval(`document.querySelector('[data-testid="br-subtitle"]')?.click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="inspector-text-input"]')?.value?.includes('LINE_ONE')`,
      4000,
      'inspector loaded <br /> heading text',
    )
    await cdp.setInputValue('[data-testid="inspector-text-input"]', 'PATCHED_BR_HEADING')
    await waitDiskContains(primaryAppSrcFile, 'PATCHED_BR_HEADING', true, 5000)
    await waitForCondition(
      appIframeCdp,
      `document.querySelector('[data-testid="br-subtitle"]')?.textContent?.trim() === 'PATCHED_BR_HEADING'`,
      4000,
      'app-runtime Vite HMR updated <br /> heading cleanly without React removeChild crash',
    )
    await cdp.eval(`document.activeElement?.blur()`)
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }))`)
    await waitDiskContains(primaryAppSrcFile, 'LINE_ONE<br />LINE_TWO', true, 5000)

    // Replace <img> in app-runtime Artboard with local ./assets/e2e-cover.png & assert 0 broken images
    await appIframeCdp.eval(`document.querySelector('main img')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="inspector-img-asset-select"]'))`,
      4000,
      'app-runtime img selected in RightInspector',
    )
    await cdp.setSelectValue('[data-testid="inspector-img-asset-select"]', 'e2e-cover.png')
    await waitDiskContains(primaryAppSrcFile, './assets/e2e-cover.png', true)
    await waitForCondition(
      appIframeCdp,
      `(() => {
        const img = document.querySelector('main img');
        return Boolean(img && img.getAttribute('src') === './assets/e2e-cover.png' && img.complete && img.naturalWidth > 0);
      })()`,
      4000,
      'app-runtime img replaced with ./assets/e2e-cover.png and rendered without broken image',
    )

    // Obs T4 (#25): Verify Direct Patch local ./assets/ sync to public/assets/ & detached standalone typecheck/build/dev/preview with 0 broken images
    const syncedPublicAsset = join(
      activePhase4Proj.rootPath,
      'artboards',
      primaryAppId,
      'public',
      'assets',
      'e2e-cover.png',
    )
    assert.equal(
      existsSync(syncedPublicAsset),
      true,
      `Expected Direct Patch ./assets/e2e-cover.png to auto-sync to ${syncedPublicAsset}`,
    )
    const standaloneAssetRes = await verifyStandaloneReactArtboard({
      artboardDir: join(activePhase4Proj.rootPath, 'artboards', primaryAppId),
      repoRoot: REPO_ROOT,
      cdpPort: CDP_PORT,
      mainCdp: cdp,
      expectedText: 'PHASE3_REACT_HERO',
      interactiveSelector: '[data-testid="e2e-view-toggle"]',
      expectedAfterClickText: 'VIEW_QUARTERLY',
      verifyTypecheck: true,
      verifyDev: true,
    })
    assert.equal(standaloneAssetRes.ok, true, 'Standalone React project with local ./assets/ must pass')
    assert.equal(standaloneAssetRes.typecheckOk, true, 'Standalone React project must pass tsc --noEmit')
    assert.ok(
      standaloneAssetRes.verifiedLocalAssets.includes('e2e-cover.png'),
      `Expected verifiedLocalAssets to include e2e-cover.png, got ${JSON.stringify(standaloneAssetRes.verifiedLocalAssets)}`,
    )
    assert.equal(standaloneAssetRes.devDomStats?.brokenImgs, 0, 'Detached vite dev must render 0 broken images')
    console.log('   Standalone ./assets/ + typecheck + vite dev + preview OK:', JSON.stringify(standaloneAssetRes.verifiedLocalAssets))

    // 12c) Tokens tab full semantic colors / typography / radius / shadows real-time sync + .fly-ui/tokens.json + src/index.css + clean ./assets/ path
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(2)')
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="token-color-accent"]'))`,
      3000,
      'Tokens tab visible',
    )
    const assetSubText = await cdp.eval(
      `document.querySelector('[data-testid="inspector-asset-list"] .asset-sub')?.textContent || ''`,
    )
    assert.ok(assetSubText.includes('./assets/e2e-cover.png'), `Expected clean ./assets/e2e-cover.png in asset list, got: ${assetSubText}`)
    await waitForCondition(
      cdp,
      `(() => { const img = document.querySelector('[data-testid="inspector-asset-list"] .asset-thumb'); return Boolean(img && img.complete && img.naturalWidth > 0); })()`,
      3000,
      'Expected asset thumbnail in Tokens tab to render cleanly',
    )

    await cdp.setInputValue('[data-testid="token-color-accent"]', '#7C3AED')
    await cdp.setInputValue('[data-testid="token-color-background"]', '#F1F5F9')
    await cdp.setInputValue('[data-testid="token-color-surface"]', '#FFFFFF')
    await cdp.setInputValue('[data-testid="token-color-text"]', '#0F172A')
    await cdp.setInputValue('[data-testid="token-color-muted"]', '#475569')
    await cdp.setInputValue('[data-testid="token-color-border"]', '#CBD5E1')
    await cdp.setSelectValue('[data-testid="token-font-body"]', "'JetBrains Mono', 'SF Mono', ui-monospace, monospace")
    await cdp.setInputValue('[data-testid="token-base-size"]', '16')
    await cdp.setInputValue('[data-testid="token-radius-lg"]', '22')
    await sleep(300)

    const tokensJsonOnDisk = JSON.parse(
      readFileSync(join(activePhase4Proj.rootPath, '.fly-ui', 'tokens.json'), 'utf8'),
    )
    assert.equal(tokensJsonOnDisk.colors.accent, '#7C3AED')
    assert.equal(tokensJsonOnDisk.colors.background, '#F1F5F9')
    assert.equal(tokensJsonOnDisk.colors.text, '#0F172A')
    assert.equal(tokensJsonOnDisk.typography.baseSizePx, 16)
    assert.equal(tokensJsonOnDisk.radiusTokens.lgPx, 22)

    const entryCssOnDisk = readFileSync(join(activePhase4Proj.rootPath, 'artboards', primaryAppId, 'src', 'index.css'), 'utf8')
    assert.ok(entryCssOnDisk.includes('--proj-accent: #7C3AED;'))
    assert.ok(entryCssOnDisk.includes('--proj-bg: #F1F5F9;'))
    assert.ok(entryCssOnDisk.includes('--proj-font-size-base: 16px;'))
    assert.ok(entryCssOnDisk.includes('--proj-radius-lg: 22px;'))

    // Verify real-time token propagation to multiple Artboard iframes (primaryAppId + secondAppId + staticBoardId)
    await waitForCondition(
      appIframeCdp,
      `getComputedStyle(document.documentElement).getPropertyValue('--proj-accent').trim().toUpperCase() === '#7C3AED'`,
      3000,
      'primary app-runtime iframe synced --proj-accent',
    )
    const secondAppCdp = await connectArtboardIframe(appRuntimeBoards[1])
    await waitForCondition(
      secondAppCdp,
      `getComputedStyle(document.documentElement).getPropertyValue('--proj-accent').trim().toUpperCase() === '#7C3AED'`,
      3000,
      'second app-runtime iframe synced --proj-accent',
    )
    secondAppCdp.close()

    // 12d) Code tab real disk source display & exact start..end line highlighting
    await appIframeCdp.eval(`document.querySelector('main h1')?.click()`)
    await sleep(150)
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(3)')
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="code-source-viewer"]'))`,
      4000,
      'Code tab source viewer loaded',
    )
    const codeTabState = await cdp.eval(`(() => {
      const relPath = document.querySelector('[data-testid="code-rel-path"]')?.textContent?.trim() || '';
      const badge = document.querySelector('[data-testid="code-status-badge"]')?.textContent?.trim() || '';
      const viewer = document.querySelector('[data-testid="code-source-viewer"]');
      const highlighted = Array.from(viewer?.querySelectorAll('[data-highlighted="true"]') || []).map(el => el.textContent || '');
      const text = viewer?.textContent || '';
      return { relPath, badge, highlighted, text };
    })()`)
    assert.equal(codeTabState.relPath, 'src/App.tsx')
    assert.ok(codeTabState.badge.length > 0)
    assert.ok(codeTabState.highlighted.some((line) => line.includes('PHASE3_REACT_HERO')))
    assert.equal(codeTabState.text.includes('data-fly-loc'), false, 'Code tab must show clean disk source without data-fly-loc')

    // 12e) Dynamic Guard & .map() list item protection + 1-click Delegate to AI (Scoped Iteration)
    await appIframeCdp.eval(`document.querySelector('[data-testid="telemetry-list"] li')?.click()`)
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(1)')
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="inspector-loop-notice"]'))`,
      4000,
      '.map() loop guard notice visible in Style tab',
    )
    assert.equal(
      await cdp.eval(`Boolean(document.querySelector('[data-testid="inspector-text-input"]')?.disabled)`),
      true,
      '.map() item text input must be locked',
    )

    await appIframeCdp.eval(`document.querySelector('[data-testid="dyn-metric"]')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="inspector-dynamic-guard"]'))`,
      4000,
      'Dynamic Guard card visible for {metricLabel}',
    )
    assert.equal(
      await cdp.eval(`Boolean(document.querySelector('[data-testid="inspector-text-input"]')?.disabled)`),
      true,
      'Dynamic expression text input must be locked',
    )
    await cdp.eval(`document.querySelector('[data-testid="inspector-delegate-ai-btn"]')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="inline-ai-box"]'))`,
      3000,
      'inline-ai-box opened from Dynamic Guard Delegate to AI button',
    )
    await cdp.setInputValue('[data-testid="inline-ai-input"]', 'PHASE4_DELEGATE_SCOPED_PATCH')
    await cdp.eval(`document.querySelector('[data-testid="inline-ai-run-btn"]')?.click()`)

    await waitDiskContains(primaryAppSrcFile, '{metricLabel} · LIVE', true, 8000)
    assert.equal(readFileSync(primaryAppSrcFile, 'utf8').includes('data-fly-loc'), false)
    assert.ok(readFileSync(primaryAppSrcFile, 'utf8').includes('// Preserved Phase 4 header comment'))
    await waitForCondition(
      cdp,
      `!document.querySelector('[data-testid="floating-action-bar"]')`,
      4000,
      'floating-action-bar cleared cleanly after Scoped Iteration completion',
    )
    appIframeCdp.close()
    appIframeCdp = null

    // 12f) M shortcut guard in focused input + M toggle + Shift+drag blue marquee -> Scoped Iteration -> Pre-edit Snapshot rollback
    // Focus primaryAppId cleanly on stage first
    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Dialogue Focus'))?.click()`)
    await sleep(220)
    await cdp.eval(`document.querySelector('[data-testid="focus-rail-card-${primaryAppId}"]')?.click()`)
    await sleep(320)

    appIframeCdp = await connectArtboardIframe(
      primaryAppId,
      `Boolean(document.querySelector('main h1')?.textContent?.includes('PHASE3_REACT_HERO'))`,
    )

    // Pressing M inside focused text input must NOT toggle marquee mode
    await cdp.eval(`document.querySelector('.composer-textarea')?.focus()`)
    await cdp.pressKey('m', 'KeyM', 77)
    await sleep(120)
    assert.equal(
      await appIframeCdp.eval(`document.documentElement.getAttribute('data-fly-tool')`),
      'select',
      'Pressing M inside focused input must NOT activate marquee mode',
    )

    // Blur input and press M -> enters marquee mode -> press M again -> exits marquee mode
    await cdp.eval(`document.activeElement?.blur()`)
    await cdp.pressKey('m', 'KeyM', 77)
    await waitForCondition(
      appIframeCdp,
      `document.documentElement.getAttribute('data-fly-tool') === 'marquee'`,
      3000,
      'M shortcut activates marquee mode',
    )
    await cdp.pressKey('m', 'KeyM', 77)
    await waitForCondition(
      appIframeCdp,
      `document.documentElement.getAttribute('data-fly-tool') === 'select'`,
      3000,
      'M shortcut returns to select mode',
    )

    // Real Shift+drag blue marquee spanning <h1> and <p data-testid="dyn-metric"> inside app-runtime iframe
    const iframeScreenRect = await cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="artboard-iframe-${primaryAppId}"]');
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
      };
    })()`)
    const marqueeBoundsInIframe = await appIframeCdp.eval(`(() => {
      const r1 = document.querySelector('main h1').getBoundingClientRect();
      const r2 = document.querySelector('[data-testid="dyn-metric"]').getBoundingClientRect();
      return {
        left: Math.max(4, Math.min(r1.left, r2.left) - 6),
        top: Math.max(4, r1.top - 6),
        right: Math.max(r1.right, r2.right) + 6,
        bottom: r2.bottom + 6,
      };
    })()`)
    const scaleX = iframeScreenRect.width / (iframeScreenRect.clientWidth || 1280)
    const scaleY = iframeScreenRect.height / (iframeScreenRect.clientHeight || 800)
    const dragStartX = Math.round(iframeScreenRect.left + marqueeBoundsInIframe.left * scaleX)
    const dragStartY = Math.round(iframeScreenRect.top + marqueeBoundsInIframe.top * scaleY)
    const dragEndX = Math.round(iframeScreenRect.left + marqueeBoundsInIframe.right * scaleX)
    const dragEndY = Math.round(iframeScreenRect.top + marqueeBoundsInIframe.bottom * scaleY)

    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragStartX, y: dragStartY, modifiers: 8 })
    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: dragStartX,
      y: dragStartY,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      modifiers: 8,
    })
    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: dragEndX,
      y: dragEndY,
      button: 'left',
      buttons: 1,
      modifiers: 8,
    })
    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: dragEndX,
      y: dragEndY,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      modifiers: 8,
    })

    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="marquee-inline-ai-bar"]'))`,
      4000,
      'marquee-inline-ai-bar visible after Shift+drag',
    )
    const marqueeSummaryTag = await cdp.eval(
      `document.querySelector('[data-testid="marquee-summary-tag"]')?.textContent?.trim() || ''`,
    )
    assert.ok(marqueeSummaryTag.includes('src/App.tsx:'), `Expected src/App.tsx range in marquee summary, got: ${marqueeSummaryTag}`)
    assert.match(marqueeSummaryTag, /[2-9]\d*/)

    await cdp.setInputValue('[data-testid="marquee-ai-input"]', 'PHASE4_MARQUEE_SCOPED_REWRITE')
    await cdp.eval(`document.querySelector('[data-testid="marquee-ai-run-btn"]')?.click()`)

    await waitDiskContains(primaryAppSrcFile, 'PHASE4_MARQUEE_REWRITTEN_HERO', true, 8000)
    assert.equal(readFileSync(primaryAppSrcFile, 'utf8').includes('data-fly-loc'), false)
    assert.ok(readFileSync(primaryAppSrcFile, 'utf8').includes('// Preserved Phase 4 header comment'))
    appIframeCdp.close()
    appIframeCdp = null

    // Roll back via the Pre-edit Snapshot recorded before the Marquee Scoped Iteration
    await cdp.eval(`document.querySelector('[data-testid="history-btn-${primaryAppId}"]').click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="snapshot-filmstrip"]'))`,
      3000,
      'snapshot-filmstrip open for marquee rollback',
    )
    await cdp.eval(`(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="snapshot-filmstrip"] .snap-card'));
      const preCards = cards.filter(c => c.textContent.includes('Pre-edit Snapshot') || c.textContent.includes('迭代前留存'));
      const latestPre = preCards[preCards.length - 1];
      latestPre?.querySelector('.snap-actions .ab-btn:first-child')?.click();
    })()`)
    await waitDiskContains(primaryAppSrcFile, 'PHASE4_MARQUEE_REWRITTEN_HERO', false, 5000)
    assert.ok(readFileSync(primaryAppSrcFile, 'utf8').includes('PHASE3_REACT_HERO'))
    await cdp.eval(`document.querySelector('[data-testid="snapshot-filmstrip"] .icon-btn')?.click()`)
    const rolledBackCdp = await connectArtboardIframe(
      primaryAppId,
      `Boolean(document.querySelector('main h1')?.textContent?.includes('PHASE3_REACT_HERO') && document.querySelector('main h1')?.getAttribute('data-fly-loc'))`,
    )
    rolledBackCdp.close()
    await sleep(600)

    // 12g) Post-Phase-4 3-layout zero iframe reload + English 0-CJK on populated Inspector + idle 0fps
    await sleep(800)
    const loadsBeforeLayouts = await cdp.eval(
      `Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]')).map(n => Number(n.getAttribute('data-iframe-loads')))`,
    )
    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Studio Split'))?.click()`)
    await sleep(220)
    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Dialogue Focus'))?.click()`)
    await sleep(220)
    await cdp.eval(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent.includes('Canvas Dock'))?.click()`)
    await sleep(220)
    const loadsAfterLayouts = await cdp.eval(
      `Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]')).map(n => Number(n.getAttribute('data-iframe-loads')))`,
    )
    assert.deepEqual(loadsAfterLayouts, loadsBeforeLayouts, '3-layout switch must incur 0 iframe reloads')

    appIframeCdp = await connectArtboardIframe(
      primaryAppId,
      `Boolean(document.querySelector('main h1')?.textContent?.includes('PHASE3_REACT_HERO'))`,
    )
    await appIframeCdp.eval(`document.querySelector('main h1')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="inspector-text-input"]'))`,
      4000,
      'RightInspector populated in English mode',
    )
    await checkNoChinese('Phase 4 Populated RightInspector (Style)')
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(2)')
    await sleep(120)
    await checkNoChinese('Phase 4 Populated RightInspector (Tokens)')
    await cdp.clickSelector('[data-testid="right-inspector"] [role="tab"]:nth-child(3)')
    await sleep(150)
    await checkNoChinese('Phase 4 Populated RightInspector (Code)')
    await cdp.eval(`document.querySelector('[data-testid="toggle-right-btn"]').click()`)
    await waitForCondition(
      cdp,
      `(() => {
        const shell = document.querySelector('[data-testid="prism-shell"]');
        return shell ? shell.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length === 0 : false;
      })()`,
      2000,
      'RightInspector toggle transitions settle to 0fps idle',
    )
    appIframeCdp.close()
    appIframeCdp = null

    const idlePhase4Anims = await cdp.eval(`(() => {
      const shell = document.querySelector('[data-testid="prism-shell"]');
      return shell ? shell.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length : 0;
    })()`)
    assert.equal(idlePhase4Anims, 0, 'Expected strict 0fps idle after Phase 4 interactions')

    // ========================================================================
    // PHASE 3C: MOUNTED REPO ZERO-POLLUTION, TOKEN EXTRACTION, .GITIGNORE & L2 PROXY
    // ========================================================================
    console.log('13) Testing Mounted Repo zero-pollution mount, Token extraction, .gitignore & L2 loopback proxy...')
    const mockRepoDir = join(userDataDir, 'mock-vite-react-repo')
    mkdirSync(join(mockRepoDir, 'src'), { recursive: true })
    const originalRepoSrc = 'export function BusinessApp() { return <div>MOCK_REPO_SRC_UNTOUCHED</div> }\n'
    writeFileSync(join(mockRepoDir, 'src', 'App.tsx'), originalRepoSrc, 'utf8')
    writeFileSync(
      join(mockRepoDir, 'src', 'index.css'),
      ':root {\n  --primary: #E11D48;\n  --radius: 0.75rem;\n}\n',
      'utf8',
    )
    writeFileSync(
      join(mockRepoDir, 'dev-server.mjs'),
      [
        "import { createServer } from 'node:http'",
        "const srv = createServer((_req, res) => {",
        "  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })",
        "  res.end('<!DOCTYPE html><html><body><h1 data-testid=\"repo-live-h1\">MOCK_REPO_DEV_SERVER_LIVE</h1></body></html>')",
        '})',
        "srv.listen(0, '127.0.0.1', () => {",
        '  const addr = srv.address()',
        '  console.log("Local: http://127.0.0.1:" + addr.port + "/")',
        '})',
      ].join('\n'),
      'utf8',
    )
    writeFileSync(
      join(mockRepoDir, 'package.json'),
      JSON.stringify({
        name: 'mock-vite-react-repo',
        private: true,
        type: 'module',
        dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
        devDependencies: { vite: '^6.0.0' },
        scripts: { dev: `${JSON.stringify(process.execPath)} dev-server.mjs` },
      }),
      'utf8',
    )

    await cdp.eval(`document.querySelector('[data-testid="project-switcher-trigger"]').click()`)
    await sleep(150)
    await cdp.eval(`document.querySelector('[data-testid="new-project-open-btn"]').click()`)
    await sleep(200)
    // Switch NewProjectModal segmented control to Mount Local Repo
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('[role="dialog"] .seg-btn'));
      btns[1]?.click();
    })()`)
    await sleep(150)
    await cdp.setInputValue('[data-testid="mount-repo-dir-input"]', mockRepoDir)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="repo-inspection-summary"]'))`,
      5000,
      'repo-inspection-summary visible',
    )
    const inspectSummary = await cdp.eval(`({
      framework: document.querySelector('[data-testid="repo-probe-framework"]')?.textContent || '',
      tokens: document.querySelector('[data-testid="repo-probe-tokens"]')?.textContent || '',
      gitignore: document.querySelector('[data-testid="repo-gitignore-status"]')?.textContent || '',
    })`)
    assert.ok(inspectSummary.framework.includes('Vite + React'), `Expected Vite + React, got ${inspectSummary.framework}`)
    assert.ok(inspectSummary.tokens.includes('#E11D48'), `Expected extracted #E11D48 token, got ${inspectSummary.tokens}`)

    await cdp.eval(`document.querySelector('[data-testid="mount-repo-submit-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="project-switcher-trigger"]')?.textContent?.includes('mock-vite-react-repo')`,
      5000,
      'Mounted repo active',
    )

    // Verify business src/ zero pollution & .gitignore protection
    assert.equal(readFileSync(join(mockRepoDir, 'src', 'App.tsx'), 'utf8'), originalRepoSrc)
    assert.equal(existsSync(join(mockRepoDir, 'artboards')), false, 'Repo root must not contain standalone artboards/')
    assert.equal(existsSync(join(mockRepoDir, '.fly-ui', 'project.json')), true)
    assert.ok(readFileSync(join(mockRepoDir, '.gitignore'), 'utf8').includes('.fly-ui/'))

    // Start Repo Dev Preview -> triggers L2 Permission Prompt -> approve allow-once -> loads /repo-preview/
    await cdp.eval(`document.querySelector('[data-testid="repo-dev-start-btn"]')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid^="permission-prompt-card-"]'))`,
      5000,
      'Repo Dev Server L2 Permission Prompt',
    )
    await cdp.eval(`document.querySelector('[data-testid^="perm-allow-once-"]')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="repo-baseline-iframe"]'))`,
      8000,
      'repo-baseline-iframe rendered via loopback reverse proxy',
    )
    const repoProxySrc = await cdp.eval(
      `document.querySelector('[data-testid="repo-baseline-iframe"]')?.getAttribute('src') || ''`,
    )
    assert.ok(repoProxySrc.includes('/repo-preview/'), `Expected /repo-preview/ URL, got ${repoProxySrc}`)

    let repoProxyHtmlOk = false
    const proxyDeadline = Date.now() + 5000
    while (Date.now() < proxyDeadline) {
      const res = await fetch(repoProxySrc)
      if (res.ok) {
        const body = await res.text()
        if (body.includes('MOCK_REPO_DEV_SERVER_LIVE')) {
          repoProxyHtmlOk = true
          break
        }
      }
      await sleep(100)
    }
    assert.equal(repoProxyHtmlOk, true, 'Expected loopback reverse proxy to serve live repo dev server')

    // Stop Repo Dev Server cleanly before shutdown
    await cdp.eval(`document.querySelector('[data-testid="repo-baseline-stop-btn"]')?.click()`)
    await waitForCondition(
      cdp,
      `!document.querySelector('[data-testid="repo-baseline-iframe"]')`,
      5000,
      'Repo dev server stopped cleanly',
    )

    // ========================================================================
    // OBS SPEC (#21 / #25): THINKING STREAM, MULTI-LAYOUT RUN PILL, FAILURE RETRY & RUNTIME CRASH AI FIX
    // ========================================================================
    console.log('14) Testing Thinking Stream isolation, hidden-companion Canvas Dock Run Pill, Composer progress strip, Enter safety & multi-layout reveal...')
    await cdp.eval(`document.querySelector('[data-testid="project-switcher-trigger"]').click()`)
    await waitForCondition(cdp, `Boolean(document.querySelector('[data-testid="new-project-open-btn"]'))`, 4000, 'new project btn')
    await cdp.eval(`document.querySelector('[data-testid="new-project-open-btn"]').click()`)
    await waitForCondition(cdp, `Boolean(document.querySelector('[data-testid="new-project-name-input"]'))`, 4000, 'new project input')
    await cdp.setInputValue('[data-testid="new-project-name-input"]', 'Obs Transparency Studio')
    await cdp.eval(`document.querySelector('[data-testid="create-project-submit-btn"]').click()`)
    await waitForCondition(cdp, `Boolean(document.querySelector('[data-testid="canvas-empty-state"]'))`, 6000, 'empty Obs project')

    // Ensure Canvas Dock with closed drawer, fastSkip OFF, and Studio Companion HIDDEN
    await cdp.eval(`(async () => {
      await window.flyApi.settings.setPreferences({ layout: 'dock', companionVisible: false, fastSkip: false });
    })()`)
    await cdp.eval(`(() => {
      const dockBtn = document.querySelectorAll('[aria-label] .seg-btn')[0];
      if (dockBtn) dockBtn.click();
      const closeBtn = document.querySelector('[data-testid="close-drawer-btn"]');
      if (closeBtn) closeBtn.click();
    })()`)
    await sleep(180)
    await cdp.eval(`(() => {
      const fastBtn = document.querySelector('[data-testid="composer-fast-skip-btn"]');
      const styleColor = fastBtn ? getComputedStyle(fastBtn).color : '';
      if (fastBtn && fastBtn.style.color && fastBtn.style.color.includes('accent')) fastBtn.click();
    })()`)
    await sleep(100)

    await cdp.setInputValue('.composer-textarea', 'OBS_THINKING_E2E build observable dashboard')
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    // Observe running Run Pill, Composer progress strip & Canvas skeleton while Stage 1 streams Thinking chunks
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="topbar-run-pill"]')?.getAttribute('data-status') === 'running'`,
      4000,
      'TopBar Run Pill visible in running state under Canvas Dock',
    )
    await assertTopBarZeroOverlap(cdp, 'Run Pill Running State (Canvas Dock)', {
      expectRunPillStatus: 'running',
    })
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="composer-progress-strip"]'))`,
      4000,
      'Composer inline progress strip visible',
    )
    await waitForCondition(
      cdp,
      `document.querySelectorAll('[data-testid="canvas-generating-skeleton"]').length >= 1`,
      4000,
      'Canvas Stage generating pulse skeleton card visible',
    )
    // Pressing Enter while generating must NOT cancel the run
    await cdp.eval(`(() => {
      const ta = document.querySelector('.composer-textarea');
      if (ta) {
        ta.focus();
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      }
    })()`)
    await sleep(120)
    assert.equal(
      await cdp.eval(`Boolean(document.querySelector('[data-testid="composer-progress-strip"]'))`),
      true,
      'Pressing Enter while generating must not cancel active run',
    )

    // Click TopBar Run Pill -> auto-reveals flow drawer & live Thinking Stream
    await cdp.eval(`document.querySelector('[data-testid="topbar-run-pill"]').click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="run-trace-thinking-body"]'))`,
      5000,
      'Live Thinking Stream body visible after clicking TopBar Run Pill',
    )

    // Wait for Stage 1 Brief (proving inline <think>{broken: json}</think> did NOT pollute JSON parsing)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="brief-confirm-btn"]'))`,
      8000,
      'Stage 1 Design Brief succeeded despite noisy inline <think> tag',
    )
    const briefPillStatus = await cdp.eval(
      `document.querySelector('[data-testid="topbar-run-pill"]')?.getAttribute('data-kind')`,
    )
    assert.equal(briefPillStatus, 'brief', 'TopBar Run Pill must show awaiting brief state')

    // Verify TopBar Run Pill also renders in Dialogue Focus layout
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="workbench-topbar"] .seg-btn'));
      btns[2]?.click();
    })()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="workbench-root"]')?.getAttribute('data-layout') === 'focus' && Boolean(document.querySelector('[data-testid="topbar-run-pill"]'))`,
      3000,
      'TopBar Run Pill visible in Dialogue Focus layout',
    )

    // Switch back to Studio Split, collapse left sidebar, confirm brief -> observe Stage 2 completion & collapsed Thinking Stream
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="workbench-topbar"] .seg-btn'));
      btns[1]?.click();
    })()`)
    await sleep(150)
    await cdp.eval(`document.querySelector('[data-testid="brief-confirm-btn"]').click()`)
    await waitForCondition(
      cdp,
      `(() => {
        const nodes = document.querySelectorAll('[data-testid^="artboard-node-"]');
        const doneCard = Array.from(document.querySelectorAll('[data-testid="run-trace-card"]')).find(
          el => el.getAttribute('data-status') === 'done'
        );
        return nodes.length >= 1 && Boolean(doneCard);
      })()`,
      12000,
      'Stage 2 completed with Thinking Stream collapsed on done Run Trace',
    )
    const thinkingCollapsedAfterDone = await cdp.eval(`(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="run-trace-card"][data-status="done"]'));
      const last = cards[cards.length - 1];
      const thinking = last?.querySelector('[data-testid="run-trace-thinking"]');
      return thinking ? thinking.getAttribute('data-expanded') : null;
    })()`)
    assert.equal(
      thinkingCollapsedAfterDone,
      'false',
      'Completed Run Trace must auto-collapse Thinking Stream by default',
    )

    // 15) Failure diagnostic panel (red semantic style, redacted secret, Studio Split collapsed auto-expand & 1-click retry clearing cooldown)
    console.log('15) Testing semantic error Run Trace, secret redaction, Studio Split auto-expand & one-click Retry cooldown clear...')
    await cdp.eval(`window.flyApi.settings.setPreferences({ companionVisible: true })`)
    // Collapse Studio Split left sidebar before triggering error
    await cdp.eval(`document.querySelector('[data-testid="toggle-left-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="workbench-root"]')?.classList.contains('left-collapsed')`,
      3000,
      'Studio Split left sidebar collapsed',
    )
    await cdp.setInputValue('.composer-textarea', 'OBS_FAIL_THEN_RETRY trigger 401 then recover')
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)

    // Studio Split collapsed sidebar must auto-expand and display red ERROR Run Trace + Run Pill error
    await waitForCondition(
      cdp,
      `(() => {
        const root = document.querySelector('[data-testid="workbench-root"]');
        const errPanel = document.querySelector('[data-testid="run-trace-error-panel"]');
        const pill = document.querySelector('[data-testid="topbar-run-pill"]');
        return root && !root.classList.contains('left-collapsed') && Boolean(errPanel) && pill?.getAttribute('data-status') === 'error';
      })()`,
      8000,
      'Studio Split auto-expanded with semantic error Run Trace panel and red Run Pill',
    )
    const errPanelText = await cdp.eval(
      `document.querySelector('[data-testid="run-trace-error-panel"]')?.textContent || ''`,
    )
    assert.equal(
      errPanelText.includes('sk-e2e-secret-99999999'),
      false,
      'Error diagnostic panel must never leak raw API keys or Bearer secrets',
    )
    // Verify Copy Diagnostics button works and triggers feedback toast
    await cdp.eval(`document.querySelector('[data-testid="run-trace-copy-btn"]')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('.toast.show')?.textContent?.trim())`,
      3000,
      'Copy diagnostics button produced toast confirmation',
    )
    // Verify TopBar Run Pill remains visible even when Snapshot Filmstrip is open (hiding Composer in Dock)
    await cdp.eval(`(() => {
      const histBtn = document.querySelector('[data-testid^="history-btn-"]');
      if (histBtn) histBtn.click();
    })()`)
    await sleep(150)
    const pillVisibleWithFilmstrip = await cdp.eval(`(() => {
      const pill = document.querySelector('[data-testid="topbar-run-pill"]');
      if (!pill) return false;
      const r = pill.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })()`)
    assert.equal(pillVisibleWithFilmstrip, true, 'TopBar Run Pill must remain visible when Filmstrip is open')
    await cdp.eval(`(() => {
      const histBtn = document.querySelector('[data-testid^="history-btn-"]');
      if (histBtn) histBtn.click();
    })()`)
    await sleep(120)
    // Click Retry button -> immediately clears 60s cooldown and succeeds on 2nd attempt
    await cdp.eval(`document.querySelector('[data-testid="run-trace-retry-btn"]').click()`)
    await waitForCondition(
      cdp,
      `(() => {
        const brief = document.querySelector('[data-testid="brief-card"]');
        return Boolean(brief && (brief.textContent || '').includes('重试恢复成功') || (brief?.textContent || '').includes('Recovered After Retry'));
      })()`,
      8000,
      'One-click Retry cleared cooldown and produced Stage 1 Design Brief immediately',
    )

    // 16) Artboard React runtime crash overlay (no blank screen) + Fix-with-AI Scoped Iteration self-heal
    console.log('16) Testing Artboard React runtime crash overlay and one-click Fix-with-AI Scoped Iteration recovery...')
    await cdp.setInputValue('.composer-textarea', 'OBS_RUNTIME_CRASH_FIX create crashing react card')
    await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    await waitForCondition(
      cdp,
      `(() => {
        const brief = document.querySelector('[data-testid="brief-card"]');
        return Boolean(brief && ((brief.textContent || '').includes('运行时崩溃自愈') || (brief.textContent || '').includes('Runtime Crash Self-Heal')));
      })()`,
      8000,
      'Crash test Brief ready',
    )
    await cdp.eval(`document.querySelector('[data-testid="brief-confirm-btn"]').click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid^="fix-runtime-error-btn-"]'))`,
      12000,
      'Parent Artboard toolbar surfaced Fix-with-AI button upon React runtime crash',
    )
    const crashArtboardId = await cdp.eval(`(() => {
      const btn = document.querySelector('[data-testid^="fix-runtime-error-btn-"]');
      return btn ? btn.getAttribute('data-testid').replace('fix-runtime-error-btn-', '') : null;
    })()`)
    assert.ok(crashArtboardId, 'Expected crashing Artboard ID')

    const crashFrameCdp = await connectArtboardIframe(crashArtboardId)
    try {
      await waitForCondition(
        crashFrameCdp,
        `(() => {
          const ov = document.getElementById('fly-runtime-compile-error');
          return Boolean(ov && ov.getAttribute('data-fly-runtime-error') === 'true' && (ov.textContent || '').includes('E2E_RUNTIME_BOOM'));
        })()`,
        6000,
        'Iframe rendered visible runtime error overlay with E2E_RUNTIME_BOOM instead of blank screen',
      )

      // Click Fix-with-AI -> triggers Scoped Iteration -> Vite HMR heals crash -> renders RUNTIME_CRASH_RECOVERED_OK
      await cdp.eval(`document.querySelector('[data-testid="fix-runtime-error-btn-${crashArtboardId}"]').click()`)
      await waitForCondition(
        crashFrameCdp,
        `(() => {
          const ov = document.getElementById('fly-runtime-compile-error');
          const txt = document.getElementById('root')?.textContent || '';
          return !ov && txt.includes('RUNTIME_CRASH_RECOVERED_OK');
        })()`,
        12000,
        'Artboard healed runtime crash via Fix-with-AI Scoped Iteration and rendered cleanly',
      )
      assert.ok(stub.stats.obsRuntimeFixCalls >= 1, 'Expected Fix-with-AI to invoke Scoped Iteration patch')
    } finally {
      crashFrameCdp.close()
    }

    // ========================================================================
    // PHASE 5A (#30): REAL ELECTRON MAIN-PROCESS CDP ENGINE, MULTI-SCALE PNG,
    //   COMPUTED STYLES, DETERMINISTIC AUDIT ZERO-FALSE-POSITIVE,
    //   TWO-STAGE VISUAL SELF-HEAL / DEGRADATION / REGRESSION ROLLBACK,
    //   MANUAL AUDIT + LOC HIGHLIGHT + 1-CLICK HEAL + SETTINGS + ZERO LEAKS
    // ========================================================================
    console.log('17) Phase 5A Scenarios A & B: Multi-scale PNG (1x/2x/3x), transparency, loc clipping, NODE_NOT_FOUND & computed styles (static + app-runtime)...')

    const parsePngIhdr = (base64) => {
      const buf = Buffer.from(base64, 'base64')
      const sigOk = buf.length >= 33 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      const ihdrType = buf.subarray(12, 16).toString('ascii')
      return {
        sigOk,
        ihdrType,
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
        bitDepth: buf[24],
        colorType: buf[25],
        byteLength: buf.length,
      }
    }

    // Switch to Canvas Dock, create dedicated Phase 5A project, enable fastSkip via UI toggle & disable auto audit via Settings UI for clean fixture seeding
    await cdp.eval(`(() => {
      const dockBtn = Array.from(document.querySelectorAll('[data-testid="workbench-topbar"] .seg-btn')).find(b => b.textContent.includes('Canvas Dock'));
      if (dockBtn) dockBtn.click();
    })()`)
    await sleep(180)
    await cdp.eval(`document.querySelector('[data-testid="project-switcher-trigger"]').click()`)
    await waitForCondition(cdp, `Boolean(document.querySelector('[data-testid="new-project-open-btn"]'))`, 4000, 'new project btn for Phase 5A')
    await cdp.eval(`document.querySelector('[data-testid="new-project-open-btn"]').click()`)
    await waitForCondition(cdp, `Boolean(document.querySelector('[data-testid="new-project-name-input"]'))`, 4000, 'new project input for Phase 5A')
    await cdp.setInputValue('[data-testid="new-project-name-input"]', 'Phase 5A CDP Studio')
    await cdp.eval(`document.querySelector('[data-testid="create-project-submit-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="project-switcher-trigger"]')?.textContent?.includes('Phase 5A CDP Studio') && Boolean(document.querySelector('[data-testid="canvas-empty-state"]'))`,
      6000,
      'Phase 5A CDP Studio active and empty',
    )

    // Ensure fastSkip is ON via real Composer UI button so Stage 1 -> Stage 2 runs smoothly
    await cdp.eval(`(() => {
      const fastBtn = document.querySelector('[data-testid="composer-fast-skip-btn"]');
      if (fastBtn && !(fastBtn.style.color || '').includes('accent')) fastBtn.click();
    })()`)
    await waitForCondition(
      cdp,
      `window.flyApi.settings.getConfig().then(c => c.preferences.fastSkip === true)`,
      4000,
      'fastSkip enabled via Composer button',
    )

    const setCdpAuditViaSettingsUi = async (desiredEnabled, desiredRounds = null) => {
      await cdp.eval(`document.querySelector('[data-testid="open-settings-btn"]').click()`)
      await waitForCondition(
        cdp,
        `Boolean(document.querySelector('[data-testid="settings-cdp-audit-toggle"]'))`,
        4000,
        'Settings CDP Audit toggle visible',
      )
      const currentlyEnabled = await cdp.eval(
        `document.querySelector('[data-testid="settings-cdp-audit-toggle"]')?.getAttribute('data-state') === 'checked'`,
      )
      if (currentlyEnabled !== desiredEnabled) {
        await cdp.eval(`document.querySelector('[data-testid="settings-cdp-audit-toggle"]').click()`)
        await waitForCondition(
          cdp,
          `window.flyApi.settings.getConfig().then(c => c.preferences.cdpAuditEnabled === ${desiredEnabled ? 'true' : 'false'})`,
          4000,
          `cdpAuditEnabled set to ${desiredEnabled}`,
        )
      }
      if (desiredEnabled && desiredRounds !== null) {
        await cdp.eval(`(() => {
          const btns = Array.from(document.querySelectorAll('[data-testid="settings-cdp-audit-rounds"] .seg-btn'));
          btns.find(b => b.textContent?.trim() === ${JSON.stringify(String(desiredRounds))})?.click();
        })()`)
        await waitForCondition(
          cdp,
          `window.flyApi.settings.getConfig().then(c => c.preferences.cdpAuditMaxRounds === ${desiredRounds})`,
          4000,
          `cdpAuditMaxRounds set to ${desiredRounds}`,
        )
      }
      await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
      await sleep(150)
    }

    // Turn auto Visual Audit OFF via Settings UI while generating static/app-runtime/faulty fixtures
    await setCdpAuditViaSettingsUi(false)

    const p5aProj = await cdp.eval(`(async () => {
      const list = await window.flyApi.project.listRecent();
      const found = list.find(p => p.name === 'Phase 5A CDP Studio');
      return found ? { id: found.id, rootPath: found.rootPath } : null;
    })()`)
    assert.ok(p5aProj?.id && p5aProj?.rootPath, 'Expected Phase 5A CDP Studio metadata')

    const waitLatestArtboardByTitle = async (titleFragment, timeoutMs = 15000) => {
      return waitForCondition(
        cdp,
        `(() => {
          const nodes = Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]'));
          const hit = nodes.find(el => (el.textContent || '').includes(${JSON.stringify(titleFragment)}));
          return hit ? hit.getAttribute('data-testid').replace('artboard-node-', '') : null;
        })()`,
        timeoutMs,
        `artboard titled "${titleFragment}"`,
      )
    }

    const waitAgentIdle = async (timeoutMs = 20000) => {
      await waitForCondition(
        cdp,
        `(() => {
          const pill = document.querySelector('[data-testid="topbar-run-pill"]');
          const status = pill ? pill.getAttribute('data-status') : '';
          return status !== 'running';
        })()`,
        timeoutMs,
        'agent run idle',
      )
    }

    const sendP5aPrompt = async (text) => {
      await waitAgentIdle(15000)
      await cdp.setInputValue('.composer-textarea', text)
      await sleep(80)
      await cdp.eval(`document.querySelector('[data-testid="composer-send-btn"]').click()`)
    }

    // Generate clean static + app-runtime Artboards for Scenarios A & B
    await sendP5aPrompt('P5A_CLEAN_STATIC capture target')
    const p5aCleanStaticId = await waitLatestArtboardByTitle('P5A Clean Static Capture Board')
    await waitAgentIdle()

    await sendP5aPrompt('P5A_CLEAN_APP capture target')
    const p5aCleanAppId = await waitLatestArtboardByTitle('P5A Clean React Capture Board')
    await waitAgentIdle()

    const verifyCaptureAndStylesForArtboard = async (label, artboardId, targetSelector) => {
      // Scenario A: 1x / 2x / 3x PNG IHDR pixel width alignment on standard desktop viewport (1280px)
      const full1x = await cdp.eval(`window.flyApi.cdp.capturePng({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        viewportPreset: 'desktop',
        scale: 1,
        fullPage: true
      })`)
      assert.equal(full1x.ok, true, `${label} 1x capture failed: ${full1x.messageEn}`)
      const ihdr1x = parsePngIhdr(full1x.dataBase64)
      assert.equal(ihdr1x.sigOk, true, `${label} 1x PNG signature invalid`)
      assert.equal(ihdr1x.ihdrType, 'IHDR')
      assert.equal(ihdr1x.width, 1280, `${label} 1x pixel width expected 1280, got ${ihdr1x.width}`)

      const full2x = await cdp.eval(`window.flyApi.cdp.capturePng({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        viewportPreset: 'desktop',
        scale: 2,
        fullPage: true
      })`)
      assert.equal(full2x.ok, true, `${label} 2x capture failed`)
      const ihdr2x = parsePngIhdr(full2x.dataBase64)
      assert.equal(ihdr2x.sigOk, true)
      assert.equal(ihdr2x.width, 2560, `${label} 2x pixel width expected 2560, got ${ihdr2x.width}`)
      assert.equal(ihdr2x.height, ihdr1x.height * 2, `${label} 2x pixel height must be exact 2x of 1x`)

      const full3x = await cdp.eval(`window.flyApi.cdp.capturePng({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        viewportPreset: 'desktop',
        scale: 3,
        fullPage: true
      })`)
      assert.equal(full3x.ok, true, `${label} 3x capture failed`)
      const ihdr3x = parsePngIhdr(full3x.dataBase64)
      assert.equal(ihdr3x.sigOk, true)
      assert.equal(ihdr3x.width, 3840, `${label} 3x pixel width expected 3840, got ${ihdr3x.width}`)
      assert.equal(ihdr3x.height, ihdr1x.height * 3, `${label} 3x pixel height must be exact 3x of 1x`)

      // Transparent PNG capture
      const transRes = await cdp.eval(`window.flyApi.cdp.capturePng({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        viewportPreset: 'desktop',
        scale: 1,
        transparent: true,
        fullPage: true
      })`)
      assert.equal(transRes.ok, true, `${label} transparent capture failed`)
      assert.equal(transRes.transparent, true)
      const ihdrTrans = parsePngIhdr(transRes.dataBase64)
      assert.equal(ihdrTrans.sigOk, true)
      assert.equal(ihdrTrans.colorType, 6, `${label} transparent PNG must use RGBA colorType=6, got ${ihdrTrans.colorType}`)

      // Scenario B: inspectComputedStyles default tree + target loc
      const treeStyles = await cdp.eval(`window.flyApi.cdp.inspectComputedStyles({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        viewportPreset: 'desktop',
        maxNodes: 24
      })`)
      assert.equal(treeStyles.ok, true, `${label} default inspectComputedStyles failed`)
      assert.ok(treeStyles.nodes.length >= 3, `${label} expected >=3 nodes in computed style tree`)
      const targetNode =
        treeStyles.nodes.find((n) => n.tagName === 'h1' && Boolean(n.loc)) ||
        treeStyles.nodes.find((n) => Boolean(n.loc) && n.rect.width > 0 && n.rect.height > 0)
      assert.ok(targetNode?.loc, `${label} expected real Source Locator data-fly-loc on rendered node`)
      assert.ok(targetNode.rect.width > 0 && targetNode.rect.height > 0, `${label} expected non-zero rect`)
      assert.ok(targetNode.styles.fontSize && targetNode.styles.color && targetNode.styles.display)

      const locStyles = await cdp.eval(`window.flyApi.cdp.inspectComputedStyles({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        viewportPreset: 'desktop',
        loc: ${JSON.stringify(targetNode.loc)}
      })`)
      assert.equal(locStyles.ok, true, `${label} loc inspectComputedStyles failed`)
      assert.equal(locStyles.nodes[0]?.loc, targetNode.loc)
      assert.ok(locStyles.nodes[0]?.rect.width > 0 && locStyles.nodes[0]?.rect.height > 0)
      assert.ok(locStyles.nodes[0]?.styles.fontSize && locStyles.nodes[0]?.styles.color && locStyles.nodes[0]?.styles.display)

      // Exact loc clipped PNG (must be significantly smaller than full page)
      const clipRes = await cdp.eval(`window.flyApi.cdp.capturePng({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        viewportPreset: 'desktop',
        scale: 1,
        loc: ${JSON.stringify(targetNode.loc)}
      })`)
      assert.equal(clipRes.ok, true, `${label} loc clipped capture failed: ${clipRes.messageEn}`)
      assert.equal(clipRes.clipped, true)
      const ihdrClip = parsePngIhdr(clipRes.dataBase64)
      assert.equal(ihdrClip.sigOk, true)
      assert.ok(
        ihdrClip.width < ihdr1x.width && ihdrClip.height < ihdr1x.height,
        `${label} clipped PNG (${ihdrClip.width}x${ihdrClip.height}) must be significantly smaller than full page (${ihdr1x.width}x${ihdr1x.height})`,
      )

      // Selector-based sanity check
      const selStyles = await cdp.eval(`window.flyApi.cdp.inspectComputedStyles({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        selector: ${JSON.stringify(targetSelector)}
      })`)
      assert.equal(selStyles.ok, true, `${label} selector inspectComputedStyles failed for ${targetSelector}`)

      // Strict error contract on missing loc: NODE_NOT_FOUND, NEVER fall back to full page
      const missingRes = await cdp.eval(`window.flyApi.cdp.capturePng({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        viewportPreset: 'desktop',
        scale: 1,
        loc: 'nonexistent.html:999:1'
      })`)
      assert.equal(missingRes.ok, false, `${label} missing loc must return ok: false`)
      assert.equal(missingRes.errorCode, 'NODE_NOT_FOUND', `${label} missing loc must return NODE_NOT_FOUND`)
      assert.equal(missingRes.dataBase64, undefined, `${label} missing loc must not return fallback PNG dataBase64`)

      const missingStyleRes = await cdp.eval(`window.flyApi.cdp.inspectComputedStyles({
        projectId: ${JSON.stringify(p5aProj.id)},
        artboardId: ${JSON.stringify(artboardId)},
        loc: 'nonexistent.html:999:1'
      })`)
      assert.equal(missingStyleRes.ok, false)
      assert.equal(missingStyleRes.errorCode, 'NODE_NOT_FOUND')

      console.log(`   [${label}] 1x=${ihdr1x.width}x${ihdr1x.height} 2x=${ihdr2x.width}x${ihdr2x.height} 3x=${ihdr3x.width}x${ihdr3x.height} clip=${ihdrClip.width}x${ihdrClip.height} styles=${treeStyles.nodes.length} nodes OK`)
    }

    await verifyCaptureAndStylesForArtboard('static', p5aCleanStaticId, '.p5a-cta')
    await verifyCaptureAndStylesForArtboard('app-runtime', p5aCleanAppId, '.p5a-app-cta')

    // Scenario C: Deterministic Visual Audit catches runtime/console error, broken image, illegal overflow & has 0 false positives on overflow-x:auto & truncate/ellipsis
    console.log('18) Phase 5A Scenario C: Deterministic Visual Audit hard-fault detection & zero-false-positive exemptions...')
    await sendP5aPrompt('P5A_FAULTY_STATIC deterministic audit fixture')
    const p5aFaultyId = await waitLatestArtboardByTitle('P5A Deterministic Audit Target')
    await waitAgentIdle()

    const detAudit = await cdp.eval(`window.flyApi.cdp.runVisualAudit({
      projectId: ${JSON.stringify(p5aProj.id)},
      artboardId: ${JSON.stringify(p5aFaultyId)},
      viewportPreset: 'desktop'
    })`)
    console.log('   [Scenario C Audit]', JSON.stringify({
      passed: detAudit.passed,
      hardFaultCount: detAudit.hardFaultCount,
      metrics: detAudit.metrics,
      categories: detAudit.issues.map((i) => ({ cat: i.category, sel: i.selector, loc: i.loc })),
    }))
    assert.equal(detAudit.passed, false, 'Faulty static Artboard must fail deterministic audit')
    assert.ok(detAudit.hardFaultCount >= 3, `Expected hardFaultCount >= 3, got ${detAudit.hardFaultCount}`)
    assert.ok(
      detAudit.metrics.runtimeErrors + detAudit.metrics.consoleErrors >= 1,
      'Must catch synthetic JS runtime / console error',
    )
    assert.ok(detAudit.metrics.brokenImages >= 1, 'Must catch broken image with naturalWidth === 0')
    assert.ok(detAudit.metrics.overflowIssues >= 1, 'Must catch non-scrolling 2400px horizontal overflow')
    assert.equal(
      detAudit.metrics.truncationIssues,
      0,
      'Intentional truncate / text-overflow: ellipsis heading must NEVER be false-positively flagged',
    )
    const falsePositiveScroll = detAudit.issues.find(
      (i) =>
        (i.selector && (i.selector.includes('p5a-legal-scroll') || i.selector.includes('p5a-scroll-inner'))) ||
        (i.messageEn && (i.messageEn.includes('p5a-legal-scroll') || i.messageEn.includes('p5a-scroll-inner'))),
    )
    assert.equal(
      falsePositiveScroll,
      undefined,
      `Legal overflow-x: auto scroll container must NEVER be false-positively flagged: ${JSON.stringify(falsePositiveScroll)}`,
    )
    const falsePositiveEllipsis = detAudit.issues.find(
      (i) =>
        (i.selector && i.selector.includes('p5a-ellipsis-title')) ||
        (i.messageEn && i.messageEn.includes('p5a-ellipsis-title')),
    )
    assert.equal(
      falsePositiveEllipsis,
      undefined,
      `Intentional ellipsis heading must NEVER be flagged: ${JSON.stringify(falsePositiveEllipsis)}`,
    )

    // Scenario D: Two-Stage Visual Self-Heal (vision -> architect), text-only degradation, and regression rollback guard
    console.log('19) Phase 5A Scenario D: Two-stage Visual Self-Heal, text-only degradation, and regression rollback guard...')
    // Configure dedicated vision Model Slot pointing to loopback stub & turn auto Visual Audit ON (1 round) via Settings UI
    await cdp.eval(`(async () => {
      await window.flyApi.settings.setSecret({ keyId: 'sec-e2e-vision', plaintext: 'sk-vision-e2e-ok-333' });
      await window.flyApi.settings.saveModelRoute({
        id: 'route-e2e-vision',
        roleSlot: 'vision',
        provider: 'openai',
        label: 'E2E Vision Multimodal Stub',
        baseUrl: ${JSON.stringify(`${stub.baseUrl}/v1`)},
        modelName: 'gpt-4o-vision-e2e',
        priority: 1,
        enabled: true,
        secretRef: 'sec-e2e-vision'
      });
    })()`)
    await setCdpAuditViaSettingsUi(true, 1)

    const getLatestVisualAuditFromSession = async () => {
      return cdp.eval(`(async () => {
        const session = await window.flyApi.agent.getSession({ projectId: ${JSON.stringify(p5aProj.id)} });
        const msgs = session?.messages || [];
        for (let i = msgs.length - 1; i >= 0; i -= 1) {
          const m = msgs[i];
          const va = m.visualAudit || m.runTrace?.visualAudit || (m.visualAudits && m.visualAudits[0]);
          if (va) {
            return {
              badge: m.badge || '',
              traceStatus: m.runTrace?.status || '',
              visualAudit: va,
            };
          }
        }
        return null;
      })()`)
    }

    // D1) Auto Visual Self-Heal loop (vision review with PNG -> architect patch_artboard_source -> pre-heal Snapshot -> verified clean)
    const visionCallsBeforeD1 = stub.stats.visionAuditCalls
    const visionImgBeforeD1 = stub.stats.visionAuditHadImage
    const archHealBeforeD1 = stub.stats.architectHealCalls
    await sendP5aPrompt('P5A_AUTO_HEAL_APP build dashboard')
    const p5aAutoHealId = await waitLatestArtboardByTitle('P5A Auto Self-Heal Artboard', 25000)
    await waitAgentIdle(25000)
    await waitForCondition(
      cdp,
      `(async () => {
        const session = await window.flyApi.agent.getSession({ projectId: ${JSON.stringify(p5aProj.id)} });
        const msgs = session?.messages || [];
        return msgs.some(m => (m.visualAudit?.artboardId === ${JSON.stringify(p5aAutoHealId)} || m.runTrace?.visualAudit?.artboardId === ${JSON.stringify(p5aAutoHealId)}));
      })()`,
      12000,
      'D1 auto self-heal visualAudit persisted in session',
    )
    const d1AuditRec = await getLatestVisualAuditFromSession()
    assert.ok(stub.stats.visionAuditCalls > visionCallsBeforeD1, 'D1 must invoke vision Model Slot')
    assert.ok(stub.stats.visionAuditHadImage > visionImgBeforeD1, 'D1 vision request must carry PNG image_url')
    assert.ok(stub.stats.architectHealCalls > archHealBeforeD1, 'D1 must invoke architect Model Slot for patching')
    assert.equal(d1AuditRec?.visualAudit?.artboardId, p5aAutoHealId)
    assert.equal(d1AuditRec?.visualAudit?.status, 'healed', `D1 expected healed, got ${JSON.stringify(d1AuditRec)}`)
    assert.equal(d1AuditRec?.visualAudit?.passed, true)
    assert.equal(d1AuditRec?.visualAudit?.visionStatus, 'used')
    assert.equal(d1AuditRec?.visualAudit?.rolledBack, false)

    const d1SrcPath = join(p5aProj.rootPath, 'artboards', p5aAutoHealId, 'src', 'App.tsx')
    const d1SrcAfter = readFileSync(d1SrcPath, 'utf8')
    assert.ok(d1SrcAfter.includes('P5A_AUTO_HEALED_OK'), 'D1 healed source must be persisted on disk')
    assert.equal(d1SrcAfter.includes('p5a-missing-auto.png'), false, 'D1 broken image must be removed')
    const d1ArtboardMeta = await cdp.eval(`window.flyApi.canvas.listArtboards({ projectId: ${JSON.stringify(p5aProj.id)} }).then(list => list.find(a => a.id === ${JSON.stringify(p5aAutoHealId)}))`)
    assert.ok(
      d1ArtboardMeta?.snapshots?.some((s) => s.reason === 'Pre-Visual-Self-Heal Snapshot'),
      'D1 must preserve mandatory Pre-Visual-Self-Heal Snapshot before disk patch',
    )
    console.log('   [Scenario D1 Auto Self-Heal] status=healed, visionStatus=used, pre-heal Snapshot preserved OK')

    // D2) Text-only graceful degradation when vision slot rejects image inputs
    const degradeBeforeD2 = stub.stats.visionDegradeHits
    await cdp.eval(`window.flyApi.settings.setSecret({ keyId: 'sec-e2e-vision', plaintext: 'sk-vision-degrade-no-img' })`)
    await sendP5aPrompt('P5A_DEGRADE_HEAL_APP build dashboard')
    const p5aDegradeId = await waitLatestArtboardByTitle('P5A Degraded Self-Heal Artboard', 25000)
    await waitAgentIdle(25000)
    await waitForCondition(
      cdp,
      `(async () => {
        const session = await window.flyApi.agent.getSession({ projectId: ${JSON.stringify(p5aProj.id)} });
        const msgs = session?.messages || [];
        return msgs.some(m => (m.visualAudit?.artboardId === ${JSON.stringify(p5aDegradeId)} || m.runTrace?.visualAudit?.artboardId === ${JSON.stringify(p5aDegradeId)}));
      })()`,
      12000,
      'D2 degraded self-heal visualAudit persisted in session',
    )
    const d2AuditRec = await getLatestVisualAuditFromSession()
    assert.ok(stub.stats.visionDegradeHits > degradeBeforeD2, 'D2 must hit vision image-unsupported error')
    assert.equal(d2AuditRec?.visualAudit?.artboardId, p5aDegradeId)
    assert.equal(d2AuditRec?.visualAudit?.visionStatus, 'degraded_no_vision')
    assert.equal(d2AuditRec?.visualAudit?.status, 'healed', `D2 expected healed via deterministic fallback, got ${JSON.stringify(d2AuditRec)}`)
    assert.equal(d2AuditRec?.visualAudit?.passed, true)
    const d2SrcPath = join(p5aProj.rootPath, 'artboards', p5aDegradeId, 'src', 'App.tsx')
    assert.ok(readFileSync(d2SrcPath, 'utf8').includes('P5A_DEGRADE_HEALED_OK'))
    // Reveal LeftFlowPanel & verify degraded vision notice renders cleanly in Run Trace
    const d2NoticeVisible = await cdp.eval(`(() => {
      const root = document.querySelector('[data-testid="workbench-root"]');
      if (root && !root.classList.contains('drawer-open')) {
        document.querySelector('[data-testid="toggle-left-btn"]')?.click();
      }
      const vaCards = Array.from(document.querySelectorAll('[data-testid="run-trace-card"]')).filter(
        c => Boolean(c.querySelector('[data-testid="run-trace-visual-audit"]')),
      );
      const last = vaCards[vaCards.length - 1];
      const va = last?.querySelector('[data-testid="run-trace-visual-audit"]');
      if (va && va.getAttribute('data-expanded') !== 'true') {
        va.querySelector('[data-testid="run-trace-visual-audit-toggle"]')?.click();
      }
      return Boolean(last?.querySelector('[data-testid="visual-audit-vision-notice"]'));
    })()`)
    if (!d2NoticeVisible) {
      await waitForCondition(
        cdp,
        `(() => {
          const vaCards = Array.from(document.querySelectorAll('[data-testid="run-trace-card"]')).filter(
            c => Boolean(c.querySelector('[data-testid="run-trace-visual-audit"]')),
          );
          const last = vaCards[vaCards.length - 1];
          const va = last?.querySelector('[data-testid="run-trace-visual-audit"]');
          if (va && va.getAttribute('data-expanded') !== 'true') {
            va.querySelector('[data-testid="run-trace-visual-audit-toggle"]')?.click();
          }
          return Boolean(last?.querySelector('[data-testid="visual-audit-vision-notice"]'));
        })()`,
        4000,
        'D2 visual-audit-vision-notice rendered in Run Trace',
      )
    }
    console.log('   [Scenario D2 Degraded Fallback] visionStatus=degraded_no_vision, status=healed, notice visible OK')

    // D3) Regression auto-rollback guard when architect patch introduces a runtime crash
    await cdp.eval(`window.flyApi.settings.setSecret({ keyId: 'sec-e2e-vision', plaintext: 'sk-vision-e2e-ok-333' })`)
    const rollbackBeforeD3 = stub.stats.architectRollbackCalls
    await sendP5aPrompt('P5A_ROLLBACK_HEAL_APP build dashboard')
    const p5aRollbackId = await waitLatestArtboardByTitle('P5A Regression Rollback Artboard', 25000)
    await waitAgentIdle(25000)
    await waitForCondition(
      cdp,
      `(async () => {
        const session = await window.flyApi.agent.getSession({ projectId: ${JSON.stringify(p5aProj.id)} });
        const msgs = session?.messages || [];
        return msgs.some(m => (m.visualAudit?.artboardId === ${JSON.stringify(p5aRollbackId)} || m.runTrace?.visualAudit?.artboardId === ${JSON.stringify(p5aRollbackId)}));
      })()`,
      12000,
      'D3 regression rollback visualAudit persisted in session',
    )
    const d3AuditRec = await getLatestVisualAuditFromSession()
    assert.ok(stub.stats.architectRollbackCalls > rollbackBeforeD3, 'D3 must trigger regression patch attempt')
    assert.equal(d3AuditRec?.badge, 'WARN', 'D3 Run Trace badge must be WARN after rollback')
    assert.equal(d3AuditRec?.visualAudit?.rolledBack, true, 'D3 visualAudit.rolledBack must be true')
    assert.ok(d3AuditRec?.visualAudit?.rollbackSnapshotId, 'D3 must record rollbackSnapshotId')
    const d3SrcPath = join(p5aProj.rootPath, 'artboards', p5aRollbackId, 'src', 'App.tsx')
    const d3SrcAfter = readFileSync(d3SrcPath, 'utf8')
    assert.ok(d3SrcAfter.includes('const triggerRegression = false'), 'D3 disk source must be rolled back to original clean state')
    assert.equal(d3SrcAfter.includes('const triggerRegression = true'), false, 'D3 regressing patch must not remain on disk')

    // Verify Run Trace UI renders WARN status + visual-audit-rollback-banner
    await waitForCondition(
      cdp,
      `(() => {
        const vaCards = Array.from(document.querySelectorAll('[data-testid="run-trace-card"]')).filter(
          c => Boolean(c.querySelector('[data-testid="run-trace-visual-audit"]')),
        );
        const last = vaCards[vaCards.length - 1];
        return last?.getAttribute('data-status') === 'warn' && Boolean(last.querySelector('[data-testid="visual-audit-rollback-banner"]'));
      })()`,
      5000,
      'D3 Run Trace shows WARN status and visual-audit-rollback-banner',
    )
    console.log('   [Scenario D3 Regression Rollback] rolledBack=true, disk restored, WARN + rollback banner rendered OK')

    // Scenario E: Settings UI toggle/rounds persistence + Artboard topbar single-line geometry + Manual Visual Audit -> loc highlight -> 1-click self-heal
    console.log('20) Phase 5A Scenario E: Settings persistence, Artboard topbar single-line geometry, manual Visual Audit, loc highlight & 1-click self-heal...')
    await cdp.eval(`document.querySelector('[data-testid="open-settings-btn"]').click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="settings-cdp-audit-toggle"]')) && Boolean(document.querySelector('[data-testid="settings-cdp-audit-rounds"]'))`,
      4000,
      'Settings modal CDP Audit controls visible',
    )
    await checkNoChinese('Phase 5A Settings Modal (English)')

    // Switch rounds to 2 -> verify persisted -> switch to 0 -> verify readonly hint -> disable toggle -> verify rounds disabled & persisted
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="settings-cdp-audit-rounds"] .seg-btn'));
      btns.find(b => b.textContent?.trim() === '2')?.click();
    })()`)
    await waitForCondition(
      cdp,
      `window.flyApi.settings.getConfig().then(c => c.preferences.cdpAuditMaxRounds === 2)`,
      4000,
      'cdpAuditMaxRounds persisted as 2',
    )
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="settings-cdp-audit-rounds"] .seg-btn'));
      btns.find(b => b.textContent?.trim() === '0')?.click();
    })()`)
    await waitForCondition(
      cdp,
      `window.flyApi.settings.getConfig().then(c => c.preferences.cdpAuditMaxRounds === 0)`,
      4000,
      'cdpAuditMaxRounds persisted as 0',
    )
    // Toggle auto Visual Audit OFF so we can generate P5A_MANUAL_AUDIT_APP untouched for manual audit
    await cdp.eval(`document.querySelector('[data-testid="settings-cdp-audit-toggle"]').click()`)
    await waitForCondition(
      cdp,
      `window.flyApi.settings.getConfig().then(c => c.preferences.cdpAuditEnabled === false)`,
      4000,
      'cdpAuditEnabled persisted as false',
    )
    const roundsDisabledWhenOff = await cdp.eval(
      `Array.from(document.querySelectorAll('[data-testid="settings-cdp-audit-rounds"] .seg-btn')).every(b => b.disabled)`,
    )
    assert.equal(roundsDisabledWhenOff, true, 'Rounds selector must be disabled when cdpAuditEnabled is false')
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)

    // Generate P5A_MANUAL_AUDIT_APP while auto audit is disabled
    await sendP5aPrompt('P5A_MANUAL_AUDIT_APP manual audit fixture')
    const p5aManualId = await waitLatestArtboardByTitle('P5A Manual Audit Artboard', 20000)
    await waitAgentIdle()

    // Re-open Settings, re-enable cdpAuditEnabled & set rounds to 2, verify persistence
    await cdp.eval(`document.querySelector('[data-testid="open-settings-btn"]').click()`)
    await waitForCondition(cdp, `Boolean(document.querySelector('[data-testid="settings-cdp-audit-toggle"]'))`, 4000, 'Settings re-opened')
    await cdp.eval(`document.querySelector('[data-testid="settings-cdp-audit-toggle"]').click()`)
    await waitForCondition(
      cdp,
      `window.flyApi.settings.getConfig().then(c => c.preferences.cdpAuditEnabled === true)`,
      4000,
      'cdpAuditEnabled persisted back to true',
    )
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="settings-cdp-audit-rounds"] .seg-btn'));
      btns.find(b => b.textContent?.trim() === '2')?.click();
    })()`)
    await waitForCondition(
      cdp,
      `window.flyApi.settings.getConfig().then(c => c.preferences.cdpAuditMaxRounds === 2)`,
      4000,
      'cdpAuditMaxRounds persisted as 2 after re-enable',
    )
    await cdp.eval(`document.querySelector('[role="dialog"] [aria-label="Close dialog"]')?.click()`)
    await sleep(150)

    // Assert Artboard topbar single-line geometry (no wrapping, no overflow) + presence of visual-audit-btn-<artboardId>
    const manualTopbarGeom = await cdp.eval(`(() => {
      const card = document.querySelector('[data-testid="artboard-node-${p5aManualId}"]');
      const chrome = card?.querySelector('.artboard-chrome');
      const auditBtn = card?.querySelector('[data-testid="visual-audit-btn-${p5aManualId}"]');
      if (!card || !chrome || !auditBtn) return { ok: false, reason: 'missing topbar or audit button' };
      const chromeRect = chrome.getBoundingClientRect();
      const btns = Array.from(chrome.querySelectorAll('.artboard-toolbar button'));
      const centers = btns.map(b => {
        const r = b.getBoundingClientRect();
        return { text: (b.textContent || '').trim(), h: r.height, cy: r.top + r.height / 2, right: r.right };
      });
      const baseCy = centers[0]?.cy ?? 0;
      const wrapped = centers.filter(c => c.h > 30 || Math.abs(c.cy - baseCy) > 3);
      const overflowed = centers.filter(c => c.right > chromeRect.right + 2);
      return {
        ok: wrapped.length === 0 && overflowed.length === 0 && chromeRect.height <= 42,
        chromeHeight: Math.round(chromeRect.height),
        btnCount: btns.length,
        wrapped,
        overflowed,
      };
    })()`)
    assert.equal(manualTopbarGeom.ok, true, `Artboard topbar geometry broken: ${JSON.stringify(manualTopbarGeom)}`)

    // Click Artboard topbar manual Visual Audit button -> independent Run Trace + expanded run-trace-visual-audit-body
    const traceCountBeforeManual = await cdp.eval(`document.querySelectorAll('[data-testid="run-trace-card"]').length`)
    await cdp.eval(`document.querySelector('[data-testid="visual-audit-btn-${p5aManualId}"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelectorAll('[data-testid="run-trace-card"]').length > ${traceCountBeforeManual}`,
      8000,
      'manual Visual Audit created independent Run Trace card',
    )
    await waitAgentIdle(20000)
    await waitForCondition(
      cdp,
      `(() => {
        const vaCards = Array.from(document.querySelectorAll('[data-testid="run-trace-card"]')).filter(
          c => Boolean(c.querySelector('[data-testid="run-trace-visual-audit"]')),
        );
        const last = vaCards[vaCards.length - 1];
        return Boolean(
          last?.querySelector('[data-testid="run-trace-visual-audit-body"]') &&
          last?.querySelector('[data-testid="visual-audit-issue-loc-0"]') &&
          last?.querySelector('[data-testid="run-trace-self-heal-btn"]')
        );
      })()`,
      10000,
      'manual Visual Audit Run Trace expanded with loc issue button and self-heal button',
    )
    await checkNoChinese('Phase 5A Manual Visual Audit Run Trace (English)')

    // Click visual-audit-issue-loc-0 -> highlights matching data-fly-loc element inside Canvas Stage Artboard iframe
    const targetIssueLoc = await cdp.eval(`(() => {
      const vaCards = Array.from(document.querySelectorAll('[data-testid="run-trace-card"]')).filter(
        c => Boolean(c.querySelector('[data-testid="run-trace-visual-audit"]')),
      );
      const last = vaCards[vaCards.length - 1];
      const btn = last?.querySelector('[data-testid="visual-audit-issue-loc-0"]');
      const loc = btn?.getAttribute('data-loc') || '';
      btn?.click();
      return loc;
    })()`)
    assert.match(targetIssueLoc, /^src\/App\.tsx:\d+:\d+$/, `Expected src/App.tsx loc on issue button, got "${targetIssueLoc}"`)

    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="floating-action-bar"]'))`,
      5000,
      'floating-action-bar appeared after clicking visual-audit-issue-loc-0',
    )
    const manualFrameCdp = await connectArtboardIframe(
      p5aManualId,
      `Boolean(document.querySelector('.fly-bridge-selected'))`,
      6000,
    )
    try {
      const highlightedLoc = await manualFrameCdp.eval(
        `document.querySelector('.fly-bridge-selected')?.getAttribute('data-fly-loc') || ''`,
      )
      assert.equal(
        highlightedLoc,
        targetIssueLoc,
        `Expected iframe highlighted loc "${targetIssueLoc}", got "${highlightedLoc}"`,
      )
    } finally {
      manualFrameCdp.close()
    }
    console.log(`   [Scenario E Locate] Clicked visual-audit-issue-loc-0 (${targetIssueLoc}) -> Canvas Stage highlighted OK`)

    // Click run-trace-self-heal-btn -> triggers manual 1-click self-heal -> heals overflow & passes recheck
    const traceCountBeforeHealBtn = await cdp.eval(`document.querySelectorAll('[data-testid="run-trace-card"]').length`)
    await cdp.eval(`(() => {
      const vaCards = Array.from(document.querySelectorAll('[data-testid="run-trace-card"]')).filter(
        c => Boolean(c.querySelector('[data-testid="run-trace-visual-audit"]')),
      );
      const last = vaCards[vaCards.length - 1];
      last?.querySelector('[data-testid="run-trace-self-heal-btn"]')?.click();
    })()`)
    await waitForCondition(
      cdp,
      `document.querySelectorAll('[data-testid="run-trace-card"]').length > ${traceCountBeforeHealBtn}`,
      8000,
      '1-click self-heal started independent Run Trace',
    )
    await waitAgentIdle(25000)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="topbar-run-pill"]')?.getAttribute('data-status') === 'done'`,
      4000,
      'Green Visual Audit Complete Run Pill visible in TopBar',
    )
    await assertTopBarZeroOverlap(cdp, 'Visual Audit Complete (Green Run Pill)', {
      expectRunPillStatus: 'done',
    })

    // Also verify narrow 1024px minimum window geometry with green Run Pill visible (English mode)
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    })
    try {
      await sleep(160)
      await assertTopBarZeroOverlap(cdp, 'Narrow 1024px Minimum Window (English + Run Pill)')
    } finally {
      await cdp.call('Emulation.clearDeviceMetricsOverride')
      await sleep(120)
    }

    const manualSrcPath = join(p5aProj.rootPath, 'artboards', p5aManualId, 'src', 'App.tsx')
    await waitDiskContains(manualSrcPath, 'P5A_MANUAL_HEALED_OK', true, 12000)
    assert.equal(readFileSync(manualSrcPath, 'utf8').includes("width: '2400px'"), false)
    const manualHealRec = await getLatestVisualAuditFromSession()
    assert.equal(manualHealRec?.visualAudit?.artboardId, p5aManualId)
    assert.equal(manualHealRec?.visualAudit?.status, 'healed')
    assert.equal(manualHealRec?.visualAudit?.passed, true)
    console.log('   [Scenario E 1-Click Self-Heal] status=healed, disk patched cleanly OK')

    // Scenario F: Zero debugger/host handle leaks + zero large base64 in session JSON + 3-layout zero iframe reload + zero console errors
    console.log('21) Phase 5A Scenario F: Zero CDP debugger handle leaks, zero base64 in session JSON, 3-layout zero reload & global zero-regression...')
    const cdpDiag = await cdp.eval(`window.flyApi.cdp.getDiagnostics()`)
    console.log('   [CDP Diagnostics]', JSON.stringify(cdpDiag))
    assert.equal(cdpDiag.attachedDebuggers, 0, `Expected 0 attachedDebuggers, got ${cdpDiag.attachedDebuggers}`)
    assert.ok(cdpDiag.totalSessionsCreated > 0, `Expected totalSessionsCreated > 0, got ${cdpDiag.totalSessionsCreated}`)
    assert.equal(
      cdpDiag.totalSessionsCreated,
      cdpDiag.totalSessionsDisposed,
      `Expected every CDP session disposed (${cdpDiag.totalSessionsCreated} vs ${cdpDiag.totalSessionsDisposed})`,
    )

    // Verify session JSON on disk contains zero large dataBase64 image blobs
    const p5aSessionPath = join(p5aProj.rootPath, '.fly-ui', 'sessions', 'current.json')
    assert.equal(existsSync(p5aSessionPath), true, 'Expected Phase 5A session file on disk')
    const p5aSessionRaw = readFileSync(p5aSessionPath, 'utf8')
    assert.equal(p5aSessionRaw.includes('dataBase64'), false, 'Session JSON must never persist dataBase64 payloads')
    assert.equal(p5aSessionRaw.includes('data:image/png;base64'), false, 'Session JSON must never persist inline PNG base64')

    // Verify 3-layout zero iframe reload after Phase 5A operations
    await sleep(400)
    const loadsBeforeP5aLayout = await cdp.eval(
      `Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]')).map(n => Number(n.getAttribute('data-iframe-loads')))`,
    )
    await cdp.eval(`Array.from(document.querySelectorAll('[data-testid="workbench-topbar"] .seg-btn')).find(b => b.textContent.includes('Studio Split'))?.click()`)
    await sleep(220)
    await cdp.eval(`Array.from(document.querySelectorAll('[data-testid="workbench-topbar"] .seg-btn')).find(b => b.textContent.includes('Dialogue Focus'))?.click()`)
    await sleep(220)
    await cdp.eval(`Array.from(document.querySelectorAll('[data-testid="workbench-topbar"] .seg-btn')).find(b => b.textContent.includes('Canvas Dock'))?.click()`)
    await sleep(220)
    const loadsAfterP5aLayout = await cdp.eval(
      `Array.from(document.querySelectorAll('[data-testid^="artboard-node-"]')).map(n => Number(n.getAttribute('data-iframe-loads')))`,
    )
    assert.deepEqual(loadsAfterP5aLayout, loadsBeforeP5aLayout, '3-layout switch after Phase 5A must incur 0 iframe reloads')

    const passiveWarningsEnd = cdp.warnings.filter((w) => w.toLowerCase().includes('passive'))
    assert.equal(cdp.errors.length, 0, `Console errors in Phase 3/4/Obs/5A: ${cdp.errors.join('; ')}`)
    assert.equal(passiveWarningsEnd.length, 0, `Passive warnings in Phase 3/4/Obs/5A: ${passiveWarningsEnd.join('; ')}`)

    console.log('ALL FLY-UI PHASE 1–5A + OBS TRANSPARENCY BLACKBOX CDP E2E VERIFICATIONS PASSED!')
  } finally {
    if (iframeCdp) iframeCdp.close()
    if (cdp) cdp.close()
    try {
      instance.proc.kill('SIGTERM')
    } catch {
      // ignore if already stopped
    }
    try {
      stub.server.close()
    } catch {
      // ignore
    }
    await sleep(400)
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

run().catch((err) => {
  console.error('Fly-UI E2E failed:', err)
  process.exit(1)
})
