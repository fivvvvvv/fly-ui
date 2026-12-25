# 统一 Run Trace 协议、多协议 Thinking Stream 隔离、空闲流超时与自包含可运行 React 工程契约

为根治 **Design Flow** 与 **Scoped Iteration** 在真实模型与多布局场景下的静默失败、不可观测与预览白屏问题，并确保生成的 `app-runtime` **Artboard** 目录可直接脱离工作台独立编译与运行，我们决定：

1. **全协议 Thinking Stream 提取与严格隔离**：
   - 在原生模型适配层统一解析 OpenAI-compatible（`reasoning_content` / `reasoning`）、Anthropic（`thinking` / `thinking_delta`）、Gemini（`part.thought === true`）、Ollama（`message.thinking`）以及内联 `<think>...</think>`，通过独立增量事件通道实时推送前端展示；
   - **Thinking Stream** 与结构化正文严格分离：绝不拼入 JSON/工具参数解析缓冲区（修复 Gemini `part.thought` 污染解析的缺陷），也绝不落盘至 **Artboard** 源码；会话快照持久化时对单次 **Thinking Stream** 执行上限裁剪（16 KB），保证重启可回看且不致快照膨胀。
2. **全布局常驻可观测进度与终态诊断永不静默**：
   - 以 **Workbench Chrome** 顶栏 **Run Pill** + **Prismatic Composer** 上缘贴合薄进度条 + **Canvas Stage** 脉冲骨架占位卡形成全布局可观测闭环，不受 **Studio Companion** 隐藏或左侧栏收起影响；
   - 每次执行实时演进为对话流中的 **Run Trace**（无原生思考的模型自适应仅展示动作/文件/预检时间线，不留空白占位）；遇 **Design Brief**、**Permission Prompt**、`missing_key` 或失败时跨布局（含 **Studio Split** 折叠态）自动展开并平滑滚动到底部，错误态采用语义红展开诊断（含脱敏的 provider/model/stage/finishReason/错误码/根因摘要、一键重试清冷却与复制诊断）并持久化至项目会话。
3. **空闲流超时、默认单画板高质量产出与部分成功保留**：
   - 将流式请求超时由“固定总耗时硬中断”改为**空闲流超时（无新 thinking/text/tool 分片达阈值才超时）+ 宽裕总上限**，避免误杀慢速推理模型；
   - 默认生成 **Artboard** 数量调整为 1（可在 **Design Brief** 中调整为 1–3）；请求多方案时若部分达标则保留已成功 **Artboard** 并显式披露缺失原因，不再整批归零；保存 **Model Route** 或触发一键重试时立即清零该路由冷却，避免界面与冷却态竞态锁死。
4. **预览运行时错误桥接与独立 React 工程资源自包含**：
   - **Preview Engine** 在 JS/TSX 编译错误覆盖层之外补齐 React `ErrorBoundary`、`window.onerror`/`unhandledrejection` 与 CSS 编译错上报桥接，彻底消灭静默白屏，并在错误覆盖层提供“重试预览”与携带错误栈一键转入 **Scoped Iteration** 的“让 AI 修复此报错”；
   - `app-runtime` 的 `artboards/<id>/` 目录强制生成完整脚手架（`package.json`、`vite.config.ts`、`tsconfig.json`、`index.html`、`src/*`），`patch_artboard_source` 复用全量生成预检；当源码或 **Direct Patch** 引用 `./assets/<file>` 本地图片时，同步复制至 `artboards/<id>/public/assets/<file>`，确保脱离工作台独立运行 `npm run typecheck` / `npm run build` / `vite dev` 零破图。

## Considered Options

- **顶栏 Run Pill + Composer 薄进度条 + 对话流 Run Trace 持久化（已采纳）**：在 **Canvas Dock**、**Studio Split** 与 **Dialogue Focus** 全布局下保持极简不遮挡画布，同时确保任何状态变化与失败原因都具备唯一明确、可回溯的观测入口。
- **独立可拖拽悬浮进度窗或发送即常开左侧抽屉（已放弃）**：悬浮窗会遮挡 **Artboard** 与破坏 **ADR-0002** 画布极简感；强制常开抽屉会瓦解 **Canvas Dock** 的全屏视野定位。
- **维持总耗时硬超时与多方案全盘回滚（已放弃）**：推理模型在长思考或生成完整 React 工程时极易在正常持续输出中途被误杀，且单方案瑕疵即抛弃其余成功产物会导致极高“无结果输出”率。
- **在流式期仅内存展示失败与思考过程、不做持久化（已放弃）**：一旦切换项目、关闭抽屉或重启应用，失败诊断随即消失，用户仍无法定位根因或向开发者反馈。
- **仅靠 Preview Engine 运行期路由映射项目 `assets/` 而不自包含至 `artboards/<id>/public/assets/`（已放弃）**：一旦用户将生成的 React 工程目录拷贝出工作台独立执行 `vite dev` / `vite build`，本地图片立即 404，违背 `app-runtime` 独立可运行契约。

## Consequences

- `AgentStreamEvent` 与 `AgentSessionMessage` 契约将新增实时 **Thinking Stream** 增量、步骤/工具/预检事件、结构化错误诊断字段及有上限裁剪的持久化结构；前端需根治发送路径 `.catch(() => {})` 吞错、IPC 返回与流事件竞态以及生成中 Enter 误取消行为。
- 脚手架 `tsconfig.json` 采用 `strict: true` 同时关闭 `noUnusedLocals`/`noUnusedParameters`，平衡 `npm run typecheck` 可通过性与真实模型代码弹性。
- 验收体系升级为双轨：离线确定性 CI 轨（`npm run test:e2e` + 单测）通过 Mock SSE 覆盖全 4 协议 Thinking 隔离、空闲超时、全布局观测、失败诊断与运行时崩溃覆盖层；真机冒烟轨（`npm run test:live`）按真人操作流验证默认布局可观测进度、真实 React 工程渲染交互以及脱离工作台独立 `typecheck` / `build` / `vite dev` / `vite preview`（可选 `--real-install` 实测真实 `npm install`）。
