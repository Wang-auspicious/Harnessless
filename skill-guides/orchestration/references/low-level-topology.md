# Low-level topology

绝大多数场景直接使用 `HARNESSLESS orchestration worker-start` 即可，它会自动完成工作区准备、原生 CLI 会话初始化与任务前置注入。

仅在需要自定义底层命令行参数、调试特定原生 CLI 标志或把任务交给外部已就绪的会话句柄时，才使用低层分步原语：

```text
# 1. 创建或定位底层会话
HARNESSLESS session create --worktree current --title "<task_name>" --command "<agent_command>" --json

# 2. 等待会话就绪
HARNESSLESS session wait --handle <handle> --for ready --timeout-ms 60000 --json

# 3. 将任务派发并注入前置契约
HARNESSLESS orchestration dispatch --task <task_id> --to <handle> --inject --json
```

把新任务交给已存在且已结算的原生 CLI 会话复用上下文时：

```text
HARNESSLESS orchestration worker-start --task <task_id> --session <session_handle> --json
```
