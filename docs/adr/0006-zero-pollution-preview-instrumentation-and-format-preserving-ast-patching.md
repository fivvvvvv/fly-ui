# 采用双解析器预览期内存插桩、格式无损区间 AST Patch 与字节级防抖撤销，而非源码落盘标记或内联样式覆盖

为在 Phase 4 落地真正的“源码单一事实来源（Code-as-Truth）”双向同步，彻底消除早期通过提示词要求 AI 手写 `data-fly-loc` 与 `.editable-text` 带来的源码污染，并确保可视化 **Direct Patch** 在 `static` HTML 与 `app-runtime` React + Tailwind v4 双层级上均不破坏原有缩进、注释、动态表达式与无损撤销体验，我们决定：

1. **双解析器预览期零污染内存插桩（Source Locator）**：
   - `static` HTML 在 [Preview Engine](../ARCHITECTURE.md) 内存响应期通过 `parse5`（开启 `sourceCodeLocationInfo`）按真实 DOM 位置注入 `data-fly-loc="index.html:<line>:<col>"` 及节点特征标记；
   - `app-runtime` TSX/JSX 在单项目共享 Vite 的 `flyMpaPlugin`（`enforce: 'pre'`）内通过 `@babel/parser` + `@babel/traverse` + `magic-string` 做内存 AST 插桩，注入相对于 `artboardDir` 的 POSIX 路径坐标 `data-fly-loc="<relPath>:<line>:<col>"` 及静态/动态诊断标记（区分动态文案、动态类名与 `.map()` 列表模板节点）；
   - 磁盘真实源码、**Snapshot** 与未来导出工程永远零 **Source Locator** 与桥接脚本残留；**Mounted Repo** 代理的外部 Dev Server 维持探索期只读基线，不做跨进程源码插桩与直写（业务源码写回后置至 Phase 5B 经 Diff 审阅完成）。
2. **格式无损区间 Patch 与 Tailwind 语义类合并（Direct Patch）**：
   - 所有属性直改通过 `magic-string` 精确字节区间替换写盘，100% 保留原文件缩进、空行与注释；
   - `app-runtime` 静态 `className` 优先通过 `tailwind-merge` 按语义族精准替换冲突工具类（如 `bg-blue-500` → `bg-[#1E293B]`、`p-4` → `p-[20px]`）；遇到动态 `className` 或动态文本表达式时触发 **Dynamic Guard** 绝不破坏代码，一键转入 **Scoped Iteration**；`.map()` 列表项允许直改静态共享样式类并提示同步作用于全部列表项；
   - `static` HTML 已有 Tailwind 类时按同等语义合并 `class`，否则合并更新 `style="..."`，纯文本子节点直接写回不再强依赖 `.editable-text` 包装；
   - 图片换图统一向源码写入干净相对路径 `./assets/<fileName>`，由 **Preview Engine** 在 `/artboard/<projectId>/<artboardId>/assets/<fileName>` 同源映射到项目资产目录，与 Phase 5B 独立源码导出路径完全一致。
3. **字节级防抖无损 Undo/Redo 与 `nextLoc` HMR 重绑**：
   - 主进程 **Direct Patch** 返回修改前后真实文件状态（或精准反向补丁）及更新后的 **`nextLoc`**；前端对连续滑块/输入做 400–600ms 防抖合并为单步 Undo 记录，`Cmd+Z / Cmd+Shift+Z` 字节级恢复原始源码（如还原回 `bg-blue-500` 而非 `bg-[#3B82F6]`），且单步微调不刷爆 **Snapshot** 胶片条；
   - `app-runtime` 写盘触发 Vite HMR 后，预览桥清除临时乐观内联样式并按 `nextLoc` 自动重绑选框与刷新计算样式。

## Considered Options

- **双解析器内存插桩 + 区间 AST Patch + `tailwind-merge` + 字节级防抖撤销（已采纳）**：兼顾 `static` 与 `app-runtime` 精确行列定位，磁盘源码与导出产物天然 0 残留，保留代码可读性与 Tailwind 惯用法，且彻底避免坐标漂移与 Undo 失真。
- **轻量正则标签扫描插桩与写回（已放弃）**：虽免于引入解析器依赖，但在 JSX 泛型、多行表达式属性、注释、条件渲染及嵌套同标签上极易误匹配或损坏源码语法。
- **Babel 全量 AST 重打印（`@babel/generator`）或统一写内联 `style={{ ... }}`（已放弃）**：全量重打印会破坏原文件格式与注释并造成大面积无意义 Diff；统一写内联样式会与 Tailwind 响应式/交互类冲突并污染产出代码质量。
- **每次属性微调均写入 CAS Snapshot 或仅在前端重放计算样式 Undo（已放弃）**：每步写 **Snapshot** 会导致拖动滑块时产生数十条无意义存档；前端按 `computedStyle` 反向回写会把语义类名（如 `bg-blue-500`）退化为任意值类（`bg-[#3B82F6]`）。

## Consequences

- `parse5`、`@babel/parser`、`@babel/traverse`、`@babel/types`、`magic-string` 与 `tailwind-merge` 需显式声明于 `package.json` 的 `dependencies`，确保 `electron-vite` 主进程 `externalizeDeps: true` 构建与 Phase 6 跨平台打包正确携带。
- Agent 编排提示词与内置离线示例工程将彻底移除手写 `data-fly-loc` 与 `.editable-text` 约束（保留对历史/测试数据中显式 `data-el-kind="dynamic"` 与 `.editable-text` 的向下兼容），使真实 LLM 生成的所有子元素均可天然被选中与直改。
- `canvas:patchElement` 契约与 `useHistoryStore` 将升级为支持返回 `nextLoc` 及文件级反向还原能力，同时新增只读源码上下文读取信道，为右侧 `Code` 检查器与 **Scoped Iteration** 精准上下文注入提供统一底座。
