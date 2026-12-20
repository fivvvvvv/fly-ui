# 领域文档（Domain Docs）

指导各项工程技能在探索代码库时如何消费本仓库的领域文档。本仓库固定采用**单上下文（single-context）布局**。

## 探索前先阅读以下文档

- 仓库根目录的 **`GLOSSARY.md`**；
- **`docs/adr/`**：阅读与你即将修改的区域相关的 ADR（架构决策记录）。

若文件尚未创建请静默继续，由 `/domain-modeling`（通过 `/grill-with-docs` 或 `/improve-codebase-architecture` 触发）在术语或架构决策真正落地时按需补充。

## 目录结构

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-design-system-and-headless-primitives.md
│   └── ...
└── src/
```

## 使用术语表（Glossary）中的词汇

当你的输出需要命名某个领域概念时（例如 Issue 标题、重构方案、假设验证、测试名称），直接使用 `GLOSSARY.md` 中定义的正式术语，严禁替换为 `_Avoid_` 中的同义词（高特异性禁用词由 `scripts/check-guardrails.mjs` 自动拦截）。

如果你需要的概念尚未出现在术语表中，这是一个信号：要么你在发明项目并不使用的表述（请重新考虑），要么存在真实的术语缺口（记录下来以供 `/domain-modeling` 补充）。

## 显式标记 ADR 冲突

如果你的方案或输出与现有 ADR 相冲突，请明确指出，而不是静默覆盖：

> _与 ADR-0006（零污染源码插桩与格式无损 AST 补丁）存在冲突，但值得重新讨论，因为……_
