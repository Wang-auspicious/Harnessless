# Worker teardown

每个工作线程存在三个互相独立的终结维度：**settled（任务结果已结算）**、**ended（会话进入休眠）**、**destroyed（底层进程已证实退出）**。必须严格区分 Task 结论、Dispatch 尝试与进程/资源存活性：静默、超时或 `unverifiable` 都不能证明进程已退出；已结算的 Task 仍可能对应尚未释放的 worktree 或子进程。

## Settled: attempt and Task outcome

- `worker_done` 正式结算 Dispatch 与其对应的 Task：`succeeded` 同时完成两者，`failed` 同时标记失败。工作线程主动回报的 `failed` 是有效工程结论，绝不能被主管改写为完成。
- 若原生 CLI 进程未调用 `worker_done` 即异常退出，Harnessless 标记该 Dispatch 失败并通知主管（触发退避重试或熔断）。
- `exited` 确认进程已退出；`lost` 或 `unverifiable` 仅表示失去观测句柄（例如桌面重启、RPC 断开或句柄超时），原进程可能仍在运行。遇到 `unverifiable` 时先用 `worker-show` 核实，绝不盲目再起第二个写线程撞锁。
- 同一 `--retry-of` 链条连续 3 次调度失败触发 `circuit_broken`（详见 [Recovery and cleanup](./recovery-and-cleanup.md)）。

## Ended: the session is dormant, not destroyed

- 正常完成且不再需要交互的工作线程可进入休眠并释放瞬时 UI 焦点，但完整的 SQLite 记录、原生 CLI JSONL 轨迹与 worktree 产物全部保留。
- 用户或主管对已休眠线程执行 `send --to dispatch:<id>` 时，可基于原生会话 ID 恢复上下文继续追问，或在必要时带着增量摘要重启续接，不丢失先前的工具轨迹。
- 被更新的同标题成功线程替代的历史失败尝试，在侧边栏自动折叠进 `历史线程`，不继续占据活跃行。

## Destroyed: the process is proven gone

- `worker-stop` 仅在证实底层 CLI 进程树完全退出（Windows 下含整棵子进程树回收）后才返回已停止；否则返回 `stop_unknown`，要求先检查 `worker-show` 再行动。
- `worker-release` 用于在任务结算后安全回收可清理的隔离 worktree 与临时运行态资源；若 worktree 仍有未提交改动或未知存活进程占用，必须保留并明确回报 `retained`，绝不静默删文件。
- `worker-abandon` 仅在逻辑层围栏并结算派发记录，不执行进程强杀或文件删除，防止误杀尚未确认归属的进程。
