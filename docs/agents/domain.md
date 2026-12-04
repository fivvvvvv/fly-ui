# 领域文档（Domain Docs）

指导各项工程技能在探索代码库时如何消费本仓库的领域文档。

## 探索前先阅读以下文档

- 仓库根目录的 **`GLOSSARY.md`**，或
- 仓库根目录的 **`GLOSSARY-MAP.md`**（若存在）：它指向各上下文（context）独立的 `GLOSSARY.md`，请阅读与当前主题相关的部分。
- **`docs/adr/`**：阅读与你即将修改的区域相关的 ADR（架构决策记录）。在多上下文（multi-context）仓库中，也请检查 `src/<context>/docs/adr/` 下的局部决策。

如果上述任何文件不存在，**请静默继续**。不要标记它们缺失，也不要主动建议提前创建它们。`/domain-modeling` 技能（通过 `/grill-with-docs` 和 `/improve-codebase-architecture` 触发）会在术语或架构决策真正落地时按需创建它们。

## 文件结构

单上下文仓库（Single-context，大多数仓库采用此结构）：

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

多上下文仓库（Multi-context，根目录存在 `GLOSSARY-MAP.md`）：

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← 系统级决策
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← 上下文级决策
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 使用术语表（Glossary）中的词汇

当你的输出需要命名某个领域概念时（例如 Issue 标题、重构方案、假设验证、测试名称），请使用 `GLOSSARY.md` 中定义的术语。不要擅自替换为术语表明确避免的同义词。

如果你需要的概念尚未出现在术语表中，这是一个信号：要么你在发明项目并不使用的表述（请重新考虑），要么存在真实的术语缺口（记录下来以供 `/domain-modeling` 补充）。

## 显式标记 ADR 冲突

如果你的方案或输出与现有 ADR 相冲突，请明确指出，而不是静默覆盖：

> _与 ADR-0007（event-sourced orders）存在冲突，但值得重新讨论，因为……_
