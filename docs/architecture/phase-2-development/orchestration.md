---
name: phase-2-development
description: >-
  Phase 2 of Harnessless. Compiles frozen tasks.md into parallel multi-wave
  isolated worktree executions across Bots, Threads, and Sub-Agents, handles
  GitHub PR/Issue triage, and heals mid-flight spec drift without global stops.
---

# Phase 2: Development Orchestration

拿到 Phase 1 冻结的变更包或经过分诊的外部 PR 后，Phase 2 负责把任务稳定拆成多波次并行编码、在隔离工作树里跑通确定性内环，并在中途遇阻时局部自愈，绝不互相踩文件、绝不全量停机。

![Multi-Wave Execution & Scoped Self-Healing](../assets/multiwave-execution.jpg)

## Recipe

多波次执行遵循固定节奏，所有状态写入持久化 SQLite 并通过事件驱动唤醒主管。

```text
HARNESSLESS orchestration run-create --change <change_id> --json
HARNESSLESS orchestration task-list --run <run_id> --ready --brief --json
HARNESSLESS orchestration worker-start --task <task_id> --worktree new-child --agent <agent> --json
```

1. **Wave 0 (Freeze contracts).** 先落盘并验证跨模块共享类型、接口 Schema 与探针骨架，消除下游并行冲突。
2. **Wave 1..N (Disjoint parallel lanes).** 调度器检查就绪任务的 `fileScope` glob 交集。文件域不重叠的任务单批最多并发 4 个，各领独立 `git worktree`（非 Git 目录走目录写租约）；有重叠的任务自动排入下一波串行。
3. **AFK inner loop.** 每条编码 Thread 在工作树内自治运行「修改 → 0 Token 类型/Lint/局部单测 → 失败自修 → 落细粒度检查点 Commit (`cp-x.x`)」，全部跑绿再汇报 `worker_done`。
4. **Steer & wake.** 需要补充指示或追问任意在途/休眠线程时，统一走 `send --to dispatch:<dispatch_id>`；拉起一批并行线程后立即结束本轮等待事件唤醒。
5. **PR / Issue intake.** 外部 PR 与 Issue 先做价值判定与独立方案推导，再按 A 直接合入 / B 工作树补 Followup / C 关闭重写加 Co-Author 分流执行。

## When Harnessless wakes you

- 收到 `question`：答案可由 `spec.md`、`CONSTRAINTS.md` 或 `DECISIONS.md` 推出的，主管 Bot 直接 `reply` 放行；涉及不可逆产品取舍或越权，才汇总推给人类 30 秒拍板。
- 收到 `PatchProposal`（Worker 撞上真实代码冲突上诉）或上游文档修改：单写者经 CAS 串行合入升版，先触发最多 2 轮自动修复同步下游文档；若确有硬冲突，只暂停受影响的 `REQ` 子图并级联中止其 Sub-Agent，无关泳道继续全速推进。
- 收到 `escalation` 且带 `stopReason`：`exited` 已确认进程退出，按根因决定 `--retry-of` 重试或上报；`lost` 或 `unverifiable` 先运行 `worker-show` 核实，未确认退出前绝不重派写线程。
- 收到 `worker_done`：正式结算该 Task 并拉起下一波就绪任务；绝不把 Worker 上报的 `failed` 改写成完成。

## Never

- **禁止两个并发写者共享工作树或重叠 `fileScope`.** 可写 Sub-Agent 必须让父 Thread 暂停让权或另领 `new-child` worktree。
- **禁止轮询脚本消费邮箱.** 派发后结束本轮等待事件唤醒；`--type status` 永不唤醒接收方。
- **禁止编码 Worker 绕过规格私写 Workaround 或修改 `test.md`.** 发现规格与现实冲突必须提 `PatchProposal` 上诉。
- **禁止因局部文档失步全量停机.** 先走自动修复；真冲突也仅暂停受影响的局部线程。
- **禁止手工建检出目录或用 heredoc 传多行参数.** 统一通过 `--spec-file` / `--body-file` 与 `worker-start` 管理受控 worktree。

## Safety

静默、超时或 `unverifiable` 存活性永远不能证明进程已退出。所有重试必须通过 `--retry-of <dispatch_id>` 挂在原 Task 上，连续 3 次启动失败触发 `circuit_broken` 自动熔断，禁止靠新建 Run 或同名 Task 绕过。

即时编码派工以当前派工内同一 Worker 的启动和模型回复或完成事件识别有效执行。提案无法应用、测试失败按失败结论结算，独立验收拒绝只允许针对当前检查点原任务修订。启动失败次数只继承同任务上一派工，正常结算清零，重复终态通知不计数。Outbox 只对尚未启动的队列项记录启动失败。

人工复位请求须在当前会话提供 `taskId` 和 `expectedDispatchId`。即时派工只给最新熔断记录写入一次 `breaker_reset_at`，保留原终态与失败次数。旧派工沿用复位边界。采用分类预算的任务仅复位启动熔断，保留候选、派工及工作流累计数，新派工以 `retry_of_dispatch_id` 连接前次记录，继续执行冻结范围、存活性和独立验收检查。

## References

| Situation | Reference |
| --- | --- |
| 1 Bot → N Threads → M Sub-Agents 隔离、三层回执、Outbox、代际围栏与级联中止 | [references/execution-topology.md](./references/execution-topology.md) |
| 双向变更、单写者 CAS、自愈型三层一致性门禁与局部失效 | [references/change-and-consistency.md](./references/change-and-consistency.md) |
| GitHub PR / Issue 价值判断、独立方案推导与 A/B/C 三路分诊 | [references/pr-and-issue-triage.md](./references/pr-and-issue-triage.md) |

### 冻结任务的结构化编辑

宿主按原提交、已集成的前置任务和文件类型选取只读依赖，包括页面入口和公开源码。仅传递普通文本文件，单个依赖最多 48,000 字节，合计最多 96,000 字节，缺失、非普通文件和超限项随输入注明。隐藏验收材料、凭据和独立测试不作依赖。可写文件另按冻结清单读取，单文件 128,000 字节，合计 192,000 字节。模型无工具权限，宿主检查提案、应用变更并执行测试。

编辑数组可以省略未变化的已有文件，新交付物仍需齐全。现有测试只能追加。无法提案时返回带有具体原因的结构化状态，包括缺少上下文、缺少源文件、范围冲突、无需修改或无法满足冻结约束。无需修改的声明不构成签收。空提案、格式或锚点错误在同次派工内最多定向纠正一次，保留原请求和回复。模型调用、传输重试、纠正和正式派工分别记录，未取得用量时保留未知值。

### 冻结编码派工与候选预算

首派已绑定冻结卡的核心实现线程使用 orch_coding_budget。OrchestrationStore.dispatchTask 在 BEGIN IMMEDIATE 内创建派工并预约，项目、工作流、卡、冻结指纹、原编排任务和责任 Bot 必须一致。预约跟随原派工状态，活动项占位，宿主重启沿用存活性核查和终态结算。没有分类记录的旧派工保留原准入规则，不根据推测退还历史额度。验收任务保留各组的基础正式额度，另按[验收恢复规则](../phase-3-verification/references/risk-and-recovery.md)结算。

单卡累计 10 次、单项目工作流累计 80 次为新编码派工硬上限，包含失败、上下文不足和协议错误。工作流上限不统计独立审校和主管调用。原并发、超时和熔断仍生效。请求和返回事件关联 dispatchId，保留原生可用诊断和用量。传输重试不等于派工。缺失用量保留未知。

宿主核实范围、基线、应用结果和暂存树，在进入正式验证时记录候选。每卡首个有效候选记一次。全部路径均为测试、文档或产物的卡默认再允许两次验收修订，其余卡三次业务修订。混合卡保守计业务。实际执行后的断言失败仍消耗有效尝试。宿主确认未执行完的基础设施或证据故障单独记账，保留派工、尝试树及指纹。仅未取得有效结果的同一树可重试，已取得正式结论的相同提案不可重复登记。重复候选不记新尝试。JS/TS 仅排除简单空白与注释差异，不能推断语义等价。连续两次同类协议、上下文或编辑失败暂停。三次交替出现上述失败且都未进入候选验证时，预算和授权入口也显示原续派策略的连续无进展门禁。人工单次许可只适用于最后一次失败，不补回派工或增加业务修订。未分类失败要求诊断。三次启动失败仍需人工复位。

可在受信主窗口的验收面板确认，也可通过明确人工审批的 thread_resume 指令「授权原卡追加一次 dsp_派工编号 具体原因」为原会话最新失败记录授予一次同卡许可。原因至少四字符。许可按暂停类型解除一次停滞或增加一次对应修订，重复请求、其他会话、在途派工和总上限不放行。该操作不解除熔断，不代表签收。

冻结任务卡 ID 对应项目任务，调度任务 ID 对应编排记录。宿主通过当前派工预约核对二者与原线程、会话、仓库、工作流和冻结指纹的关联。系统验收需要修订较早的任务时，原工作树必须干净，当前集成提交须为原提交的后代，且其间没有改动该卡授权的文件。只允许在原工作树快进，保留首个集成结果及至多两次集成后修订。实现修订不能编辑测试，验收修订只能在原测试范围追加。存在范围冲突时停止自动改写。

## 冻结任务派工

本地任务按 `assignments` 派工。正式交接后由宿主按 `orchTaskId` 查询冻结范围。若管家同时提供两种引用，宿主只在当前授权项目、会话、工作流、冻结版本、责任人及唯一任务编号都匹配时移除冗余引用，随后仍执行原派工准入与预算校验。冲突引用返回 `MIXED_DISPATCH`，不弹出人工请求或新建派工。

冻结任务中的空缺目标由宿主根据实际工作树标明为新建。测试文件尚不存在时，单一非空追加内容按原字节作为文件初稿，仍需通过完整性、测试质量和真实执行检查。已有测试仍只允许在末尾追加。未形成候选的协议失败可将经过同任务、同线程、同基线和原生回执核对的提案作为只读参考交还原 Worker。重新派工仍占用原预算并重新生成候选，历史文本不直接执行或签收。若另一张无交叉的卡先集成，宿主须验证依赖、原树与祖先关系，并在合并树上重跑受影响测试。

## 浏览器证据与历史冻结任务

冻结卡明确列出的 PNG 由浏览器测试生成，Worker 只提交文本。宿主核对清单、图片尺寸和摘要，取得独立 QA 逐图回执后再校验提交树。历史冻结卡仅在已交接、冻结材料有效且范围匹配时可沿用未列入冻结清单的 verification.md。新任务仍遵守规格目录只读限制。

### 未集成测试草稿的定向修订

首次创建的 Node 测试随失败提案保存。只有当前项目、冻结任务、指纹、基础提交和命令都一致，基线中不存在该文件，且执行日志能在该任务的测试命令中定位唯一失败用例时，才能单独修正其准备数据或操作时序。宿主解析实际测试语句，保留该用例的断言和执行顺序，禁止同时改动实现或其他已有用例。若该文件还缺少冻结计划已经指定的用例，允许原 Worker 在文件末尾追加这些精确标题的测试，必须保留原有后缀并在新增用例中执行真实断言。无法定位、已经集成或属于原有基线的测试继续受原保护。修订仍须消耗正式派工和有效候选额度，执行原测试并由两个独立角色复核。既有暂停及人工授权记录保持有效。

对可定位的新测试草稿，宿主把原断言逐条编号。若提案改变断言、动作顺序或追加用例不符合协议，返回失败文件、用例位置和具体约束。原断言必须按顺序直接执行，状态检查可以移动到其正确时点，后续状态需要另加断言。宿主拒绝不合规提案并按编辑协议处理，不写工作树，不消耗有效候选额度。同次派工只允许一次协议纠正，收到相同的无效回复就结束该次派工。后续派工仍按原有停滞规则和硬上限准入。
