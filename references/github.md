# Git Pilot · Agent 的项目文档与 GitHub 维护手册

这份手册适用于 Git Pilot 管理的新项目。先执行项目的协作检查。写文档也要遵守文件分工。只有主会话可以操作 Git 暂存区、推送、PR 和发布。用户授权的动作直接执行，未覆盖的外部操作停在本地待交付状态。

## 一、动笔前先核实

1. 确认读者是谁、解决什么问题、交付的是源码、可运行应用、库还是命令行工具。阅读实际启动入口、包描述、锁文件、配置样例、测试、构建脚本和既有发布渠道。
2. 从项目定义取得准确的运行环境、版本范围和命令。对每条安装、启动、最小用例和测试命令，记录在哪个目录、哪种环境跑过，预期出现什么。检查程序实际响应，避免只看进程存在。
3. 把已实测、源码可推断、外部依赖未验证分开。无下载包、无 CI、无许可证时，不编造下载地址、构建徽章或授权条款。付费接口、真实写入、重置和迁移示例使用脱敏数据与隔离环境，缺少授权时不要真的操作线上系统。
4. 沿用仓库语言和版本习惯。面向中文读者时用中文讲行为，命令、参数、配置键、错误码保留真实名称。不要夹带本机目录、聊天记录、个人邮箱、客户、账号、凭据或内部发布笔记。

## 二、根据项目选择文档

| 场景 | 建议文件 | 要回答的问题 |
|---|---|---|
| 每个准备交付的项目 | README.md | 工具能做什么，怎样第一次成功运行，如何判断结果正确 |
| 有配置或接口 | .env.example、docs/configuration.md、docs/api.md | 必填项、默认值、配置位置、调用示例、错误与限流。样例只放虚构值 |
| 普通用户安装桌面程序 | README 的下载与使用、docs/troubleshooting.md | 下载哪个包、启动方式、数据保存位置、更新前注意事项 |
| 多人协作或长期维护 | CONTRIBUTING.md、.github/pull_request_template.md | 开发环境、分支、检查命令、提交粒度、PR 验收条件 |
| 面向外部使用者发布版本 | CHANGELOG.md、Release Notes | 可见变化、兼容性、迁移、回滚、已知问题 |
| 公共项目 | 经所有者确认的 LICENSE、SECURITY.md、第三方声明 | 许可范围、私密报告渠道、支持版本与第三方义务 |

按需建立这些文件。简单脚本通常一份 README 即可。已有文档按事实增量更新，避免覆盖维护者手写内容。模板放在安装包的 assets/ 下，按场景取用，删除示例占位与不适用章节。

### README 的写法

参考 [Standard Readme](https://github.com/RichardLitt/standard-readme) 和 [GitHub README 指南](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes)。使用 README.template.md 作为写作提纲。

- 标题下第一段用一句具体的话说清输入、动作和结果。例如“把本地 CSV 订单按店铺汇总，输出每家店铺的订单数和金额。”示例仅说明句式，实际功能必须核实。
- 用户最短成功路径放前面。桌面应用先写真实下载、安装和使用，源码运行另列。库和 CLI 先写最小安装与一段可以复制执行的调用。服务端交代依赖、端口、健康检查、停止方式。
- 选一个最小样例，给出输入、命令、可核对的输出或界面变化。说明会不会写入真实数据，是否支持预览、撤销、重试。涉及批量操作时说明部分成功、回执丢失和避免重复提交的方法。
- 设置表应包含配置键、必填性、默认值或来源和用途。真实凭据只写注入方法。不要用真实数据库截图或带令牌的示例。
- 开发章节写实际包管理器与锁文件、测试、Lint、构建和入口命令。单独说明系统差异。故障说明用“可见现象 → 原因 → 可验证的处理步骤”。长篇原理和 API 表放入 docs/，用相对链接引用。
- 最后逐条试跑可安全执行的命令，检查相对链接、文件名大小写、图片、代码围栏、版本和安装包是否一致。未实测的部分明确写出限制。删除空标题、过期路线图、重复版本表和模板提示。

## 三、哪些文件会进入 GitHub

Git 推送传输目标引用可达的提交。工作目录里删除某个文件，甚至新加忽略规则，都不能移除已经提交的旧版本。先按[代码审查](code-review.md)审查暂存内容，再逐条审查全部待推提交。合并前核对主线至候选的完整差异和独立复审结论。

| 决策 | 文件和目录 |
|---|---|
| 通常纳入 | 业务源码、测试和脱敏夹具、可复现构建所需的脚本、依赖清单、项目采用的锁文件、数据库结构迁移、无秘密的配置样例、必要静态资源、README、.gitignore、.gitattributes |
| 按用途审查 | .github/workflows/、部署脚本、容器配置、协作模板、第三方代码、模型、大图片、共享编辑器配置、LFS 指针、子模块引用、包管理器配置。检查权限、许可、引用地址与构建必要性 |
| 排除 | .env 与真实配置、Token、私钥、证书私钥、浏览器会话、Cookie、数据库快照、店铺数据、客户订单、日志、缓存、备份、临时预览和其他 Agent 的活动记录 |
| 默认走制品渠道 | exe、安装包、zip、dist、coverage、编译产物。仅在既有发布契约确实要求跟踪某些生成文件时精确列入 |
| 保留在本机 | Git Pilot 数据库、租约、交接、文件摘要、试做产物、.codex_backup/、运行目录和未确认归属的文件 |

新项目不提交根 AGENTS.md、协调数据库或本机标记。即使强制添加后删除，旧提交也可能包含文件，须暂停推送并处理。已有仓库的共享规则按原项目约定审查。不要批量移除已跟踪的文件或改写历史。

结合实际技术栈参考 [GitHub 的 gitignore 模板库](https://github.com/github/gitignore)。不要整体排除 tests、docs、.github、public 或所有 JSON 文件。用 `git check-ignore -v -- 相对路径` 检查具体规则，用 `git ls-files -- 相对路径` 判断是否已跟踪。公开和私有仓都要检查敏感数据。GitHub 对大文件的规则见[官方说明](https://docs.github.com/zh/repositories/working-with-files/managing-large-files/about-large-files-on-github)。

## 四、分支、Commit 和 PR

沿用 [GitHub Flow](https://docs.github.com/en/get-started/using-github/github-flow)。新仓默认 main，已有项目规则优先。按能单独验收的任务建分支，不按 Agent 建分支。同一功能的多个文件可一起提交，不混入无关重构。并行工作必须先收齐上交结果，按提交队列逐项验收，再处理共享配置与锁文件。

按 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/) 写标题。类型用 feat、fix、docs、test、refactor、perf、chore 等。示例为 `fix(orders): 防止超时后重复创建订单`。破坏性变更用 `!` 或规范约定的说明。不要只写“更新代码”“最终版”或版本号。长期维护分支、分支标签和版本使用现有项目约定。

1. 复核 `git status --short --branch`、`git diff --cached --check` 与完整暂存差异。使用 Git Pilot 的 stage 和 save 精确提交。不要直接把整个目录暂存。确认通过验证的完整 SHA、当前分支、实际 Git 根、待推提交和工作区都与计划相符。
2. 只在用户已明确授权创建远端时建仓。确认 owner/repo、可见性、当前 GitHub 身份和目标不存在。没有公开授权时不得公开。已有本地历史就创建空远端，不额外初始化 README、LICENSE 或 .gitignore。授权创建私有仓的例子为 `gh repo create $repo --private --source=. --remote=origin`，不附加自动推送参数。
3. 对已存在的远端，核对默认分支、所有读取和推送地址、URL 重写、镜像设置、推送触发的 Actions 和仓库保护。敏感 URL 不打印。多目标或计划不匹配时停止。用 `git ls-remote --exit-code --heads origin "refs/heads/$branch"` 读取目标。退出码 2 才可按未找到引用处理，连接错误不能视为目标不存在。已有目标须核对快进关系和他人提交，首次推送审阅完整可达历史。
4. 仅使用已验收的固定提交。初次推完整版本到 main 之前，确认本地已授权合入且包含完整业务实现。已有项目默认推同名任务分支，复用该任务的 PR。任务分支不存在时，不得擅自改推 main。

### 重构和重大迭代

有模块替换、旧功能下线、依赖迁移、命令或 API 调整时，先执行[重构专项检查](refactoring.md)。核实并更新所有仍受影响的入口、配置、说明和测试。已明确删除的旧文件也要精确纳入提交。仅新增忽略规则不会清除旧版本。静态候选须结合调用方和兼容性复核，不直接批量删除。

### 多次迭代后的首次推送

按[版本与历史手册](versions.md)复核从首个可追溯提交到当前版本的提交关系。按用户可见变化更新 CHANGELOG.md，保留以前的说明。明确版本、标签与实际提交的对应关系。推送分支名、标签和发布 Release 各有不同效果，需逐项核对授权。计划在本轮新建的引用可以在确认后纳入本次推送，其余缺失项保留并报告。

### 本地对象与远端引用检查

安装包内的 `scripts/preflight.mts` 检查当前已提交的 Git 对象、提交消息、已删除历史路径、大文件和常见私密内容。只读，使用 Node.js 24 以上，无 npm 依赖。先确认当前分支、工作区干净和真实身份。首次上传省略 base，增量上传使用已核实且本地存在的目标旧 SHA。新分支可用已确认在远端可达且为本分支祖先的主线提交，无法证明时省略 base。浅克隆、目标漂移或扫描不完整时不得按通过处理。

```powershell
$checker = Join-Path $skillDir 'scripts/preflight.mts'
$scan = @($checker, $projectRoot, '--branch', $branch, '--head', $approvedSha)
# $majorChange 由 Agent 根据任务判断，重构或重大迭代为 $true
if ($majorChange) { $scan += @('--refactor') }
# 准备向已核实的远端推送时，复用一次目标比对
if ($verifiedRemote) { $scan += @('--remote', $verifiedRemote) }
foreach ($name in $preservedBranches) { $scan += @('--keep', $name) }
if ($verifiedBase) { $scan += @('--base', $verifiedBase) }
node @scan
$scanExit = $LASTEXITCODE
```

退出码 0 表示自动检查结束，仍由 Agent 核对完整差异、文档和权限。2 表示阻断，3 表示需人工或 Agent 复核。大于 2 MiB 的对象、二进制文件等需另行核验。报告按规则、文件、行号及必要的引用目标定位，不打印正文或配置值。只读检查还会核对重构前后残留的直接引用，自动识别 refactor 分支、重构提交和约定式破坏性变更。它无法证明没有秘密，也不认证 GitHub 账号。需要时结合项目已采用的秘密扫描器。若敏感值曾暴露，先阻止传播，通知所有者按流程撤销或轮换，未经授权不改写历史。

检查结果中的 history 列出目标的可达提交数、各本地分支和标签、日志版本及遗漏项。未指定远端时不能据此断言 GitHub 已同步。指定远端时将相关引用合并为一次只读查询。远端分支已与 HEAD 一致时使用正式版本检查核实遗漏标签，不能重复推送已经成功的分支。

### 只推一次，只读回指定目标

单分支优先使用[安全发布器](publishing.md)。它在 plan 和 push 时执行内置预检，不要再对相同目标追加下方原生命令。已采用其他明确批准的发布通道时，下列示例只用于核对该通道的语义。禁止在发布器拒绝时绕过它。

在项目目录执行。下列示例要求 `$verifiedUrl`、`$branch`、`$approvedSha` 已获授权并完成检查，且已重新核实远端基线与主会话资格。实际地址不得包含凭据。任何检查失败、工作区仍有活动分工、未选定方案或临时工作树未收尾时，不进入推送步骤。检查结束与推送之间仍可能出现并发变更，保留服务端保护和 PR 门禁。

```powershell
if (!$approvedSha -or !$verifiedUrl -or !$branch) { throw '未锁定发布目标' }
if ((git branch --show-current) -cne $branch -or (git rev-parse HEAD) -ne $approvedSha) { throw '本地版本已变化' }
$pushExit = $null
try {
    git -c push.followTags=false push --porcelain --recurse-submodules=no $verifiedUrl "${approvedSha}:refs/heads/$branch"
    $pushExit = $LASTEXITCODE
} catch {
    Write-Warning '推送结果未知，只核对目标，不自动重推'
}
$receipt = git ls-remote --exit-code --heads $verifiedUrl "refs/heads/$branch"
if ($LASTEXITCODE -ne 0 -or !$receipt -or ($receipt -split '\s+')[0] -ne $approvedSha) {
    throw '远端提交待确认，保留原任务'
}
```

远端已推进到其他 SHA 时只检查目标提交的祖先关系，不盲目重复推送。首次成功后按需设置同名跟踪分支。禁止 `--force`、`--mirror`、`--all`、无选择的标签推送和整批重试。

## 五、推送后如何维护

主会话在交付前、PR 检查转为就绪或接手未完任务时按[合并提醒](merge-reminders.md)核对状态。只提示用户决定未授权的下一步。未经确认不合并，不要把已推送当成已合入。

| 时点 | Agent 动作 | 成功依据 |
|---|---|---|
| 推送后 | 记录仓库、分支、完整提交、核验结果。按来源和目标查现有 PR | 目标引用已核实，避免重复 PR |
| 评审中 | 同一任务继续原分支，修复评审意见，关联受影响测试。只查对应 PR 的检查状态 | 文件范围与描述一致，必要检查通过，未解决问题已处理 |
| 准备合并 | 复核目标主线、来源 SHA、合并策略、保护要求和授权。有合并队列时等待最终结果 | PR 回执为 MERGED，记录实际合并 SHA。Squash 后提交号可能变化 |
| 合并后 | 核对主线包含合入结果，必要时只更新主线引用并按手册快进。做最小真实入口回归 | 实际主线版本、文档与运行结果一致 |
| 发布与维护 | 仅按授权沿用既有发布渠道。更新变更日志、标签与兼容性说明，分别检查远端、下载包、实际运行版本 | 记录版本和包校验值，明确未验证部分 |
| 故障 | 保留日志和成功项，走独立修复或回退 PR。数据变更另核兼容性 | 验证恢复后的版本与实际行为，不重写公共历史 |

使用插件或 `gh pr list --repo $repo --state open --base $baseBranch --head $branch` 查重。已授权且确认没有同一 PR 时，使用 `gh pr create --repo $repo --base $baseBranch --head $branch --title $title --body-file $prBodyFile`。正文由 Agent 基于本次真实差异写成，覆盖动机、范围、验收、风险、文档和回滚。不要把空模板当作正文。团队需要长期模板时可使用 [GitHub PR 模板](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/creating-a-pull-request-template-for-your-repository)。

关注 `gh pr checks $pr --repo $repo` 与 `gh pr view $pr --repo $repo --json state,headRefOid,baseRefName,mergeCommit,mergedAt`。没有 CI 不能声称线上验证通过。需要定时监控另行授权，技能不会在会话外常驻。

每次修改命令、参数、API、依赖、配置、用户操作或版本时，同步修改相关文档。维护版本按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 组织面向用户的变化。有明确公共 API 且项目采用语义化版本时使用 [SemVer](https://semver.org/lang/zh-CN/)，不擅自改变已有编号体系。公开前由仓库所有者确认 [许可证](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository) 与第三方授权。

交付时分开说明本地提交、GitHub 分支、PR、主线合并、实际发版和运行状态。对未执行或未确认的环节如实标注。
