# 原生直连 CDP 离屏复用池、纯净观测协议与双阶段 Visual Self-Heal 架构

为在零外部浏览器自动化依赖（无 Playwright / Puppeteer）的前提下稳定支撑多倍率高清截屏、计算样式采集与 **Visual Audit** / **Visual Self-Heal** 闭环，并防止误报与回归破坏已有作品，我们决定：

1. **离屏静默复用池与纯净观测协议**：
   - 在主进程构建基于 Electron 原生 `webContents.debugger` 的 **CDP Engine**，维护按需创建、空闲 TTL 自动销毁的单隐藏宿主复用池（`show: false`、`skipTaskbar: true`，挂接独立内存临时 `Session Partition`），仅放行本地 **Preview Engine** 环回地址（`127.0.0.1`），并在取消或退出时确保调试器与窗口句柄 100% 释放；
   - **Preview Engine** 提供只读纯净观测模式：跳过 `flyPreviewBridge` 的选中高亮与交互覆盖 UI，但保留内存插桩的 `data-fly-loc`（**Source Locator**），保证截屏零视觉干扰同时支持按节点精准裁切与缺陷定位。
2. **统一标准逻辑视口与防误报确定性检测**：
   - **Canvas Stage** 预览视口（`VIEWPORT_SPECS`）现已与离屏观测（`CDP_VIEWPORT_SPECS`）统一采用 `desktop: 1280×800`、`tablet: 768×1024`、`mobile: 390×844` 标准逻辑视口（默认 `desktop`），消除画板实时预览与离屏观测间的响应式断点割裂；整页截屏设安全高度封顶（直调导出 `12000px`，送入 `vision` **Model Slot** 的审查图采用 `1x` 且高度封顶 `4000px`）；
   - 确定性采集涵盖 JS/Console/编译与 `ErrorBoundary` 异常、失败资源与裂图、非滚动容器横向溢出（`> 2px` 容差，豁免 `overflow-x: auto/scroll/hidden`）、异常截断与重叠（豁免刻意 `ellipsis` / `line-clamp`）以及白屏判定，并配 `10s` 复合就绪等待兜底。
3. **“Vision 审诊 → Architect 施治”双阶段 Visual Self-Heal 与回归自动回滚**：
   - **Visual Audit** 联合确定性诊断 JSON 与全页截图交由 `vision` **Model Slot**（未配置或冷却时由 `ModelRouter` 回退 `architect`）产出结构化审查结论，仅存在确定性硬故障或高优先级视觉缺陷时才触发自愈；多模态不可用时平滑降级为纯确定性故障修复，绝不阻断 **Design Flow**；
   - 源码改写始终由 **`architect` Model Slot** 通过受控补丁工具与 `validateArtboardPreflight` 执行，每次写盘前强制创建前置 **Snapshot**，修复后自动复检；若确定性硬故障恶化（新增异常、白屏或硬故障计数上升），自动回滚至前置 **Snapshot** 并在 **Run Trace** 以 `WARN` 明示。

## Considered Options

- **原生 `webContents.debugger` 隐藏宿主复用池（已采纳）**：零额外安装包体积、复用应用自身 Chromium 内核与本地受控网关，跨 macOS / Windows 静默无闪烁且完全受控于内存 Partition。
- **内置 Playwright / Puppeteer 或复用来自主窗口的可见 `iframe`（已放弃）**：外部自动化框架大幅增加打包体积与跨平台启动脆弱性；复用可见 `iframe` 仍会受 **Canvas Stage** 缩放平移与用户交互干扰，无法稳定实现 `1x/2x/3x` 全页与透明背景截屏。
- **直接由 `vision` Model Slot 一手看图并输出修改后源码（已放弃）**：用户常为 `vision` 槽位配置低成本或轻量多模态模型，其复杂 React/Tailwind 代码编辑稳定性远低于 `architect` 槽位，拆分为“审诊”与“施治”两段兼顾视觉准确度与代码可靠性。
- **在对话流另起平行折叠胶囊呈现自检记录（已放弃）**：与 **ADR-0007** 确立的统一 **Run Trace** 载体冲突，归并至 **Run Trace** 的 `visual_audit` 阶段与折叠区块可保持单一可观测真相源。

## Consequences

- **Preview Engine** 需新增无桥接 UI 的纯净观测路径，并确保 `app-runtime` React `ErrorBoundary` 崩溃与 Vite 编译错在无桥接 UI 时仍能通过 DOM 标记或 `console.error` 被 **CDP Engine** 准确捕获。
- **Design Flow** 需在 `AppPreferences` 新增 `cdpAuditMaxRounds`（`0–3`，默认 `1`）并消费 `cdpAuditEnabled`；单张 **Artboard** 手动 **Visual Audit** 与按需触发的 **Visual Self-Heal** 均纳入统一项目级运行锁与取消机制，从历史 **Run Trace** 触发修复时先基于最新磁盘源码复核；**Run Trace** 仅持久化紧凑结构化体检摘要（不落盘大体积 PNG `dataBase64`），并支持按 `data-fly-loc` 点击高亮定位画布元素。
- `cdp:capturePng`（显式 `loc`/`selector` 未命中时返回结构化错误，不静默回退整页）与 `cdp:inspectComputedStyles` 的原生底层能力在 Phase 5A 完备交付并经离线单测 + 实机 CDP E2E 双轨验证，Phase 5B 的统一导出中心（PNG / 离线 SVG）可直接复用而无需重构离屏观测层。
