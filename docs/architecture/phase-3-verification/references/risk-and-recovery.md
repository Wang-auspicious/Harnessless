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
