import type { Artboard } from '@shared/types/domain'

export const DEMO_PROJECT_ID = 'kino-audio-studio'
export const DEMO_PROJECT_NAME = 'Kino Audio Studio'

export interface DemoArtboardBundle {
  artboard: Artboard
  html: string
  sourceLines: string[]
}

function buildEditorialHtml(opts: {
  theme: 'light' | 'dark'
  badge: string
  title: string
  lead: string
  primaryCta: string
  secondaryCta: string
  dynamicExpr: string
  dynamicVal: string
  dynamicSub: string
  metricLabel: string
  metricVal: string
  metricSub: string
  sourceFile: string
}): string {
  const isDark = opts.theme === 'dark'
  const bg = isDark ? '#111215' : '#FAF9F6'
  const fg = isDark ? '#F4F4F5' : '#141413'
  const border = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(20,20,19,0.11)'
  const cardBg = isDark ? 'rgba(255,255,255,0.035)' : 'rgba(20,20,19,0.03)'
  const tabBg = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(20,20,19,0.06)'
  const prefix = opts.sourceFile

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${opts.title}</title>
  <style>
    :root {
      --proj-accent: #2563EB;
      --proj-radius: 10px;
      --proj-font: 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: ${bg};
      color: ${fg};
      font-family: var(--proj-font);
      -webkit-font-smoothing: antialiased;
      min-height: 100%;
    }
    .demo-nav {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 13px 22px;
      border-bottom: 1px solid ${border};
    }
    .demo-brand {
      font-weight: 700;
      font-size: 14px;
      letter-spacing: -0.02em;
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .demo-brand-mark {
      width: 18px;
      height: 18px;
      border-radius: 5px;
      background: var(--proj-accent);
      display: inline-block;
    }
    .demo-nav-links {
      display: flex;
      gap: 16px;
      font-size: 12px;
      opacity: 0.72;
    }
    .demo-nav-links a {
      color: inherit;
      text-decoration: none;
      cursor: pointer;
    }
    .demo-nav-links a:hover { opacity: 1; text-decoration: underline; }
    .demo-hero { padding: 20px 22px 18px; }
    .demo-kicker {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      padding: 3px 10px;
      border-radius: 99px;
      border: 1px solid ${border};
      margin-bottom: 10px;
      opacity: 0.88;
    }
    .demo-h1 {
      margin: 0 0 10px;
      font-size: clamp(21px, 4.6vw, 27px);
      line-height: 1.15;
      letter-spacing: -0.03em;
      font-weight: 700;
    }
    .demo-lead {
      margin: 0 0 16px;
      font-size: 12.5px;
      line-height: 1.55;
      opacity: 0.74;
      max-width: 440px;
    }
    .demo-cta-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-bottom: 16px;
    }
    .demo-btn-main {
      padding: 10px 18px;
      border-radius: var(--proj-radius);
      border: none;
      background: var(--proj-accent);
      color: #FFFFFF;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 120ms ease, opacity 140ms ease;
    }
    .demo-btn-main:hover { opacity: 0.92; }
    .demo-btn-main:active { transform: scale(0.98); }
    .demo-btn-sec {
      padding: 10px 16px;
      border-radius: var(--proj-radius);
      border: 1px solid ${border};
      background: transparent;
      color: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .demo-btn-sec:hover { background: ${cardBg}; }
    .demo-tabs {
      display: inline-flex;
      gap: 4px;
      padding: 3px;
      border-radius: 8px;
      background: ${tabBg};
      margin-bottom: 14px;
    }
    .demo-tab {
      border: none;
      background: transparent;
      color: inherit;
      opacity: 0.68;
      padding: 5px 10px;
      border-radius: 6px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .demo-tab.active {
      background: var(--proj-accent);
      color: #FFFFFF;
      opacity: 1;
    }
    .demo-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 12px;
    }
    .demo-card {
      padding: 14px;
      border-radius: var(--proj-radius);
      border: 1px solid ${border};
      background: ${cardBg};
    }
    .demo-card-label { font-size: 11px; opacity: 0.62; margin-bottom: 5px; }
    .demo-card-val {
      font-size: 19px;
      font-weight: 700;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
    }
    .demo-card-sub { font-size: 11px; opacity: 0.66; margin-top: 3px; }
    .demo-status-pill {
      margin-top: 14px;
      padding: 8px 12px;
      border-radius: 8px;
      border: 1px dashed ${border};
      font-size: 11px;
      opacity: 0.78;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
  </style>
</head>
<body>
  <header class="demo-nav">
    <div class="demo-brand" data-fly-loc="${prefix}:12:4" data-el-kind="text">
      <span class="demo-brand-mark"></span>
      <span class="editable-text">Kino Studio</span>
    </div>
    <nav class="demo-nav-links">
      <a href="#workflow">工作流</a>
      <a href="#engine">音频引擎</a>
      <a href="#pricing">定价</a>
    </nav>
  </header>

  <main class="demo-hero">
    <div class="demo-kicker" data-fly-loc="${prefix}:21:6" data-el-kind="text">
      <span class="editable-text">${opts.badge}</span>
    </div>
    <h1 class="demo-h1" data-fly-loc="${prefix}:26:6" data-el-kind="text">
      <span class="editable-text">${opts.title}</span>
    </h1>
    <p class="demo-lead" data-fly-loc="${prefix}:31:6" data-el-kind="text">
      <span class="editable-text">${opts.lead}</span>
    </p>
    <div class="demo-cta-row">
      <button class="demo-btn-main" id="ctaMainBtn" data-fly-loc="${prefix}:38:8" data-el-kind="button">
        <span class="editable-text">${opts.primaryCta}</span>
      </button>
      <button class="demo-btn-sec" id="ctaSecBtn" data-fly-loc="${prefix}:43:8" data-el-kind="button">
        <span class="editable-text">${opts.secondaryCta}</span>
      </button>
    </div>

    <div class="demo-tabs" id="specTabs" role="tablist">
      <button class="demo-tab active" data-tab="0" type="button">声学指标</button>
      <button class="demo-tab" data-tab="1" type="button">多轨延迟</button>
      <button class="demo-tab" data-tab="2" type="button">导出规格</button>
    </div>

    <div class="demo-grid">
      <div class="demo-card" data-fly-loc="${prefix}:52:6" data-el-kind="dynamic" data-expr="${opts.dynamicExpr}">
        <div class="demo-card-label">动态表达式节点 · ${opts.dynamicExpr}</div>
        <div class="demo-card-val" id="metricValA">${opts.dynamicVal}</div>
        <div class="demo-card-sub" id="metricSubA">${opts.dynamicSub}</div>
      </div>
      <div class="demo-card" data-fly-loc="${prefix}:58:6" data-el-kind="text">
        <div class="demo-card-label">${opts.metricLabel}</div>
        <div class="demo-card-val" id="metricValB"><span class="editable-text">${opts.metricVal}</span></div>
        <div class="demo-card-sub" id="metricSubB">${opts.metricSub}</div>
      </div>
    </div>

    <div class="demo-status-pill" id="interactiveFeedback">
      <span>CoreAudio Engine · Ready</span>
      <span id="audioSampleBadge">48 kHz / 24-bit</span>
    </div>
  </main>

  <script>
    (function () {
      var tabSets = [
        { aVal: '${opts.dynamicVal}', aSub: '${opts.dynamicSub}', bVal: '${opts.metricVal}', bSub: '${opts.metricSub}', badge: '48 kHz / 24-bit' },
        { aVal: '0.6 ms', aSub: '超低缓冲往返延迟', bVal: '128 轨并发', bSub: 'Apple Silicon 硬件加速', badge: 'Buffer 32 samples' },
        { aVal: '24-bit WAV', aSub: '广播级母带直出', bVal: '96 kHz', bSub: '32-bit 浮点无损音频', badge: 'EBU R128 Compliant' }
      ];
      var tabs = document.querySelectorAll('.demo-tab');
      tabs.forEach(function (tab) {
        tab.addEventListener('click', function () {
          tabs.forEach(function (t) { t.classList.remove('active'); });
          tab.classList.add('active');
          var idx = Number(tab.getAttribute('data-tab')) || 0;
          var d = tabSets[idx] || tabSets[0];
          document.getElementById('metricValA').textContent = d.aVal;
          document.getElementById('metricSubA').textContent = d.aSub;
          var bEl = document.getElementById('metricValB');
          var span = bEl.querySelector('.editable-text');
          if (span) span.textContent = d.bVal; else bEl.textContent = d.bVal;
          document.getElementById('metricSubB').textContent = d.bSub;
          document.getElementById('audioSampleBadge').textContent = d.badge;
        });
      });
      var secBtn = document.getElementById('ctaSecBtn');
      if (secBtn) {
        secBtn.addEventListener('click', function () {
          var badge = document.getElementById('audioSampleBadge');
          if (badge) badge.textContent = '▶ 正在播放母带 A/B 对比 (LUFS -16.0)';
        });
      }
    })();
  </script>
</body>
</html>`
}

function buildCompactSpecHtml(): string {
  const prefix = 'PricingMatrix.tsx'
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Kino Studio — Modular Pricing Spec</title>
  <style>
    :root {
      --proj-accent: #2563EB;
      --proj-radius: 10px;
      --proj-font: 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #F4F6FA;
      color: #111827;
      font-family: var(--proj-font);
      min-height: 100%;
    }
    .wrap { padding: 24px; }
    .head { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 18px; }
    .eyebrow { font-size: 11px; font-weight: 600; color: var(--proj-accent); text-transform: uppercase; letter-spacing: 0.06em; }
    .title { margin: 4px 0 0; font-size: 22px; font-weight: 700; letter-spacing: -0.02em; }
    .cycle-toggle { display: inline-flex; padding: 3px; border-radius: 8px; background: rgba(15,23,42,0.08); gap: 3px; }
    .cycle-btn { border: none; background: transparent; padding: 5px 10px; border-radius: 6px; font-size: 11.5px; font-weight: 600; cursor: pointer; color: #475569; }
    .cycle-btn.active { background: #FFFFFF; color: #0F172A; box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
    .tiers { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
    .tier { background: #FFFFFF; border: 1px solid rgba(15,23,42,0.1); border-radius: var(--proj-radius); padding: 16px; display: flex; flex-direction: column; gap: 10px; }
    .tier.featured { border-color: var(--proj-accent); box-shadow: 0 10px 26px -12px rgba(37,99,235,0.28); }
    .tier-name { font-size: 13px; font-weight: 700; display: flex; justify-content: space-between; align-items: center; }
    .badge { font-size: 10px; padding: 2px 6px; border-radius: 99px; background: var(--proj-accent); color: #fff; }
    .price { font-size: 26px; font-weight: 700; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
    .features { list-style: none; padding: 0; margin: 0; font-size: 12px; color: #475569; display: flex; flex-direction: column; gap: 6px; }
    .cta { margin-top: auto; padding: 9px 12px; border-radius: var(--proj-radius); border: 1px solid rgba(15,23,42,0.16); background: transparent; font-size: 12px; font-weight: 600; cursor: pointer; }
    .tier.featured .cta { background: var(--proj-accent); color: #fff; border-color: transparent; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="head">
      <div>
        <div class="eyebrow" data-fly-loc="${prefix}:14:6" data-el-kind="text"><span class="editable-text">Modular Licensing · 独立授权</span></div>
        <h2 class="title" data-fly-loc="${prefix}:18:6" data-el-kind="text"><span class="editable-text">一次买断，终身本地无损制作</span></h2>
      </div>
      <div class="cycle-toggle">
        <button class="cycle-btn active" type="button" data-cycle="buyout">买断制</button>
        <button class="cycle-btn" type="button" data-cycle="studio">工作室席位</button>
      </div>
    </div>
    <div class="tiers">
      <div class="tier">
        <div class="tier-name"><span>Indie Creator</span></div>
        <div class="price" id="priceA" data-fly-loc="${prefix}:28:8" data-el-kind="text"><span class="editable-text">$79</span></div>
        <ul class="features">
          <li>✓ 无限本地多轨剪辑</li>
          <li>✓ EBU R128 自动响度校准</li>
          <li>✓ CoreAudio 极低延迟输出</li>
        </ul>
        <button class="cta" type="button" data-fly-loc="${prefix}:34:8" data-el-kind="button"><span class="editable-text">选择个人版</span></button>
      </div>
      <div class="tier featured">
        <div class="tier-name"><span>Mastering Pro</span><span class="badge">推荐</span></div>
        <div class="price" id="priceB" data-fly-loc="${prefix}:42:8" data-el-kind="dynamic" data-expr="{pricing.pro}">$149</div>
        <ul class="features">
          <li>✓ 包含个人版全部能力</li>
          <li>✓ 神经声学 AI 降噪与母带对比</li>
          <li>✓ 96 kHz / 32-bit 批量导出</li>
        </ul>
        <button class="cta" type="button" data-fly-loc="${prefix}:48:8" data-el-kind="button"><span class="editable-text">升级 Pro 工作站</span></button>
      </div>
    </div>
  </div>
  <script>
    document.querySelectorAll('.cycle-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.querySelectorAll('.cycle-btn').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        var isStudio = btn.getAttribute('data-cycle') === 'studio';
        var pA = document.querySelector('#priceA .editable-text');
        if (pA) pA.textContent = isStudio ? '$199' : '$79';
        document.getElementById('priceB').textContent = isStudio ? '$349' : '$149';
      });
    });
  </script>
</body>
</html>`
}

export function createDemoArtboards(projectId = DEMO_PROJECT_ID): DemoArtboardBundle[] {
  const ab1Id = 'ab-v1'
  const ab2Id = 'ab-v2'
  const ab3Id = 'ab-v3'

  const html1 = buildEditorialHtml({
    theme: 'light',
    badge: 'Studio Release 2.4 · 无损多轨实时剪辑',
    title: '让每一次声音剪辑，像排布文字一样精准。',
    lead: '专为独立播客与声音设计师打造的极简桌面音频工作站。自动降噪、母带响度校准与声纹时间轴一步到位。',
    primaryCta: '免费下载桌面端',
    secondaryCta: '听一段母带对比',
    dynamicExpr: '{stats.lufsTarget}',
    dynamicVal: '-16.0 LUFS',
    dynamicSub: 'Apple Podcasts 标准广播响度',
    metricLabel: '实时声学引擎',
    metricVal: '0.8 ms',
    metricSub: '本地 CoreAudio 零云端延迟',
    sourceFile: 'Hero.tsx',
  })

  const html2 = buildEditorialHtml({
    theme: 'dark',
    badge: 'Darkroom Edition · 深夜低眩光工作台',
    title: '让每一次声音剪辑，像排布文字一样精准。',
    lead: '为深夜混音室校准的暗房对比度。智能剔除气口停顿，一键直出播客平台广播级母带文件。',
    primaryCta: '立即体验暗房版',
    secondaryCta: '查看音频架构',
    dynamicExpr: '{stats.noiseFloor}',
    dynamicVal: '-92 dBFS',
    dynamicSub: '神经声学底噪压制',
    metricLabel: '多轨母带导出',
    metricVal: '96 kHz',
    metricSub: '32-bit 浮点无损音频',
    sourceFile: 'HeroDark.tsx',
  })

  const html3 = buildCompactSpecHtml()

  return [
    {
      artboard: {
        id: ab1Id,
        projectId,
        title: '首页 · 编辑白纸风 v1',
        titleEn: 'Home · Editorial Paper v1',
        parentId: null,
        sourceFile: 'src/components/Hero.tsx',
        previewPath: `/artboard/${projectId}/${ab1Id}/`,
        x: 64,
        y: 40,
        width: 560,
        height: 520,
        themeMode: 'light',
        activeSnapshotId: 's4',
        snapshots: [
          {
            id: 's4',
            artboardId: ab1Id,
            label: '#4 当前 · CDP 自检修复',
            labelEn: '#4 Current · CDP Audit Fix',
            reason: 'CDP Visual Audit Auto-Fix',
            timestamp: '16:18',
            accentHex: '#2563EB',
            radiusPx: 10,
          },
          {
            id: 's3',
            artboardId: ab1Id,
            label: '#3 调整双栏声学指标卡',
            labelEn: '#3 Dual Metric Cards',
            reason: 'Layout Refinement',
            timestamp: '16:15',
            accentHex: '#2563EB',
            radiusPx: 10,
          },
          {
            id: 's2',
            artboardId: ab1Id,
            label: '#2 切换瑞士编辑字体',
            labelEn: '#2 Swiss Editorial Type',
            reason: 'Token Update',
            timestamp: '16:11',
            accentHex: '#0D9488',
            radiusPx: 8,
          },
          {
            id: 's1',
            artboardId: ab1Id,
            label: '#1 初始生成草稿',
            labelEn: '#1 Initial Draft',
            reason: 'Initial Generation',
            timestamp: '16:07',
            accentHex: '#2563EB',
            radiusPx: 6,
          },
        ],
      },
      html: html1,
      sourceLines: [
        'export function HeroSection() {',
        '  return (',
        '    <section className="demo-hero">',
        '      <Badge>{/* Studio Release 2.4 */}</Badge>',
        '      <h1>让每一次声音剪辑，像排布文字一样精准。</h1>',
        '      <button className="btn-primary">免费下载桌面端</button>',
        '    </section>',
        '  );',
        '}',
      ],
    },
    {
      artboard: {
        id: ab2Id,
        projectId,
        title: '暗房极简变体 v2',
        titleEn: 'Darkroom Minimal v2',
        parentId: ab1Id,
        variantLabel: 'Variant',
        originLabel: '↳ 来自 首页 v1',
        originLabelEn: '↳ From Home v1',
        sourceFile: 'src/components/HeroDark.tsx',
        previewPath: `/artboard/${projectId}/${ab2Id}/`,
        x: 706,
        y: 40,
        width: 560,
        height: 520,
        themeMode: 'dark',
        activeSnapshotId: 's2-v2',
        snapshots: [
          {
            id: 's2-v2',
            artboardId: ab2Id,
            label: '#2 当前 · 暗房高对比校验',
            labelEn: '#2 Current · Darkroom Contrast',
            reason: 'Fork Variant',
            timestamp: '16:19',
            accentHex: '#2563EB',
            radiusPx: 10,
          },
          {
            id: 's1-v2',
            artboardId: ab2Id,
            label: '#1 派生暗色变体',
            labelEn: '#1 Forked Dark Variant',
            reason: 'Initial Fork',
            timestamp: '16:16',
            accentHex: '#2563EB',
            radiusPx: 10,
          },
        ],
      },
      html: html2,
      sourceLines: [
        'export function HeroDarkSection() {',
        '  return (',
        '    <section className="demo-hero dark-ed">',
        '      <Badge>Darkroom Edition</Badge>',
        '      <h1>让每一次声音剪辑，像排布文字一样精准。</h1>',
        '      <button className="btn-primary">立即体验暗房版</button>',
        '    </section>',
        '  );',
        '}',
      ],
    },
    {
      artboard: {
        id: ab3Id,
        projectId,
        title: '定价与授权模块 v3',
        titleEn: 'Pricing Matrix Spec v3',
        parentId: null,
        originLabel: 'Module',
        originLabelEn: 'Module',
        sourceFile: 'src/components/PricingMatrix.tsx',
        previewPath: `/artboard/${projectId}/${ab3Id}/`,
        x: 1348,
        y: 40,
        width: 560,
        height: 520,
        themeMode: 'light',
        activeSnapshotId: 's1-v3',
        snapshots: [
          {
            id: 's1-v3',
            artboardId: ab3Id,
            label: '#1 模块化定价与授权矩阵',
            labelEn: '#1 Modular Pricing Matrix',
            reason: 'Variant Section',
            timestamp: '16:20',
            accentHex: '#2563EB',
            radiusPx: 10,
          },
        ],
      },
      html: html3,
      sourceLines: [
        'export function PricingMatrix() {',
        '  return (',
        '    <section className="tiers">',
        '      <h2>一次买断，终身本地无损制作</h2>',
        '      <button className="cta">升级 Pro 工作站</button>',
        '    </section>',
        '  );',
        '}',
      ],
    },
  ]
}
