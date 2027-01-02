# 提交、推送与合并前的代码审查

主会话在三个时点主动执行。审查者阅读代码、调用方、测试和文档，给出可核实的结论。脚本计算范围并检查记录，无法代替代码判断。不要从测试夹具复制通过报告，不要把用户同意推送当成审查结论。

## 固定本次范围

从[本地操作](branches.md)取得主目录 `$p`、协调凭证 `$ticket` 和当前任务。使用完整对象 ID。先取得范围，再读差异，最后向同一范围提交报告。

| `$phase` | `$reviewBase` | `$reviewHead` | 检查重点 |
|---|---|---|---|
| commit | 本阶段原 HEAD，首提交用 `unborn` | stage 回执中的 tree | 即将写入的快照、删除与新增、未暂存依赖、测试是否覆盖实际保存版本 |
| push | 已核实的远端分支旧 SHA，新分支可用已核实的远端 main 祖先，全部历史用 `root` | 待推提交 | 每一条提交、合并引入的改动、历史敏感内容、说明和交付范围 |
| merge | 纯本地 main 或已核实的 origin/main 当前 SHA | 任务分支头 | 整体行为、调用方、冲突、兼容和回退。远端再次比对 PR 两端 |

```powershell
$review = Join-Path $skillDir 'scripts/review.mts'
$reviewParams = @($review,$p,'--phase',$phase,'--base',$reviewBase,'--head',$reviewHead,'--ticket',$ticket,'--brief')
if ($strictTask) { $reviewParams += '--strict' }
$scope = node @reviewParams | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$scope.id) { throw '核对任务、基线、协作状态和暂存区' }
$scope
```

精简回执的 files 是数量。遇到 `reused` 表示此前同一范围已通过，跳过重复阅读和记录，仍检查已知警告、发布计划和授权。首次审查必须看真实差异。需要原始路径和详细结论时去掉 `--brief` 只读查询。切换任务、阶段或基线，修改暂存树、提交或升档后重新审。实测结果只在代码、依赖、命令和环境都没变时复用，不能用本地缓存代替远端检查。

严格任务令 `$strictTask` 为真。脚本还检查路径、二进制、分工和规模，触及 15 个文件或增删合计达到 500 行等情况自动升为严格。严格记录生效后同一任务不降档。文件名只能辅助判断，涉及权限、迁移、批量或外部写入等行为时即使文件名普通也要升级。

- 提交前对照 `git -C $p diff --cached --no-ext-diff --no-textconv --no-renames` 与固定树，另查未暂存依赖。主会话仅在并行队列整合阶段或方案选定并正确应用后提交。
- 推送前用 `git -C $p log -p --root --diff-merges=first-parent --no-ext-diff --no-textconv --no-renames $range --`。全历史的 `$range` 为目标 SHA，其余为 `"$reviewBase..$reviewHead"`。逐条核对，留意中途加入又删除的内容。大型历史可分段，核对总数与遗漏。敏感内容只报告位置和风险。
- 合并前用 `git -C $p diff --no-ext-diff --no-textconv --no-renames $reviewBase $reviewHead --`，另查目标是否前进。主线不再是祖先时先按项目约定处理分歧并重新验收。不要改填一个更近的提交来缩小范围。
- 对照 `files`、`commits` 与真实输出，不能仅看统计。二进制、生成物和不能完整查看的差异单独验证，证据不够时标为待审。

## 谁来审，审到什么程度

- `light` 仅限小幅普通说明改动，可自审。核实 `correctness` 的行为和示例、`coverage` 的命令与验证缺口。
- `standard` 追加 `failures` 的错误处理和恢复、`compatibility` 的现有调用方和数据兼容。
- `strict` 再检查 `security` 的输入和权限、`performance` 的资源开销与请求范围、`architecture` 的跨模块约束与回滚。写入场景检查单项失败、部分成功、回执丢失和重复请求。
- `independent=true` 时，合并审查必须交给未参与实现的人或 Agent。在宿主和授权允许时主动安排只读复审，仅给目标、验收要求、主目录、基线与候选提交。不要传凭证、开新开发树或把私有代码发往外部。没有可用的独立审查者就保留分支，交接待审范围。接手、改名或另开同一作者的会话不构成独立复审。

## 记录真实结论

主会话用审查时取得的 `$scope.id` 和审查者原结论提交 JSON。每项证据写具体代码位置、行为或实测结果，覆盖 `$scope.topics` 中所有项目，每项至少 8 个字符。发现问题要给出路径、位置、影响与复现条件。P0 为严重安全事故、数据破坏等紧急问题，P1 为明确的关键错误或回归，P2 为一般缺陷，P3 为改进建议。

```powershell
# 以下变量来自实际审查。$issues 为含 severity、path、summary 的对象数组，无问题时用空数组
$report = @{
    scopeId = $scope.id
    reviewer = $reviewerId
    role = $reviewerRole
    verdict = $verdict
    coverage = $evidenceByTopic
    findings = @($issues)
}
if ($phase -eq 'commit' -and $reviewerRole -eq 'independent') { $report.author = $actualAuthorId }
$report | ConvertTo-Json -Depth 8 -Compress | node @reviewParams --record
if ($LASTEXITCODE -ne 0) { throw '查看回执并处理未通过的审查' }
```

- `reviewer` 使用稳定的非敏感短名。角色为 `author` 或 `independent`。独立审查暂存树时另填实际实现者的 `author`，审查者未参与开发时可继续复审合并。脚本会比对已记录的作者和分工标识，但不能验证一个新名字背后是谁。
- `verdict` 取 `pass` 或 `changes`。有 P0、P1 或要求修改时拦截，修复后重新核对受影响范围。P2、P3 向用户说明处理结果和剩余风险。退出码 3 表示已记录但未通过，2 表示输入或状态有误，只有 `passed` 才继续。
- 同一对象上的误报经复核排除时，报告补 `resolves` 对应 `unresolved.digest`，`resolution` 写具体排除证据。范围变化还须核对原范围并给出 `previousScopeId` 对应原记录的 id，不能缩小推送范围避开历史问题。实际缺陷先修复，若旧提交仍含敏感内容，暂停推送并单独处理。
- 暂存树、提交、基线或风险变化时按新范围重审，禁止替换旧报告的 ID。报告以 UTF-8 从标准输入传入，最多 64 KiB。协调数据库只保留范围、审查标识、摘要哈希、结论与计数等元数据。详细结论在会话中脱敏交付，交接时说明未解决项。
- 分别用 `save`、[单分支发布器](publishing.md) 和[合并提醒](merge-reminders.md)继续。多引用交付另按[版本手册](versions.md)核对。审查不授予推送、建 PR 或合并权限。
