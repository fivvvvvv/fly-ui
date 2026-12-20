## Agent skills

### Issue tracker

本仓库使用 GitHub Issues 追踪任务与规格说明，通过 `gh` CLI 操作。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用五个标准分诊（triage）标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

采用单上下文（single-context）布局（根目录 `GLOSSARY.md` 与 `docs/adr/`）。详见 `docs/agents/domain.md`。

### Workflow

规划、拆票、独立会话实现与 `/retro` 复盘流程（含文档三层分工与 Matt Skills 路由）详见 `docs/agents/workflow.md`。

### Architecture & design

Electron 进程边界、IPC 契约、模块布局与视觉系统红线详见 `docs/ARCHITECTURE.md` 与 `docs/DESIGN_SYSTEM.md`。

### Verification & standards

提交前运行 `npm run check:ci`（静态类型 + Lint/护栏 + 单测 + 生产构建）或 `npm run check`（含实机 CDP E2E）；涉及真实模型、预览运行时或端到端主链路验收时按需运行 `npm run test:live`（隔离复用本机模型配置，不纳入离线 CI）；代码审查判断标准见 `CODING_STANDARDS.md`。

### Environment & worktrees

代码检索使用 `grep -rn`（本机未安装 `rg`）；`/implement-spec` 并行子代理若不支持 `Workspace: "share"`，按 `docs/agents/workflow.md` 在 `.worktrees/` 隔离工作树推进。
