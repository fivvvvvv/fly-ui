/* ==========================================================================
   Fly-UI Interactive Prototype V2 — Client Logic
   3 Switchable Layouts + Prismatic Wide Composer + 760px PRD Editor
   + Long-Paste Chip Folding + State-Linked Pixel Companion
   ========================================================================== */
(function () {
  const I18N = {
    zh: {
      sc_workbench: '1. 悬浮宽坞画布',
      sc_flow: '2. 设计流与 Brief',
      sc_prd: '3. 760px 长文 PRD 编辑器',
      sc_skills: '4. Skill 中心',
      sc_export: '5. 统一导出与 Figma MCP',
      th_obsidian: '黑曜石',
      th_warm: '暖炭灰',
      th_crystal: '清透冰晶',
      th_alabaster: '暖纸石膏',
      pet_on: '伴侣: 开',
      pet_off: '伴侣: 关',
      badge_standalone: '独立项目',
      lay_dock: '悬浮宽坞',
      lay_split: '三栏分屏',
      lay_focus: '构思对话',
      vp_desktop: '桌面',
      vp_tablet: '平板',
      vp_mobile: '手机',
      cmd_search: '命令',
      btn_export: '导出',
      drawer_title: '设计流对话与 Brief',
      tree_artboards: '画板与变体',
      ab_v1_name: '首页 · 编辑白纸风 v1',
      ab_v2_name: '暗房极简变体 v2',
      chat_user_1: '帮我设计一款面向播客创作者的音频工作站首页，要克制高级、避免廉价渐变，同时给一个深色变体对比。',
      brief_title: 'Design Brief · 风格确认',
      brief_palette: 'Project Tokens · 主色与基调',
      pal_cobalt: '钴蓝纸感',
      pal_teal: '松石冷灰',
      pal_signal: '工业信号橙',
      pal_mono: '极致黑白',
      brief_direction: '美学方向（防 AI-slop 约束）',
      dir_editorial: '瑞士编辑排版',
      dir_hardware: '精密音频硬件',
      dir_minimal: '极简高对比',
      brief_variants: '并行生成 Variant 数',
      brief_skip: '今后极速直出',
      brief_confirm: '按推荐生成 2 个画板',
      phase_summary: '已生成 2 个变体 · CDP 自检修复 1 处溢出',
      step_1: '① 检索 SuperDesign 排版规则并写入 tokens.json',
      step_2: '② 并行产出首页 v1 与暗房变体 v2（React + Tailwind）',
      step_3: '③ 离屏 CDP 截屏自检：修复移动端按钮换行溢出、0 Console 报错',
      sec_title: '⚠ L2 安全沙箱拦截 · 需授权执行',
      sec_desc: '该第三方 Skill 请求在托管便携 Python 中安装额外依赖包，已拦截等待你确认：',
      sec_deny: '拒绝并降级',
      sec_allow: '仅允许本次',
      rail_title: '关联画板预览',
      onboard_tip: '正在体验内置离线示例画布 · 点击画板元素可直接修改，连接模型后即可自由对话生成',
      onboard_btn: '2 步连接 AI 模型',
      btn_interact: '交互',
      btn_history: '历史',
      interact_hint: '交互模式 · 按 Esc 返回设计',
      fl_ai: 'AI 局部改写',
      fl_text: '改字',
      fl_code: '源码',
      inline_ai_ph: '输入对该元素的修改指令，回车执行...',
      btn_run: '执行',
      snap_title: 'Snapshot 时光机 · 首页 v1（内容寻址无感快照）',
      snap_restore: '恢复',
      opt_router: '分层模型路由与高可用监控',
      opt_fallback: '备用容灾通道',
      opt_left: '本月剩余',
      opt_ctx: '当前会话上下文',
      composer_ph: '描述你想设计的页面、粘贴整段 PRD 需求，或点右上 ⤢ 进入 760px 大写作模式...',
      pill_drawer: '对话流',
      cdp_auto: 'CDP 自检',
      tab_style: '样式',
      tab_tokens: '令牌',
      tab_code: '源码',
      insp_target: '选中元素',
      dyn_title: '⚡ 动态代码表达式节点',
      dyn_btn: '交由 AI 定点修改',
      prop_text: '文本内容',
      prop_color: '文字颜色',
      prop_bg: '背景填充',
      insp_typo: '排印与几何',
      prop_size: '字号 (px)',
      prop_radius: '圆角 (px)',
      prop_pad: '内边距 (px)',
      insp_sync: '源码同步状态',
      sync_ast: 'AST 零损耗精准回写',
      tokens_desc: '修改以下业务设计令牌将实时联动所有 Artboard，并在切换 Design Skill 时自动继承。',
      tok_accent: '品牌主色',
      tok_radius: '全局圆角',
      code_clean_note: '* 预览期自动注入的坐标属性将在导出代码工程时 100% 剔除。',
      exp_ed_title: '沉浸式长篇 PRD / 提示词编辑器',
      exp_ed_tpl: '填入长 PRD 示例',
      exp_ed_hint: '支持直接拖入多张参考图或 .md / .txt 需求文档',
      exp_ed_fold: '折叠为附件芯片并返回画布',
      exp_ed_send: '发送给 SuperDesign 生成',
      setup_title: '2 步连接你的 AI 模型（本地加密存储）',
      setup_step1: '第一步 · 选择服务商或兼容中转',
      setup_step2: '第二步 · 粘入 API Key（经系统 Keychain / DPAPI 加密，绝不明文落盘）',
      btn_test: '测试连通性',
      btn_start_design: '保存并开始创作',
      skill_modal_title: 'Skill 中心 · 切换设计流基底与市场扩展',
      skill_bundled: '已预置开箱设计流（离线可用）',
      skill_inherit: '切换时继承当前 Project Tokens',
      skill_market: '在线技能市场（高速镜像：skillhub.cn）',
      skill_import: '导入本地 ZIP / GitHub',
      btn_done: '完成',
      exp_title: '统一导出中心 · 首页 v1',
    },
    en: {
      sc_workbench: '1. Canvas Dock',
      sc_flow: '2. Flow & Brief',
      sc_prd: '3. 760px PRD Editor',
      sc_skills: '4. Skill Hub',
      sc_export: '5. Export & Figma MCP',
      th_obsidian: 'Obsidian',
      th_warm: 'Charcoal',
      th_crystal: 'Crystal',
      th_alabaster: 'Alabaster',
      pet_on: 'Pet: On',
      pet_off: 'Pet: Off',
      badge_standalone: 'Standalone',
      lay_dock: 'Canvas Dock',
      lay_split: 'Studio Split',
      lay_focus: 'Dialogue',
      vp_desktop: 'Desktop',
      vp_tablet: 'Tablet',
      vp_mobile: 'Mobile',
      cmd_search: 'Commands',
      btn_export: 'Export',
      drawer_title: 'Design Flow & Brief',
      tree_artboards: 'Artboards & Variants',
      ab_v1_name: 'Home · Editorial Paper v1',
      ab_v2_name: 'Darkroom Minimal v2',
      chat_user_1: 'Design a restrained, high-craft landing page for a podcast audio studio with a darkroom variant for comparison.',
      brief_title: 'Design Brief · Confirm Direction',
      brief_palette: 'Project Tokens · Accent & Tone',
      pal_cobalt: 'Cobalt Paper',
      pal_teal: 'Mineral Teal',
      pal_signal: 'Signal Orange',
      pal_mono: 'Pure Mono',
      brief_direction: 'Aesthetic Posture (Anti AI-slop)',
      dir_editorial: 'Swiss Editorial',
      dir_hardware: 'Precision Audio',
      dir_minimal: 'High-Contrast',
      brief_variants: 'Parallel Variants',
      brief_skip: 'Fast mode next time',
      brief_confirm: 'Generate 2 Artboards',
      phase_summary: '2 variants built · CDP auto-fixed 1 overflow',
      step_1: '① Retrieved SuperDesign layout rules into tokens.json',
      step_2: '② Generated Home v1 & Darkroom v2 (React + Tailwind)',
      step_3: '③ Offscreen CDP visual audit: fixed CTA wrap overflow, 0 errors',
      sec_title: '⚠ L2 Sandbox Guard · Approval Required',
      sec_desc: 'A third-party Skill requested installing a package inside the managed Python runtime:',
      sec_deny: 'Deny & Fallback',
      sec_allow: 'Allow Once',
      rail_title: 'Artboard Previews',
      onboard_tip: 'Exploring offline demo stage · Click any element to edit, connect an AI key when ready to generate',
      onboard_btn: 'Connect AI (2 steps)',
      btn_interact: 'Interact',
      btn_history: 'History',
      interact_hint: 'Interact Mode · Esc to Design',
      fl_ai: 'AI Edit Here',
      fl_text: 'Edit Text',
      fl_code: 'Code',
      inline_ai_ph: 'Instruct AI to modify this element, press Enter...',
      btn_run: 'Run',
      snap_title: 'Snapshot Filmstrip · Home v1 (Content-Addressed)',
      snap_restore: 'Restore',
      opt_router: 'Tiered Model Router & HA Telemetry',
      opt_fallback: 'Failover Standby',
      opt_left: 'left this mo.',
      opt_ctx: 'Session Context',
      composer_ph: 'Describe a UI, paste a full PRD, or click ⤢ to expand into the 760px writing editor...',
      pill_drawer: 'History',
      cdp_auto: 'CDP Audit',
      tab_style: 'Style',
      tab_tokens: 'Tokens',
      tab_code: 'Code',
      insp_target: 'Selected Node',
      dyn_title: '⚡ Dynamic Expression Node',
      dyn_btn: 'Delegate to AI Patch',
      prop_text: 'Text',
      prop_color: 'Text Color',
      prop_bg: 'Fill',
      insp_typo: 'Typography & Box',
      prop_size: 'Font Size',
      prop_radius: 'Radius',
      prop_pad: 'Padding',
      insp_sync: 'Source Sync',
      sync_ast: 'Deterministic AST Patch',
      tokens_desc: 'Edits sync live across all Artboards and carry over when switching Design Skills.',
      tok_accent: 'Brand Accent',
      tok_radius: 'Global Radius',
      code_clean_note: '* Preview-only source locators are stripped 100% cleanly on code export.',
      exp_ed_title: 'Expanded Long-Prompt / PRD Editor',
      exp_ed_tpl: 'Insert Sample PRD',
      exp_ed_hint: 'Drop multiple reference screenshots or .md / .txt specs directly here',
      exp_ed_fold: 'Fold into Attachment Chip',
      exp_ed_send: 'Send to SuperDesign',
      setup_title: 'Connect Your AI Model in 2 Steps',
      setup_step1: 'Step 1 · Choose Provider or Compatible Proxy',
      setup_step2: 'Step 2 · Paste API Key (encrypted via Keychain / DPAPI)',
      btn_test: 'Test Connection',
      btn_start_design: 'Save & Start Designing',
      skill_modal_title: 'Skill Hub · Switch Design Skill & Marketplace',
      skill_bundled: 'Bundled Offline Design Skills',
      skill_inherit: 'Carry over Project Tokens on switch',
      skill_market: 'Online Registry (Fast Mirror: skillhub.cn)',
      skill_import: 'Import ZIP / GitHub',
      btn_done: 'Done',
      exp_title: 'Unified Export Center · Home v1',
    }
  };

  const SAMPLE_LONG_PRD = `# Kino Audio Studio 官网改版 PRD（完整需求）

## 1. 目标用户与调性
- 目标群体：独立播客主理人、播客剪辑师、声音设计师。
- 视觉调性：克制精密的瑞士编辑排版 + 专业硬件仪器秩序感；拒绝千篇一律的紫蓝渐变、避免浮夸 3D 球体。
- 同时交付两套变体：v1 温暖纸感日间版（用于品牌官网首发），v2 暗房低眩光版（面向深夜混音用户）。

## 2. 首屏结构与信息层级
1. 顶部极简导航：Brand Mark + 3 个核心入口（工作流 / 音频引擎 / 定价）。
2. Hero 区域：
   - 版本徽章（Studio Release 2.4 · 无损多轨实时剪辑）
   - 极具力量感的一句话主标 + 两行克制价值说明
   - 主次双按钮（免费下载桌面端 + 听一段母带对比）
3. 交互式声学规格 Tabs：支持切换「声学指标 / 多轨延迟 / 导出规格」，下方双栏卡片展示动态响度指标（-16.0 LUFS）与实时延迟（0.8 ms）。

## 3. 验收与导出约束
- 所有数值统一采用等宽数字 tabular-nums；
- 移动端 390px 视口不可出现横向滚动条与按钮文字折行溢出；
- 完成后经 Figma 官方 MCP 输出带 Auto Layout 的可编辑画框。`;

  const state = {
    lang: 'zh',
    theme: 'obsidian',
    layout: 'dock', // 'dock' | 'split' | 'focus'
    zoom: 0.85,
    panX: 30,
    panY: 20,
    spaceDown: false,
    dragging: false,
    dragStartX: 0,
    dragStartY: 0,
    selectedEl: null,
    cdpAuditOn: true,
    figmaQuotaLeft: 14,
    forkCount: 0,
    activeExportPane: 'figma',
    companionVisible: true,
    companionSpecies: 'swift', // 'swift' | 'cat'
    companionMood: 'idle', // 'idle' | 'listening' | 'working' | 'happy'
    attachments: [],
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  let toastTimer = null;
  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  // =========================================================================
  // Hand-Crafted 16x16 Crisp Pixel Companions (Fly Swift & Studio Cat)
  // =========================================================================
  function renderCompanionSprite() {
    const { companionSpecies: sp, companionMood: mood } = state;
    const isWorking = mood === 'working';
    const isListening = mood === 'listening';
    const isHappy = mood === 'happy';
    const isIdle = mood === 'idle';

    let svg = '';
    if (sp === 'swift') {
      // Cute 16x16 Pixel Fly Swift (Fly-UI mascot) perched cleanly on top border
      svg = `<svg class="companion-sprite" viewBox="0 0 16 16" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">
        <!-- Crest & Head (Indigo/Cobalt feathers) -->
        <rect x="6" y="2" width="3" height="1" fill="#60A5FA"/>
        <rect x="5" y="3" width="6" height="2" fill="#3B82F6"/>
        <rect x="4" y="5" width="8" height="4" fill="#2563EB"/>
        <!-- White Belly / Cheek -->
        <rect x="6" y="7" width="5" height="5" fill="#F4F4F5"/>
        <!-- Wing -->
        <rect x="2" y="${isWorking ? 5 : 7}" width="4" height="4" fill="#1D4ED8"/>
        <rect x="1" y="${isWorking ? 4 : 8}" width="2" height="2" fill="#60A5FA"/>
        <!-- Beak (Warm Amber) -->
        <rect x="12" y="6" width="2" height="2" fill="#F59E0B"/>
        <!-- Tail -->
        <rect x="2" y="11" width="3" height="2" fill="#1E40AF"/>
        <!-- Body Bottom -->
        <rect x="4" y="9" width="7" height="4" fill="#2563EB"/>
        <rect x="6" y="9" width="4" height="4" fill="#F4F4F5"/>
        <!-- Perched tiny feet hugging the rim -->
        <rect x="6" y="13" width="1" height="2" fill="#F59E0B"/>
        <rect x="9" y="13" width="1" height="2" fill="#F59E0B"/>
        <!-- Eyes / Goggles by state -->
        ${isWorking
          ? `<rect x="7" y="5" width="4" height="2" fill="#06B6D4"/><rect x="8" y="5" width="1" height="1" fill="#FFFFFF"/><rect x="10" y="5" width="1" height="1" fill="#FFFFFF"/>`
          : isIdle
          ? `<rect x="8" y="6" width="2" height="1" fill="#0F172A"/>`
          : `<rect x="8" y="5" width="2" height="2" fill="#0F172A"/><rect x="8" y="5" width="1" height="1" fill="#FFFFFF"/>`
        }
        ${isHappy ? `<rect x="12" y="2" width="1" height="2" fill="#10B981"/><rect x="13" y="3" width="1" height="1" fill="#10B981"/><rect x="14" y="1" width="1" height="2" fill="#10B981"/>` : ''}
        ${isIdle ? `<rect x="13" y="2" width="2" height="1" fill="#94A3B8" opacity="0.7"/><rect x="13" y="3" width="1" height="1" fill="#94A3B8" opacity="0.5"/>` : ''}
      </svg>`;
    } else {
      // Cute 16x16 Pixel Studio Cat (Prism Purple/Charcoal) perched on top border
      svg = `<svg class="companion-sprite" viewBox="0 0 16 16" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">
        <!-- Ears -->
        <rect x="3" y="2" width="2" height="2" fill="#8B5CF6"/>
        <rect x="10" y="2" width="2" height="2" fill="#8B5CF6"/>
        <rect x="4" y="3" width="1" height="1" fill="#F472B6"/>
        <rect x="10" y="3" width="1" height="1" fill="#F472B6"/>
        <!-- Head & Body -->
        <rect x="3" y="4" width="9" height="5" fill="#7C3AED"/>
        <rect x="4" y="9" width="8" height="4" fill="#6D28D9"/>
        <rect x="6" y="10" width="4" height="3" fill="#EDE9FE"/>
        <!-- Tail -->
        <rect x="12" y="${isWorking ? 7 : 9}" width="2" height="3" fill="#8B5CF6"/>
        <rect x="13" y="${isWorking ? 6 : 8}" width="2" height="2" fill="#A78BFA"/>
        <!-- Paws hugging rim -->
        <rect x="5" y="13" width="2" height="2" fill="#EDE9FE"/>
        <rect x="9" y="13" width="2" height="2" fill="#EDE9FE"/>
        <!-- Eyes / Goggles -->
        ${isWorking
          ? `<rect x="4" y="6" width="7" height="2" fill="#06B6D4"/><rect x="5" y="6" width="1" height="1" fill="#FFFFFF"/><rect x="9" y="6" width="1" height="1" fill="#FFFFFF"/>`
          : isIdle
          ? `<rect x="5" y="6" width="2" height="1" fill="#1E1B4B"/><rect x="9" y="6" width="2" height="1" fill="#1E1B4B"/>`
          : `<rect x="5" y="5" width="2" height="2" fill="#FEF08A"/><rect x="9" y="5" width="2" height="2" fill="#FEF08A"/><rect x="5" y="5" width="1" height="1" fill="#1E1B4B"/><rect x="9" y="5" width="1" height="1" fill="#1E1B4B"/>`
        }
        ${isHappy ? `<rect x="13" y="2" width="1" height="2" fill="#10B981"/><rect x="14" y="1" width="1" height="2" fill="#10B981"/>` : ''}
      </svg>`;
    }

    $('#companionSvgSlot').innerHTML = svg;
    const perch = $('#companionPerch');
    perch.classList.remove('state-working', 'state-happy');
    if (isWorking) perch.classList.add('state-working');
    if (isHappy) perch.classList.add('state-happy');
  }

  let bubbleTimer = null;
  function setCompanionMood(mood, text, autoRevertMs = 0) {
    state.companionMood = mood;
    renderCompanionSprite();
    const b = $('#companionBubble');
    if (text) {
      b.textContent = text;
      b.classList.add('visible');
      clearTimeout(bubbleTimer);
      if (autoRevertMs > 0) {
        bubbleTimer = setTimeout(() => {
          b.classList.remove('visible');
          if (state.companionMood === mood) {
            state.companionMood = 'idle';
            renderCompanionSprite();
          }
        }, autoRevertMs);
      }
    } else {
      b.classList.remove('visible');
    }
  }

  // =========================================================================
  // 3-Layout Seamless Switching (Zero Canvas Reload)
  // =========================================================================
  function setLayout(mode) {
    state.layout = mode;
    const wb = $('#workbench');
    wb.setAttribute('data-layout', mode);
    $$('[data-layout-mode]').forEach((b) => b.classList.toggle('active', b.dataset.layoutMode === mode));

    const composer = $('#composerHost');
    const leftPanel = $('#leftPanel');

    if (mode === 'dock') {
      // Mount Prismatic Composer directly inside workbench so it floats centered at bottom
      wb.appendChild(composer);
      leftPanel.classList.add('drawer-closed');
      wb.classList.remove('drawer-open');
      $('#toggleLeftBtn').classList.remove('active');
    } else if (mode === 'split') {
      // Mount Prismatic Composer cleanly inside Left Sidebar footer
      $('#sidebarComposerSlot').appendChild(composer);
      leftPanel.classList.remove('drawer-closed');
      wb.classList.remove('drawer-open');
      $('#toggleLeftBtn').classList.add('active');
    } else if (mode === 'focus') {
      // Mount Prismatic Composer inside Wide Centered Dialogue Stage
      $('#sidebarComposerSlot').appendChild(composer);
      leftPanel.classList.remove('drawer-closed');
      wb.classList.remove('drawer-open');
      $('#toggleLeftBtn').classList.add('active');
      clearSelection(true);
    }

    if (mode !== 'focus') {
      setTimeout(fitStage, 220);
    }
  }

  // =========================================================================
  // Attachment Chips & Long-Prompt Auto-Grow / Folding
  // =========================================================================
  function renderAttachments() {
    const wrap = $('#attachmentChips');
    wrap.innerHTML = state.attachments.map((a, idx) =>
      `<span class="attach-chip" data-open-attach="${idx}">${a.icon} ${a.label} <button class="chip-del" data-del-attach="${idx}">✕</button></span>`
    ).join('');
  }

  function addPrdChip(content) {
    const len = content.length;
    state.attachments.push({
      icon: '📄',
      label: state.lang === 'zh' ? `粘贴 PRD · ${len.toLocaleString()} 字` : `Pasted PRD · ${len.toLocaleString()} chars`,
      content,
    });
    renderAttachments();
    setCompanionMood('happy', state.lang === 'zh' ? `已折叠 ${len} 字长需求为芯片，点击芯片可随时展开精编` : `Folded ${len} chars into chip`, 2800);
  }

  function autoGrowTextarea(el) {
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`;
  }

  // =========================================================================
  // Theme, i18n, Stage Fit
  // =========================================================================
  function applyLang(lang) {
    state.lang = lang;
    const dict = I18N[lang];
    $$('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (dict[k]) el.textContent = dict[k];
    });
    $$('[data-i18n-placeholder]').forEach((el) => {
      const k = el.getAttribute('data-i18n-placeholder');
      if (dict[k]) el.setAttribute('placeholder', dict[k]);
    });
    $('#langToggle').textContent = lang === 'zh' ? 'EN / 中文' : '中文 / EN';
    const petSpan = $('#companionToggleBtn span');
    if (petSpan) petSpan.textContent = state.companionVisible ? dict.pet_on : dict.pet_off;
  }

  function setTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    $$('[data-set-theme]').forEach((b) => b.classList.toggle('active', b.dataset.setTheme === theme));
  }

  function renderTransform() {
    $('#stageWorld').style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
    $('#zoomResetBtn').textContent = `${Math.round(state.zoom * 100)}%`;
  }

  function fitStage() {
    const vp = $('#stageViewport').getBoundingClientRect();
    if (vp.width < 100) return;
    const minX = 64;
    const maxX = 1266;
    const contentW = maxX - minX;
    // Reserve breathing room for bottom floating Prismatic Composer + attachment chip + pixel companion in Dock mode
    const bottomReserve = state.layout === 'dock' ? 204 : 32;
    const availH = Math.max(300, vp.height - bottomReserve);
    const scaleW = (vp.width - 56) / contentW;
    const scaleH = (availH - 40) / 560;
    const scale = Math.min(0.92, Math.max(0.45, Math.min(scaleW, scaleH)));
    state.zoom = Number(scale.toFixed(2));
    state.panX = Math.round((vp.width - contentW * state.zoom) / 2 - minX * state.zoom);
    state.panY = Math.max(12, Math.round((availH - 540 * state.zoom) / 2) - 18);
    renderTransform();
    if (state.selectedEl) positionFloatingBar(state.selectedEl);
  }

  // =========================================================================
  // Modals & Scenarios
  // =========================================================================
  function closeAllModals() {
    $$('.modal-backdrop').forEach((m) => m.classList.remove('open'));
  }

  function openModal(id) {
    closeAllModals();
    const m = $('#' + id);
    if (m) m.classList.add('open');
  }

  function openExpandedPrdEditor(prefill) {
    const ta = $('#expandedTextarea');
    ta.value = prefill !== undefined ? prefill : ($('#composerInput').value || SAMPLE_LONG_PRD);
    $('#expandedCharCount').textContent = `${ta.value.length.toLocaleString()} 字`;
    openModal('expandedComposerModal');
    setTimeout(() => ta.focus(), 50);
  }

  function activateScenario(name) {
    $$('[data-scenario]').forEach((b) => b.classList.toggle('active', b.dataset.scenario === name));
    closeAllModals();
    $('#onboardingStrip').classList.remove('visible');
    $('#securityCard').style.display = 'none';
    $('#opticalPopover').classList.remove('open');

    if (name === 'workbench') {
      setLayout('dock');
      clearSelection(true);
      setTimeout(fitStage, 230);
    } else if (name === 'designflow') {
      setLayout('split');
      $('#securityCard').style.display = 'flex';
      $('#cdpCapsule').classList.add('open');
      $('#flowFeed').scrollTop = $('#flowFeed').scrollHeight;
      showToast(state.lang === 'zh' ? '已切至三栏分屏并展示 Design Brief / CDP 自检 / L2 安全授权' : 'Switched to Studio Split showing Brief, CDP & L2 Guard');
    } else if (name === 'prd') {
      openExpandedPrdEditor(SAMPLE_LONG_PRD);
    } else if (name === 'skillhub') {
      openModal('skillModal');
    } else if (name === 'export') {
      openModal('exportModal');
    }
  }

  // =========================================================================
  // Element Selection & Inspector
  // =========================================================================
  function rgbToHex(rgb) {
    if (!rgb || rgb === 'transparent' || rgb === 'rgba(0, 0, 0, 0)') return null;
    const m = rgb.match(/\d+/g);
    if (!m || m.length < 3) return null;
    return '#' + m.slice(0, 3).map((x) => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  function positionFloatingBar(el) {
    const bar = $('#floatingBar');
    const world = $('#stageWorld');
    if (!el) { bar.classList.remove('visible'); return; }
    const worldRect = world.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const x = (elRect.left - worldRect.left) / state.zoom;
    const y = (elRect.top - worldRect.top) / state.zoom - 38;
    bar.style.left = `${Math.max(0, x)}px`;
    bar.style.top = `${Math.max(0, y)}px`;
    bar.classList.add('visible');
  }

  function renderCodePreview(loc, text) {
    const [file, lineStr] = loc.split(':');
    const targetLine = parseInt(lineStr, 10) || 38;
    $('#codeFileName').textContent = `src/components/${file}`;
    const snippet = [
      { ln: targetLine - 2, code: `export function HeroSection() {` },
      { ln: targetLine - 1, code: `  return (` },
      { ln: targetLine, code: `    <button className="btn-primary">${(text || '...').slice(0, 26)}</button>`, hl: true },
      { ln: targetLine + 1, code: `  );` },
      { ln: targetLine + 2, code: `}` },
    ];
    $('#codeViewer').innerHTML = snippet
      .map((s) => `<div class="code-line ${s.hl ? 'hl' : ''}"><span class="code-ln">${s.ln}</span><span>${s.code.replace(/</g, '&lt;')}</span></div>`)
      .join('');
  }

  function selectElement(el) {
    clearSelection(false);
    state.selectedEl = el;
    el.classList.add('fly-selected');

    const loc = el.getAttribute('data-fly-loc') || 'Hero.tsx:38:8';
    const kind = el.getAttribute('data-el-kind') || 'text';
    const textNode = el.querySelector('.editable-text') || el;
    const cs = getComputedStyle(el);

    $('#floatLocTag').textContent = loc.split(':').slice(0, 2).join(':');
    $('#inspLocBadge').textContent = loc;
    $('#rightPanel').classList.remove('collapsed');
    $('#workbench').classList.add('inspector-open');
    $('#toggleRightBtn').classList.add('active');

    const isDynamic = kind === 'dynamic';
    $('#dynamicGuard').style.display = isDynamic ? 'flex' : 'none';
    if (isDynamic) {
      const expr = el.getAttribute('data-expr') || '{expr}';
      $('#dynamicExprText').textContent = state.lang === 'zh'
        ? `此节点绑定了动态代码 ${expr}，已锁定静态直改以防破坏逻辑。`
        : `Bound to ${expr}. Static overwrite locked to preserve code logic.`;
    }

    $('#propText').value = textNode.textContent.trim();
    $('#propText').disabled = isDynamic;

    const fgHex = rgbToHex(cs.color) || '#FFFFFF';
    const bgHex = rgbToHex(cs.backgroundColor);
    $('#propColorPicker').value = fgHex;
    $('#propColorHex').value = fgHex;
    $('#propBgHex').value = bgHex || 'transparent';
    if (bgHex) $('#propBgPicker').value = bgHex;

    $('#propFontSize').value = Math.round(parseFloat(cs.fontSize) || 13);
    $('#propRadius').value = Math.round(parseFloat(cs.borderRadius) || 0);
    $('#propPadding').value = Math.round(parseFloat(cs.paddingTop) || 0);

    renderCodePreview(loc, textNode.textContent.trim());
    positionFloatingBar(el);
  }

  function clearSelection(hidePanel = false) {
    if (state.selectedEl) {
      state.selectedEl.classList.remove('fly-selected');
      state.selectedEl = null;
    }
    $('#floatingBar').classList.remove('visible');
    $('#inlineAiBox').classList.remove('open');
    if (hidePanel) {
      $('#rightPanel').classList.add('collapsed');
      $('#workbench').classList.remove('inspector-open');
      $('#toggleRightBtn').classList.remove('active');
    }
  }

  function updateProjectAccent(hex) {
    document.documentElement.style.setProperty('--proj-accent', hex);
    $('#tokAccentPicker').value = hex;
    $('#tokAccentHex').value = hex;
    $('#briefAccentHex').textContent = hex;
    $$('#briefPalettes .palette-opt').forEach((b) => b.classList.toggle('active', b.dataset.briefColor === hex));
  }

  function forkArtboard(sourceId) {
    const src = $('#' + sourceId);
    if (!src) return;
    state.forkCount += 1;
    const newId = `ab-fork-${state.forkCount}`;
    const clone = src.cloneNode(true);
    clone.id = newId;
    clone.classList.remove('interact-mode');
    $$('.fly-selected', clone).forEach((n) => n.classList.remove('fly-selected'));

    const offsetLeft = 64 + (state.forkCount - 1) * 642;
    const offsetTop = 620;
    clone.style.left = `${offsetLeft}px`;
    clone.style.top = `${offsetTop}px`;

    $('.artboard-meta', clone).innerHTML = `<span>Fork 变体 #${state.forkCount}</span><span class="artboard-origin">↳ 来自 ${sourceId === 'ab-v1' ? '首页 v1' : '变体 v2'}</span><span class="artboard-dim tabular">560 × 500</span>`;
    $$('[data-toggle-interact]', clone).forEach((b) => (b.dataset.toggleInteract = newId));
    $$('[data-open-history]', clone).forEach((b) => (b.dataset.openHistory = newId));
    $$('[data-fork-ab]', clone).forEach((b) => (b.dataset.forkAb = newId));
    $('#stageWorld').appendChild(clone);

    const item = document.createElement('div');
    item.className = 'tree-item tree-indent';
    item.innerHTML = `<span class="tree-item-left"><span style="opacity:.55">↳</span><span>Fork 变体 #${state.forkCount}</span></span><span class="tree-meta">Variant</span>`;
    $('#artboardTreeList').appendChild(item);
    $('#artboardCount').textContent = String($$('.artboard-node').length);

    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('class', 'lineage-path');
    p.setAttribute('d', `M 340 560 C 340 592, ${offsetLeft + 260} 588, ${offsetLeft + 260} 620`);
    $('#lineageSvg').appendChild(p);
    setCompanionMood('happy', `已为你 Fork 变体 #${state.forkCount} 并排对比！`, 2600);
  }

  // Trigger simulated AI run with full Prismatic + Companion feedback
  function triggerAiRun(promptText) {
    if (!promptText && state.attachments.length === 0) return;
    const summary = promptText || state.attachments.map((a) => a.label).join(' + ');
    const u = document.createElement('div');
    u.className = 'msg-user';
    u.textContent = summary.length > 160 ? summary.slice(0, 160) + ' ...' : summary;
    $('#flowFeed').appendChild(u);
    $('#composerInput').value = '';
    autoGrowTextarea($('#composerInput'));
    state.attachments = [];
    renderAttachments();

    $('#prismShell').classList.add('generating');
    setCompanionMood('working', state.lang === 'zh' ? '正在调度 SuperDesign 并执行 CDP 视觉自检...' : 'Running SuperDesign & CDP visual audit...');

    setTimeout(() => {
      $('#prismShell').classList.remove('generating');
      const p = document.createElement('div');
      p.className = 'phase-capsule';
      p.innerHTML = `<div class="phase-head"><div class="phase-head-left"><span class="status-dot"></span><span class="phase-title">已完成设计迭代并保存自动快照 · CDP 自检 0 报错</span></div><span class="phase-badge">VERIFIED</span></div>`;
      $('#flowFeed').appendChild(p);
      $('#flowFeed').scrollTop = $('#flowFeed').scrollHeight;
      setCompanionMood('happy', state.lang === 'zh' ? '画板更新完成，CDP 视觉自检全部通过 ✓' : 'Artboards updated · CDP visual audit passed ✓', 3200);
    }, 1500);
  }

  // =========================================================================
  // Event Bindings
  // =========================================================================
  function bindEvents() {
    // Harness controls
    $$('[data-scenario]').forEach((btn) => btn.addEventListener('click', () => activateScenario(btn.dataset.scenario)));
    $$('[data-set-theme]').forEach((btn) => btn.addEventListener('click', () => setTheme(btn.dataset.setTheme)));
    $('#langToggle').addEventListener('click', () => applyLang(state.lang === 'zh' ? 'en' : 'zh'));
    $('#companionToggleBtn').addEventListener('click', () => {
      state.companionVisible = !state.companionVisible;
      $('#companionPerch').classList.toggle('hidden', !state.companionVisible);
      applyLang(state.lang);
      showToast(state.companionVisible ? '已开启像素伴侣 Studio Companion' : '已隐藏像素伴侣（纯享无打扰）');
    });
    $('#hideHarnessBtn').addEventListener('click', () => {
      $('#protoHarness').classList.add('hidden');
      $('#appShell').classList.add('full-height');
      $('#restoreHarnessBtn').classList.add('visible');
    });
    $('#restoreHarnessBtn').addEventListener('click', () => {
      $('#protoHarness').classList.remove('hidden');
      $('#appShell').classList.remove('full-height');
      $('#restoreHarnessBtn').classList.remove('visible');
    });

    // 3-Layout Switcher
    $$('[data-layout-mode]').forEach((b) => b.addEventListener('click', () => setLayout(b.dataset.layoutMode)));

    // Resizable Split Sidebar Drag
    const resizer = $('#splitResizer');
    let resizing = false;
    resizer.addEventListener('mousedown', () => {
      resizing = true;
      resizer.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
    });
    window.addEventListener('mousemove', (e) => {
      if (!resizing) return;
      const w = Math.min(560, Math.max(300, e.clientX));
      document.documentElement.style.setProperty('--split-left-w', `${w}px`);
    });
    window.addEventListener('mouseup', () => {
      if (resizing) {
        resizing = false;
        resizer.classList.remove('dragging');
        document.body.style.cursor = '';
        fitStage();
      }
    });

    // Focus Rail Jump Back to Canvas Dock
    $$('[data-jump-ab]').forEach((c) => c.addEventListener('click', () => {
      setLayout('dock');
      showToast('已切回 Canvas Dock 并居中画板');
    }));

    // Left Drawer Toggle
    function toggleLeftDrawer() {
      const closed = $('#leftPanel').classList.toggle('drawer-closed');
      $('#workbench').classList.toggle('drawer-open', state.layout === 'dock' && !closed);
      $('#toggleLeftBtn').classList.toggle('active', !closed);
      if (state.layout === 'split') setTimeout(fitStage, 180);
    }
    $('#toggleLeftBtn').addEventListener('click', toggleLeftDrawer);
    $('#openDrawerPill').addEventListener('click', toggleLeftDrawer);
    $('#closeDrawerBtn').addEventListener('click', () => {
      $('#leftPanel').classList.add('drawer-closed');
      $('#workbench').classList.remove('drawer-open');
      $('#toggleLeftBtn').classList.remove('active');
    });

    // Right Inspector Toggle
    $('#toggleRightBtn').addEventListener('click', () => {
      const collapsed = $('#rightPanel').classList.toggle('collapsed');
      $('#workbench').classList.toggle('inspector-open', !collapsed);
      $('#toggleRightBtn').classList.toggle('active', !collapsed);
      if (state.layout !== 'focus') setTimeout(fitStage, 220);
    });

    $('#skillCapsuleBtn').addEventListener('click', () => openModal('skillModal'));
    $('#openExportBtn').addEventListener('click', () => openModal('exportModal'));
    $('#openSetupBtn').addEventListener('click', () => openModal('setupModal'));
    $('#stripConnectBtn').addEventListener('click', () => openModal('setupModal'));
    $('#cmdkTrigger').addEventListener('click', () => { openModal('cmdkModal'); setTimeout(() => $('#cmdkInput').focus(), 40); });
    $('#zoomResetBtn').addEventListener('click', fitStage);

    // Pixel Companion Click Interaction (Switch Swift <-> Cat)
    $('#companionPerch').addEventListener('click', () => {
      state.companionSpecies = state.companionSpecies === 'swift' ? 'cat' : 'swift';
      const label = state.companionSpecies === 'swift'
        ? '切换到像素小雨燕 Fly Swift！点右上 ⤢ 可写超长 PRD'
        : '切换到像素工作室小猫！选中画板元素我也会帮你盯梢';
      setCompanionMood('happy', label, 3000);
    });

    // Prismatic Composer Focus / Typing / Auto-Grow / Long-Paste Folding
    const ta = $('#composerInput');
    ta.addEventListener('focus', () => {
      if (state.companionMood === 'idle') setCompanionMood('listening', '');
    });
    ta.addEventListener('blur', () => {
      if (state.companionMood === 'listening') setCompanionMood('idle', '');
    });
    ta.addEventListener('input', () => {
      autoGrowTextarea(ta);
      if (ta.value.length > 500) {
        addPrdChip(ta.value);
        ta.value = '';
        autoGrowTextarea(ta);
      }
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        triggerAiRun(ta.value.trim());
      }
    });

    $('#simLongPrdBtn').addEventListener('click', () => addPrdChip(SAMPLE_LONG_PRD));
    $('#expandComposerBtn').addEventListener('click', () => openExpandedPrdEditor(ta.value || SAMPLE_LONG_PRD));

    $('#attachmentChips').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-attach]');
      if (del) {
        state.attachments.splice(Number(del.dataset.delAttach), 1);
        renderAttachments();
        return;
      }
      const openChip = e.target.closest('[data-open-attach]');
      if (openChip) {
        const item = state.attachments[Number(openChip.dataset.openAttach)];
        if (item) openExpandedPrdEditor(item.content);
      }
    });

    // Expanded 760px PRD Editor Actions
    const expTa = $('#expandedTextarea');
    expTa.addEventListener('input', () => {
      $('#expandedCharCount').textContent = `${expTa.value.length.toLocaleString()} 字`;
    });
    $('#insertPrdTemplateBtn').addEventListener('click', () => {
      expTa.value = SAMPLE_LONG_PRD;
      $('#expandedCharCount').textContent = `${expTa.value.length.toLocaleString()} 字`;
    });
    $('#foldToChipBtn').addEventListener('click', () => {
      if (expTa.value.trim()) addPrdChip(expTa.value.trim());
      closeAllModals();
    });
    $('#expandedSendBtn').addEventListener('click', () => {
      const content = expTa.value.trim();
      closeAllModals();
      triggerAiRun(content);
    });

    $('#sendChatBtn').addEventListener('click', () => triggerAiRun(ta.value.trim()));

    // Viewport switch
    $$('[data-vp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('[data-vp]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const map = { desktop: 560, tablet: 440, mobile: 340 };
        const dim = { desktop: '560 × 500', tablet: '440 × 520', mobile: '340 × 560' };
        const w = map[btn.dataset.vp];
        $$('.artboard-frame').forEach((f) => (f.style.width = `${w}px`));
        $$('[data-dim-label]').forEach((d) => (d.textContent = dim[btn.dataset.vp]));
        const second = $('#ab-v2');
        if (second) second.style.left = `${64 + w + 82}px`;
        $('#lineagePathMain').setAttribute('d', `M ${64 + w} 140 C ${64 + w + 41} 140, ${64 + w + 41} 140, ${64 + w + 82} 140`);
        if (state.selectedEl) setTimeout(() => positionFloatingBar(state.selectedEl), 210);
      });
    });

    // Infinite Canvas Pan & Zoom
    const vp = $('#stageViewport');
    vp.addEventListener('wheel', (e) => {
      if (e.target.closest('.artboard-node.interact-mode')) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.06 : 0.94;
      state.zoom = Math.min(1.8, Math.max(0.45, state.zoom * factor));
      renderTransform();
    }, { passive: false });

    vp.addEventListener('mousedown', (e) => {
      const isStageBg = e.target === vp || e.target === $('#stageWorld') || e.target.closest('.lineage-svg');
      if (state.spaceDown || isStageBg) {
        if (isStageBg && !state.spaceDown) clearSelection(false);
        state.dragging = true;
        state.dragStartX = e.clientX - state.panX;
        state.dragStartY = e.clientY - state.panY;
        vp.classList.add('panning');
      }
    });
    window.addEventListener('mousemove', (e) => {
      if (!state.dragging) return;
      state.panX = e.clientX - state.dragStartX;
      state.panY = e.clientY - state.dragStartY;
      renderTransform();
    });
    window.addEventListener('mouseup', () => {
      state.dragging = false;
      vp.classList.remove('panning');
    });

    // Stage Clicks (Design Mode vs Interact Mode + Artboard Toolbar)
    vp.addEventListener('click', (e) => {
      const interactBtn = e.target.closest('[data-toggle-interact]');
      if (interactBtn) {
        const ab = $('#' + interactBtn.dataset.toggleInteract);
        const entering = !ab.classList.contains('interact-mode');
        $$('.artboard-node').forEach((n) => n.classList.remove('interact-mode'));
        $$('[data-toggle-interact]').forEach((b) => b.classList.remove('live-active'));
        if (entering) {
          ab.classList.add('interact-mode');
          interactBtn.classList.add('live-active');
          clearSelection(false);
          showToast('已进入 Interact Mode：可真实点击内部 Tab 与按钮（按 Esc 返回）');
        }
        return;
      }
      if (e.target.closest('[data-open-history]')) { $('#snapshotFilmstrip').classList.toggle('open'); return; }
      const forkBtn = e.target.closest('[data-fork-ab]');
      if (forkBtn) { forkArtboard(forkBtn.dataset.forkAb); return; }

      const interactAb = e.target.closest('.artboard-node.interact-mode');
      if (interactAb) {
        const tab = e.target.closest('.demo-tab');
        if (tab) {
          $$('.demo-tab', tab.closest('[data-interactive-tabs]')).forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          const idx = Number(tab.dataset.tabTarget);
          const vA = $('[data-tab-val-a]', interactAb);
          const vB = $('[data-tab-val-b]', interactAb);
          if (vA) vA.textContent = ['-16.0 LUFS', '0.6 ms', '24-bit WAV'][idx];
          if (vB) vB.textContent = ['0.8 ms', '128 轨并发', '96 kHz'][idx];
        }
        return;
      }

      const target = e.target.closest('[data-fly-loc]');
      if (target) {
        e.stopPropagation();
        selectElement(target);
      }
    });

    // Floating Bar & Inspector
    $('#floatAiBtn').addEventListener('click', () => {
      $('#inlineAiBox').classList.toggle('open');
      if ($('#inlineAiBox').classList.contains('open')) $('#inlineAiInput').focus();
    });
    $('#floatEditTextBtn').addEventListener('click', () => { switchInspTab('style'); $('#propText').focus(); $('#propText').select(); });
    $('#floatCodeBtn').addEventListener('click', () => switchInspTab('code'));

    function runInlineAi() {
      const prompt = $('#inlineAiInput').value.trim();
      if (!prompt || !state.selectedEl) return;
      const node = state.selectedEl.querySelector('.editable-text') || state.selectedEl;
      if (state.selectedEl.getAttribute('data-el-kind') !== 'dynamic') {
        node.textContent = prompt.slice(0, 16);
      }
      $('#inlineAiInput').value = '';
      $('#inlineAiBox').classList.remove('open');
      selectElement(state.selectedEl);
      setCompanionMood('happy', `已就地改写 ${state.selectedEl.dataset.flyLoc} ✓`, 2400);
    }
    $('#inlineAiRun').addEventListener('click', runInlineAi);
    $('#inlineAiInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') runInlineAi(); });

    function switchInspTab(tab) {
      $$('[data-insp-tab]').forEach((b) => b.classList.toggle('active', b.dataset.inspTab === tab));
      $('#inspTabStyle').style.display = tab === 'style' ? 'flex' : 'none';
      $('#inspTabTokens').style.display = tab === 'tokens' ? 'flex' : 'none';
      $('#inspTabCode').style.display = tab === 'code' ? 'flex' : 'none';
    }
    $$('[data-insp-tab]').forEach((b) => b.addEventListener('click', () => switchInspTab(b.dataset.inspTab)));

    $('#propText').addEventListener('input', (e) => {
      if (!state.selectedEl) return;
      const node = state.selectedEl.querySelector('.editable-text') || state.selectedEl;
      node.textContent = e.target.value;
      renderCodePreview(state.selectedEl.dataset.flyLoc, e.target.value);
    });
    $('#propColorPicker').addEventListener('input', (e) => { if (state.selectedEl) { state.selectedEl.style.color = e.target.value; $('#propColorHex').value = e.target.value.toUpperCase(); } });
    $('#propBgPicker').addEventListener('input', (e) => { if (state.selectedEl) { state.selectedEl.style.background = e.target.value; $('#propBgHex').value = e.target.value.toUpperCase(); } });
    $('#propFontSize').addEventListener('input', (e) => { if (state.selectedEl) { state.selectedEl.style.fontSize = `${e.target.value}px`; positionFloatingBar(state.selectedEl); } });
    $('#propRadius').addEventListener('input', (e) => { if (state.selectedEl) state.selectedEl.style.borderRadius = `${e.target.value}px`; });
    $('#propPadding').addEventListener('input', (e) => { if (state.selectedEl) { state.selectedEl.style.padding = `${e.target.value}px`; positionFloatingBar(state.selectedEl); } });
    $('#dynamicDelegateAiBtn').addEventListener('click', () => { $('#inlineAiBox').classList.add('open'); $('#inlineAiInput').focus(); });

    $('#tokAccentPicker').addEventListener('input', (e) => updateProjectAccent(e.target.value.toUpperCase()));
    $('#tokAccentHex').addEventListener('change', (e) => updateProjectAccent(e.target.value));
    $('#tokRadiusRange').addEventListener('input', (e) => document.documentElement.style.setProperty('--proj-radius', `${e.target.value}px`));
    $$('[data-quick-token]').forEach((b) => b.addEventListener('click', () => updateProjectAccent(b.dataset.quickToken)));

    // Brief Card
    $$('#briefPalettes .palette-opt').forEach((b) => b.addEventListener('click', () => updateProjectAccent(b.dataset.briefColor)));
    $$('#briefDirections .style-chip').forEach((c) => c.addEventListener('click', () => { $$('#briefDirections .style-chip').forEach((x) => x.classList.remove('active')); c.classList.add('active'); }));
    $$('[data-vc]').forEach((b) => b.addEventListener('click', () => {
      $$('[data-vc]').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      $('#applyBriefBtn').textContent = state.lang === 'zh' ? `按推荐生成 ${b.dataset.vc} 个画板` : `Generate ${b.dataset.vc} Artboard(s)`;
    }));
    $('#applyBriefBtn').addEventListener('click', () => triggerAiRun('按 Design Brief 重新生成变体并执行 CDP 视觉自检'));

    $('#cdpCapsuleHead').addEventListener('click', () => $('#cdpCapsule').classList.toggle('open'));
    $('#secAllowBtn').addEventListener('click', () => { $('#securityCard').style.display = 'none'; showToast('已授权本次沙箱脚本执行'); });
    $('#secDenyBtn').addEventListener('click', () => { $('#securityCard').style.display = 'none'; showToast('已拒绝外网装包，自动切换内置 TypeScript BM25 兜底'); });

    // Optical Telemetry Popover
    $('#statusMicrobar').addEventListener('click', (e) => { e.stopPropagation(); $('#opticalPopover').classList.toggle('open'); });
    document.addEventListener('click', (e) => { if (!e.target.closest('#opticalPopover') && !e.target.closest('#statusMicrobar')) $('#opticalPopover').classList.remove('open'); });

    $('#toggleFastBtn').addEventListener('click', () => {
      state.cdpAuditOn = !state.cdpAuditOn;
      showToast(state.cdpAuditOn ? 'CDP 视觉自检已开启（1 轮自愈）' : 'CDP 视觉自检已关闭（极速省 Token）');
    });

    // Snapshot Filmstrip
    $('#closeFilmstripBtn').addEventListener('click', () => $('#snapshotFilmstrip').classList.remove('open'));
    $$('[data-snap-restore]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      $$('.snap-card').forEach((c) => c.classList.remove('active'));
      b.closest('.snap-card').classList.add('active');
      showToast(`已秒级回滚至快照 ${b.dataset.snapRestore.toUpperCase()}`);
    }));
    $$('[data-snap-fork]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); forkArtboard('ab-v1'); }));

    // Modals & Providers & Skills & Export
    $$('[data-close-modal]').forEach((b) => b.addEventListener('click', closeAllModals));
    $$('.modal-backdrop').forEach((bg) => bg.addEventListener('click', (e) => { if (e.target === bg) closeAllModals(); }));
    $$('#providerTiles .select-tile').forEach((t) => t.addEventListener('click', () => { $$('#providerTiles .select-tile').forEach((x) => x.classList.remove('active')); t.classList.add('active'); }));
    $('#testConnBtn').addEventListener('click', () => { $('#setupTestStatus').innerHTML = `<span style="color:var(--status-live);font-weight:600;">✓ 连通成功 · TTFT 0.31s · 已支持视觉多模态自检</span>`; });
    $('#saveConnBtn').addEventListener('click', () => { closeAllModals(); showToast('模型凭证已加密保存'); });

    $$('[data-pick-skill]').forEach((t) => t.addEventListener('click', () => {
      $$('[data-pick-skill]').forEach((x) => { x.classList.remove('active'); const tg = $('.tag', x); if (tg) { tg.className = 'tag'; tg.textContent = '已预置'; } });
      t.classList.add('active');
      const tg = $('.tag', t); if (tg) { tg.className = 'tag live'; tg.textContent = '已激活'; }
      $('#activeSkillName').textContent = t.dataset.pickSkill;
      showToast(`已切换设计流基底至 ${t.dataset.pickSkill}（继承 Project Tokens）`);
    }));
    $$('.market-install-btn').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); b.textContent = '已安装 ✓'; b.style.color = 'var(--status-live)'; showToast('已从 skillhub.cn 高速镜像安装完成'); }));

    const expBtnLabel = { figma: '发送到 Figma 画布 (Code to Canvas)', png: '通过 CDP 导出 2x 高清 PNG', svg: '一键复制离线 SVG 矢量', code: '导出干净 Vite + React 工程 (.zip)' };
    $$('[data-exp-pane]').forEach((t) => t.addEventListener('click', () => {
      state.activeExportPane = t.dataset.expPane;
      $$('[data-exp-pane]').forEach((x) => x.classList.remove('active'));
      t.classList.add('active');
      $('#expPaneFigma').style.display = state.activeExportPane === 'figma' ? 'flex' : 'none';
      $('#expPanePng').style.display = state.activeExportPane === 'png' ? 'flex' : 'none';
      $('#expPaneSvg').style.display = state.activeExportPane === 'svg' ? 'flex' : 'none';
      $('#expPaneCode').style.display = state.activeExportPane === 'code' ? 'flex' : 'none';
      $('#runExportBtn').textContent = expBtnLabel[state.activeExportPane];
    }));
    $('#runExportBtn').addEventListener('click', () => {
      if (state.activeExportPane === 'figma' && state.figmaQuotaLeft > 0) {
        state.figmaQuotaLeft -= 1;
        $('#figmaQuotaText').textContent = `${state.figmaQuotaLeft} / 20 剩余`;
        $('#figmaQuotaBar').style.width = `${(state.figmaQuotaLeft / 20) * 100}%`;
        showToast('✓ 已调用 Figma 官方 MCP 输出可编辑图层');
      } else {
        showToast(`✓ 已执行：${expBtnLabel[state.activeExportPane]}`);
      }
      closeAllModals();
    });

    // Cmd+K actions
    $$('[data-cmd]').forEach((c) => c.addEventListener('click', () => {
      const cmd = c.dataset.cmd;
      closeAllModals();
      if (cmd === 'expand-prd') openExpandedPrdEditor();
      if (cmd === 'lay-dock') setLayout('dock');
      if (cmd === 'lay-split') setLayout('split');
      if (cmd === 'lay-focus') setLayout('focus');
      if (cmd === 'toggle-pet') $('#companionToggleBtn').click();
      if (cmd === 'skill') openModal('skillModal');
      if (cmd === 'export') openModal('exportModal');
    }));

    // Shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
        state.spaceDown = true;
        $('#stageViewport').classList.add('panning');
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        openExpandedPrdEditor();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openModal('cmdkModal');
        setTimeout(() => $('#cmdkInput').focus(), 40);
      } else if ((e.metaKey || e.ctrlKey) && e.key === '1') {
        e.preventDefault(); setLayout('dock');
      } else if ((e.metaKey || e.ctrlKey) && e.key === '2') {
        e.preventDefault(); setLayout('split');
      } else if ((e.metaKey || e.ctrlKey) && e.key === '3') {
        e.preventDefault(); setLayout('focus');
      } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault(); fitStage();
      } else if (e.key === 'Escape') {
        closeAllModals();
        $('#opticalPopover').classList.remove('open');
        const interact = $('.artboard-node.interact-mode');
        if (interact) {
          interact.classList.remove('interact-mode');
          $$('[data-toggle-interact]').forEach((b) => b.classList.remove('live-active'));
          return;
        }
        clearSelection(false);
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') { state.spaceDown = false; if (!state.dragging) $('#stageViewport').classList.remove('panning'); }
    });
  }

  // =========================================================================
  // Pointer-Tracked Prismatic Rim Light (Zero idle rAF, 100% reactive to cursor)
  // =========================================================================
  function bindPointerTrackedPrism() {
    let rafId = 0;
    let lastX = 0;
    let lastY = 0;

    function updateSurface(el, clientX, clientY) {
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const cx = rect.width / 2;
      const cy = rect.height / 2;

      // Distance from pointer to nearest point on box border (0 when inside)
      const dx = Math.max(rect.left - clientX, 0, clientX - rect.right);
      const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom);
      const dist = Math.hypot(dx, dy);
      const reach = 220;
      const prox = Math.max(0, 1 - dist / reach);

      el.style.setProperty('--prism-prox', prox.toFixed(3));
      if (prox > 0) {
        el.style.setProperty('--mx', `${x.toFixed(1)}px`);
        el.style.setProperty('--my', `${y.toFixed(1)}px`);
        const angle = Math.atan2(y - cy, x - cx) * (180 / Math.PI) + 90;
        el.style.setProperty('--prism-angle', `${angle.toFixed(1)}deg`);
      }
    }

    function flush() {
      rafId = 0;
      updateSurface($('#prismShell'), lastX, lastY);
      const modal = $('#expandedComposerModal');
      if (modal && modal.classList.contains('open')) {
        updateSurface($('.prism-modal-wrap', modal), lastX, lastY);
      }
    }

    window.addEventListener('pointermove', (e) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (!rafId) rafId = requestAnimationFrame(flush);
    }, { passive: true });

    document.addEventListener('pointerleave', () => {
      const shell = $('#prismShell');
      if (shell) shell.style.setProperty('--prism-prox', '0');
    });
  }

  // Boot into spacious Canvas Dock with Prismatic Composer & Pixel Companion
  bindEvents();
  bindPointerTrackedPrism();
  applyLang('zh');
  setTheme('obsidian');
  renderCompanionSprite();
  setLayout('dock');
  requestAnimationFrame(() => {
    fitStage();
    setTimeout(fitStage, 180);
  });
})();
