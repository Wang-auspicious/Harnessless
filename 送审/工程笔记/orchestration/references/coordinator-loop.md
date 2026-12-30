# Coordinator loop

## Task DAGs

每个 Task 归属于一个 Run，因此先创建 Run 再挂载任务图。多个写线程若可能触及同一组文件，必须分配独立 `git worktree`；只读摸底线程可以共享当前工作区并发执行。

```text
HARNESSLESS orchestration run-create --objective "<goal>" --json
HARNESSLESS orchestration task-create --run <run_id> --spec-file task-a.md --json
HARNESSLESS orchestration task-create --run <run_id> --spec-file task-b.md --deps '["<task_a_id>"]' --json
HARNESSLESS orchestration task-list --run <run_id> --ready --brief --json
HARNESSLESS orchestration worker-start --task <task_id> --worktree new-child --agent <agent> --json
```

每次被唤醒后，先结算已回报的 Task，再检查 `task-list --ready` 推进下一批就绪任务。不要在单轮里提前把尚未满足依赖的下游任务全部拉起。

## Several Runs

创建新的 Run 不会销毁先前的 Run：旧 Run 的信箱回执仍会按事件唤醒主管。但省略 `--run` 时命令默认指向最新 Run，因此操作较早的 Run 时务必显式携带 `--run <run_id>`。
