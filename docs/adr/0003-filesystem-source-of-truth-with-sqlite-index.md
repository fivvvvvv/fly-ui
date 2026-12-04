# 以项目磁盘目录（`.fly-ui/`）为单一事实源，全局 SQLite 仅作索引与密文仓库

为满足 Local-first 数据主权、源码单一事实来源（Code-as-Truth）以及独立项目与本地代码仓库挂载的统一管理，我们决定将每个项目的元数据（`.fly-ui/project.json`、`tokens.json`、`artboards.json`、`sessions/`）与真实 **Artboard** 源码（`artboards/<id>/`）全部以项目磁盘目录作为唯一事实源；全局 `app.db`（SQLite）收敛为轻量项目索引（最近项目列表与路径）、全局偏好、模型路由、加密密钥密文、**Design Skill** 缓存与审计日志，不再作为项目画板内容的真相存储。

## Considered Options

- **项目磁盘目录为单一事实源 + SQLite 仅作全局索引与配置（已采纳）**：项目资产天然可迁移、可备份、可纳入 Git 管理，为 Phase 3 内容寻址 **Snapshot** 仓、挂载已有代码仓及 Phase 4 AST 源码双向同步消除存储分裂。
- **继续以全局 SQLite `artboards` 表为主存储，仅向外镜像导出 `tokens.json`（已放弃）**：虽能短期复用 Phase 1 的内存/SQLite 骨架，但会制造数据库与磁盘的双写漂移，在挂载已有本地仓库和回写源码时必然导致大规模返工。
- **完全移除 SQLite，所有应用级配置改用散落 JSON 文件（已放弃）**：全局加密密文、多条模型路由、跨项目索引与审计日志需要事务一致性与结构化查询，保留 `better-sqlite3`（WAL 模式）处理应用级全局状态成本最低且最稳妥。

## Consequences

- Phase 2 起，新建独立项目须在磁盘创建真实工作目录并初始化 `.fly-ui/` 结构，预览服务按需同步读取磁盘上的最新 **Artboard** 源码，不再仅依赖内存态。
- Phase 1 的 `app.db` 中已有历史表结构保持平滑兼容迁移，内置示例项目也将与真实磁盘项目走同一套读写与预览路径，避免双轨特判。
