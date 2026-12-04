# 采用基于原生 `fetch` 的薄模型协议适配层与两阶段受控 Agent Runtime，而非重型外部 Agent 框架

为确保国内各类 OpenAI 兼容中转端点、多 **Model Route** 主备熔断切换、精准 `AbortController` 取消与零黑盒测试可控性，我们决定在主进程自研基于 Node 原生 `fetch` 的四协议薄适配层（Anthropic / OpenAI-Compatible / Gemini / Ollama），并以“两阶段状态机（**Design Brief** 规划 → 确认 → 多 **Artboard** 生成）+ 阶段内有界 ReAct 工具循环”作为内置 **Design Flow** 运行时内核，同时以 `IAgentExecutionProvider` 接口为 V2 桥接外部 CLI Agent 预留抽象，不引入 Vercel AI SDK、LangChain 或 LangGraph 等重型外部框架。

## Considered Options

- **原生 `fetch` 四协议薄适配层 + 两阶段受控状态机与有界 ReAct 循环（已采纳）**：核心协议代码紧凑、零外部框架版本震荡；能精确识别 `429`/`5xx`/`401`/SSE 断流并驱动独立 **Model Route** 冷却熔断与无缝切备；原生兼容非标准中转代理 `baseUrl` 与本地 Loopback HTTP 确定性测试。
- **Vercel AI SDK（`ai` + 各 Provider 包）（已放弃）**：对标准官方端点上手快，但面对国内非标准兼容中转、自定义 Header/路径拼接以及细粒度流中途断流切备熔断时，往往需要层层绕过 SDK 封装，调试与升级维护成本反而更高。
- **LangChain / LangGraph 等重型 Agent 编排框架（已放弃）**：抽象层过厚、依赖体积庞大，与 Electron 桌面端轻量打包及固定三段式零指令 **Design Flow** 产品形态错配，且会弱化我们对 `L0`/`L1`/`L2` **Sandbox Tier** 拦截与前置 **Snapshot** 回滚的确定性控制。

## Consequences

- 主进程需维护四类常见 LLM HTTP/SSE 协议与 Tool Calling 响应的统一解析器和回归单元测试，但所有边界（超时、取消、429 切备、多模态附件适配）100% 透明可控。
- Phase 2 生成产物锁定自包含单文件 HTML（零外链，直连现有静态预览服务），工具写入契约按多文件友好接口设计，便于 Phase 3 无缝升级至 React/Vite 多文件工程。
