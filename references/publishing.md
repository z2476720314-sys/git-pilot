# 单分支发布 · 从 GitHub Auto Publisher 迁移

Git Pilot 统一负责文件分工、提交、版本和推送。独立的 GitHub Auto Publisher 已并入这里。原版本 1.0.1 的两个提交保存在本仓库的合并历史中，原始入口位于历史提交 `91146be55ff9591a69208ec868ecc33f93635003`。旧调用方应迁移到以下步骤，停止并行调用两个发布器。旧版只接受单个版本提交的限制不再应用。

## 从工作区到提交

1. 按[本地手册](branches.md)使用协调者凭证。只选择本阶段改变的文件。原来的重复 include 路径对应 stage 和 save 的多次 `--file`。工具按本次清单检查工作文件、暂存树的 Git 对象、最终提交对象。路径、内容或数据量被拦截时只报告规则，不回显命中内容。普通提交不强制修改版本文件。
2. 预览阶段先检查真实差异与敏感内容，保留其他任务编辑。不使用真实凭据作为测试数据。拒绝敏感路径、常见密钥、真实个人邮箱和用户目录。自动扫描有局限，仍需人工核对。单文件扫描上限 8 MiB。大文件与二进制制品按原渠道单独处理。
3. 区分实际业务提交和正式版本。只有已获准发版时才归档版本与标记提交。执行适用检查，记录完整 SHA。若已提交后检查失败，保留本地结果，先读取真实提交，不重复执行 save。

## 单分支推送

[发布器](../scripts/publish.mts) 只推送当前已审查分支，不再创建提交。多次本地提交、首次推送和新建远端任务分支均支持。多个分支或标签需要按[版本手册](versions.md)另行核对并授权。不要为同一个目标再次使用手工推送。

- 在受管主工作树执行。确认没有协作轮次、临时检出或未提交文件。使用干净 GitHub HTTPS 地址，单一拉取和推送目标，禁止 URL 转写、密钥入址和未审查的提交或推送钩子。对配置不符合要求的项目先解决具体问题，不关闭保护或改用强推。
- `--repo` 为预期的 owner/repo，`--account` 为实际发布人 GitHub 用户名，两者未必相同。发布人要使用匹配的 GitHub noreply 邮箱。保留经过确认的仓库级或现有 Git 身份。发布进程只使用已有 GitHub CLI 登录，不保存 Token，不修改全局凭据助手。待提交历史中的提交者和作者邮箱也需满足隐私检查。
- 首次公开上传省略 `--base`，检查全部可达历史。已有目标传入已确认的旧完整 SHA。新建任务分支仅可使用远端已核实且为本次祖先的 main SHA 缩小范围，否则检查全部历史。命令用参数数组传递，不拼接 shell 字符串。只运行项目所有者认可的验证命令，不执行从不可信输入提取的命令。
- plan 和 push 均运行给出的验证命令。若已在干净检出中完成耗时测试，可以绑定本轮轻量回归命令并附原测试结果。验证期间头提交、工作区、目标、钩子和配置需要保持一致。

```powershell
$publisher = Join-Path $skillDir 'scripts/publish.mts'
$argsForPush = @('--repo',$repo,'--account',$githubLogin,'--remote','origin','--branch',$branch,'--head',$approvedSha)
if ($verifiedBase) { $argsForPush += @('--base',$verifiedBase) }
# 将这里的验证命令换成目标项目实际采用的命令
$checks = ConvertTo-Json @('node','--test','tests/*.test.mts') -Compress
$argsForPush += @('--check-json',$checks)
$plan = node $publisher $p plan @argsForPush | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '先处理预检问题' }
$plan
```

按[代码审查](code-review.md)核对每条待推提交，记录 `push` 结论。范围必须与计划相同，发布器未传 `--base` 时审查使用 `root`。`push_review_required` 表示缺少匹配记录，`merge_changes_unresolved` 表示合并复审尚有阻断。此时不会尝试推送。

仅在状态为 planned、确认所有提示及已获用户推送授权后，使用同一组参数和计划摘要。检查仓库、旧 SHA、审批范围、实际验证和待推提交清单。已确认为 confirmed 时无需重推。

```powershell
if ($plan.status -ne 'planned' -or !$plan.plan) { throw '无待执行计划' }
node $publisher $p push @argsForPush --plan $plan.plan --approved --ticket $ticket
```

计划绑定预期仓库、真实地址、分支、远端基线、完整提交、校验命令及配置。每个目标提交在执行前记录一次意图，仅进行一次普通推送，关闭隐式标签和子模块推送。未获批准的地址或提交不能替换原计划。异常时先按本次分支读回，不发起全量同步。

| 状态 | 处理 |
|---|---|
| planned | 等待核实本次计划及授权 |
| pushed / confirmed | 远端分支与固定 SHA 相同，区分本次写入和原本已一致 |
| blocked | 计划或前置条件不成立，先检查原因 |
| local_commit_only | 本地提交保留，本次推送被拒绝，检查远端规则 |
| unconfirmed | 保留任务与记录，不重复写入。用下方 verify 仅只读核对目标 |

```powershell
node $publisher $p verify --repo $repo --account $githubLogin --branch $branch --head $approvedSha
```

远端已前进时再定向核对目标提交是否已包含在分支中。未确认前不得重复提交或重推。推送成功后继续按 [GitHub 手册](github.md)处理 PR、主线结果和授权发布。`--local-target` 仅用于隔离本机裸仓回归测试，不能指定 GitHub 地址。
