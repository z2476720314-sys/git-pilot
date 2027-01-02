# Git Pilot

Git Pilot 是一个用于本地 Git 协作的 Agent Skill。它根据风险选择分支与验收方式，在同一主工作树协调文件分工、交接、阶段提交和 GitHub 交付。

## 快速开始

适合用 Codex 等支持 Agent Skills 的工具开发新项目，也可以继续维护已经采用 Git Pilot 的项目。单机协作共享一个开发工作树，按文件登记并行工作。仅在必要的独立验收或方案试做时创建临时检出。

**环境**　Git、Node.js 24 以上和 Python 3.10 以上。内置命令不需要安装 npm 依赖。GitHub 交付还需要已获授权的 GitHub 插件或 CLI。本机验证环境为 Windows、Node.js 26、Python 3.14 和 Git 2.55。

在 PowerShell 中安装到当前用户的技能目录。若已有同名目录，应先检查已有修改和来源，保留原目录。

```powershell
$skills = Join-Path $HOME '.agents/skills'
$target = Join-Path $skills 'git-pilot'
if (Test-Path -LiteralPath $target) { throw '请先核对已有安装' }
New-Item -ItemType Directory -Path $skills -Force | Out-Null
git clone https://github.com/z2476720314-sys/git-pilot.git $target
```

新会话中可以直接描述项目，也可以显式调用技能。

> 使用 $git-pilot 创建一个本地工具，按任务维护 Git，未经授权不向远端写入。

Skill 会核对目录、评估复杂度、选择任务分支、验证并在本地保存。既有未标记的项目不会被自动迁移。并发控制对遵守同一协议的 Agent 生效，无法拦截其他工具绕过入口的写入。不会安装后台服务或更改全局 Git 配置。

## 本地协作与开销

新项目把受管标记和协调状态保存在 `.git/git-pilot/`。根目录的 AGENTS.md 只保留一段本地接手提示，由 `.git/info/exclude` 忽略。Git Pilot 会拦截误暂存和待推历史中出现的本机规则。克隆时不会带走这些本地设置，其他机器若要接管需要单独配置。

已有项目仍可按旧标记接手，技能升级不会自动删改已跟踪的团队规则，也不会重写历史。Git Pilot **自身**仓库的 AGENTS.md 和 assets/AGENTS.md 是维护规则与模板源码，保留在版本库。

日常在技能目录运行 `node scripts/pilot.mts <项目绝对路径> inspect` 查看下一步。它精简原协调器的输出，沿用现有参数、权限和检查。复杂交接或排错时再按需读取完整状态。审查用 `--brief` 复用同任务、同阶段、同基线和同对象的通过记录，详见[快速操作](references/branches.md#快速操作)。

## 代码审查

| 时点 | Agent 核对的内容 | 未通过时 |
|---|---|---|
| 提交前 | 暂存树与基线之间的实际改动，包括删除、测试与说明 | 保留暂存内容，暂停提交 |
| 推送前 | 逐条核对待推提交，包含中途加入又删掉的文件 | 暂停推送，指出问题所在提交 |
| 合并前 | 对照目标主线检查整项任务，常规代码及高风险改动需独立复审 | 暂停合并提醒和整合，先修复或交接 |

Agent 主动发起[代码审查](references/code-review.md)。小幅普通文档改动可以自审，敏感操作、并行开发和大范围修改增加安全、性能与架构检查。发现 P0 或 P1 必须先处理。没有独立审查者时如实说明，保留分支。

脚本负责核对范围、结论和状态。代码判断由实际阅读差异的 Agent 或人完成。审查者身份依赖协作方如实声明，脚本不能证明身份或拦截其他工具直接操作 Git。不会上传审查报告或自动批准 GitHub PR。

## 合并提醒

一项任务验收通过后，主会话会根据本地分支、已核对的 GitHub PR 和检查结果，主动询问尚未授权的合并或交付动作。已经选择暂缓的同一版不会因为切换 Agent 再询问。提醒由正在工作的 Agent 在对话里发出，没有后台常驻弹窗，未回答不会自动合并。详见[合并提醒与交接](references/merge-reminders.md)。

## 多次本地开发后第一次推送

在 Git Pilot 自身仓库的根目录运行下面的只读检查。其他受管项目可将脚本路径替换为实际安装路径，项目参数改为其主目录。

```powershell
$repo = (Get-Location).Path
$sha = git rev-parse HEAD
node scripts/versions.mts $repo audit --head $sha
```

输出会分别列出提交历史、分支名、标签、更新日志与需要核实的内容。默认不联网。要比对已确认的远端，另加 `--remote origin`。只有授权的分支和标签才会推送。详见[版本维护手册](references/versions.md)和[更新记录](CHANGELOG.md)。

## GitHub 发布

GitHub Auto Publisher 的发布能力已整合到 Git Pilot。旧版的独立脚本入口已由当前工作流替代，无需同时运行。原始提交和测试可从 [1.0.1 的历史快照](https://github.com/z2476720314-sys/git-pilot/tree/91146be55ff9591a69208ec868ecc33f93635003) 追溯。

- 本地提交分别检查工作区、暂存 Git 对象和最终提交。需要 Node.js 24 以上。
- 经过授权的单分支交付使用 `scripts/publish.mts` 的 plan、push 和 verify。目标绑定完整提交，允许多个本地提交一起发布，支持首次建立远端分支，无需为普通推送修改版本号。
- 发布器按已配置的 GitHub HTTPS 地址、noreply 身份和 GitHub CLI 登录核对目标。仅写入一次，失败或回执未知时保留结果。详见[安全推送与迁移](references/publishing.md)。

## 用自身做回归

本仓库同时是 Git Pilot 的开发目录和默认回归测试项目。修改本技能时，从安装目录读取 [项目规则](AGENTS.md) 和 [技能入口](SKILL.md)，使用这里的脚本管理这里的提交。不要把测试写入其他应用仓库。面向普通新项目生成的规则保存在 [项目模板](assets/AGENTS.md)，不包含本仓库专属测试约定。

在本仓库根目录使用 Node.js 24 以上、Git 和 Python 3，运行以下命令。Windows 使用 Python 启动器，其他系统可将 `py -3` 换为 `python3`。

```powershell
py -3 -B scripts/local_git.py (Get-Location).Path inspect
node --test "tests/*.test.mts"
```

第一条命令需要已纳入 Git 管理的主工作树。测试可直接在源码包中运行，不依赖 npm 安装。源码包没有 Git 历史，测试会验证预检保留原目录，不会替使用者初始化仓库。

- 主工作树只做身份、提交、分支和状态的只读核对。测试本身不申请主工作树写入权。
- 实际的暂存、切分支、交接、提交和快进验证各自在临时仓库运行，测试结束回收。系统临时目录须位于其他 Git 仓库外。
- 如果回归失败，保留真实工作区和待查编辑。不要在真实主线上模拟损坏、抢锁或丢失回执。

## 日常协作

1. 先看[分支和本地操作](references/branches.md)。已有任务直接接续，独立任务从已确认基线开短分支。只有协调者可以操作正式 Git 暂存区。
2. 同时开发不同文件或比较多种方案时，遵循[协作手册](references/collaboration.md)。文件预约属于协作协议，无法限制绕过工具的直接写入。
3. 对外交付前按[文档与 GitHub 手册](references/github.md)核对实际差异和远端目标。本地测试不会自动触发 GitHub 推送、PR、合并或发版。

## 重构后的检查

重大迭代完成后，按[重构清理与验收](references/refactoring.md)核对旧入口、依赖、配置和文档。以下命令在项目主工作树执行，使用本地 main 作为已确认的旧基线。若已经合入主线，改用先前记录的基线 SHA。

```powershell
$project = (Get-Location).Path
$branch = git branch --show-current
$head = git rev-parse HEAD
$base = git rev-parse main
if (!$base -or !$head -or $base -eq $head) { throw '请使用重构前的真实基线' }
node scripts/preflight.mts $project --branch $branch --head $head --base $base --refactor
```

结果 0 表示未发现自动检查问题，2 表示阻断，3 表示仍需逐项复核。脚本只查看已提交的本地对象，不删除文件、不自动安装依赖或执行仓库里的命令。输出中的 `refactor` 显示覆盖范围，部分规则会给出行号和目标。项目实际构建、运行、接口验收依然必要。
