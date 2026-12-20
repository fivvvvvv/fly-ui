# Issue Tracker：GitHub

本仓库的 Issue 与规格说明（specs）均存放在 GitHub Issues 中，所有操作统一使用 `gh` CLI。

## 操作约定

- **创建 Issue**：`gh issue create --title "..." --body "..."`。多行正文请使用 heredoc。
- **读取 Issue**：`gh issue view <number> --json number,title,body,labels,comments`。
- **列出 Issue**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需配合 `--label` 与 `--state` 过滤。
- **将 Issue 设为父 Issue 的子任务（sub-issue）**：`gh issue create --parent <parent> ...`，或创建后执行 `gh issue edit <parent> --add-sub-issue <child>`（需 `gh` 2.94+）。旧版 `gh` 可使用：`gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`（这里的 database id 获取方式见下方**阻塞关系**）。若未启用 sub-issue 功能，则在子 Issue 正文顶部添加 `Part of #<parent>`。
- **阻塞关系（Blocking）**：使用 GitHub **原生 Issue 依赖（native issue dependencies）**，这是界面可见的标准方式。使用 `gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>`（需 `gh` 2.94+）添加依赖。旧版 `gh` 可使用：`gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`，其中 `<blocker-db-id>` 为阻塞 Issue 的数字 **database id**（通过 `gh api repos/<owner>/<repo>/issues/<n> --jq .id` 获取，_不是_ `#number` 或 `node_id`）。若无法使用原生依赖，则在子 Issue 正文顶部回退使用 `Blocked by: #<n>, #<n>`。当所有阻塞项均关闭时，任务即解除阻塞。
- **统计未关闭的阻塞项**：`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`（仅统计 open 状态的阻塞项；为 `0` 表示可开始）。`gh issue view <n> --json blockedBy` 会同时列出已关闭的阻塞项，因此需过滤：`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`。
- **评论 Issue**：`gh issue comment <number> --body "..."`。
- **添加 / 移除标签**：`gh issue edit <number> --add-label "..."` / `--remove-label "..."`。
- **关闭 Issue**：先通过 `gh issue comment <number> --body "..."` 发表说明，再执行 `gh issue close <number>`。对于已关闭的 Issue，`gh issue close --comment` 会丢弃评论且仍返回退出码 0。
- **Shell 与 CI 查询约定**：在 `zsh` 下发送含反引号的 Issue/PR 正文或评论时，一律使用单引号 heredoc（`cat <<'EOF' | gh pr comment <n> --body-file -` 或 `gh api ... -F body=@-`），避免双引号把反引号当成命令替换执行；使用 `gh run list --commit "$(git rev-parse HEAD)"` 查询 CI 运行记录时须传 40 位完整 SHA（短 SHA 返回空）。

仓库信息由 `git remote -v` 自动推断；在本地克隆目录中运行 `gh` 时会自动识别。

仅向用户自己的仓库提交 Issue。切勿向 `mattpocock/skills`（技能来源仓库）提交 Issue，除非用户本人拥有该仓库。在 fork 仓库中，`gh` 可能会默认指向父仓库，因此在每次会话首次执行 `gh issue create` 前，请先运行 `gh repo view --json nameWithOwner` 检查目标仓库，若不是用户的仓库则需先与用户确认。

## 将 Pull Request 作为分诊入口

**PRs as a request surface: no.** _（若本仓库将外部 PR 视为功能请求，请将其改为 `yes`；`/triage` 会读取此标记。）_

当设置为 `yes` 时，PR 将与 Issue 共用相同的标签与状态流转，使用对应的 `gh pr` 命令：

- **读取 PR**：`gh pr view <number>`，然后运行 `gh pr view <number> --comments`（非 TTY 环境下 `--comments` 仅输出评论而不含正文），以及 `gh pr diff <number>` 查看 diff。
- **列出待分诊的外部 PR**：`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论 / 打标 / 关闭**：`gh pr comment`、`gh pr edit --add-label`/`--remove-label`、`gh pr close`。

GitHub 的 Issue 与 PR 共用同一套编号空间，因此单独的 `#42` 可能是 Issue 也可能是 PR：可先尝试 `gh pr view 42`，失败再回退到 `gh issue view 42`。

## 当技能要求“publish to the issue tracker”时

创建一个 GitHub Issue。

## 当技能要求“fetch the relevant ticket”时

按照上方**读取 Issue**的方式读取。

## Wayfinding 操作约定

供 `/wayfinder` 使用。**地图（map）**是一个单独的 Issue，其**子 Issue（child）**作为具体任务票据。

- **Map**：带有 `wayfinder:map` 标签的单个 Issue，正文包含 Notes / Decisions-so-far / Fog。创建命令：`gh issue create --label wayfinder:map`。
- **Child ticket**：作为 GitHub sub-issue 关联到 map 的 Issue（见上方**将 Issue 设为父 Issue 的子任务**）。若未启用 sub-issue，则将子 Issue 加入 map 正文的任务列表，并在子 Issue 正文顶部写上 `Part of #<map>`。标签格式为 `wayfinder:<type>`（`research`/`prototype`/`grilling`/`task`）。认领后将 ticket 指派给当前负责的开发者。
- **Blocking**：见上方操作约定中的**阻塞关系**。
- **前沿任务查询（Frontier query）**：按 map 顺序，列出 map 下未指派且无未关闭阻塞项的 open 状态 sub-issue，取第一条。命令：`gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`。若未启用 sub-issue，则从 map 正文的任务列表中读取子 Issue，并排除已有指派人或 `Blocked by` 行中含 open Issue 的条目。
- **认领（Claim）**：`gh issue edit <n> --add-assignee @me`，作为会话的首次写操作。
- **解决（Resolve）**：先 `gh issue comment <n> --body "<answer>"`，再 `gh issue close <n>`，然后在 map 的 Decisions-so-far 中追加一条上下文指针（摘要 + 链接）。
