# Fly-UI 编码审查标准（Judgement Standards for `/code-review`）

> 本文档面向 `/code-review` 的 Standards 审查子代理，仅承载需要**跨文件推理与架构/设计判断**的准则。所有语法、未用符号、异步 `safeStorage`、通配符 `postMessage`、跨源 `iframe` DOM/Location 直访、特征目录手写 `role="tablist"`、i18n 键对齐与英文包零中文、禁用词、硬编码色值、裸 `realpathSync`、测试复制 `process.execPath`、无诊断信息的 `complete` 事件断言、E2E/Live 静态 `data-testid` 存在性、`preview-runtime` 模板清单三处一致性、Git 索引零 `node_modules` 及 Windows junction 卸载前置校验均由 `npm run check:ci`（TypeScript + Biome + `scripts/check-guardrails.mjs`）自动拦截，不在此重复。

---

## 1. Electron 安全边界与进程隔离

- **受控隔离底座**：主窗口维持 `contextIsolation: true`、`sandbox: true` 与 `nodeIntegration: false`；`preload` 仅透传强类型契约 [src/shared/ipc/api.ts](src/shared/ipc/api.ts)，不暴露通用文件系统、Shell 或解密后明文凭证（API Key 等敏感字符串在跨出主进程前一律保留掩码视图）。
- **双向来源校验的 `postMessage`**：渲染层接收任意 `iframe` 消息时，必须同时匹配精确 `previewOrigin` 与已注册窗口集合中的 `MessageEvent.source`；预览桥接端 [src/main/preview/flyPreviewBridge.ts](src/main/preview/flyPreviewBridge.ts) 向父窗口发送消息时绑定精确父页面 origin（禁止因测试便利退化为宽松放行）。
- **导航与协议白名单**：所有模型或外部服务端 `baseUrl` 在 IPC Zod Schema 与主进程处理器中仅允许 `http:`/`https:`；主窗口 `will-navigate` 与 `setWindowOpenHandler` 只放行本地应用入口与受信外部跳转协议。
- **AST 源码补丁边界与 `$` 转义**：[directPatchEngine.ts](src/main/ast/directPatchEngine.ts) 与 [PreviewEngine](src/main/preview/previewEngine.ts) 仅在目标 `Source Locator` 对应 AST 节点精确字节区间内执行格式无损改写，不得跨元素向后续节点溢出匹配；文本替换须正确转义 HTML/JSX 字符并免疫 `$1`/`$'` 注入。
- **零明文持久化与内联脚本安全**：生产构建 CSP 收紧为 `script-src 'self'`；需 Key 服务商在无新密钥且无历史凭证时由主进程返回 `SECRET_REQUIRED` 阻断保存；加密后端不可用时拒绝静默明文落盘；内联 `<script>` 序列化动态 JSON 须转义 `<`/`>`/`\u2028`/`\u2029` 防止闭合标签注入；诊断文本与步骤脱敏须覆盖查询参数 `?key=`/`token=` 及已知密钥集合，且跨 IPC 实时事件与落盘会话快照剥离大体积 `dataBase64` 附件。
- **分级沙箱与 `trustMode` 硬底线**：`L1` 子进程环境变量必须由最小白名单构造（100% 剥离宿主机密钥与敏感 ENV）；`trustMode` 开启后仅可跳过常规 `L2` 交互审批，绝不可绕过敏感系统凭据路径（`~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.npmrc`、`app.db*` 及指向它们的符号链接）阻断与密钥剥离；**Mounted Repo** 环回反向代理上游严格限定环回地址（`127.0.0.1`/`localhost`/`[::1]`，杜绝 SSRF），预览响应默认收紧 `img-src 'self' data: blob:`。

---

## 2. 架构分层、状态单向流与交互可靠性

- **IPC 按领域解耦与契约唯一**：新增 IPC 信道须先定义于 `src/shared/ipc/`（通道常量 + Zod Schema + 类型契约），并归入对应的 `src/main/ipc/*Handlers.ts` 领域模块；项目资产以磁盘 `.fly-ui/` 为单一事实源，SQLite 仅作索引、配置与密文仓（复合主键 `(project_id, id)` 保持多项目兼容）。
- **深模块与单向 Store 依赖**：Zustand Store 不反向导入 Feature UI 组件；跨 Feature 的状态联动与 IPC/iframe 同步应封装入 Store Action 或共享工具（如元素补丁统走 `useCanvasStore.applyElementPatch`），避免多个组件或 Store 重复拼装相同多端同步（Feature Envy / Duplicated Code）。
- **多路径状态守卫统一**：同一状态流（如 **Design Brief** 的 `inherit` / `reset` 令牌计划）存在预设控件与兜底渲染等多套入口时，必须收敛到同一纯函数或 Store Action；未确认提交前禁止旁路触发 `.fly-ui/tokens.json` 写盘或提前清除重置标记。
- **能力声明与消费闭环**：新增 **Model Slot**（如 `fast`）、配置项（如 `pythonMirrorUrl`）或协议策略时，需核验从 Schema/UI 到核心运行时的真实消费点已接通，清理无调用点的空壳配置、等价死分支或绕过结构化工具/Zod 契约的纯文本兜底解析。
- **真实模型输出宽容解析与项目干净初始化**：面向 LLM 生成结果的 Zod Schema 对结构与安全边界（路径穿越、合法文件集合、最终十六进制色值）保持强硬，对描述性自然语言字段（如 `direction`、`title`、`variantLabel`）采用安全规范化与截断而非脆性超长拒收，并与 IPC 输入 Schema 上限一致；仅内置首启示例项目物化 Demo **Artboard**，用户新建的独立/挂载项目一律零历史残留，切项目时异步会话拉取前必须同步清空旧态并加序号防竞态。
- **通用工具去重与领域解耦**：`src/main/utils/` 等通用基础设施模块禁止耦合具体业务域错误码（如 `INVALID_SKILL`）；安全解压、后台任务 `AbortController` 生命周期及多协议分发骨架应抽离复用，避免跨文件重复实现。
- **弹性工具栏防折行与滚动列防挤压**：横向工具栏（**Prismatic Composer**、**Artboard** 顶栏）须显式约束长标签 `ellipsis` 与按钮 `white-space: nowrap; flex-shrink: 0;`，滚动列容器子卡片（如 `.flow-feed > *`）设置 `flex-shrink: 0` 防止纵向压扁。
- **React 托管 DOM 零破坏性乐观更新与 HMR 幂等挂载**：预览桥（[flyPreviewBridge.ts](src/main/preview/flyPreviewBridge.ts)）对 React 托管元素执行 0ms 乐观文案更新或回退时，只就地修改现有 `Text.nodeValue`，不替换或移除子节点，确保 Vite HMR / React Fast Refresh 协调零 `NotFoundError: removeChild`；React 19 预览入口 `createRoot()` 须幂等复用容器 `Root` 防止 HMR 重执行触发二次挂载报错。
- **`app-runtime` 入口防白屏与组件完整性校验**：`app-runtime` 的 `index.html` 入口路径须在写盘与预览服务双层规整根绝对路径 `/src/...` 为 `./src/...`，并在 Stage 2 前置校验相对 `import` 本地文件完整性，杜绝不完整白屏产物落盘。
- **高帧频手势、空闲零功耗与异步竞态守卫**：舞台平移缩放、**Artboard** 拖拽、`Prismatic Composer` 指针流光跟踪与数值滑块 Scrub 只在手势期间通过 `rAF` 节流更新 DOM/本地态，持久化 IPC 收敛在 `mouseup`/`pointerup` 单次提交；非运行态下禁止常驻循环动画与无限 `setInterval`（限时展示态使用一次性剩余 TTL `setTimeout`，保严格 `0fps` 零定时器）；发起类 Store Action（`sendPrompt`/`confirmBrief`/`retryRun`/`runScopedEdit`）在 `await` 后须同时校验 `sessionLoadSeq` 与终结 `runId` 守卫，防止切项目串写与快速失败竞态锁死。
- **事件生命周期与未保存草稿保护**：
  - 全局 `Escape`、空格抓手等快捷键需显式处理与 Radix `Dialog`/浮层、`input`/`textarea`、以及嵌套 `iframe` 焦点之间的优先级和状态竞争（如捕获阶段拦截与 `window.blur` 复位，防止关闭弹窗时误清空背景画布选中，或切窗后舞台永久锁死抓手）；
  - 受控编辑器在增删附属状态（如附件、校验消息）时，`useEffect` 不应重置用户尚未提交的本地正文草稿；连续文本输入型颜色/数值控件内部维护中间编辑草稿，仅在完整合法或失焦时提交同步。
- **受控构建脚手架与测试稳定性**：`app-runtime` 的可执行构建配置（`package.json`、`vite.config.ts`、`tsconfig.json`）一律由受控模板覆盖，禁止保留 LLM 覆写内容；单测 Loopback HTTP 回调只采集观测状态并在测试主体执行断言，事件流轮询须同时终止于 `error` 终态并打印 `messageEn ?? message`；E2E 对 CSS 淡出/过渡动画使用数值容差（如 `< 0.01`）配合等待条件而非严格字符串 `'0'`。

---

## 3. UI 体系与设计系统工艺红线

- **无头原语与领域术语一致性（ADR 0001 / `GLOSSARY.md`）**：所有控件与交互浮层复用 [StudioPrimitives.tsx](src/renderer/components/ui/StudioPrimitives.tsx)（基于 Radix UI 无头原语与 `tokens.css` 语义变量），禁止引入外部重样式组件库；所有用户可见文案、快捷键提示、Toast 与标识符命名准确体现领域概念含义，严守术语区分（如 **Artboard** / **Variant** / **Snapshot** / **Prismatic Composer** / **Studio Companion**）。
- **三布局 `iframe` 零重载与纯中性画布（ADR 0002）**：切换 `Canvas Dock` / `Studio Split` / `Dialogue Focus` 时 **Canvas Stage** 挂在稳定父节点，既有 **Artboard** `iframe` 加载计数不得递增；舞台背景与微点阵保持 100% 纯中性零色偏，光学棱镜流光严格收敛于 **Prismatic Composer** 及 `760px` PRD 编辑器外缘。
- **叠层避让与跨面板焦点保持**：在全组合布局下（含 `Canvas Dock` 抽屉+引导条+检查器、`Snapshot` 胶片条、`Studio Split` 收起态），浮动元素必须互相避让零遮挡；从 **Dialogue Focus** 缩略轨点击跳回目标 **Artboard** 后，聚焦视口矩阵不得被延时 `fitStage` 覆盖。
- **100% 双语、跨平台热键与可访问性**：中英双语切换后全应用（包含弹窗全标签、服务商与预设名称、示例模板、动态 Toast、错误兜底文案及主进程双语消息、Artboard/Snapshot 标签）无他语残留或中英混杂；快捷键徽章与引导语按运行平台动态呈现 `⌘` / `Ctrl+`；交互控件具备 `:focus-visible` 焦点环、`aria-label` 与键盘可达性，数值与坐标统一启用 `tabular-nums`。
