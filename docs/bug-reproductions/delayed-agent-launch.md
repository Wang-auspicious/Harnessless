# Delayed and transient CLI agent launch failures

记录本机原生 CLI（Pi / Codex）启动或请求阶段发生瞬时超时、空响应时，缺少受控重试与告警自收敛导致线程直接挂死、Inbox 残留陈旧健康告警的最小复现与修复不变量。

## Reproduction (2026-12-04, Windows)

在 Windows 本地环境下，对 `DiskSentry` 派发 `W0-4` 范围编辑线程，底层调用本机原生 CLI `pi · opencode-go/deepseek-v4.1-flash`：

1. 上游模型网关偶发返回瞬时超时（`request timed out`）或空响应（`empty response`），`src/engines/scoped-bot-edit.ts` 此前无界或直接将单次瞬时失败判死，导致整条线程立刻标记为「失败」并中断主 Bot 编排链路。
2. `src/engines/heartbeat-watchdog.ts` 捕获到线程失败后，往 Inbox 写入一条 `health-<threadId>` 告警。即便后续该线程重试成功，或同标题的新线程已经完成，旧的 `health-<threadId>` 告警仍一直挂在主对话顶部「需要你在对话中确认」与 Inbox 列表中不会自动消除。
3. 同时，历史已停止运行的 `in_review` / `blocked` 任务被 `src/engines/task-conflict-detector.ts` 误判为文件写锁冲突，额外刷出 9 条假冲突告警。

最小确定性复现脚本：

```bash
node --experimental-strip-types --test tests/unit/chief-stream-and-retry.verify.ts
node --experimental-strip-types --test tests/unit/task-conflict-detector.verify.ts
```

## Change and invariants

修复落在 PR #40（`6a4794c`）与 PR #41（`2703df6`），固化三条运行时不变量：

1. **Bounded transient retry (`scoped-bot-edit.ts`)**：仅对明确的瞬时故障信号（`empty response`、`timed out`、`ECONNRESET`、`502/503/504/429`）执行最多 2 次指数退避重试（2s / 4s）；对确定性错误（鉴权失败、文件越权、语法/测试失败）不盲目重试，且**绝不静默降级切到未授权模型**。
2. **Watchdog alert self-healing (`heartbeat-watchdog.ts`)**：当 `health-<threadId>` 对应的线程转为 `done` / `ready` / `archived`，或同工作区存在更新的同标题成功线程时，看门狗自动将旧健康告警标记为已解决，不再要求人工手动清理。
3. **Active-only write-lock conflict (`task-conflict-detector.ts`)**：文件写锁冲突仅在配对任务中至少有一方处于真实执行态（`running` / `queued`）且排除 `in_review` / `blocked` 后才成立。

## Coverage and remaining gaps

| Surface | Evidence |
| --- | --- |
| 瞬时超时/空响应退避重试 | `tests/unit/chief-stream-and-retry.verify.ts`（确定性桩错误注入） |
| 看门狗旧告警自动收敛 | `tests/unit/chief-stream-and-retry.verify.ts` + 隔离克隆真实状态库实测（`health-chief-f2dbea603340fc9301cb` 自动关闭） |
| 活跃写锁冲突边界 | `tests/unit/task-conflict-detector.verify.ts` + 真实库 CDP 验证（假写锁冲突 9 → 0） |
| 真实上游长尾限流 | 依赖上游网关真实状态；超过 2 次重试后诚实标记失败并保留完整 CLI 线程日志供排查 |
