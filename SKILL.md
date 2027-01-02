---
name: git-pilot
description: 新建独立软件项目、开发或测试 Git Pilot 自身，以及受管项目的开发、接手、协作、审查、重构、GitHub 交付和合并提醒时主动使用。旧项目不自动接管。咨询问题只读。
---

# Git Pilot

只在任务中工作。尊重项目和用户限制，不改用户级规则、全局 Git 或钩子。技能本身在安装目录按 AGENTS.md 验收。需要 Git、Node 24+、Python 3.10+。

## 最短路径

1. 新项目仅在明确归属的空目录或新路径按[初始化](references/branches.md#初始化)操作。已有项目认 `.git/git-pilot/managed` 或根 AGENTS.md 的旧标记。未采用则退出。新项目的本机 AGENTS.md 不提交，不批量改旧仓。
2. 以下在技能目录调用，P 是项目绝对路径。开工用 `node scripts/pilot.mts P inspect` 一次。后续复用回执，按 next 行动。只读不领权。新任务 `claim --task feat/export`，paused 用 `claim`，active 只凭原 ticket 续用。写操作带 `--ticket`，不输出凭证。一个主目录、同任务同分支，不抢锁。
3. 独占本地单入口小工具可在 main。其余按任务 `begin`。并行、敏感数据、外部写入、迁移、破坏性变更、生产或发布从严，审查加 `--strict`，同任务不降档。编辑前 renew。交接、并行和验收用完整 inspect 查看必要细节。并行、方案和隔离验收按[协作](references/collaboration.md)，仅协调者操作 Git。
4. 按影响验收，写入覆盖部分失败和回执丢失。精确 stage → [审查](references/code-review.md) → save。用 `review.mts --brief`，reused 跳过同阶段同范围复审，检查警告。P0/P1 先修复。推送逐提交审，合并代码由未参与实现者独立复审，允许时主动安排只读复审 Agent。缺少证据保留待审。重构按[清理](references/refactoring.md)核对废弃项与说明，运行 `preflight.mts --refactor --brief`。
5. 行为变化更新 README 和[日志](references/versions.md)。最终验收后，任务分支主动执行[合并提醒](references/merge-reminders.md)，ask_* 用交互工具询问未授权动作。按[交付](references/github.md)和[单分支发布](references/publishing.md)操作。推送、PR、合并、删分支、标签、发版分别依授权，禁止强推。不得绕过入口或夹带私密数据、备份和无关编辑。结果不明只定向核验，不重提。
6. 等待或未完用 handoff，干净主线完成用 finish。只读当前步骤需要的小节，参数或异常查[本地操作](references/branches.md)。范围没变不重读手册、不重复验收。仅报告结果、风险和待决定事项。
