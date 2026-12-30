# Recovery and cleanup

一切恢复操作必须以实证为前提。先运行 `HARNESSLESS orchestration worker-list --run <run_id> --json` 查看每个线程的存活性（`live`、`exited`、`unverifiable`）与 `next` 建议，再决定下一步。

对失败或停止的尝试发起重试时，务必挂在**原 Task** 上，而不是传 `--spec` 新建一个重复任务：

```text
HARNESSLESS orchestration worker-start --task <task_id> --retry-of <dispatch_id> --worktree <placement> --agent <agent> --json
```

- `--retry-of` 指向最新一次失败的 Dispatch ID。
- 只有在根因发生变化（或属于已确认的瞬时网关超时/空响应）时才重试；如果目标仓库路径不存在或 CLI 未认证，原样重跑只会再次失败，直接向用户报告阻塞原因。
- `worker-stop` 无法证明进程已退出时会以 `stop_unknown` 返回非零退出码；先跑 `worker-show` 核实，不要连环强杀或盲目重派。
- `orchestration reset` 会清空编排状态，仅在用户明确要求丢弃当前编排进度时执行。

## User-directed recovery after the breaker

同一 `--retry-of` 链条上连续发生 3 次启动/执行调度失败后，触发熔断（`circuit_broken`）并将 Task 标记为 `failed`（注：工作线程正常跑完并主动上报 `worker_done --outcome failed` 属于有效结论，不累加启动熔断计数）。

熔断后必须停止自动重试并如实汇报；**严禁通过新建 Run 或新建同名 Task 绕开熔断器**。

仅当用户明确指示重做或改派该 Task 时，才允许主管重新打开**原 Task**：

1. 先核查所有保留的历史尝试与输出：

```text
HARNESSLESS orchestration worker-show --dispatch <dispatch_id> --json
HARNESSLESS orchestration worker-read --dispatch <dispatch_id> --json
```

2. 静默、超时或 `unverifiable` 存活性本身不能证明退出，也不授权静默停止或释放资源。
3. 需要显式取消未结算线程时，执行 `HARNESSLESS orchestration worker-stop --dispatch <dispatch_id> --json`，仅在回执确认已停止时才能宣称已取消。
4. 需要显式放弃且保留现场用于排查时，使用 `HARNESSLESS orchestration worker-abandon --dispatch <dispatch_id> --json` 围栏结算该派发，不替代真实进程终止。
5. 重新打开原 Task 并开启全新计数的派发序列：

```text
HARNESSLESS orchestration task-update --id <task_id> --status ready --run <owning_run_id> --json
HARNESSLESS orchestration worker-start --task <task_id> --run <owning_run_id> --worktree <placement> --agent <agent> --json
```

历史熔断记录仍保留在台账中供审计；新序列启动后结束本轮，等待唤醒。
