# Risk, Audit and Recovery

实机验收通过后，通过风险分级与定向 P0/P1 深审决定放行路径；任何执行异常和崩溃均按实证恢复。

## Risk grading and P0/P1 audit

- **Risk grading.** 每份变更剥离作者身份与过程辩解，依据客观变更面（触及路径、数据库迁移、权限边界、外部依赖、实机覆盖率）评定为 `Low`、`Medium` 或 `High` 风险。
- **Targeted P0/P1 audit.** 仅当变更命中高敏触发器（鉴权与权限边界、资金与 Token 成本、数据迁移与删除、并发锁与安全边界）时，额外启动定向代码审计，只报告 P0/P1 真实隐患并附本地验证方法，完全忽略代码风格与细枝末节。
- **Release routing.** 结合项目当前自治等级（[signals-and-feedback.md](../../foundation/signals-and-feedback.md)）与风险等级，决定直接自动合入还是推送 30 秒证据包待人类一键确认。

## Teardown states

线程终结严格区分三个独立维度：

- **Settled.** Task 通过 `worker_done` 拿到权威结论（`succeeded` 或 `failed`）。主管绝不把 Worker 上报的 `failed` 改写为完成。
- **Ended.** 会话进入休眠并释放 UI 焦点，SQLite 记录、原生 CLI 轨迹与 worktree 产物全部保留；随时发 `send` 即可带上下文续跑。
- **Destroyed.** 底层进程树已证实退出（Windows Job Object / POSIX 进程组全回收）。无法证实时 `worker-stop` 必须返回 `stop_unknown`。

## Liveness and circuit breaker

- 运行中的 Dispatch 持续上报心跳；超过保鲜窗口无新证据时，存活性自动衰减为 `unverifiable`。
- 遇到 `unverifiable` 必须先跑 `worker-show` 核实，确认旧进程退出前严禁在同一 `fileScope` 再起第二个写线程。
- 失败重试一律挂在原 Task 的 `--retry-of <dispatch_id>` 链上。连续 3 次启动或调度失败触发 `circuit_broken`（Worker 正常跑完回报 `--outcome failed` 属于有效结论，不累加熔断计数）。
- 熔断后严禁通过新建 Run 或同名 Task 绕过，仅在人类显式指示后才重新打开原 Task。

## Checkpoint rewind and crash recovery

- **Single-task restore.** 单任务重试只恢复自身 `fileScope`，不动并行兄弟线程的文件。
- **Phase-barrier rewind.** 回退历史检查点时，先中止并排空在途 Worker，递增 `dispatch_epoch`，写安全备份引用 `refs/harnessless-backup/<ts>`，复位到目标提交，并原子重置下游任务状态。
- **Daemon restart.** 重启时把遗留 `running` 操作转为 `interrupted`（不盲目重放有副作用步骤），仅排空当前 `dispatch_epoch` 的未启动 Outbox 项，重检冻结指纹，并在上下文压缩后自动重新注入项目基线与 `HANDOFF.md`。

## 冻结任务的恢复审校

规格审校判断契约，实现验收判断候选。连续失败后的独立恢复审校仅判断原任务在现有权限、剩余预算和冻结范围内能否安全尝试已改变的恢复方案。空提案须核对输入、阻塞表达和纠正措施。不得要求证明未执行的修复已经成功或推断不可见的模型思考。RETRY 只准许一次尝试，保留真实测试、候选证据与独立双审。HOLD 要写明具体风险、缺失证据和复核条件。

宿主在调用前原子记录预约，按项目、工作流、任务和失败派工累计，默认至多两次。指纹绑定原始失败、基线、授权、冻结版本、实际输入与恢复措施。单独改写描述或更换决策编号不能重开。相同输入返回已有结论或中断状态，解析、身份、会话或版本校验失败均不放行。历史已用尽预算的派工仅可凭定向授权在隔离宿主设置 HARNESSLESS_LEGACY_RECOVERY_DISPATCH 为原派工 ID，在原线程单次许可下复核一次新协议。该设置不能跳过已有预约、增加 Worker 预算或解除熔断。

### 原线程定向修订

宿主优先使用冻结提交的只读依赖。MISSING_CONTEXT 指向因合计上限遗漏的已授权依赖时，可在同一派工聚焦读取至多两份不同文件。每份仍受单文件上限、Git 普通文件及授权过滤约束。缺失文件、受保护材料和无法绑定的 PNG 不作文本补写。单次格式纠正额度独立。

单写入角色在有效授权内可对明确的验证失败、锚点或结构错误定向续修。每次重新核对路由、派工归属、失败回执、冻结基线和剩余预算，一次调用至多续派三次。保存提案只在原授权、原命令和原基线匹配时继承。冻结测试的现有正文只能追加。失败草稿还检查受保护用例、断言和跳过条件，文本检查不能替代独立语义验收。超时、未知原因、规格冲突或路由阻断不得当成验证成功。最终双审和测试契约不变。
