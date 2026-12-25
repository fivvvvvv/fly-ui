# Fly-UI

Fly-UI 是一个将 AI 设计技能封装为“零指令、可切换基底、所见即所得”体验的本地桌面可视化设计工作台。

## Language

### 工作台与画布

**Workbench Chrome**:
Fly-UI 桌面应用自身的界面外壳，包含顶栏、侧栏、属性检查器、弹窗与设置界面，不包含用户正在创作的设计作品内容。
_Avoid_: 软件界面, 框架, 外壳, 导航栏

**Canvas Stage**:
工作台中央可无限平移与缩放的创作空间，用于承载并排对比的多个 **Artboard**。
_Avoid_: 画布页面, 工作区, 舞台背景

**Artboard**:
位于 **Canvas Stage** 之上的单个独立设计画框，用于呈现与编辑用户的一份具体界面作品或分支方案。
_Avoid_: 画布, 卡片, 窗口, 页面

**Variant**:
在 **Canvas Stage** 上与源 **Artboard** 并排存在、可独立继续演进的分支 **Artboard**，用于并行探索不同的视觉风格或布局方向。
_Avoid_: 版本, 副本, 备选稿

**Snapshot**:
单个 **Artboard** 在编辑时间线上的不可变历史状态存档，用于随时回滚或派生出新的 **Variant**。
_Avoid_: 历史版本, 备份, 变体

**Design Mode**:
**Canvas Stage** 的默认编辑态，滚轮与拖拽控制舞台导航，点击 **Artboard** 内元素用于高亮选中、属性微调或局部指派 AI，不触发页面自身的交互跳转。
_Avoid_: 编辑模式, 选中模式

**Interact Mode**:
针对单个 **Artboard** 开启的真实预览态，解锁页面自身的点击、悬停、切换与滚动交互，退出后立即回到 **Design Mode**。
_Avoid_: 预览模式, 运行模式

### 布局模式与创作伴侣

**Canvas Dock**:
默认的工作台布局模式，由 **Canvas Stage** 占据全屏视野，底部悬浮宽幅 **Prismatic Composer**，历史对话与 **Design Brief** 按需滑出。
_Avoid_: 沉浸模式, 底部栏模式

**Studio Split**:
可自由拖拽宽度的经典左中右分栏工作台布局，适合在长对话流、多个 **Artboard** 与属性微调之间同步对照。
_Avoid_: 三栏模式, 分屏界面

**Dialogue Focus**:
面向长篇需求构思与 **Design Brief** 打磨的宽幅对话居中布局，以大视野写作和阅读为主、右侧辅以 **Artboard** 缩略预览。
_Avoid_: 聊天模式, 写作模式

**Prismatic Composer**:
承载自然语言指令、长篇需求文档与参考图附件的三态弹性输入坞，支持自动增高、一键展开宽幅写作浮层及超长文本芯片化折叠。
_Avoid_: 聊天框, 输入栏, Prompt 框

**Studio Companion**:
栖息于 **Prismatic Composer** 边缘的轻量像素伴侣，随输入、AI 生成与自检状态实时反馈且支持一键隐藏。
_Avoid_: 桌宠, 挂件, 装饰动画

### 主题与设计令牌

**App Theme**:
控制 **Workbench Chrome** 自身浅色、深色视觉外观的界面主题体系，独立于用户正在创作的任何设计作品。
_Avoid_: 主题, 皮肤, Token

**Project Tokens**:
属于用户当前设计项目的业务视觉规范（如品牌配色、字体排印、圆角与间距体系），可在切换不同 **Design Skill** 时跨画板延续。
_Avoid_: 主题, 样式表, App Theme

### 设计技能与预设

**Design Skill**:
决定 AI 设计方法论、知识检索方式与产物形态的底层设计技能基底，可在项目创作过程中自由切换。
_Avoid_: 插件, 模板, 提示词包

**Skill Preset**:
叠加在 **Design Skill** 之上的可视化编排层，将底层技能的复杂步骤与参数映射为面向普通用户的图形化交互控件。
_Avoid_: 技能配置, 适配器, 主题包

**Design Brief**:
在 AI 正式生成 **Artboard** 前向用户呈现的结构化风格确认摘要，用于快速拍板或微调本轮创作的 **Project Tokens**、美学方向与 **Variant** 数量。
_Avoid_: 需求单, 确认卡, 提示词草稿

### 执行引擎、模型路由与安全沙箱

**Design Flow**:
由编排器驱动的零指令三段式设计流水线，串联 **Design Skill** 检索、**Design Brief** 确认与 **Artboard** 生成。
_Avoid_: 生成流, 对话流程, 工作流管道

**Model Slot**:
按创作职责划分的模型角色槽位（`architect`、`vision`、`fast`），用于把不同能力与成本的推理任务解耦配置。
_Avoid_: 模型类型, 角色槽, 模型档位

**Model Route**:
挂载在某个 **Model Slot** 下的单条可独立鉴权与容灾切换的模型通道。
_Avoid_: 模型配置, API 通道, 线路

**Sandbox Tier**:
面向 **Design Skill** 工具与脚本调用的三级权限边界（`L0` 零风险读写、`L1` 受控本地脚本、`L2` 需审批的高危越界操作）。
_Avoid_: 安全级别, 权限模式

**Permission Prompt**:
当 **Design Skill** 或执行引擎触发 `L2` 级越界操作时，挂起流程并向用户征求审批决定的交互卡片。
_Avoid_: 授权弹窗, 风险提示框, 确认框

**Skill Registry**:
供 Fly-UI 在线检索、拉取与更新第三方 **Design Skill** 的远程技能源（默认 `skillhub.cn`，可选 `ClawHub` 或 GitHub）。
_Avoid_: 插件市场, 商店源, 仓库源

### 分层预览、Variant 树与资产管线

**Artifact Tier**:
按产物目录结构自动判定的 **Artboard** 预览形态层级，分为 `static`（单文件 HTML/SVG 静态直出）、`app-runtime`（自带标准最小工程脚手架、可脱离工作台独立构建与运行的 React 前端工程）与 `source-tree`（非 Web 原生代码树展示），显式区分于表示安全权限边界的 **Sandbox Tier**（`L0`/`L1`/`L2`）。
_Avoid_: 预览层级, 沙箱层级, 渲染层 L1/L2/L3

**Preview Engine**:
主进程托管在单一 `127.0.0.1` 环回端口上的统一预览网关，按 **Artifact Tier** 分别调度静态直出、单项目共享 Vite MPA 中间件、源码树视图及 **Mounted Repo** 环回反向代理，并统一注入预览桥接脚本。
_Avoid_: 预览服务器, 本地服务, Dev Server 池

**Mounted Repo**:
以 `repo` 模式挂载的外部本地代码仓库；Fly-UI 将自身元数据与探索期 **Artboard** 严格隔离在 `<repo>/.fly-ui/` 并引导配置 `.gitignore`，确保业务源码目录零污染。
_Avoid_: 外部项目, 绑定仓库, 关联工程

**Variant Tree**:
由源 **Artboard** 或任意历史 **Snapshot** 分叉派生、并在 **Canvas Stage** 中以父子连线呈现的并行探索树。
_Avoid_: 版本树, 分支图, 副本列表

**Asset Pipeline**:
负责离线图标内联、**Project Tokens** 联动矢量占位图替换、本地 `assets/` 图片托管及外链防裂图净化的资产管线。
_Avoid_: 图片服务, 图床兜底, 图标插件

### 源码双向同步与局部编辑

**Source Locator**:
仅在预览期附加于渲染节点、用于把 **Canvas Stage** 上的交互精确映射回磁盘源码文件与行列位置的临时坐标标记，绝不落盘到真实源码或导出产物。
_Avoid_: 元素 ID, DOM 路径, 行号标签

**Direct Patch**:
用户通过属性检查器微调可视属性时，绕过 AI 直接对 **Artboard** 磁盘真实源码执行的格式无损精准改写操作。
_Avoid_: 属性保存, 代码覆写, 热补丁

**Scoped Iteration**:
针对 **Artboard** 内单个受保护节点或画布框选局部区域发起的定向 AI 源码改写，仅作用于目标局部上下文并在写盘前自动留存前置 **Snapshot**。
_Avoid_: 局部重绘, 区域重生成, 内联聊天

**Dynamic Guard**:
当系统识别到选中节点的文案、样式或重复结构由动态表达式驱动时触发的只读保护状态，用于防止直改破坏源码逻辑并引导一键转入 **Scoped Iteration**。
_Avoid_: 动态锁定, 只读警告, 禁用态

### 执行可观测性与思考流

**Run Trace**:
对话流中记录单次 **Design Flow** 或 **Scoped Iteration** 全过程的实时演进载体，整合可折叠的 **Thinking Stream**、步进时间线与终态诊断详情。
_Avoid_: 日志卡, 气泡记录, 生成日志

**Thinking Stream**:
从模型流式响应中实时提取并严格隔离于产物代码之外的推理过程流，仅用于过程透明可视化与受限存档，绝不污染结构化解析或磁盘源码。
_Avoid_: 推理原文, 思考日志, 思维链文本

**Run Pill**:
驻留于 **Workbench Chrome** 顶栏的全局常驻执行指示器，用于在全部工作台布局下随时观测当前阶段、待办确认或失败告警，并一键定位至对应 **Run Trace**。
_Avoid_: 状态徽章, 进度弹窗, 加载条

### 离屏观测与视觉自检

**CDP Engine**:
主进程基于离屏隔离宿主与原生调试协议构建的无头观测与截屏引擎，负责多倍率出图、计算样式采集与 **Visual Audit** 信号抓取，独立于 **Canvas Stage** 中的 **Preview Engine** 交互预览帧。
_Avoid_: 截屏服务, 离屏浏览器, 调试器池

**Visual Audit**:
对单个 **Artboard** 执行的离屏渲染健康检测与多模态视觉缺陷评估过程，产出结构化问题清单与修复建议并沉淀至对应 **Run Trace**。
_Avoid_: 视觉体检, 页面检测, 截图检查

**Visual Self-Heal**:
依据 **Visual Audit** 检出的实质故障，在留存前置 **Snapshot** 后自动驱动源码补丁修复、复检并在引入回归时回滚的视觉闭环机制。
_Avoid_: 自动重绘, 视觉纠错, 自修复

