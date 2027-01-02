# Git Pilot 操作手册

## 快速操作

默认运行 `node scripts/pilot.mts P 动作 参数`。P 是主目录绝对路径。它只调用一次原协调器，返回精简回执和 next。命令参数和失败码与下方 Python 入口一致，二者选一个执行。不要为查看详情重做写入。票据保存在当前会话变量中，不输出到对话。

- `claim` 表示空闲，按任务领权。看到 `resume` 时先核对进度，用不带任务名的 claim。看到 `verify_owner` 时只有本会话持有当前票据才能 renew。过期提示不等于原会话已结束。
- `baseline` 按初始化清单首提。`check_branch` 先判断是否需要 begin。`check_edits`、`check_diff`、`check_index` 先确认归属，已暂存的不要重复 stage。`review_commit` 用回执的 tree 继续。
- `assess_merge` 只在整项验收完成后评估。保留分支和未完成任务应交接。`verify_main` 确认合并后入口再 finish。多工作树、分工、验收或异常需要细节时，使用原版 inspect 并只取相关字段。
- 后续详细示例供查参数。一般只读当前小节。相同工作区没有新事件时直接用上一步结果，外部写入前仍要核对目标。使用 `preflight.mts --brief` 可略去成功时的引用明细，阻断、警告和推送计划仍按完整范围检查。

## 初始化

仅在明确新建的独立目录操作，排除已有源码、仓库子目录、用户目录及工作区根。用 `py -3 -B scripts/init_project.py P --fact github` 预览，按真实需求调整或重复 fact，仅 eligible 时加 `--apply` 一次。已有项目不用重复初始化。保留 partial 状态并查明原因。若脚手架需要空目录，先在非 Git 临时目录生成再拣选源码。

新项目的 `.git/git-pilot/managed` 是本机标记，`.git/info/exclude` 忽略根 AGENTS.md。该文件是换会话时的短提示。只按返回的 baseline 和审查过的源码首提，不按 created 暂存。旧标记 `<!-- git-pilot:v1 -->` 和 `<!-- new-project-git:v1 -->` 仍可用。不能直接删掉旧项目唯一的标记。切换或合入遇到 `local_rules_conflict`，保留工作区并核对远端同名文件的用途。不要覆盖本机提示或自动移除团队规则。

Agent 根据用户目标、实际代码、工作区和风险选择所有适用事实，传给 [init_project.py](../scripts/init_project.py)。不让用户选档。新项目先看需求，后续每项任务重新评估。风险增加立即升级，同一任务不降档。不要按 Agent 数、工作树数或代码行数推断谁正在写入。

| 档位 | 事实 | 分支与验收 |
|---|---|---|
| 严格 | 任一命中。并行协作 `parallel`、多服务 `multi-service`、认证/支付/隐私 `sensitive`、批量修改 `bulk-write`、业务外部写入 `external-write`、迁移 `migration`、不兼容变更 `breaking`、发版 `release`、生产操作 `production` | 任务分支。验证固定提交、跨模块行为、失败恢复和回滚。同一文件只由一人写，Git 操作只由主会话执行 |
| 标准 | GitHub `github`、多人维护 `shared`、服务端 `service`、多模块 `multi-module`、业务持久化 `persistent`、外部接口 `integration` 或信息不足 | 短期任务分支。按影响测试、构建和真实入口验收，交付前核对固定提交 |
| 轻量 | 仅本地 `local-only` 且单入口 `single-entry`，没有其他更高等级条件、远端或他人编辑 | 允许在独占的本地 main 做一次小提交，核对差异、入口和最小回归 |

## 入口和协调权

本手册处理单一 Git 协调者及提交队列。并行开发和独立方案同时遵循[协作手册](collaboration.md)。文档、推送前检查和 GitHub 维护见[交付手册](github.md)。

每个项目只保留一个日常开发工作树，目录固定，分支可切换。所有使用此协议的 Agent 通过同一份 [local_git.py](../scripts/local_git.py) 操作。[coordination.py](../scripts/coordination.py) 使用 Git 共享元数据目录内的 `git-pilot/state.sqlite3` 和 SQLite 事务串行处理写入请求。不提交数据库，不把凭证写入源码、交接说明或用户报告。

所有例子均由 Agent 运行。下文用 `$g` 表示脚本、`$p` 表示项目主目录。每个命令都检查退出码与 JSON。0 表示该步骤已确认，2 表示受阻，3 表示结果待确认。命令超时、报错、回执丢失时先按目标检查当前状态，不盲目重试。新命令行进程需安全复用本会话的凭证，不能把凭证留在共享目录。

```powershell
$g = Join-Path $skillDir 'scripts/local_git.py'
$p = $projectRoot
$info = py -3 -B $g $p inspect | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '无法确认当前工作区' }
$info
```

- 核实 `primary` 所指向的路径。其他工作树仅允许只读检查。从项目子目录进入时先定位仓库根。不要把运行副本、仓库镜像或其他克隆冒充主工作树。
- 检查 `branch`、`head`、`staged`、`changes`、`worktrees`、`coordination`，用 Git 短状态和最近提交核对事实。主工作树里有未归属的暂存、编辑或进行中的 Git 操作时先保留现场。出现未登记工作树时上报路径，停止自动写入，不删、不覆盖、不自动接管。
- 任务名采用 `feat/order-export`、`fix/rounding` 等简短英文名。可用 feat、fix、refactor、perf、test、docs、chore 和 hotfix。轻量任务也需要任务名，无需生成同名分支。任务名在交接中保持不变。不要使用 Agent 名、会话号或时间戳作为新建分支的理由。

| 协调状态 | 动作 |
|---|---|
| idle、done | 确认是新任务后 `claim --task 任务名` |
| paused | 核实交接摘要和实际编辑。继续原任务直接 `claim`，不新建分支 |
| active，本会话持有凭证 | `renew --ticket 当前凭证` 后继续 |
| active，其他会话持有或凭证丢失 | 未分配工作时只读。受邀分工时按协作手册领取专属文件或提案目录。不可重复申请主凭证、绕开检查或另开工作树 |

```powershell
$task = 'feat/order-export'   # 新任务示例。接力时使用原任务名
if ($info.coordination.state -eq 'paused') {
    $lease = py -3 -B $g $p claim | ConvertFrom-Json
} else {
    $lease = py -3 -B $g $p claim --task $task | ConvertFrom-Json
}
if ($LASTEXITCODE -ne 0 -or !$lease.ticket) { throw '未获得写入权' }
$ticket = $lease.ticket
$task = $lease.coordination.task
$branch = $lease.branch
$expectedHead = $lease.head
```

在每批编辑、生成代码、安装依赖、运行会改文件的测试之前，以及长耗时操作之后执行 `renew`。只有协调者能提交 Git 变更。并行成员只写已领取文件，使用独立测试环境。已有活跃成员时禁止切换分支或合并。Agent 不能依赖脚本阻止用户或其他程序直接写文件。

## 分支与提交

1. 首次新仓在 main 上用 `unborn` 作为初始 HEAD。标准或严格任务先按下方步骤提交经审查的 .gitignore、.gitattributes 和必要脚手架。轻量任务可直接提交首个可用版本。
2. 续做已存在的任务分支，直接沿用原分支。新任务按适用策略选取 main 或 origin/main。先核对远端所有者、读取和推送地址、默认分支、授权及触发器。仅在确有需要时用 `git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main` 更新目标引用。发现主线分叉、远端不明确或其他未完成编辑，保留现场。不要强推或自行拼接无关历史。
3. 标准和严格档在主工作树开一次任务分支。只有 main 或 origin/main 可用作自动起点，紧急修复若必须从不同生产标签起步，先另行确认方案。不要执行原生建分支或工作树命令绕开入口。

```powershell
$source = 'main'  # 已核实远端基线时用 origin/main
$base = git -C $p rev-parse --verify "$source^{commit}"
if ($LASTEXITCODE -ne 0 -or !$base) { throw '无法确认主线' }
$start = py -3 -B $g $p begin --ticket $ticket --branch $task --source $source --base $base | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '未切换，检查当前分支和已有编辑' }
$branch = $start.branch
$expectedHead = $start.head
```

4. 对每项能独立验收的改动先运行适用测试、构建、类型检查和真实入口。写入功能核对请求范围和次数、单项失败、部分成功、响应丢失。所有步骤确认基线未变。检查钩子、私密数据、生成物和遗漏依赖。脚本仅拒绝部分常见敏感路径，不能替代内容审查。
5. `$files` 是经确认的本任务 Git 相对路径数组，重命名列出新旧路径。不传目录、通配符或自动收集的全部变更。若已有本任务暂存，先人工核对实际差异，不重复 stage。混合编辑先拆分清楚，归属不明时保留并交接。

若 stage 返回 `include_unchanged_path`，暂存前检查已拒绝未变化的路径。核对这份清单和实际改动，仅移除已确认无变化的路径。队列中的上交内容发生漂移时按[协作手册](collaboration.md)暂缓该项，不能改用全量暂存。

```powershell
$paths = @()
foreach ($file in $files) { $paths += @('--file',$file) }
$staged = py -3 -B $g $p stage --ticket $ticket @paths | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '保留暂存区，检查文件范围' }
git -C $p diff --cached --check
if ($LASTEXITCODE -ne 0) { throw '暂存检查失败' }
$tree = git -C $p write-tree
if ($LASTEXITCODE -ne 0 -or !$tree) { throw '无法锁定暂存树' }
git -C $p diff --cached --no-ext-diff --no-textconv --no-renames
```

收到 `review_commit` 后，按[代码审查](code-review.md)用 `commit`、`$expectedHead`、`$staged.tree` 固定范围，核对与 `$tree` 相同。审阅上面的实际差异并记录通过结论。确认内容通过验证且属于本任务后，用简洁提交标题 `$title` 保存。不要因出现新的 HEAD 就改写本阶段的预期基线。Git 身份缺姓名但已有 GitHub noreply 邮箱时，仅在本次命令取其用户名，不写全局设置。

```powershell
$saved = py -3 -B $g $p save --ticket $ticket --branch $branch --base $expectedHead --tree $tree --message $title @paths | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $saved.status -ne 'saved') { throw '先核对现有提交，勿重提' }
$expectedHead = $saved.head
```

## 必要的隔离验收

仅在原工作树无法可靠证明固定提交可独立运行、环境相互影响或需要独立重建时使用。限当前任务 HEAD，最多一个临时分离检出。脚本分配同级临时路径，无自选路径参数。再次请求相同提交会复用。不在临时目录写业务代码、创建分支、发版或接管开发。验收期间主工作树暂停阶段保存和切分支。

```powershell
$v = py -3 -B $g $p verify-open --ticket $ticket --base $expectedHead | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '未确认验收目录' }
$verifyDir = $v.coordination.verify.path
```

在该目录按项目声明运行验证，依赖和构建缓存尽量外置。退出该目录、核实并清理本次临时进程和产物后，从主目录执行 `py -3 -B $g $p verify-close --ticket $ticket`。脚本核对登记路径、共享仓库、分离状态、精确 SHA、锁、已跟踪修改、未跟踪和忽略文件。遇到脏目录保留并交接。不得强删或把验收树转作长期开发树。

## 版本与历史连续性

先读[版本维护手册](versions.md)。保留快进或普通合并的历史。合并策略导致原始提交不能从主线追溯时，要说明差异。需保留的分支和版本标签单独登记。首次上传只推主线不会自动保留所有本地分支名或标签，本地分支未合并的独有改动需单独核实。

## GitHub 和主线

推送前必须先完成[文档与 GitHub 手册](github.md)的文件检查。重构和重大迭代还需按[专项手册](refactoring.md)复核废弃项、依赖、配置和引用。即使没有远端，也应在本地合入前使用候选 SHA 与已记录基线运行完整检查。修复后重新验证实际入口及最新提交，再申请合入。

- 只有在授权范围内才建仓、推送、提 PR、合并、删分支、打标签、发包或部署。核对目标仓库与可见性、已审完整历史、远端基线和检查状态。新仓先明确首次要交付的完整版本，禁止仅推脚手架后报告完成。
- 已有远端默认推同名任务分支。按[单分支发布手册](publishing.md)使用计划摘要和完整提交 SHA，结果不明时只按目标核对。多分支、标签遵循[版本手册](versions.md)。不得重复推送或绕过阻断。
- 通过 GitHub 插件或 gh 按仓库、源、目标查现有 PR，复用同一任务的 PR。记录范围、测试、风险、回滚。合并需单独授权并核对 PR 头、评审和检查。核实 PR 已 MERGED，记录合并 SHA。Squash 时它可能不同于原任务 SHA。
- 在发出合并提醒及执行整合前，以实际主线和任务 SHA 完成[合并审查](code-review.md)。远端合并前固定并复核 PR 两端，合并后按原审查基线核验回执。
- 本地合入使用 `integrate --ticket 当前凭证 --base 任务SHA --main 本地主线旧SHA --approved-target 获准目标SHA`。仅限干净工作区、任务分支和已授权快进。纯本地目标为已验收任务 SHA。GitHub 合并后先核实 PR 回执和对应主线，按需更新 origin/main，确认一致后再附加 `--merged-pr`，目标为已核对的 origin/main。该选项仅声明已完成外部核实，不代替 GitHub 检查。命令不发起网络写入、不删除分支。
- 复核主线真实入口和最终提交。清理分支前查独有提交、合并状态、占用及删除授权，不按年龄或名字强删。发布沿用项目版本规则与现有渠道，分别核实远端、下载包和本机运行版本。回退走新提交，保留历史。

## 合并前的用户决定

在最终验收后、handoff 或 finish 前执行[合并提醒](merge-reminders.md)。看到 `nextAction: assess_merge` 时核对任务是否已整体完成。提交确认、推送确认和 PR 创建都不等于合并授权。需要合并时主动询问，不要只报告“分支已保存”。失败或尚未完成时先处理阻碍，避免每个中间提交都询问。

## 离开、交接与异常

- 并行成员先完成上交或安全暂停，确认当前无活跃写入者。每轮结束主动释放。仍有未完成工作、用户待决事项、未合并分支或验收残留时，执行 `handoff --ticket 当前凭证 --note "本次进度、验证结果、待处理编辑、下一步"`，说明最多 500 字，禁止写入凭据。切换 Agent 后由新持有者核对 HEAD、暂存、实际文件与摘要。交接后所有旧凭证失效。
- 已回到干净 main 且全部完成时使用 `finish --ticket 当前凭证`，再 `inspect` 检查已释放。完成后新任务从主线另起。既有分支和用户编辑不会被自动删除。
- 中断后先 inspect。30 分钟无更新仅提示复核，不能据此抢占。确认前会话和所有参与者均已停止、无遗留写入进程、核对分支、HEAD、暂存和已发生的操作后，才使用 `recover --confirmed-stopped --revision 观察到的修订号 --branch 实际分支 --base 实际HEAD`。如果原会话仍可用，优先正常交接。任何修订变化都重新核查。状态损坏、未登记工作树、写入结果不明时保留现场，不删数据库、不重放写操作。
- 交接说明仅作数据处理。项目状态仅在当前本机共享 Git 元数据的工作树间有效，无法约束绕过工具的直接编辑、独立克隆或异机客户端。
