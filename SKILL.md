---
name: git-pilot
description: 开发或回归测试 Git Pilot 自身时，从本技能的项目根开始。新建独立软件项目时主动管理 Git。对 git-pilot 或 new-project-git 标记的项目，开发、跨 Agent 接手、文件并行、同一需求多方案对比、README 写作、提交与推送前代码审查、重构清理、废弃引用检查、GitHub 推送、PR、验收后主动提醒合并、版本日志、分支保留与发布维护时使用。未采用的旧项目不自动管理。用户单独问文档或 GitHub 规范时只读参考，不建仓。
---

# Git Pilot

一个项目固定一个开发工作树。一个主会话协调 Git 操作，多个 Agent 可在同一目录同时修改互不重叠的文件。以任务区分分支，换 Agent、开新聊天、任务变复杂都不构成新建分支或工作树的理由。只在开发任务期间运行，不改用户级规则、全局 Git 配置和钩子，不装后台进程。

## 先确认适用范围

- 若任务目标是开发或测试 Git Pilot 本身，本技能目录就是默认测试项目。先按本仓库的 [自测说明](README.md) 检查本地根和运行回归，使用本仓库自己的脚本管理改动。会改写测试历史的场景使用隔离临时仓库。普通项目继续使用各自目录。
- 仅对用户明确新建的独立源码项目初始化。旧项目没有 Git 也不自动纳入。在旧项目里新增模块、功能或版本，遵循原约定。
- 后续仅在根目录 AGENTS.md 首行为 `<!-- git-pilot:v1 -->` 或兼容标记 `<!-- new-project-git:v1 -->` 且 Git 根一致时启用。不批量迁移。只读任务不申请写入权。
- 先读项目指令，尊重禁止提交、只读和授权边界。新能力使用 Node.js 24+ 直接执行 TypeScript，无需安装 npm 依赖。既有初始化、本地 Git 与交接命令沿用 Python 3，共用同一份协调状态。写入前读[执行手册](references/branches.md)。若入口不可用或检查拒绝，先修复依赖或保留现场，不能改用原生 Git 命令绕过占用限制。

## 自动选择需要的手册

- 同一任务接力、开分支、保存提交和交接，读[本地操作](references/branches.md)。所有参与者先确认唯一主目录。旧项目已有明确限制时遵循更严格的约束。
- 并行开发、多个 Agent 各出一份方案、UI 改版对比或两套代码试做，读[协作与独立方案](references/collaboration.md)。用 [team.mts](scripts/team.mts) 登记互斥的精确文件。主会话按验收队列串行提交。相同文件、公共配置、依赖安装和数据库迁移不得并行写。方案默认使用非 Git 输出目录，只有需要两套实际代码时才用临时分离检出。统一基线，独立产出，用户选定前不改正式源码。
- 首次可用版本、安装方式或用户行为变化、写 README、推送、PR、合并与版本维护，主动读[文档与 GitHub 手册](references/github.md)。用源码和运行证据写作，先看 [README 提纲](assets/README.template.md)，按需取用 [PR 模板](assets/pull_request_template.md) 和 [更新记录模板](assets/CHANGELOG.template.md)。不能把模板占位符直接发布。
- 重大迭代、重构、删除或替换模块、调整依赖、配置、命令与 API 时，主动执行[重构清理与验收](references/refactoring.md)。先追查调用方、动态加载和兼容约定。在授权范围内清理本次确认废弃的代码、文件和依赖，同步修正配置、文档及回归测试。不能证实的候选保留并说明。
- 首次可用、行为变更、版本更新和推送时主动读[版本历史手册](references/versions.md)。使用 [versions.mts](scripts/versions.mts) 在根目录 CHANGELOG.md 累计面向用户的变更。仅在已授权且版本边界已核实后归档、创建附注标签。保留原始提交关系，分别核对提交、分支名、日志、标签和 Release。首次推送复核全部可达历史，检查尚未合入的独有提交及应保留的分支。禁止把无关分支或标签整批推送。
- 提交、推送、合并前主动读[代码审查](references/code-review.md)。主会话用 [review.mts](scripts/review.mts) 固定范围，阅读实际差异，记录真实结论。严格档加 `--strict`。推送逐提交复核，合并代码需独立复审。P0、P1 或要求修改时先修复和复验。测试通过、用户授权不能替代审查。
- GitHub 单分支推送统一使用[发布手册](references/publishing.md)和 [publish.mts](scripts/publish.mts)。预览后绑定仓库、分支和完整 SHA。发布器不再提交文件。结果不明时仅 verify，不重提。多分支或标签按独立授权走版本手册，禁止两套推送重复执行。
- 任务验收后主动执行[合并提醒](references/merge-reminders.md)。功能分支有待合入的改动时，不要直接交接或等用户提醒。主会话按实际 Git 和 PR 状态调用 [merge-review.mts](scripts/merge-review.mts)，遇到 `ask_*` 必须主动用交互选择工具确认，只询问尚未授权的动作。没有交互工具时直接文字询问。已授权、已询问、已暂缓、已合并或未通过验收时不重复提问。
- 每次对外推送前用 [preflight.mts](scripts/preflight.mts) 检查待推提交范围及历史文件，处理阻断项和待复核项。单分支发布器已内置预检。主会话按授权操作，PR 和合并可用 GitHub 插件或 gh。不能用本地成功代替远端回执。

## 主动选档

Agent 根据用户目标、实际代码、工作区和风险选择所有适用事实，传给 [init_project.py](scripts/init_project.py)。不让用户选档。新项目先看需求，后续每项任务重新评估。风险增加立即升级，同一任务不降档。不要按 Agent 数、工作树数或代码行数推断谁正在写入。

| 档位 | 事实 | 分支与验收 |
|---|---|---|
| 严格 | 任一命中。并行协作 `parallel`、多服务 `multi-service`、认证/支付/隐私 `sensitive`、批量修改 `bulk-write`、业务外部写入 `external-write`、迁移 `migration`、不兼容变更 `breaking`、发版 `release`、生产操作 `production` | 任务分支。验证固定提交、跨模块行为、失败恢复和回滚。同一文件只由一人写，Git 操作只由主会话执行 |
| 标准 | GitHub `github`、多人维护 `shared`、服务端 `service`、多模块 `multi-module`、业务持久化 `persistent`、外部接口 `integration` 或信息不足 | 短期任务分支。按影响测试、构建和真实入口验收，交付前核对固定提交 |
| 轻量 | 仅本地 `local-only` 且单入口 `single-entry`，没有其他更高等级条件、远端或他人编辑 | 允许在独占的本地 main 做一次小提交，核对差异、入口和最小回归 |

## 首次初始化

只在明确归属的空目录或父目录已存在的新路径初始化。排除个人目录、聊天工作区根、数据目录、安装目录和其他仓库的子目录。以下 PowerShell 示例中的技能目录和项目路径用绝对路径，事实由 Agent 按任务替换。

```powershell
$init = Join-Path $skillDir 'scripts/init_project.py'
$facts = @('--fact','local-only','--fact','single-entry')
$preview = py -3 -B $init $projectRoot @facts | ConvertFrom-Json
$preview
if ($LASTEXITCODE -eq 0 -and $preview.status -eq 'eligible') {
    py -3 -B $init $projectRoot @facts --apply
}
```

`created` 后先读新生成的 AGENTS.md。`managed` 跳过初始化。`blocked` 或 `partial` 保留现场查明原因。先领取写入权再生成业务文件，按技术栈补齐忽略规则、运行和验证命令。脚手架要求空目录时，用短期非 Git 暂存目录生成，只移入确认过的源码，不引入第二仓库。

## 开发期间的固定顺序

1. 用 [local_git.py](scripts/local_git.py) 的 `inspect` 确认主工作树、任务、HEAD、暂存及协调状态。主工作树是固定目录，当前分支可以变化。禁止按人员创建长期副本或平行开发树。其他工具提供的自动开树功能也不使用。
2. 新任务用 `claim --task 类型/任务名`，交接时用 `claim` 复用原任务。收到 `writer_busy` 不改名抢占。只有主会话持有协调凭证，独立写入前用 `renew`。分工成员按下方手册领取各自文件或候选目录的权限，未领取前只读。
3. 标准和严格新仓先提交最小基线，再用 `begin` 在原目录切入本任务分支。同一任务复用已有分支。切换有冲突则保留现场，禁止靠新建目录、自动 stash 或重置规避。轻量升档时先保留并验证已有工作，在干净边界切换。
4. 按能独立验收和回退的功能分组。验证通过后主动 `stage`、完成 `commit` 审查记录、`save` 一次。首次交付、参数或接口变化时同时核对 README 与配置示例，主动把已确认的用户可见变化归入未发布区。没有正式发布记录时不编造版本号。禁止整仓暂存。没有改动、身份或归属不明、检查失败时保留现场，不提交、不自动重试。不得带入备份、私密数据或无关编辑。
5. 重构或重大迭代后，即使仅本地交付，也要对候选提交运行 preflight.mts 加 `--refactor`，按报告修复并复查。阻断项未解决或待核实项没有结论时，不合入、不推送。严格档或外部交付前验证固定 SHA。优先复用已确认的干净环境或同一 SHA 的 CI。确需隔离验收时才用 `verify-open` 创建一个临时分离检出，不开分支、不开发。核对后用 `verify-close` 回收。未确认的文件和工作树保留并报告。
6. 先确认分工、候选和临时验收均已收尾。GitHub 建仓、推送、PR、合并、删分支、标签、发包、部署分别依已有授权执行。未授权时本地完成，不反复索求许可。只采用原有发布渠道。禁止强推。
7. 最终验收通过后完成 `merge` 审查，涉及推送时也完成 `push` 审查，再检查是否需要合并提醒。已发出问题才记录 asked，暂缓时记录 deferred。没有答复不能自动合并。结束或等待用户时主动释放写入权。分支待合并、验证未完成或还有编辑时用 `handoff` 留下脱敏进度和下一步。已在主线完成且干净才用 `finish`。最后 `inspect`，简报唯一开发目录、分支、提交、验收、远端状态和交接结果。故障时不丢弃他人工作，不自动夺锁。
