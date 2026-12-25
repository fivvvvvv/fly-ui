# 工程工作流（Fly-UI × Matt Skills 协同约定）

本仓库采用**“主控规划会话（架构 / 规格 / 拆票 / 复盘）+ 干净独立执行会话（TDD 实现 / 自动审查）”**的双轨开发模式，与 `mattpocock-skills` 主流程完全对齐。

---

## 1. 标准主流程（Idea → Ship → Retro）

### 阶段 A · 规划与拆票（同一主控规划会话内连贯完成）

在同一个未清空的规划窗口内依次推进，确保讨论、规格与子票共享一致上下文（接近约 150k smart zone 时于阶段边界执行 `/compact`）：

1. **`/grill-with-docs`**：通过深度访谈敲定本阶段需求与架构边界，同步沉淀领域术语至 [GLOSSARY.md](../../GLOSSARY.md)、将难以逆转的权衡记录至 `docs/adr/`。
   - 若存在需实跑验证的 UI 或状态机制：`/handoff` → 新会话 `/prototype`（独立 `prototype/<name>` 分支留作一手参考）→ `/handoff` 回归主线程。
   - 若某阶段目标跨多会话且充满未知迷雾：先用 **`/wayfinder`** 建决策图（`wayfinder:map`）逐项清雾，再汇入下一步。
2. **`/to-spec`**：确认最高层测试接缝（Testing Seams），将已拍板方案发布为父级 Spec GitHub Issue（标签 `ready-for-agent`）。
   - **完成判据**：Testing Seams 获用户确认，Spec Issue 已发布并写明 Out of Scope。
3. **`/to-tickets`**：趁上下文完整，将父级 Spec 拆解为 **3~5 张垂直曳光弹子 Issue**（单张可独立验收且适配单个干净窗口），使用 GitHub 原生 `sub-issue` 与 `blocked-by` 依赖，全部标记 `ready-for-agent`。
   - **完成判据**：拆解粒度与阻塞边获用户确认，子票按阻塞先后发布完毕且已连线。

### 阶段 B · 独立会话执行（每张票 / 每组 Spec 均从空白上下文起步）

规划完成后即可关闭或清空规划窗口，按以下二选一方式执行（**每项工作在独立分支开发，验收通过后再合入 `main`**）：

- **单票稳健推进（推荐默认）**：针对任一阻塞项已清零的前沿子票，开干净会话直接下达 **`/implement #<票号>`**。执行会话自动拉取 Issue → 在预商定接缝处驱动 **`/tdd`** 红绿开发 → 跑通仓库统一检查命令 → 提交 → 自动触发 **`/code-review`** 并修复发现的问题后提交。
- **整 Spec 自动并发编排**：开干净会话直接下达 **`/implement-spec #<父Spec号>`**。编排器按 `blocked-by` 任务图并行调度独立 worktree 子代理执行 `/tdd` → 合并到单条集成分支 → 整枝跑一次 **`/code-review`** 并修复 → 统一关票。
  - **本机 worktree 隔离约定**：若运行时 `Workspace: "share"` 报错不支持，将 `.worktrees/` 写入 `.git/info/exclude`，通过 `git worktree add -b feat/<ticket> .worktrees/<dir> <integration-branch>` 建树并软链主仓 `node_modules`，再以 `Workspace: "inherit"` 派发并约束子代理仅操作各自 worktree 目录；提交时显式 `git add <paths>`（保持 `node_modules` 未纳入索引），合入后统一 `git worktree remove` 清理。

### 阶段 C · 复盘与 Phase 封板

1. **`/retro`（环境进化）**：在刚完成一轮构建或大修的会话中（清空窗口前）执行 `/retro`。`/retro` **只优化 Agent 的工作环境，不改业务代码**：
   - 机械性失误 → 升级为确定性自动化门禁（Linter / 脚本检查 / CI）；
   - 需跨文件判断的遗漏 → 沉淀入根目录 `CODING_STANDARDS.md`；
   - 导航困难或耗时查找 → 精炼 [AGENTS.md](../../AGENTS.md) 中的上下文指针。
2. **Phase 里程碑封板**：先在集成分支通过 `gh workflow run ci.yml --ref <branch>`（或 Draft PR）跑通 `macos-latest` + `windows-latest` 双平台 CI，并在本地通过 `npm run check`（涉及真实模型/预览主链路时补跑 `npm run test:live`）；确认全绿后再合并至 `main`、同步轻量回写产生漂移的 `docs/ARCHITECTURE.md` / `docs/DESIGN_SYSTEM.md` 关键契约、推送远端并打里程碑 tag（如 `v0.4.0-phase4`）。

---

## 2. 文档与质量防线的三层分工（双载原则）

为降低每轮常驻 Context Load 并保持高质量输出，所有约束按职责严格分层：

| 层级 | 载体 | 消费时机 | 承载内容 |
| :--- | :--- | :--- | :--- |
| **第一层 · 极薄导航** | 根目录 `AGENTS.md` | 所有会话每轮自动加载 | 仅保留高信噪比上下文指针（指向工作流、Issue Tracker、领域文档、架构与验证入口），保持短小精悍 |
| **第二层 · 确定性护栏** | Linter / `package.json` 统一检查命令 / GitHub Actions CI | 每次提交与构建自动运行 | 所有可机器判定的规则（类型、格式、禁用 API/语法、单测、E2E、构建产物检查、跨平台矩阵） |
| **第三层 · 判断性标准** | 根目录 `CODING_STANDARDS.md` | 仅 `/code-review` 的 Standards 审查子代理读取 | 机器难以替代的架构与设计判断（模块边界、安全隔离原则、多布局零重载、双语一致性、视觉与无障碍工艺） |
| **事实与决策参考** | `GLOSSARY.md`、`docs/adr/`、`docs/ARCHITECTURE.md`、`docs/DESIGN_SYSTEM.md` | 探索、建模与按需查询 | 统一领域词表、不可逆架构决策、全局架构与设计系统标尺 |

---

## 3. 边路技能按需路由

| 场景 | 使用 Skill | 关键约定 |
| :--- | :--- | :--- |
| 突发 Bug 或外部新请求 | **`/triage`** | 仅用于原始外部/零散 Issue；`/to-tickets` 产出的子票已是 `ready-for-agent`，直接执行，跳过分诊 |
| 疑难 Bug 或回归定位 | **`/diagnosing-bugs`** | 先建立必红的最小复现反馈环，再修并补回归测试，收尾紧接 **`/retro`** |
| Phase 间整理模块深度 | **`/improve-codebase-architecture`** | 配合 `/codebase-design` 识别可深化模块，选定后进入 `/grill-with-docs` |
| 需人工操作的外部后台流程 | **`/wizard`** | 适用于 Figma OAuth 应用注册、代码签名证书、CI Secrets 配置等只能人工点击的步骤 |
| 发起 Pull Request | **`/pr`** | 自动组织视觉证据、验证前后对比与单/双向门评估 |
| 不确定当下该用哪个技能 | **`/ask-matt`** | 现场按最新技能文档做流程路由 |
