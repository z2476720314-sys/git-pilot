# Git Pilot

Git Pilot 是一个用于本地 Git 协作的 Agent Skill。它根据风险选择分支与验收方式，在同一主工作树协调文件分工、交接、阶段提交和 GitHub 交付。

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
