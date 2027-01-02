# 验收后主动提醒合并

由当前协调者负责。任务开发结束、检查通过后，在结束本轮或交接前主动评估。用户无需另说“提醒我合并”。已经得到的明确授权继续有效，但不扩大授权范围。技能只在 Agent 会话内运行，不启动后台服务或系统弹窗。

## 什么时候评估

1. `inspect`、`save` 或 `verify-close` 等回执中的 `nextAction: assess_merge` 是待评估信号。提交只是中间阶段时继续工作，不逐条询问。最终验收时即使没有收到信号也要检查实际分支状态。只读检查者和分工成员不向用户重复发问。
2. 先完成任务、收齐并行分工，结束候选和临时验收。复核精确文件、目标主线、工作区和实际提交。以本次完整 SHA 运行适用测试、构建、入口和预检。阻断或未解决的警告要先处理。先按[代码审查](code-review.md)完成 `merge`，涉及推送时同步检查 `push`。遇到 `merge_review_required` 先补齐对应的真实复审，遇到 `push_changes_unresolved` 先解决待推历史中的问题。只有审查通过才进入授权询问。
3. 没有远端时核对本地 main。有远端时只核实目标仓库、主线、同名分支和该任务的 PR。复用有效结果。先确认 origin/main 与 GitHub 当前主线一致，按需增量更新该引用。遇到来源、目标、历史或合并结果不明，先查证或报告具体缺口，不把猜测当成可以合并。
4. 对 GitHub，要同时核对已关闭或合并过的相同任务，特别是压缩合并、改写提交和分支已删除的情况。根据下表传入事实。PR 必须属于核实过的仓库、源分支和目标 main。没有检查记录时应明确说明“未配置 CI”，不能称为 CI 已通过。

| 现状 | 参数 | 如何处理 |
|---|---|---|
| 无远端 | 不传远端参数 | 有独有改动时询问是否本地快进 |
| 同名分支未推送，已确认没有对应 PR | `--remote-state unpublished` | 区分“推送并建 PR，检查通过后合并”“仅推送并建 PR”“保留本地” |
| 同名分支已推到核实的 HEAD，无已有 PR | `--remote-state pushed --remote-head 完整SHA` | 询问建 PR 并合并、只建 PR 或暂缓 |
| 当前 PR 可合并，检查和评审要求均满足 | `--remote-state ready --pr 编号 --remote-head PR头SHA` | 只询问合并，不再问是否推送或建 PR |
| 草稿、等待检查、受阻、已关闭、已合并 | 将 ready 替换为 draft、pending、blocked、closed、merged | 说明现状，检查中按已有任务继续跟踪。已合并仅核对回执和主线，不再请求合并 |
| 状态未知、目标变化、源版本不符 | 不推断 ready | 先核实，处理差异后再验收 |

## 执行方式

从本技能目录解析 [merge-review.mts](../scripts/merge-review.mts)。使用当前协调凭证、刚验收的完整提交和已核实的主线 SHA。不要用新的 HEAD 直接替代已验收版本。

```powershell
$reviewer = Join-Path $skillDir 'scripts/merge-review.mts'
# 按上表由 Agent 设置 $remoteFacts。纯本地仓库用空数组
$reviewArgs = @($reviewer, $p, '--ticket', $ticket, '--head', $approvedSha, '--base', $verifiedMain, '--checks', 'passed') + $remoteFacts
$decision = node @reviewArgs | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '复核实际版本、工作区和协调权' }
$decision
```

`--checks` 默认 pending，缺少验证或失败时分别传 pending、failed。只有主会话已完成全部适用检查并处理复核项（相同版本、环境和命令可复用已核实的测试结果）才传 passed。已经明确授权**本次所需全部动作**时追加 `--authorized`，不重复询问。只授权其中部分时只执行该部分，不擅自推送、合并或发布。

## 交互与交接

- 返回 `ask_*` 时，**当前 Agent 必须主动发起一次用户选择**，不可只输出 JSON、把命令交给用户、静默交接或假定同意。Codex 有交互工具时调用 `functions.request_user_input_async`，其他客户端使用等价能力，如不支持，直接在回复中用一句话询问。展示来源、目标、短 SHA、改动和验收摘要，已有 PR 附真实链接。以结果中的 question、choices 为基础，删去已授权或用户明确排除的动作。默认推荐的选项不等于授权。
- 只有问题确实已经发出，才用同一组参数执行 `node @reviewArgs --record asked --id $decision.id`。用户明确暂缓、拒绝或只要 PR 不合并时，记录 `--record deferred`。没有回复不能记作拒绝或同意。等待跨轮回复前 `handoff`，接手后核验同一项目、分支和 SHA。
- `already_asked` 表示同一问题已发出，接手时说明待决定的状态即可。`deferred` 表示暂缓，不重复催促。只有候选提交、主线基线、仓库或待办阶段实际变化时重新评估。用户已明确暂停本任务合并时，即使阶段变化也尊重该要求，直到用户重新授权。
- 已获明确答复再执行对应操作。执行前重新核实来源与目标、PR、验收和权限。摘要变化时旧答复不能自动覆盖新内容。记录中不保存批准权限，只有实际授权可以放行。收到同意后按[本地与 PR 合并流程](branches.md)办理，未获授权的删分支、发包、部署等后续操作不包含在内。
- 状态只存于当前仓库的本地 Git Pilot 协调数据库。脚本没有网络写入或合并能力，不在用户级规则、任务计划程序或 Git 钩子里安装提醒。
