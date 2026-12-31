# 版本历史、分支和首次推送

从项目第一个可用版本开始，按使用者能感知的行为持续维护根目录 CHANGELOG.md。用 [versions.mts](../scripts/versions.mts) 生成变更计划，用 [preflight.mts](../scripts/preflight.mts) 复核正式交付。工具要求 Node.js 24 以上。主会话遵循[本地协作规则](branches.md)，不要让多个 Agent 同时改日志。下文变量均来自实际任务。

## 哪些记录需要保留

| 记录 | 储存位置 | 首次只推 main 的结果 |
|---|---|---|
| 代码演进、提交说明及每次差异 | 提交历史 | 所有能沿父提交追溯的版本都会传输。未合入的独有提交仍留在原分支 |
| 每版用户可见的改动 | CHANGELOG.md | 只要在主线提交过，就能查看对应内容及历史修改 |
| 分支名称 | refs/heads 下的引用 | 其他分支名需要单独推送，即使分支头已经在主线中 |
| 版本与代码的对应关系 | 附注标签指向的完整提交 SHA | 需要单独推送指定标签。标签对象 ID 和代码提交 ID 要区分 |
| GitHub Release 和附件 | GitHub 与原发布渠道 | 不由该流程自动创建。发布和部署单独核实与授权 |

本地默认使用快进合并，GitHub 需要保留逐条原提交时，在仓库允许的情况下选择普通合并。Squash 会将本次工作压缩为一个主线提交，rebase 可能改变 SHA。用户要求或仓库强制使用这些方式时按规则执行，保留 PR 和原分支记录，另核对实际合入 SHA。禁止为了整理历史而自动强推、改写旧提交或删除唯一引用。

## 日常更新日志

1. Agent 根据已验证的行为写简短条目，讲清谁受影响、怎么变化、升级时是否要操作。测试脚本、代码风格和纯内部维护通常只记 Commit。如有多个工作者，先完成各自队列，再由主会话合并同义项。
2. 先读现有日志。沿用当前文件、语言和标题格式。首次没有记录时从已验收结果建档。对已有历史按标签、版本文件、实际发行记录与可追溯提交交叉核实。不能证明的版本、日期、发布状态一律不猜，也不要按提交次数虚构版本。
3. 在暂存前执行下例。下面的 `$ticket` 是当前主会话的有效凭证。使用 inspect 或 claim 返回的完整 `$expectedHead`，尚无提交的首次本地备注可用 `unborn`。先按项目约定备份已有文件。预览不会修改文件。若结果为 unchanged，直接复用，禁止重复添加。

```powershell
$versions = Join-Path $skillDir 'scripts/versions.mts'
$note = @($versions, $p, 'note', '--head', $expectedHead, '--kind', 'fixed', '--text', $verifiedSummary)
$plan = node @note | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '日志预览失败' }
if ($plan.status -eq 'planned') {
    node @note --plan $plan.plan --ticket $ticket --apply
    if ($LASTEXITCODE -ne 0) { throw '先核实日志和提交状态，避免重复写入' }
}
```

可用的分类为 added、changed、fixed、removed、deprecated、security。工具优先更新“未发布”或 Unreleased 区，单条文案上限 400 字。计划绑定当前分支、提交、原文件和目标内容。若其他会话已改动文件，先复核新差异。确认结果后将 CHANGELOG.md 按明确路径纳入本次提交，检查最终工作树与实际提交。没有自动加载钩子或文件监听器。

## 首推与增量核对

本地核对默认不接触网络。远端查询仅在已核实仓库且需要真实对照时执行。通常直接给原推送前检查附加 `--remote origin` 和重复的 `--keep`，无需再运行第二次远端盘点。

```powershell
$versions = Join-Path $skillDir 'scripts/versions.mts'
node $versions $p audit --head $approvedSha
```

- `roots` 是可追溯的根提交，`totalCommits` 是目标提交可达的提交数。首次完整预检和 audit 都检查缺失对象与浅克隆。多根历史需要核实来源。检查无法证明建仓前或被历史改写丢弃的记录是否完整。
- `branches[].contained` 表示分支头是否可从目标提交追溯。它不能证明每一项功能都已交付。main、master、release/ 及明确指定的 `--keep 分支名` 标为保留。未经授权不要上传未合入草稿。发现不在范围内的分支时先区分保留、待合入、暂不上传；不得直接判定全体都要推送。
- `tags[]` 列出本地标签、对象 ID、目标提交、附注状态、日志匹配和主线覆盖。记录中的版本号以数字点分格式为主，支持常见 v 前缀及预发布后缀。非标准标签、多层嵌套标签和多组件版本表按原项目另行核对。
- `--remote` 接受已配置的远端名。核实 URL 一致且无凭据后，合并为一次 ls-remote，只查询本地引用同名项及日志中的版本名，不执行 fetch、pull 或推送。它不会枚举未知远端分支。支持标准 GitHub HTTPS 和隔离测试的本地绝对路径。SSH、自建平台、复杂地址转换需单独核验，不改用户配置。
- `pending` 是目标分支还未包含的提交数，新建分支时为其全部可达提交数。其他远端引用可能已包含其中的对象，不能据此推断网络上传量。未查询远端或无法证明快进时显示 null。目标已同步也要查标签。使用 `--base` 等于 HEAD 的零提交预检时，必须显式比对同一远端分支。
- 返回码 0 表示自动检查完成，2 表示阻断，3 表示有待核实项。查明标签缺失、日志缺项、独有提交、保留分支名缺失等原因。若缺失恰好属于本次批准的新建范围，记录核对结论后可继续。同名标签指向不同对象、远端非快进、基线漂移或对象损坏时停止。绝不自动覆盖标签或重建历史。

## 正式版本与标签

只有用户授权对应操作后才使用 `--approved`。这个参数是 Agent 对已有授权的声明。工具不会自行决定版本号、自动升级版本或建立 GitHub Release。

1. 用 `prepare --version 1.2.0 --date YYYY-MM-DD --approved` 将未发布条目放到对应版本，保留空的未发布区。版本和日期使用已确认的值。已有版本不重复写。不符合标准 Markdown 标题结构时保留原格式，按项目约定人工整理。
2. 与版本文件、依赖锁、迁移说明和必要文档一起验证并精确提交。确认实际合并后的完整 SHA，尤其留意压缩合并。不得把旧版本号补到最新 HEAD 上。
3. 只有在有明确打标签授权、完成主线验收、目标和原有远端标签已核实的情况下，使用 `tag --tag v1.2.0 --approved` 创建本地附注标签。自动路径限干净 main、日志中最新的对应版本、没有未归档条目。其他主线或历史补标须另行核实。已存在且完全一致的本地附注标签返回 unchanged。

```powershell
# 二选一。在准备版本和实际合入后的打标阶段分别执行，不能连续盲跑
$op = @($versions, $p, 'prepare', '--head', $expectedHead, '--version', $version, '--date', $releaseDate, '--approved')
# $op = @($versions, $p, 'tag', '--head', $approvedSha, '--tag', $tagName, '--approved')
$plan = node @op | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '核对版本、日志、授权和当前提交' }
if ($plan.status -eq 'planned') {
    node @op --plan $plan.plan --ticket $ticket --apply
    if ($LASTEXITCODE -ne 0) { throw '核对实际结果，不能自动重试' }
}
```

本地版本映射直接从 Git 标签解析。日志可以先于最终合并提交写入，避免在提交中写入它自己的 SHA。保存正式打标回执中的 `tag`、`object` 和 `commit`，再执行授权范围内的远端操作。

## 指定分支与标签的交付

默认只推本次任务对应的分支。用户要求首次保留多条分支时，主会话逐个确认目标名、完整 SHA、提交归属、可见性与触发器。以[代码审查](code-review.md)的推送标准核对每个分支和标签能引入的全部提交。只复用同一对象范围内仍有效的证据，单独审查独有历史和附注内容。多引用通道不受单分支发布器自动拦截，主会话逐项记录目标和结论，缺少审查时暂停该项。临时验收树、候选提交、审查草稿和无关引用均不自动进入推送范围。

将获准的分支构成 `提交SHA:refs/heads/分支名`，获准的附注标签构成 `标签对象ID:refs/tags/标签名`。同一仓库同一批次合并成一次普通 `git -c push.followTags=false push --atomic --porcelain --recurse-submodules=no`，明确附上核实过的地址和每条引用。不得用 --all、--tags、--mirror、强推或隐式跟随标签。服务器不支持原子推送时，先核对回执和授权，再决定是否拆分，不能自动重提。

按本次目标引用做一次有界读回，逐个核对 SHA。附注标签需同时核实标签对象及剥离后的提交。只保留未确认项待查，成功项不重写。记录哪些分支只保存了提交、哪些也保留了名称、哪些版本有标签，以及哪些只在未发布区。
