# Fly-UI 架构与产品设计文档（Architecture & Product Design）

> **文档状态**：V1.1 定稿（系统架构 + UI 设计系统 + 原型 V2 完全同步版）  
> **定位**：面向普通用户、设计师与开发者的 Local-first 桌面级 **Design Skill Studio**  
> **目标平台**：macOS & Windows（Electron 跨平台桌面端）  
> **配套规范**：领域词汇表 [GLOSSARY.md](../GLOSSARY.md) · UI 设计系统 [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) · 架构决策 [ADR 0001](./adr/0001-headless-primitives-over-styled-ui-kit.md) / [ADR 0002](./adr/0002-multi-layout-workbench-and-chromatic-isolation.md) / [ADR 0003](./adr/0003-filesystem-source-of-truth-with-sqlite-index.md) / [ADR 0004](./adr/0004-thin-native-llm-adapters-and-staged-agent-runtime.md) / [ADR 0005](./adr/0005-unified-loopback-preview-gateway-and-cas-snapshots.md) / [ADR 0006](./adr/0006-zero-pollution-preview-instrumentation-and-format-preserving-ast-patching.md) / [ADR 0007](./adr/0007-observable-run-trace-thinking-isolation-and-idle-timeout.md) / [ADR 0008](./adr/0008-native-cdp-offscreen-observer-and-two-stage-visual-self-heal.md) · 高保真原型 [design-prototype/index.html](./design-prototype/index.html)

---

## 1. 产品愿景与核心原则

### 1.1 问题背景与核心价值
当前社区涌现了大量高质量的 AI 设计 Skill（如 `ui-ux-pro-max`、`SuperDesign`、`Frontend Design` 等），它们以 `SKILL.md` + 知识库 + 脚本的形式沉淀了专业的设计系统方法论与防 AI-slop 约束。但普通用户直接使用存在三大门槛：
1. **指令黑盒**：需要终端/IDE 环境，且不同 Skill 的触发词、中间文档（如 `MASTER.md`、`design-system.md`、`replica_html_template`）与步骤完全不同；
2. **缺乏可视化闭环**：命令行看不到多版本设计稿对比，无法直接点选微调最后 10% 的文案/配色/间距细节；
3. **交付链路割裂**：从 AI 生成的代码到高清设计图（PNG/SVG）、可编辑 Figma 图层以及干净可运行的代码工程之间缺乏一站式出口。

**Fly-UI** 的核心定位不是再造一个重度矢量画图工具，而是打造一个 **把任意设计 Skill 自动/可视化编排成“零指令、可切换基底、所见即所得”设计流水线的本地桌面工作台**。

### 1.2 四大核心架构原则
1. **开箱即用（Zero-Setup Out of the Box）**：安装包预置主流设计流与高频前端预览底座，复用内置 Node.js 与按需静默托管的便携 Python，终端用户无需配置命令行、Node 或 Python 环境。
2. **基底可切换（Skill-Agnostic & Switchable）**：不绑死单一 Skill 思路；通用支持标准 `SKILL.md` 与 `skillhub.cn` / `ClawHub` / `GitHub` 自由导入，通过统一项目元数据与 `tokens.json` 支持项目中途无缝切换设计流基底。
3. **可配置与高可用（Configurable & High Availability）**：Local-first 本地数据主权；分层模型路由与多 Key 主备容灾；无感自动快照与变体 Fork 树；CDP 视觉自检自愈；防裂图资产管线；原生 MCP 宿主扩展能力。
4. **源码单一事实来源（Code-as-Truth）**：画布渲染即真实产物代码；通过预览期零污染插桩与 AST 精准 Patch 实现可视化直改双向同步，导出工程零垃圾代码。

### 1.3 版本边界（V1 vs V2）

| 能力维度 | V1（MVP 完整闭环） | V2（进阶扩展） |
| :--- | :--- | :--- |
| **桌面壳与画布** | Electron + 隔离 `iframe` 无限多画板画布 + 离屏 `WebContentsView` 直连 CDP 引擎；多端视口、变体 Fork、历史快照回滚 | 类 `ego lite` 的独立“参考网页协作浏览器 Space”（保留登录态逛参考站、一键采集视觉风格与截图） |
| **Skill 生态** | 通用 `SKILL.md` 加载器；开箱预置 `ui-ux-pro-max` / `Frontend Design` / `SuperDesign` 及可视化预设；`skillhub.cn`（默认）/ `ClawHub` / `GitHub` / 本地导入 | 团队/社区自定义可视化预设（Preset Manifest）导入导出与一键分享 |
| **AI 执行引擎** | 内置 BYOK Agent Runtime、分层模型路由与主备容灾、设计简报确认卡、可开关的 1 轮 CDP 视觉自检自愈 | 桥接本机外部 CLI Coding Agent（Claude Code / OpenClaw / Codex）作为可选执行后端 |
| **预览与编辑** | 静态 HTML/Tailwind/SVG 毫秒直出；React/Vite 多文件工程内置秒开预览；新建导出 & 挂载本地代码仓双模式；高频属性 AST 双向直改 + 局部框选指派 AI | Vue / Svelte / Next.js 等更多框架专属深度模板与预览增强 |
| **导出与 MCP** | CDP 多倍率 PNG / 离线 SVG / 干净代码工程；内置 MCP Client，开箱集成 Figma 官方远程 MCP（OAuth + Code-to-Canvas / Write-to-Canvas），支持挂载任意本地/自定义 MCP | 官方配套免限流本地 Figma Bridge 插件打包一键分发 |

---

## 2. 系统总体架构

### 2.1 Electron 进程模型与模块全景

```mermaid
flowchart TB
  subgraph Renderer["Renderer Process (React 19 + TS + Tailwind + Radix UI + Zustand)"]
    Workbench["三布局工作台 UI (Canvas Dock / Studio Split / Dialogue Focus) & 四套冷暖 App Theme / i18n"]
    CanvasUI["无限多画板 Canvas Stage (CSS Transform + Design/Interact 模式 + Snapshot 胶片条)"]
    IframePool["隔离预览 iframe 池 (带 DOM 点选、就地浮条与高亮层)"]
    ComposerUI["三态弹性 Prismatic Composer (指针跟随 1.5px 棱镜流光 / 760px PRD 编辑器 / Studio Companion)"]
    Inspector["右侧三标签检查器 (样式 / Project Tokens / 源码定位)"]
    ChatFlow["零指令设计流 (Design Brief 确认卡 / CDP 自检折叠胶囊 / L2 授权卡)"]
    SkillStoreUI["Skill 中心 & 统一导出 / MCP / 模型配置中心"]
  end

  subgraph Preload["Preload Bridge (contextIsolation: true)"]
    TypedIPC["强类型 IPC API (window.flyApi)"]
  end

  subgraph Main["Main Process (Node.js 内核调度层)"]
    AgentRuntime["内置 Agent Runtime (ReAct 工具循环)"]
    ModelRouter["分层模型路由器 & 主备熔断容灾"]
    SkillEngine["Skill 注册表 / SKILL.md 解析 / Preset 编排器"]
    SandboxExec["分级安全沙箱 & 便携运行时托管 (Node / 便携 Python / TS BM25 兜底)"]
    PreviewMgr["分层预览服务管理器 (Static HTTP / esbuild-Vite Dev Server / 插桩插件)"]
    AstSync["AST 源码双向同步引擎 (Code-Canvas Sync)"]
    CDPEngine["离屏 WebContentsView + 原生直连 CDP 引擎 (截屏/诊断/自检)"]
    MCPHost["MCP-Native 宿主 (Streamable HTTP + stdio + OAuth PKCE)"]
    SnapshotStore["本地快照仓 (.fly-ui/ 内容寻址) & 资产本地化管线"]
    SecurityStore["SQLite/JSON 配置 + safeStorage 系统级密钥库"]
  end

  subgraph External["外部生态与本机文件系统"]
    LLM["LLM APIs (Anthropic / OpenAI / Gemini / 中转 / Ollama)"]
    Registries["skillhub.cn / ClawHub / GitHub"]
    FigmaMCP["Figma 官方远程 MCP / 本地桥接 MCP / 其他 MCP"]
    WorkspaceFS["用户项目目录 / 挂载的本地代码仓库"]
  end

  Renderer <--> Preload
  Preload <--> Main

  IframePool -.->|"本地受控 HTTP (127.0.0.1)"| PreviewMgr
  AgentRuntime --> ModelRouter --> LLM
  AgentRuntime --> SkillEngine --> SandboxExec
  AgentRuntime --> CDPEngine
  AgentRuntime --> MCPHost --> FigmaMCP
  SkillEngine <--> Registries
  PreviewMgr <--> WorkspaceFS
  AstSync <--> WorkspaceFS
  SnapshotStore <--> WorkspaceFS
```

### 2.2 混合双引擎渲染架构（避开 Electron 原生视图层级坑）
Electron 原生 `WebContentsView` 属于操作系统级原生视图，永远叠加在 HTML DOM 之上。若直接用多个 `WebContentsView` 渲染无限画布上的多张缩放画板，会导致缩放卡顿、浮层弹窗被遮挡、框选高亮错位。因此 Fly-UI 采用 **混合双引擎设计**：

1. **交互画布引擎（Renderer 隔离 `iframe` 池）**：
   - 无限画布负责平滑双指缩放/拖拽平移、变体树连线、多端视口框和顶部快捷工具栏；
   - 每张画板通过本地受控 Preview Server（`http://127.0.0.1:<port>/artboard/<id>/`）加载在沙箱 `iframe` 中，并注入极轻量的 `fly-inspector-bridge.js`（仅用于悬停高亮、点击回传 `data-fly-loc` 坐标与样式快照，导出时绝不包含）；
   - 优势：与主 UI 同属 Chromium 内核，支持 60fps CSS Transform 缩放、任意弹窗/右键菜单无穿模覆盖、多画板同屏实时对比。
2. **主进程直连 CDP 观测与出图引擎（吸收 `ego lite` 理念）**：
   - 在主进程维护一个可复用的 **离屏隔离 `WebContentsView` 池（独立 `Session Partition`）**，通过 Electron 原生 `webContents.debugger.attach('1.3')` 直接收发 **CDP（Chrome DevTools Protocol）** 指令，彻底抛弃笨重的 Playwright / Puppeteer；
   - 职责包括：
     - **像素级高清导出**：通过 `Emulation.setDeviceMetricsOverride` + `Page.captureScreenshot` 精确输出 1x/2x/3x 全页长图或指定节点 PNG；
     - **AI 视觉自检闭环**：通过 `Runtime.consoleAPICalled`、`Log.entryAdded` 与批量 JS 注入（检查文本截断、横向溢出、零宽高元素、裂图）+ 全页截图，将真实视觉反馈送回多模态模型；
     - **V2 演进预留**：隔离 Partition 与直连 CDP 底座可直接复用于 V2 的“参考网页协作浏览器 Space”。

### 2.3 IPC 通信契约规划
所有 Renderer ↔ Main 通信均经由 `preload` 暴露强类型契约，禁用 `nodeIntegration`，按领域划分为 8 组信道：

| 信道命名空间 | 核心职责 | 典型事件 / 方法 |
| :--- | :--- | :--- |
| `project:*` | 项目与挂载仓生命周期 | `create`、`open`、`mountRepo`、`listRecent`、`getMeta`、`updateTokens`、`pickDirectory` |
| `skill:*` | Skill 管理与市场拉取 | `listInstalled`、`switchActive`、`searchHub`、`install`、`importLocal`、`update`、`uninstall`、`pickImportSource` |
| `agent:*` | 设计流编排、可观测思考流与视觉自检 | `startBrief`、`confirmBrief`、`sendPrompt`、`retryRun`、`cancelRun`、`resolvePermission`、`getSession`、`runVisualAudit`、`runVisualSelfHeal`、`onStreamEvent`（推送阶段/思考流/简报/视觉自检/切备/L2 审批/进度） |
| `canvas:*` | 画板、预览与双向同步 | `listArtboards`、`forkVariant`、`rollbackSnapshot`、`patchElement`、`restoreSource`、`readSourceContext`、`selectAreaForAI`、`updatePosition` |
| `cdp:*` | 离屏 CDP 观测与自检 | `capturePng`、`runVisualAudit`、`inspectComputedStyles`、`getDiagnostics` |
| `mcp:*` | MCP 宿主与 OAuth 授权 | `listServers`、`addServer`、`connectFigmaOAuth`、`callTool`、`getFigmaQuotaHint` |
| `export:*` | 多格式统一导出 | `toPng`、`toSvg`、`toFigmaMcp`、`toProjectZip`、`writeBackToRepo` |
| `settings:*` | 模型路由、密钥与偏好 | `getConfig`、`saveModelRoute`、`deleteModelRoute`、`setSecret`、`hasSecret`、`testConnection`（live 探测）、`setLocale`、`setTheme`、`setPreferences` |

---

## 3. 多 Skill 生态与去指令化设计流引擎

### 3.1 通用标准 Skill 包规范
Fly-UI 原生兼容 `Agent Skills` / `ClawHub` / `SkillHub` 开放目录规范：

```text
<skill-slug>/
├── SKILL.md            # 必需：YAML Frontmatter (name, description, triggers) + Markdown 指令正文
├── preset.flyui.json   # 可选：Fly-UI 可视化预设清单（内置或用户自定义，用于映射图形控件）
├── data/               # 可选：CSV/JSON 知识库（如 ui-ux-pro-max 的色板/字体/样式表）
├── references/         # 可选：Markdown 技术规范与参考文档
└── scripts/            # 可选：本地辅助检索或生成脚本（Python / Node）
```

### 3.2 去指令化编排：通用外壳 + Preset Adapter（可视化预设）
普通用户面对原生 Skill 时，根本不知道该输入什么命令或什么时候确认 Design System。Fly-UI 在 Agent Runtime 与 UI 之间引入 **Design Flow Orchestrator（设计流编排器）**：

1. **任意第三方新 Skill（无 `preset.flyui.json`）**：
   - 系统自动解析 `SKILL.md`，通过统一系统编排 Prompt 隐藏所有终端指令与触发词；
   - 自动驱动统一的 **三段式零指令流程**：需求理解与风格简报确认 → 产物生成与沙箱渲染 → 可选 CDP 视觉自检。
2. **三大开箱预置设计流（附带原生 `preset.flyui.json`）**：
   - **`ui-ux-pro-max` Preset**：自动在阶段一调用其 BM25 检索能力（托管便携 Python 或内置 TS BM25 兜底），将生成的 `MASTER.md` 解析渲染为**可点击微调的色板/字体/风格确认卡**，确认后再写入页面级覆写与代码。
   - **`Frontend Design` Preset**：将 `SKILL.md` 中的美学方向承诺（防 AI-slop：粗野主义、编辑杂志风、复古未来等）与紧凑 Token 计划外化为**可视化美学方向胶囊选择器 + Token 卡片**，并在生成阶段强制挂载无障碍对比度与响应式自检规则。
   - **`SuperDesign` Preset**：当处于“挂载已有代码仓”模式时，自动先分析项目上下文生成 `.superdesign/design-system.md` 与结构模板，并将多变体探索能力映射为画布上的 **1~3 联画板并行生成与 Fork 对比按钮**。

```typescript
/** Fly-UI 可视化预设清单接口（可选附加于任意标准 Skill） */
export interface SkillPresetManifest {
  id: string;
  skillSlug: string;
  displayName: { zh: string; en: string };
  summary: { zh: string; en: string };
  /** 阶段一简报卡片中暴露给普通用户的可视化快捷选项 */
  quickControls?: Array<{
    key: string;
    label: { zh: string; en: string };
    type: 'select' | 'chips' | 'color-palette' | 'variant-count';
    options?: Array<{ value: string; label: { zh: string; en: string } }>;
    defaultValue: unknown;
  }>;
  /** 将 Skill 自身产出的设计系统文件映射到标准 tokens.json 的解析器标识 */
  designSystemBridge?: {
    sourceFileGlob: string; // 如 "design-system/**/MASTER.md" 或 ".superdesign/design-system.md"
    parser: 'markdown-tokens' | 'css-vars' | 'json';
  };
  /** 当自带脚本依赖缺失时的内置降级器 */
  fallbackCapabilities?: Array<'ts-bm25-csv-search'>;
  /** 开源协议与署名元数据 */
  attribution: {
    upstreamRepo: string;
    license: string;
    bundledVersion: string;
  };
}
```

### 3.3 离线预置与高速在线市场
- **开箱离线可用**：安装包 `resources/skills/` 下合规预置 `ui-ux-pro-max`、`Frontend Design`、`SuperDesign` 的初始快照与 `LICENSE` 声明，无网首启即可直接体验切换。
- **在线 Skill 中心**：内置数据源抽象 `SkillRegistryProvider`，默认优先配置国内高速镜像 **`skillhub.cn`**（`https://api.skillhub.cn`），设置中可一键切换或并存 `ClawHub`、`GitHub Raw/Archive URL` 与本地 `.zip`/文件夹导入，支持版本检查与一键热更新。

### 3.4 跨 Skill 切换与设计令牌继承（`tokens.json` 桥接）
当用户在同一项目中途从 Skill A 切换为 Skill B 时：
1. 项目根目录下的 `.fly-ui/tokens.json` 保存标准化的 W3C Design Tokens 精简子集（品牌色、语义色、字体族、字阶、圆角、阴影、间距基准）；
2. 切换新 Skill 后，Orchestrator 自动将当前的 `tokens.json` + 选中画板的精简 DOM 结构/视觉截图作为上下文注入新 Skill 的初始 Prompt；
3. 顶部或简报卡提供一键 **“沿用当前品牌规范 / 重置为新设计流默认风格”** 开关，确保换基底不丢失项目视觉一致性。

---

## 4. 内置 Agent Runtime 与高可用模型路由

### 4.1 零指令三段式执行时序

```mermaid
sequenceDiagram
  actor User as 用户 (UI 工作台)
  participant Orch as Design Flow Orchestrator
  participant Router as 分层模型路由 (主/备容灾)
  participant Skill as Skill 沙箱 & 知识检索
  participant Preview as 分层预览沙箱
  participant CDP as 离屏 CDP 引擎

  User->>Orch: 输入自然语言描述 (+ 可选参考图 / 极速模式开关)
  Orch->>Skill: 加载当前 SKILL.md + 读取项目 tokens.json
  alt 需要执行本地检索脚本 (如 ui-ux-pro-max)
    Skill-->>Orch: 返回检索出的配色/字体/布局建议 (脚本异常则自动 TS 兜底)
  end

  alt 未开启“极速直出”
    Orch->>Router: 请求生成结构化 Design Brief & Tokens 草案 (architect 模型)
    Router-->>Orch: 返回 JSON 简报 (色板/字体/风格/变体数)
    Orch-->>User: 渲染可视化 Design System 确认卡
    User->>Orch: 微调色板或点击“确认并生成”
  end

  Orch->>Snapshot: 自动保存当前画板前置快照
  Orch->>Router: 并行/顺序生成 1~3 个画板源码 (architect 模型)
  Router-->>Orch: 流式写入文件 & 更新 tokens.json
  Orch->>Preview: 触发零构建加载 / Vite 热更新并展示画板

  opt 开启 CDP 视觉自检 (默认 1 轮)
    Orch->>CDP: 在离屏 WebContentsView 加载画板
    CDP-->>Orch: 返回全页 PNG 截图 + Console 错误 + 布局溢出诊断 JSON
    Orch->>Router: 多模态视觉自检与问题定位 (vision 模型)
    alt 发现白屏/报错/明显截断或对比度故障
      Router-->>Orch: 生成精准修复 Patch
      Orch->>Preview: 应用修复并刷新画板 (向用户折叠展示“已自动修复 2 项视觉问题”)
    end
  end
  Orch-->>User: 画板就绪，可点选直改 / 框选指派 AI / 导出
```

### 4.2 分层模型路由与高可用容灾
为了平衡生成质量、响应速度与 Token 成本，Model Router 将模型按**角色槽位（Role Slots）**配置，而非全局死绑单一模型：

- **`architect`（主力构思与代码生成）**：默认绑定最强编码与美学模型（如 Claude / Gemini Pro / GPT 等）；
- **`vision`（CDP 视觉自检与参考图理解）**：支持独立指定高性价比多模态模型；
- **`fast`（简报摘要、动态节点小幅改写、Token 提取）**：可选快速低延迟模型。

**高可用容灾与过程透明策略**（详见 [ADR 0007](./adr/0007-observable-run-trace-thinking-isolation-and-idle-timeout.md)）：
1. 每个槽位支持配置 **主通道 + 1~N 条备用通道（不同 API Key 或不同 Provider / 中转 / 本地 Ollama）**；
2. 内置断路器、空闲流超时（持续收到 thinking/text/tool 分片即重置计时，防止误杀慢速推理模型）与指数退避重试：遇到 `429 Rate Limit`、`502/503/504`、SSE 流中途异常断开时自动容灾切备，保存路由配置或点击 **Run Trace** 一键重试即立即清零 60 秒冷却；
3. 全协议提取并严格隔离 **Thinking Stream**（OpenAI-compatible `reasoning_content`/`reasoning`、Anthropic `thinking_delta`、Gemini `part.thought`、Ollama `message.thinking` 及内联 `<think>`），实时演进对话流中的 **Run Trace**（16 KB 上限持久化）与顶栏全局常驻 **Run Pill** / **Prismatic Composer** 进度条 / **Canvas Stage** 脉冲骨架卡，失败采用语义红脱敏诊断（支持一键重试与复制诊断）；
4. 支持随时中断生成（`AbortController`）并自动回滚到本次运行前的干净快照，防止半截代码污染作品；默认生成 1 个高质量 **Artboard**（**Design Brief** 可调 1–3），多方案部分达标保留有效产出并显式披露缺失原因。

### 4.3 V2 外部 CLI Agent 抽象预留
核心执行入口抽象为统一接口 `IAgentExecutionProvider`：
- V1 实现：`BuiltInAgentProvider`（基于内置 BYOK Runtime + 标准 Function Calling）；
- V2 预留：`ExternalCliAgentProvider`（通过 PTY/JSON-RPC 桥接本机已安装的 Claude Code / OpenClaw / Codex，复用其订阅与上下文，依然接入 Fly-UI 的统一画布与 CDP/MCP 能力）。

---

## 5. 分层渲染沙箱与源码双向同步（Code-Canvas Sync）

### 5.1 按 Skill 产物分层自动渲染（Artifact Tier 与单域 Preview Engine）
Fly-UI 不限制 **Design Skill** 输出单一格式，由 `ArtifactDetector` 按目录特征自动判定 **Artifact Tier**（与表示安全权限边界的 **Sandbox Tier** `L0`/`L1`/`L2` 严格区分），并交由统一单端口 `127.0.0.1:<port>` 的 **Preview Engine**（[ADR 0005](./adr/0005-unified-loopback-preview-gateway-and-cas-snapshots.md)）路由调度：

| Artifact Tier | 自动识别特征 | Preview Engine 策略 | 支持交互能力 |
| :--- | :--- | :--- | :--- |
| **`static`（静态直出层）** | 单文件 `index.html`、`*.svg` | 本地静态路由直接响应并执行离线图标/矢量占位图净化与桥接注入，**`< 50ms` 毫秒级渲染**（零 Vite 唤醒开销） | 完整点选直改、框选 AI、CDP 出图、Figma MCP |
| **`app-runtime`（前端工程层）** | 存在 `src/main.tsx` / `src/App.tsx` 或 `package.json` + React/Vite 前端源码 | 懒加载单项目共享 Vite `middlewareMode` MPA 实例（挂载同一 `127.0.0.1` 网关，支持模块级 HMR），或将 **Mounted Repo** 经 `L2` 授权后的本地 Dev Server 通过环回反向代理接入同源预览；落盘时自动补齐干净的最小 Vite 脚手架以支持脱离 Fly-UI 独立构建与运行 | 完整点选直改（插桩+AST）、框选 AI、CDP 出图、Figma MCP、源码工程独立运行与导出/回写 |
| **`source-tree`（非 Web 原生层）** | 仅含 `.dart` (Flutter) / `.swift` (SwiftUI) / 纯规范 `.md` 等无 Web 入口目录 | 在 **Artboard** 内渲染结构化只读文件树与源码/文档高亮预览卡（V1 不内置移动端原生模拟器） | 源码查看、AI 对话迭代、完整工程导出 |

### 5.2 零配置前端秒开预览池 vs Mounted Repo 挂载已有代码仓
- **独立新建设计项目（`standalone` 秒开体验）**：
  - 安装包内 `resources/preview-runtime/` 预置标准轻量 React 19 + Tailwind CSS v4 + Lucide 模板底座（含 `package.json`、`vite.config.ts`、`tsconfig.json` 及内置 `AppErrorBoundary`）与预解析配置，配合共享预优化依赖缓存及显式 `resolve.alias` / `server.fs.allow`，确保任意磁盘路径下的 `app-runtime` **Artboard** 与并行 **Variant** **零联网 `npm install`、`3 秒` 内完成首帧热渲染**；落盘的每个 `app-runtime` **Artboard** 目录自动补齐干净、零污染的 `package.json`（含 `dev`/`build`/`preview`/`typecheck`）、`vite.config.ts` 与 `tsconfig.json`，并在生成与 **Direct Patch** 引用 `./assets/` 本地图片时自动同步至 `artboards/<id>/public/assets/`，脱离工作台即可直接无破图执行 `npm run typecheck` / `npm run dev` / `npm run build` / `npm run preview`；**Preview Engine** 同时捕获 JS/TSX/CSS 编译错误及 React 运行时崩溃/`window.onerror`/`unhandledrejection`，呈现统一错误覆盖层并支持一键携带错误栈转入 **Scoped Iteration** 修复。
- **挂载已有本地代码仓库（`Mounted Repo`，`mode: 'repo'`）**：
  - 挂载时零污染扫描仓内 `package.json`（框架/包管理器/脚本）与 Tailwind/CSS 变量提取为初始 `.fly-ui/tokens.json`，**禁止向业务仓库注入 Demo 模板**；
  - 所有 Fly-UI 元数据与探索期 **Artboard** 严格隔离在 `<repo>/.fly-ui/`（含 `.fly-ui/artboards/`）并引导追加到 `.gitignore`；
  - 若需启动仓库自有 Dev 脚本预览基线页面，首次执行须经过 `L2` **Permission Prompt** 审批，并通过仅放行环回地址（`127.0.0.1`/`localhost`/`[::1]`）的同源代理接入 **Canvas Stage**（Phase 5 补充可视化 Diff 审阅与业务源码回写）。

### 5.3 源码双向同步机制（零污染插桩 + AST 精准写回）

依据 [ADR 0006](./adr/0006-zero-pollution-preview-instrumentation-and-format-preserving-ast-patching.md)，Fly-UI 通过双解析器预览期内存插桩、格式无损区间 **Direct Patch** 与精准局部 **Scoped Iteration** 实现全链路零污染源码双向同步：

```mermaid
flowchart LR
  Source["磁盘真实源码 (index.html / src/**/*.tsx)"] -->|"仅预览期内存注入"| Instrument["双解析器插桩 (parse5 / Vite Babel + magic-string)"]
  Instrument -->|"附加 Source Locator (data-fly-loc=relPath:line:col)"| PreviewDOM["iframe 实时渲染 DOM"]
  PreviewDOM -->|"单点选中 / 拖拽框选 (Marquee)"| Inspector["右侧三标签检查器 / 就地 AI 指令框"]
  Inspector -->|"AST 静态/动态判定"| Branch{"是否可静态确定 AST 节点?"}
  Branch -->|"是 (静态文案 / Tailwind 类 / 内联样式 / img src)"| AstPatch["Direct Patch (magic-string + tailwind-merge, 返回 nextLoc)"]
  Branch -->|"否 (Dynamic Guard: 动态表达式 / 三元类 / 框选区域)"| AiPatch["Scoped Iteration (fast Model Slot 精准上下文补丁)"]
  AstPatch --> Source
  AiPatch --> Source
  Source -->|"导出工程 / 写回仓库 (跳过插桩)"| CleanExport["100% 零 Source Locator 干净源码"]
```

**关键实现约定**：
1. **双解析器零污染 Source Locator**：`static` HTML 在 **Preview Engine** 内存响应期由 `parse5` 注入 `index.html:<line>:<col>`；`app-runtime` 在单项目共享 Vite `flyMpaPlugin`（`enforce: 'pre'`）由 `@babel/parser` + `@babel/traverse` + `magic-string` 对 `artboardDir` 下全部 `.tsx`/`.jsx` 注入 `<relPosixPath>:<line>:<col>` 及动态特征标记；磁盘源码、**Snapshot** 与导出产物永不落盘 `data-fly-loc` 或 `.editable-text` 包装；**Mounted Repo** 外部 Dev Server 保持探索期只读基线。
2. **高频属性 Direct Patch 与 Tailwind 语义合并**：
   - 覆盖 V1 全套高频可视属性：文案、文字色、背景色、字体/字号/字重、Padding & Margin（统一/四向）、圆角、阴影预设、边框（线宽/色值）、以及 `<img>` 本地 `assets/` 换图；
   - `app-runtime` 优先通过 `tailwind-merge` 语义替换静态 `className` 冲突类（如 `bg-blue-500` → `bg-[#1E293B]`、`p-4` → `p-[20px]`）；`static` HTML 已有 Tailwind 类则语义合并 `class`，否则精准合并内联 `style="..."`；
   - 换图统一向源码写回干净相对路径 `./assets/<fileName>`，由 **Preview Engine** 在 `/artboard/<projectId>/<artboardId>/assets/<fileName>` 同源映射到项目资产目录，无缝对接 Phase 5B 离线源码包导出。
3. **Dynamic Guard 与 `.map()` 列表规则**：AST 检测到节点文案含 `{expr}` 或 `className` 为三元/模板字符串/`clsx` 表达式时触发 **Dynamic Guard**，锁定对应高危直改入口并支持一键转入 **Scoped Iteration**；对于 `.map()` 循环体内的列表模板节点，锁定动态数据文案但允许直改静态共享样式类（同时提示“将同步应用到全部列表项”）。
4. **字节级防抖无损 Undo/Redo 与 HMR `nextLoc` 重绑**：主进程 **Direct Patch** 返回修改前后精确文件状态及更新后的 **`nextLoc`**；连续拖拽/输入经 400–600ms 防抖合并为单步 `Undo/Redo`（字节级还原原始源码如 `bg-blue-500`，不刷爆 **Snapshot** 胶片条）；`app-runtime` 写盘触发 Vite HMR 后预览桥自动清理临时乐观样式并按 `nextLoc` 重新吸附选框。
5. **框选与 Scoped Iteration 精准上下文改写**：支持工具切换（`M`）或 `Shift` + 画框内拖拽拉出局部蓝框选区（Marquee），收集命中顶层节点集合并按需走 **`fast` Model Slot**（未配置时回退 `architect`），仅注入命中文件精确行段上下文与 **Project Tokens**，优先通过精准局部补丁工具 `patch_artboard_source` 改写（复杂跨行重构可受控回退单文件合并更新），写盘前自动留存不可变前置 **Snapshot**。
6. **三标签真实检查器**：`Style` 覆盖全套高频属性与 **Dynamic Guard**；`Tokens` 开放结构化 **Project Tokens**（6 组语义色、字体/字号、圆角、阴影）并实时同步写盘 `.fly-ui/tokens.json` 与 `src/index.css`；`Code` 通过只读 IPC 展示真实磁盘源码并精准高亮起止行范围（不内置重型在线编辑器）。

---

## 6. CDP 视觉自检、防裂图管线与 MCP-Native 全链路输出

### 6.1 原生直连 CDP 引擎与双阶段 Visual Self-Heal 闭环
依据 [ADR 0008](./adr/0008-native-cdp-offscreen-observer-and-two-stage-visual-self-heal.md)，主进程 `src/main/cdp/`（`cdpHostPool.ts`、`cdpEngine.ts`、`cdpAuditScript.ts`、`cdpTypes.ts`）与 `src/main/agent/visualAuditService.ts` 在零 Playwright / Puppeteer 依赖下实现完整的离屏观测与双阶段视觉自愈闭环：
1. **单隐藏宿主复用池与 `?fly_cdp=1` 纯净观测协议**：
   - `CdpHostPool` 按需创建单个隐藏 `BrowserWindow`（`show: false`、`skipTaskbar: true`、`backgroundThrottling: false`，挂接纯内存临时 `Session Partition`），创建后即预导航 `about:blank` 完成主帧渲染进程与 DevTools AgentHost 初始化（失败立即销毁窗口防泄漏），并严格限制仅放行本地 **Preview Engine** `127.0.0.1:<port>` 环回地址；每次借用串行执行，结束时 100% `detach` 调试器并重置 `about:blank`，空闲 `45s` TTL 自动销毁宿主并在应用退出时强制 `dispose()`；
   - **Preview Engine** 在携带 `?fly_cdp=1` 时进入纯净观测模式：跳过 `flyPreviewBridge` 的选中高亮与交互覆盖 UI，但保留内存插桩的 `data-fly-loc`（**Source Locator**）与 `AppErrorBoundary`/编译错 DOM 标记，实现零视觉干扰出图与精准缺陷坐标回溯。
2. **多倍率高清截屏与严格裁切契约（`cdp:capturePng`）**：
   - 采用独立标准逻辑视口 `CDP_VIEWPORT_SPECS`（`desktop: 1280×800`、`tablet: 768×1024`、`mobile: 390×844`，默认 `desktop`），与 **Canvas Stage** 并排微缩卡片尺寸严格解耦；
   - 支持 `deviceScaleFactor: 1 | 2 | 3`（像素宽度精确对齐 `1280` / `2560` / `3840`）、RGBA 透明背景开关（`Emulation.setDefaultBackgroundColorOverride`）、安全高度封顶（直调导出 `12000px`，送入 `vision` 审诊图 `1x` / `4000px`）以及按 **Source Locator**（`data-fly-loc`）或 CSS 选择器精准裁切单组件 PNG；当显式传入的 `loc`/`selector` 未命中或渲染尺寸为零时，严格返回结构化错误 `NODE_NOT_FOUND` / `ZERO_SIZE_NODE`，绝不静默回退整页。
3. **单次批量确定性体检 + 防误报豁免（`cdp:runVisualAudit`）**：
   - 配 `10s` 复合就绪等待（遇编译/运行时错误标记立即早退），单次批量采集 6 类确定性信号：JS/Console/编译与 React `ErrorBoundary` 异常、失败资源与裂图（`img.complete && naturalWidth === 0`）、非滚动容器横向溢出（`> 2px` 容差）、非预期文本截断与严重元素重叠、零宽高关键交互元素以及白屏判定；
   - 显式豁免 `overflow-x: auto/scroll/hidden/clip` 合法滚动容器及其内部滚动后代，以及刻意 `text-overflow: ellipsis` / `-webkit-line-clamp` / `truncate` / `line-clamp-*` 文本节点，杜绝误报。
4. **“Vision 审诊 → Architect 施治”双阶段 Visual Self-Heal 与回归自动回滚**：
   - `VisualAuditService` 将确定性体检 JSON 与 `1x` 全页审查图交由 `vision` **Model Slot**（未配置/冷却时回退 `architect`）审诊；多模态模型不支持图片或暂不可用时平滑降级为纯确定性诊断修复（`visionStatus: 'degraded_no_vision'` / `'degraded_error'`），绝不阻断 **Design Flow**；
   - 源码改写始终由 **`architect` Model Slot** 通过 `patch_artboard_source`（复杂场景受控回退合并型 `write_artboard_files`）与 `validateArtboardPreflight` 施治，每次写盘前强制创建不可变前置 **Snapshot**，修复后自动复检；若复检引入新运行/编译异常、白屏或硬故障计数上升，自动回滚至前置 **Snapshot** 并在 **Run Trace** 以 `WARN` 与回滚横幅明示；
   - 默认每轮最多自愈 `1` 轮（可在 Settings 调整 `cdpAuditEnabled` 与 `cdpAuditMaxRounds: 0–3`，`0` 表示只读审计）；**Artboard** 顶栏提供手动 **Visual Audit** 入口（纳入项目级运行锁），所有结果均以紧凑结构化摘要（零大体积 PNG `dataBase64` 落盘）归并至 **Run Trace** 折叠区，支持点击 `data-fly-loc` 缺陷条目高亮定位 **Canvas Stage** 元素与一键触发按最新源码复核的 **Visual Self-Heal**。
5. **真实计算样式采集（`cdp:inspectComputedStyles`）**：
   - 支持按 `loc` / `selector` 或默认 `body` 可视节点树采集非零盒模型几何与真实计算样式键值（如 `fontSize`、`color`、`display` 等），为属性回显与 Phase 5B 离线高保真 SVG 导出提供精准底层数据源。

### 6.2 防裂图与离线图标资产管线（Asset Pipeline）
为彻底根治 AI 生成页面常见的裂图（失效 Unsplash / 假图床 URL）与图标缺失：
1. **离线图标库（Phase 3）**：`app-runtime` React 画板直连预热底座内离线 `lucide-react`；`static` 静态 HTML 内置主进程离线 Lucide SVG 图标解析器（直接读取随包 `lucide-react` 矢量数据，自动内联 `<i data-lucide="...">` / `<fly-icon>` 并提供 `/__fly_assets/lucide/<name>.svg` 离线路由），断网与导出 PNG 零白框；
2. **安全配图与本地 `assets/` 托管（Phase 3）**：在编排提示词中默认禁止 AI 编造虚构外链 URL，并在 HTML/JSX 净化与预览层将残留 `http(s)://` 图片和 `url(...)` 统一替换为**跟随当前 Project Tokens 配色的自适应矢量渐变/几何占位 SVG**；支持将本地图片导入至项目 `assets/` 并以安全相对路径在 `static` / `app-runtime` 画板中直接渲染；预览响应头同步收紧默认 `img-src 'self' data: blob:` 作为纵深兜底；
3. **可选外部图库与导出前资源本地化（Phase 5）**：在 Phase 5 导出管线中补充可选图库 Key 配置与导出前远程图片拉取本地化至 `assets/`（或 Data URI），确保交付物永久不裂图。

### 6.3 MCP-Native 宿主与 Figma 三通道打通
Fly-UI 在主进程内置标准 **MCP Client Host**（同时支持 `Streamable HTTP / SSE` 远程服务端与 `stdio` 本地子进程服务端），不仅解决 Figma 导出，更使整个软件具备极高可扩展性：

| 通道 | 实现方式 | 核心能力 | 适用场景与限制处理 |
| :--- | :--- | :--- | :--- |
| **通道 1：官方 Figma 远程 MCP（V1 开箱内置）** | 预配置 `https://mcp.figma.com/mcp`，主进程通过系统浏览器拉起 OAuth PKCE 登录，Token 存入 `safeStorage` | 原生调用 **`generate_figma_design`（Code to Canvas）** 将本地预览 UI 转为可编辑 Figma 图层，以及 **`use_figma`（Write to Canvas）** 读取设计系统直接写画布；支持反向读取 Figma URL 迭代设计 | 免装插件、官方保真度最高；UI 侧内置**调用配额提示与超限引导**（提醒 Starter 免费账号每月 20 次限流，并引导切换通道 2/3） |
| **通道 2：本地桥接型 Figma MCP（V1 开放接入 / V2 打包插件）** | 通过 MCP 管理面板一键添加 `stdio` 本地桥接 Server（如 `cursor-talk-to-figma-mcp` 等），经本地 WebSocket 连接 Figma 客户端插件 | 无官方月度次数限制，适合高频批量出图与本地自由写入 | 需用户打开 Figma 客户端并启用桥接插件；V2 提供官方维护的一键安装配套插件 |
| **通道 3：离线免认证兜底（V1 开箱内置）** | 纯本地 DOM→矢量提取与 CDP 渲染 | 一键复制/导出高精度 **SVG** 与多倍率 **PNG** | 断网、无 Figma 账号或触达配额上限时的零阻力兜底 |

> 用户还可在 **MCP 管理中心** 自由挂载任意第三方 MCP Server（如组件库文档 MCP、图库 MCP、公司内部 Design System MCP），并按项目勾选启用给 Agent Runtime 调用。

---

## 7. 项目磁盘规范、快照系统与安全沙箱

### 7.1 统一项目目录结构（`.fly-ui/`）
独立设计项目与挂载已有代码仓共用同一套元数据规范，保证资产可迁移、可备份、可 Git 管理：

```text
<project-root>/
├── .fly-ui/                        # Fly-UI 专属隔离元数据（Mounted Repo 自动引导加入 .gitignore）
│   ├── project.json                # 项目配置（名称、模式 standalone|repo、当前激活 Skill Slug）
│   ├── tokens.json                 # 跨 Skill 共享的标准化 Design Tokens（色板/字体/间距/圆角）
│   ├── artboards.json              # 无限画布状态（各 Artboard 坐标、Artifact Tier、父子 Variant 关系、预览路径）
│   ├── sessions/                   # 结构化对话记录与 Design Brief 确认卡历史（current.json）
│   ├── artboards/                  # （repo 挂载模式）隔离存放的探索期 Artboard/Variant 源码，保持业务目录零污染
│   └── snapshots/                  # 内容寻址快照仓（Phase 3：index.json + SHA-256 blobs/ 去重目录树，自动兼容迁移 Phase 2 历史 HTML 快照）
│       ├── index.json              # 按 Artboard 索引的不可变目录树 Snapshot 清单（含文件哈希映射与时间戳）
│       └── blobs/                  # SHA-256 内容寻址对象块（单文件/多文件源码与本地图片去重共享）
├── assets/                         # （standalone 模式）项目导入的本地图片与矢量资产目录（repo 模式隔离于 .fly-ui/assets/）
├── design-system/                  # （可选）由特定 Skill 生成的规范文档（如 MASTER.md）
├── artboards/                      # （standalone 模式）各 Artboard/Variant 的真实源码目录
│   ├── home-v1/                    # 例：static 单 HTML 或自带 package.json/vite.config.ts/tsconfig.json 的 app-runtime 独立工程
│   └── home-v2-dark/               # 例：从 v1 或指定历史 Snapshot Fork 出的暗黑 Variant
└── src/                            # （repo 挂载模式）用户原有业务代码仓库目录（Phase 3 只读探测，零污染）
```

### 7.2 本地持久化与敏感凭证加密
- **应用全局数据目录**（macOS `~/Library/Application Support/Fly-UI/`，Windows `%APPDATA%/Fly-UI/`）：
  - `app.db`（SQLite，采用 `better-sqlite3` WAL 模式）：按 [ADR 0003](./adr/0003-filesystem-source-of-truth-with-sqlite-index.md) 收敛为应用全局索引与配置库，保存最近项目索引与根路径、偏好配置、**Design Skill** 注册表缓存、MCP 服务配置、多通道 **Model Route** 策略与审计日志（不含明文密钥；项目自身元数据、**Project Tokens**、会话与 **Artboard** 源码以磁盘 `.fly-ui/` 与 `artboards/` 为单一事实源）；
  - `runtimes/`：按需静默托管的便携 Python 运行环境与依赖缓存；
  - `skills/`：用户在线安装与更新后的第三方 Skill 包目录。
- **敏感凭证零明文落盘**：所有大模型 API Key、自定义中转 Token、Figma MCP OAuth Access/Refresh Token 及第三方 MCP Auth Header，统一通过主进程 **`createSafeStorageCipher`** 适配层加密存储（优先调用 Electron 45+ 异步 `safeStorage.encryptStringAsync()` / `decryptStringAsync()` 零弃用警告，低版本运行时平滑回退至同步接口）；对需密钥的服务商前置拦截 `SECRET_REQUIRED`，当加密能力不可用时拒绝静默明文落盘。

### 7.3 Skill 分级安全沙箱与便携运行时自愈

| 风险等级 | 场景示例 | 沙箱与授权策略 |
| :--- | :--- | :--- |
| **L0 零风险** | 读取 `SKILL.md`、`data/*.csv`、`references/*.md`、写入当前项目画板目录 | 静默自动执行，零弹窗打扰 |
| **L1 受控脚本** | 执行 Skill 自带的本地检索脚本（如 `ui-ux-pro-max` 的 `scripts/search.py`） | 在受限子进程中运行：使用应用托管的内置 Node / 便携 Python，注入清洗后的最小环境变量（**剥离用户 API Key 与宿主敏感 ENV**），强制限定 CWD 与读写范围在 `[当前项目目录, 当前 Skill 目录]` 内 |
| **L2 高危越界** | 未知第三方 Skill 请求执行 `npm install`、任意 Shell 命令、访问项目外路径、或向陌生外网域名发请求 | 挂起执行并弹出**清晰的可视化授权确认卡片**（展示具体命令/路径/目标域，支持“仅允许本次 / 本会话允许 / 拒绝”）；高级设置提供可选的“信任模式”开关 |

**便携 Python 托管与离线兜底**：
- 首次运行需要 Python 的 Skill 时，检查 `runtimes/python/` 是否就绪；若缺失则从国内高速镜像静默下载约 ~15MB 的独立便携运行环境（如 `uv` / `python-build-standalone`）至应用私有目录，全程在 UI 步骤条内可视化展示进度，绝不修改用户系统 `PATH`；
- 针对纯标准库 CSV 检索引擎（如 `ui-ux-pro-max`），内置 **同构 TypeScript BM25 检索模块** 作为零延迟/断网兜底：当便携 Python 未下载、无网络或脚本执行异常时自动无缝切换兜底，保障设计流永不中断。

---

## 8. 主工作台界面与状态架构

> 完整的视觉色盘、Z 轴双环光学切边、三布局尺寸与动效规范详见 [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md)，交互手感参考 [design-prototype/index.html](./design-prototype/index.html)，前端组件基座与布局视觉策略依据见 [ADR 0001](./adr/0001-headless-primitives-over-styled-ui-kit.md) 与 [ADR 0002](./adr/0002-multi-layout-workbench-and-chromatic-isolation.md)。

### 8.1 三布局无重载切换工作台（默认 `Canvas Dock`）
工作台顶层将 **Canvas Stage** 挂载在稳定的布局锚点中，支持三种布局一键热切换（`Cmd+1 / 2 / 3`），切换时预览 `iframe` 与编辑态零重载：
1. **`Canvas Dock`（默认满屏画布优先）**：中央舞台铺满窗口视野；底部居中悬浮 `680px` 宽幅三态弹性 **Prismatic Composer**（指针跟随 `1.5px` 棱镜流光边 + 顶缘状态联动 **Studio Companion** 像素伴侣 + 复合微徽章）；左侧对话与 **Design Brief** 以高 Z 轴分离度的毛玻璃抽屉按需滑出（抽屉打开时底部宽坞自动右移避让）；点击元素后右侧检查器渐进滑出。
2. **`Studio Split`（可拖拽宽度的经典三栏）**：左侧栏默认 `388px`（鼠标可拖拽 `300px–560px`），内嵌紧凑单行底栏 **Prismatic Composer**；中间 **Canvas Stage**；右侧按需检查器。
3. **`Dialogue Focus`（长篇构思与 PRD 写作模式）**：中央 `760px` 宽幅对话与 **Design Brief** 主舞台，右侧 `316px` 实时 **Artboard** 缩略预览轨（点击即跳回画布模式）。

```text
+---------------------------------------------------------------------------------------+
| ● ● ● [项目名 ▾]   [悬浮宽坞 | 三栏分屏 | 构思对话] [桌面|平板|手机]   [92%] [⌘K] [导出] |
+---------------------------------------------------------------------------------------+
| [按需滑出: 悬浮对话/Brief 抽屉]                                  [按需滑出: 右侧检查器] |
|                                                                  [样式 | 令牌 | 源码]  |
|             +--------------------+      +--------------------+                        |
|             | Artboard v1        | ---> | Variant v2 (Fork)  |                        |
|             | [▶交互][🕒历史][Fork]|      | [▶交互][🕒历史][Fork]|                        |
|             +--------------------+      +--------------------+                        |
|                                                                                       |
|                    🐾 (Studio Companion 栖息顶缘)                                      |
|                ╔═════════════════════════════════════════════════╗                    |
|                ║  680px Prismatic Composer (1.5px 指针跟随棱镜边)  ║  [⤢ 760px PRD大框]  |
|                ║  [+] [✦ SuperDesign] [10Ne Claude ▾] [☰对话流] ↑ ║                    |
|                ╚═════════════════════════════════════════════════╝                    |
+---------------------------------------------------------------------------------------+
```

- **交互状态基线**：默认 `Design Mode`（选中元素显 `1.5px` 精密设计蓝选框 + 上方就地悬浮快捷条与单行内联 AI 指令框）；单画板顶栏一键切入 `Interact Mode`（翠绿边框、`Esc` 退出）；历史 **Snapshot** 不平铺画布，按需从底部呼出胶片条回滚或 `Fork`。

### 8.2 Renderer 状态切片（Zustand）与国际化
- **Store 切片划分**：
  - `useProjectStore`：当前项目元信息、**Artboard** / **Variant** 列表、视口规格、**Project Tokens** 与 **Snapshot** 时间线；
  - `useCanvasStore`：舞台缩放/平移矩阵、`Design Mode` / `Interact Mode` 状态、选中画板与元素 `data-fly-loc` 及计算样式、就地悬浮操作条状态；
  - `useAgentStore`：当前激活 **Design Skill**、流式消息、**Design Brief** 确认卡草案、长提示词附件芯片列表、工具执行与 CDP 自检步骤日志、L2 安全授权队列；
  - `useWorkbenchStore`：当前布局模式（`dock | split | focus`）、抽屉/检查器开关、Split 左栏宽度、`760px` 大写作浮层状态、**Studio Companion** 角色与情绪态；
  - `useHistoryStore`：50 步 **Canvas Stage** 操作历史（元素样式/文案补丁、`Project Tokens` 与 **Artboard** 坐标移动的 `Undo/Redo`）；
  - `useSettingsStore`：模型路由表、已装 Skill 列表、MCP 连接与配额状态、中英双语（`i18next`）、四套冷暖 **App Theme**（`obsidian | warm | crystal | alabaster`）、系统深浅色同步与像素伴侣显隐开关。

---

## 9. 源码仓库目录规划

项目采用清晰分层的 `electron-vite` + TypeScript 架构，严格隔离主进程、预加载桥、渲染进程与共享契约：

```text
fly-ui/
├── AGENTS.md                       # 极薄导航指针（工作流、领域、架构与校验入口）
├── CODING_STANDARDS.md             # /code-review 读取的判断性编码标准
├── GLOSSARY.md                     # 单上下文项目领域词汇表
├── biome.json                      # 确定性代码检查配置
├── .github/workflows/ci.yml        # macOS & Windows 双平台 CI 矩阵
├── scripts/                        # 跨平台运行器与护栏脚本 (check-guardrails.mjs / run-vitest.mjs)
├── docs/
│   ├── ARCHITECTURE.md             # 本文档（系统总体架构与实施路线图）
│   ├── DESIGN_SYSTEM.md            # UI 设计系统规范（四套色盘、三布局、棱镜与伴侣标尺）
│   ├── adr/                        # 架构决策记录（0001, 0002, ...）
│   ├── agents/                     # Agent 工作流、Issue Tracker 与分诊标签约定
│   └── design-prototype/           # 已验收的 V2 五场景高保真可交互视觉原型
├── resources/                      # 打包随应用分发的静态 Skill 与预热前端运行时底座
│   ├── skills/                     # 合规预置开源 Skill 初始包（含 LICENSE 与 preset.flyui.json）
│   │   ├── ui-ux-pro-max/          # MIT + data/*.csv 知识库 + references/
│   │   ├── frontend-design/        # Apache-2.0 + references/
│   │   └── superdesign/            # MIT + references/
│   └── preview-runtime/            # 预热轻量前端预览底座 (React 19 / Tailwind v4 / Lucide 离线模板)
├── src/
│   ├── shared/                     # Main & Renderer 共享契约（纯 TS，零 Node/DOM 依赖）
│   │   ├── types/                  # Project, Artboard, Tokens, Skill, MCP, ModelRoute, Agent 类型
│   │   ├── ipc/                    # 强类型 IPC 通道定义与校验 Schema (Zod)
│   │   ├── constants/              # 默认预设、视口规格、四套 App Theme 与错误码
│   │   └── utils/                  # 跨进程共用的纯计算工具（workbenchMath / modelRoutes / agentPermissions）
│   ├── main/                       # Electron 主进程（核心引擎）
│   │   ├── index.ts                # 应用生命周期、无边框融合窗口、nativeTheme 同步与安全策略
│   │   ├── ipc/                    # 按领域拆分的 IPC Handlers（project/skill/agent/canvas/cdp/mcp/export/settings）
│   │   ├── demo/                   # 内置离线示例工程数据与静态预览模板（首启自动物化至磁盘）
│   │   ├── model/                  # 原生 fetch 四协议薄适配层、ModelRouter 容灾熔断与 live 连通性探测
│   │   ├── agent/                  # IAgentExecutionProvider、BuiltInAgentProvider、DesignFlowOrchestrator、VisualAuditService (双阶段自愈与回归回滚)、RunTraceRecorder、有界 ReAct、多文件组装器与 Asset Pipeline 净化
│   │   ├── skill/                  # SKILL.md & Preset 解析加载、同构 TS BM25、安全归档导入卸载、SkillRegistry 客户端
│   │   ├── sandbox/                # L0/L1/L2 SandboxPolicyEngine、受限子进程执行器、审批管理器与便携 Python 托管
│   │   ├── preview/                # 统一单域 Preview Engine (127.0.0.1：static/app-runtime 单项目 Vite MPA/source-tree/Mounted Repo 代理、?fly_cdp=1 纯净观测模式、Asset Pipeline 与 Preview Bridge)
│   │   ├── ast/                    # 双解析器零污染内存插桩 (parse5 / Babel+magic-string)、格式无损 Direct Patch、tailwind-merge 合并、只读源码上下文与 Scoped Iteration 局部补丁引擎
│   │   ├── cdp/                    # 原生直连 CDP Engine (cdpHostPool 单隐藏宿主复用池、cdpEngine 截屏/样式/体检、cdpAuditScript 6 类确定性信号与防误报豁免、cdpTypes)
│   │   ├── mcp/                    # (Phase 5B) MCP-Native Host、Figma 官方 MCP OAuth PKCE、自定义 MCP
│   │   ├── export/                 # (Phase 5B) PNG/SVG/Figma MCP/工程压缩包与资产本地化管线
│   │   ├── utils/                  # 通用基础设施（安全 Zip 解压、路径围栏与 Windows 短路径原生展开 pathConfinement.ts、Token CSS 生成）
│   │   └── storage/                # ProjectWorkspaceStore (.fly-ui/ 单一事实源、CasSnapshotStore CAS 快照仓、repoDetector)、SQLite 全局索引/配置与异步 safeStorage 密文仓库
│   ├── preload/
│   │   └── index.ts                # contextBridge 安全暴露 window.flyApi
│   └── renderer/                   # React 19 + Tailwind CSS + Radix UI + Zustand 前端工作台
│       ├── app/                    # 顶层布局、四套 App Theme、i18n 初始化与全局快捷键保护
│       ├── components/
│       │   └── ui/                 # Radix 无头原语 + studio-controls 精密设计工具控件集
│       ├── features/
│       │   ├── workbench/          # 融合顶栏（含 Run Pill、trustMode 警示徽章与项目切换）、新建项目弹窗、三布局容器与命令面板
│       │   ├── composer/           # 三态弹性 Prismatic Composer（含新建/迭代目标切换与实时进度条）、760px PRD 编辑器、附件芯片与 Studio Companion
│       │   ├── canvas/             # 无限 Canvas Stage、Artboard 卡片（含顶栏手动 Visual Audit 与运行错误修复入口）、Variant Tree 贝塞尔连线、Design/Interact 模式与 Snapshot 胶片条
│       │   ├── inspector/          # 右侧三标签检查器 (样式 / Project Tokens / 源码定位)
│       │   ├── design-flow/        # 对话抽屉、动态 Design Brief 确认卡（briefControls）、L2 审批卡与统一 RunTraceCard（Thinking Stream + Visual Audit 折叠明细/画布定位/一键自愈）
│       │   ├── skill-hub/          # Skill 市场检索、本地导入/卸载与跨技能切换弹窗
│       │   ├── export-modal/       # PNG/SVG/Figma MCP/代码工程统一导出面板 (Phase 1 契约占位)
│       │   └── settings/           # 按需 2 步模型连接卡、多槽位分层路由容灾、CDP 视觉自检开关与轮次配置、安全信任开关与外观语言设置
│       ├── utils/                  # 指针流光、跨平台快捷键、可观测状态派生与附件读取辅助
│       └── stores/                 # Zustand 状态切片（含 50 步 Undo/Redo 历史切片）
├── tests/                          # Vitest 契约/存储/预览/模型路由/沙箱/技能/Agent/CDP/Visual Audit 单测 + tests/e2e/verify-electron.mjs 实机 Electron CDP 黑盒 E2E
├── electron.vite.config.ts
└── package.json
```

---

## 10. V1（MVP）分阶段实施路线图与验收标准

按“先打通主链路、再叠加高可用与可视化编辑、最后打通全链路导出与打包”的原则划分为 6 个可独立验收的阶段：

### Phase 1：桌面底座、配置安全、多布局 UI 与无限画布骨架 `[已封板验收]`
- **目标**：初始化 `electron-vite` + React 19 + TS + Tailwind + Radix UI + Zustand 工程；严格按 [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) 与 V2 原型落地融合式无边框顶栏（macOS & Windows 控制安全区 + `nativeTheme` 实时同步）、**三布局无重载切换（`Canvas Dock` / `Studio Split` / `Dialogue Focus`）**、四套冷暖中性 **App Theme** 与 100% 中英双语；实现三态弹性 **Prismatic Composer**（指针跟随 `1.5px` 棱镜流光、`760px` PRD 大写作浮层、粘贴超长文本芯片化与真实附件）及状态联动 **Studio Companion**；落地 SQLite 全局配置与 `artboards` 持久化、异步 `safeStorage` 兼容加密与 2 步模型连接卡；完成自研无限 **Canvas Stage**（支持 `Design Mode` / `Interact Mode`、50 步 `Undo/Redo`、安全 `postMessage` 来源绑定）与隔离 `iframe` 多画板本地静态预览骨架（附离线内置示例项目）。
- **验收标准（DoD）**：`npm run check` 全量门禁通过——涵盖 `typecheck`、Biome + `check-guardrails.mjs`、18 条单元测试（存储/异步兼容加密/HTML 补丁边界/IPC Zod 契约/快捷键隔离）、启用生产压缩与严格 CSP 的 `electron-vite build`，以及隔离 `FLY_UI_USER_DATA_DIR` 下实机启动 Electron 的原生 CDP 黑盒端到端验证（`tests/e2e/verify-electron.mjs`：0 Console Error、0 弃用警告、棱镜折射与空闲 `0fps`、三布局 `iframe` 零重载、叠层避让与双语零残留），并配齐 macOS + Windows 双平台 CI。

### Phase 2：Skill 引擎、安全沙箱与内置 Agent Runtime `[已封板验收]`
- **目标**：实现通用 `SKILL.md` 解析、预置三大 **Design Skill**（`ui-ux-pro-max` / `Frontend Design` / `SuperDesign`）及 **Skill Preset** 清单、对接 **Skill Registry**（`skillhub.cn` 优先）与防 Zip Slip 本地导入/卸载；实现基于原生 `fetch` 四协议薄适配层的内置 Agent Runtime（`IAgentExecutionProvider` / `BuiltInAgentProvider`，[ADR 0004](./adr/0004-thin-native-llm-adapters-and-staged-agent-runtime.md)）、**Model Slot** 分层路由（`architect`/`vision`/`fast`）与多 **Model Route** 主备自动故障切换及真实 `live` 探测；落地 `L0`/`L1`/`L2` **Sandbox Tier** 安全沙箱与 **Permission Prompt** 审批流、可配置镜像的按需便携 Python 托管与内置 TS BM25 离线兜底；完成以磁盘 `.fly-ui/`（含结构化 `tokens.json`、`artboards.json`、`sessions/current.json`、`snapshots/` 与 `artboards/<id>/index.html`）为单一事实源的项目规范（[ADR 0003](./adr/0003-filesystem-source-of-truth-with-sqlite-index.md)）。
- **验收标准（DoD）**：`npm run check` 全量门禁通过——涵盖 `typecheck`、Biome + 8 条确定性工程护栏（`scripts/check-guardrails.mjs`）、9 个测试文件共 80 项单测与主进程 IPC 集成测试（`ProjectWorkspaceStore` 磁盘事实源与 Demo 物化、`ModelRouter` 429/503/断流切备与 401 直切、TS BM25 与 Zip Slip 防护、`L0`/`L1`/`L2` 实测密钥剥离与 `trustMode` 硬底线、两阶段 **Design Flow** 与 `AbortController` 原子回滚）、生产构建与实机 Electron 原生 CDP 黑盒端到端验证（无 Key 引导保草稿、双通道 `live` 探测、429 无感切备与动态 **Design Brief** 出图、迭代模式与 **Snapshot** 胶片条回滚、跨技能继承 `tokens.json`、`L2` **Permission Prompt** 审批与重启恢复，0 Console Error / 0 弃用警告 / 双语零残留）。

### Phase 3：分层预览沙箱、快照变体树与防裂图管线 `[已封板验收]`
- **目标**：依据 [ADR 0005](./adr/0005-unified-loopback-preview-gateway-and-cas-snapshots.md) 将静态预览升级为单一 `127.0.0.1` 环回端口的统一 **Preview Engine**，完整落地 `ArtifactDetector`（`static` / `app-runtime` / `source-tree` 三类 **Artifact Tier**）与 `resources/preview-runtime/` 预热 React 19 + Tailwind v4 + Lucide 底座（单项目共享 Vite MPA 中间件与预优化缓存，支持多文件生成与 HMR）；实现 **Mounted Repo**（`mode: 'repo'`）零污染挂载（探测框架与 Tailwind/CSS Token、`.gitignore` 引导、探索稿隔离于 `.fly-ui/artboards/`、首次拉起仓内 Dev 脚本走 `L2` **Permission Prompt** 与环回反向代理）；落地内容寻址目录树 **Snapshot** 仓（`.fly-ui/snapshots/index.json` + SHA-256 `blobs/`，含 Phase 2 旧快照迁移、回滚前自动保护快照、多文件原子事务回滚）、任意历史 **Snapshot** `Fork` 与 **Canvas Stage** 纯中性 SVG 贝塞尔 **Variant Tree** 连线；落地 **Asset Pipeline**（离线 Lucide SVG 内联与路由、**Project Tokens** 联动矢量占位图与本地 `assets/` 图片导入）；同步收敛新建独立项目零历史隔离与真实 LLM 宽容编排加固。
- **验收标准（DoD）**：`npm run check` 全量门禁通过——涵盖 `typecheck`、Biome + 8 条工程护栏（91 源码 / 14 测试文件）、13 个测试文件共 127 项单测与主进程集成测试（CAS SHA-256 去重与迁移、多文件原子事务、新建项目零残留、离线 Lucide 与矢量占位图及安全本地资产导入、单域 Vite MPA `<3s` 秒开与 `source-tree`、**Mounted Repo** 探测与 `L2` 环回防 SSRF 代理、真实 LLM 宽容解析与中断回滚）、生产构建与实机 Electron 原生 CDP 黑盒端到端验证（`app-runtime` ~`525ms` 离线热渲染零裂图、`source-tree` 卡片、回滚保护快照与指定历史 `Fork` + 0fps 贝塞尔 **Variant Tree**、**Mounted Repo** 零污染挂载、Dock/Split Composer 与 Artboard 顶栏单行几何断言及真实默认模型两阶段实测闭环，0 Console Error / 0 弃用警告 / 三布局 `iframe` 零重载 / 双语零残留）。

### Phase 4：源码双向同步（零污染插桩 + AST Direct Patch + 框选 Scoped Iteration） `[已封板验收]`
- **目标**：依据 [ADR 0006](./adr/0006-zero-pollution-preview-instrumentation-and-format-preserving-ast-patching.md) 实现 `parse5`（`static`）+ Vite `@babel/*` & `magic-string`（`app-runtime`）双解析器预览期内存 **Source Locator** 插桩与升级版 `flyPreviewBridge`（支持 React-safe 就地 `Text.nodeValue` 乐观预览、HMR `nextLoc` 选框重绑与蓝框区域框选）；落地格式无损区间 AST **Direct Patch** 引擎（含 `tailwind-merge` 语义类替换、`<br />` 断行文案直改、干净 `./assets/<fileName>` 换图路径映射、`.map()` 循环节点提示与 400–600ms 防抖字节级无损 `Undo/Redo`）；升级右侧三标签检查器（全套高频 `Style` 属性 + 完整结构化 `Project Tokens` 面板与多 **Artboard** CSS 实时同步 + 真实磁盘源码高亮 `Code` 面板）；打通 **Dynamic Guard** 与画布框选驱动的 **Scoped Iteration**（优先 `fast` **Model Slot** 缺省回退 `architect`、精准行段上下文注入、`patch_artboard_source` 受控局部补丁 + 语法校验 + 前置 **Snapshot** 原子保护）；彻底移除生成提示词与 Demo 中的手写 `data-fly-loc` / `.editable-text` 污染，并同步加固 `app-runtime` 根绝对 `/src/` 入口规整、缺失相对 `import` 前置拦截与 Windows 8.3 短路径原生展开兼容。
- **验收标准（DoD）**：`npm run check` 全量门禁通过——涵盖 `typecheck`、Biome + 8 条工程护栏（98 源码 / 20 测试文件）、19 个测试文件共 162 项单测与主进程集成测试（双解析器零污染内存插桩与 `./assets/` 同源围栏、全套高频 **Direct Patch** 与 `tailwind-merge` 语义替换、`<br />` 断行直改与 **Dynamic Guard** 拦截、字节级 `restoreSource` 与防抖合并 Undo/Redo、全量 **Project Tokens** 落盘与 `src/index.css` 同步、蓝框去重与 `patch_artboard_source` 语法/取消原子回滚、`normalizeAppRuntimeEntryPaths` 与缺子组件拦截、Windows 路径与沙箱跨平台测试）、生产构建与实机 Electron 原生 CDP 黑盒端到端验证（`app-runtime` ~`528ms` 离线热渲染零裂图、双层级零污染点选直改 + 本地换图 + Vite HMR `nextLoc` 重绑 + `Cmd+Z` 字节级恢复 `bg-blue-500`、真实源码高亮、**Dynamic Guard** / `.map()` 提示、`M`/`Shift+拖拽` 蓝框 **Scoped Iteration** 与真实默认模型 6 场景视觉实机验收，0 `data-fly-loc` 磁盘残留 / 0 Console Error / 0 Page Error / 三布局 `iframe` 零重载 / 双语零残留）。

### Phase 5A：原生直连 CDP 观测与 AI 视觉自检自愈 `[已封板验收]`
- **目标**：依据 [ADR 0008](./adr/0008-native-cdp-offscreen-observer-and-two-stage-visual-self-heal.md)，在主进程落地基于单隐藏 `BrowserWindow`（纯内存临时 `Session Partition`、冷启动 `about:blank` 主帧初始化、`45s` 空闲 TTL 回收与严格 `127.0.0.1` 环回导航围栏）与原生 `webContents.debugger` 的 **CDP Engine**（`src/main/cdp/`，零 Playwright/Puppeteer 依赖），配合 **Preview Engine** `?fly_cdp=1` 纯净观测模式与独立标准逻辑视口（`desktop: 1280×800`、`tablet: 768×1024`、`mobile: 390×844`），交付三大原子能力：`1x/2x/3x` 多倍率高清整页/透明背景 PNG 与按 `Source Locator`（`data-fly-loc`）/ 选择器精准裁切（目标未命中严格返回 `NODE_NOT_FOUND`）；`cdp:inspectComputedStyles` 真实盒模型几何与计算样式采集；以及 6 类确定性故障检测 + 滚动容器/刻意省略零误报豁免。在编排层落地 `VisualAuditService`（`src/main/agent/visualAuditService.ts`）驱动的“**`vision` 审诊 → `architect` 施治**”双阶段 **Visual Self-Heal**（支持纯文本平滑降级、每次写盘前强制留存前置 **Snapshot**、复检回归自动回滚守卫及项目级运行锁），并在 **Workbench Chrome** 打通 **Artboard** 顶栏手动 **Visual Audit**、**Run Trace** 折叠明细与 `data-fly-loc` 画布高亮定位、一键自动修复及 Settings 持久化（`cdpAuditEnabled` / `cdpAuditMaxRounds: 0–3`）。
- **验收标准（DoD）**：`npm run check` 全量门禁通过——涵盖 `typecheck`、Biome + 15 条确定性工程护栏（`109` 源码 / `25` 测试文件，含静态 `data-testid` 一致性校验）、`24` 个测试文件共 `241` 项离线单测与集成测试（`CdpHostPool` 冷启动/租约撤销防污与零泄漏、`CdpEngine` 多倍率/裁切/样式/防误报/超时、`VisualAuditService` 双阶段自愈/降级/多 Variant 异常隔离/复检取消与回归回滚/项目运行锁/`sourceRunId` 复核、渲染层 **Run Trace** 视觉自检 UI、双击防抖与 Settings 契约）、生产构建，以及隔离 `FLY_UI_USER_DATA_DIR` 下实机打包 Electron 直连主进程真实 **CDP Engine** 的黑盒 E2E 验收（`tests/e2e/verify-electron.mjs` 场景 A–F：`static` + `app-runtime` `1x/2x/3x` IHDR 宽度精确对齐 `1280/2560/3840` + RGBA `colorType=6` 透明出图 + `loc` 裁切 + `NODE_NOT_FOUND` 严格拒绝；计算样式树与指定 `loc` 采集；确定性体检 100% 检出 JS/Console 异常、裂图与非滚动 2400px 溢出且对 `overflow-x: auto` 滚动区与 `truncate`/`ellipsis` 标题零误报；双阶段自动自愈、纯文本降级与恶化补丁回归回滚至前置 **Snapshot** + `WARN` 横幅；顶栏单行不折行、手动自检写入 **Run Trace**、点击 `visual-audit-issue-loc-0` 高亮画布节点、一键自动修复与 Settings 持久化；36 次实机 CDP 会话后 `attachedDebuggers === 0`、会话 JSON 零 `dataBase64`、三布局 `iframe` 零重载、0 Console Error / 0 弃用警告 / 双语零残留），并同步扩展 `scripts/verify-live-smoke.mjs` 覆盖真实模型下的自动 **Visual Audit** 无阻断观测。

### Phase 5B：全链路统一导出中心、MCP-Native Figma 打通与 Mounted Repo Diff 回写
- **目标**：将占位导出弹窗升级为完整统一导出中心，打通高清 PNG（复用 Phase 5A CDP 引擎）、离线高保真 SVG、100% 干净可独立运行代码工程 ZIP（携带 `./assets/`、标准 `package.json` 与 0 **Source Locator** / 0 桥接脚本验证，含可选外链图片本地化）以及 **Mounted Repo** 可视化 Diff 审阅与业务源码安全回写；在主进程落地标准 **MCP Client Host**（`Streamable HTTP / SSE` + `stdio` + 凭证入 `safeStorage`），开箱集成官方 Figma 远程 MCP（系统浏览器 OAuth PKCE、`generate_figma_design` / `use_figma` 与月度配额提示引导）并支持在 MCP 管理中心自由挂载第三方/本地桥接 MCP 供 Agent Runtime 按项目启用。
- **验收标准（DoD）**：`npm run check` 全量门禁通过——一键导出 2x 高清 PNG、离线 SVG 与解压即可 `npm install && npm run build` 的干净工程包；**Mounted Repo** Diff 审阅与选择性回写精准无误；Figma MCP OAuth/工具调用契约与第三方 `stdio` MCP 挂载通过集成与实机 E2E 验证。

### Phase 6：开箱体验打磨、稳定性压测与 V1 跨平台打包发布
- **目标**：打磨首次启动零门槛配置向导（2 步连通性体验、离线预热与异常自诊）、主/渲染进程崩溃自动恢复与诊断日志脱敏导出；完善 `electron-builder` macOS（arm64 / x64）与 Windows（x64）签名与离线分发配置（完整打包 `resources/skills/`、`resources/preview-runtime/` 与原生依赖，确保 0 宿主 Node/Python 环境要求）；完成全新干净环境下的端到端冷启动稳定性与性能压测。
- **验收标准（DoD）**：全新环境安装打包产物后，不依赖宿主 Node/Python，在 3 分钟内完成“配 Key → 选 **Design Skill** → 出图直改/框选迭代 → CDP 视觉自检 → 导出 PNG/SVG/Figma/代码工程”全流程闭环。
