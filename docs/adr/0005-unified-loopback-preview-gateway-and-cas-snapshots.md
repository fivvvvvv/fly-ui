# 采用单域单实例项目级 Vite MPA 网关与内容寻址目录树快照，而非多端口独立进程池

为在 Phase 3 将产物能力从 [ADR 0004](./0004-thin-native-llm-adapters-and-staged-agent-runtime.md) 约定的单文件 HTML 演进到多文件 React + Tailwind + Lucide 秒开预览、支持 **Mounted Repo** 零污染挂载，并保持严格单源 `postMessage` 安全边界与原子回滚能力，我们决定：

1. **统一单端口环回网关（Preview Engine）+ 单项目单实例 Vite MPA**：主进程仅监听一个 `127.0.0.1:<port>` 网关，按 **Artifact Tier** 分别调度：`static` 零开销直出（`<50ms`）；`app-runtime` 为当前活跃项目懒加载**至多 1 个** Vite `middlewareMode` MPA 实例（多张 **Artboard** / **Variant** 共享同一模块图、同一 Tailwind v4 编译插件、同一预优化依赖缓存与同一 HMR WebSocket，通过显式 `resolve.alias` 与 `server.fs.allow` 解析用户任意磁盘路径下的 `react`/`react-dom`/`lucide-react` 至随包 `resources/preview-runtime/` 底座）；`source-tree` 渲染只读源码树预览页；**Mounted Repo** 若启用仓库自有 Dev Server，经 `L2` **Permission Prompt** 审批后通过该网关严格限环回（`127.0.0.1`/`localhost`/`[::1]`）反向代理并注入预览桥接。
2. **内容寻址目录树快照仓**：将 `.fly-ui/snapshots/` 升级为 `index.json` + SHA-256 `blobs/<hash>` 内容寻址对象存储，原生支持单文件与多文件工程目录及 `assets/` 去重快照、AI 修改前与时光倒流回滚前的自动保护快照、任意历史 **Snapshot** 一键回滚及从指定 **Snapshot** Fork 派生 **Variant Tree**，向下自动迁移 Phase 2 历史单文件快照，并同步升级 `ProjectWorkspaceStore` 事务回滚至全目录粒度。
3. **`Mounted Repo` 隔离布局**：`repo` 模式绝不向业务目录注入 Demo 模板，探索期 **Artboard** 隔离写入 `<repo>/.fly-ui/artboards/`，仅需将 `.fly-ui/` 加入 `.gitignore` 即可保持业务仓库 100% 干净。

## Considered Options

- **单域单实例项目级 Vite MPA 网关 + 内容寻址目录树快照（已采纳）**：全画布 `iframe` 始终共享唯一精确 `previewOrigin`，零 CSP 放宽与 `postMessage` 源漂移；多 **Variant** 并行渲染无 WebSocket `upgrade` 冲突且复用单一预优化缓存满足 `<3s` 热渲染目标；Vite 插件管道可直接承接 Phase 4 的 AST/JSX 预览期插桩。
- **每张 Artboard 启动独立多端口 Vite 实例 + LRU 池（已放弃）**：并行生成 3 张 **Variant** 时会产生 3 倍内存与冷启耗时，多实例挂载同一 HTTP 服务易引发 WebSocket `upgrade` 竞争，多端口还迫使放宽 `iframeRegistry` 的单一来源校验并使外部仓桥接注入碎片化。
- **移除 Vite、改用纯 `esbuild` 单次内存打包（已放弃）**：虽能减少部分依赖体积，但缺少原生 HMR 模块热更新，且与 **Mounted Repo** 现有前端生态及 Phase 4 基于 Vite 插件的 `data-fly-loc` 源码插桩架构割裂。

## Consequences

- `vite`、`@vitejs/plugin-react`、`@tailwindcss/vite`、`tailwindcss` 成为主进程运行时按需动态加载的外部依赖（构建时保持 externalization，并通过 `resources/preview-runtime/` 模板与依赖准备脚本确保离线可用）；仅包含 `static` **Artboard** 的项目不触发 Vite 加载，保持零额外启动成本。
- 每个 `app-runtime` **Artboard** 的入口 CSS 显式限定 Tailwind v4 扫描范围（`@import "tailwindcss" source("../");`），隔离不同 **Artboard** 之间的样式扫描，同时借助隔离 `iframe` 保证运行时样式零串扰。
- `Artboard` 元数据扩展 `artifactTier`（旧数据默认平滑缺省为 `'static'`）与 `forkedFromSnapshotId`，为 Phase 4 源码双向同步与 Phase 5 干净工程导出提供统一契约。
