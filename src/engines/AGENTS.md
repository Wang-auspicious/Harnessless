# AGENTS.md — Runtime, Watchdog & Orchestration Engines

> 说明：当前为 Electron 主进程内托管运行时、看门狗、原生 CLI 调度与 Bot 引擎目录，不宣称为独立 OS 守护进程。

## Core Invariants

修改调度、看门狗、写锁或原生 CLI 生命周期前，必须守住以下不变量：

1. **Native CLI only, zero silent model fallback**：所有执行线程直接调用本机原生 CLI（`pi`、`codex`、`claude`）并保留原始会话记录。瞬时网络/超时失败走受控退避重试（`scoped-bot-edit.ts` 最多 2 次），严禁在未授权的情况下静默切换模型或吞掉失败。
2. **Never collapse "can't tell" into "dead"**：静默、单次心跳超时或 `unverifiable` 存活性永远不能证明子进程已经退出。在证实进程退出前，禁止删除 worktree、禁止重派第二条写线程去撞同一组文件。
3. **Active-only write-lock conflicts**：`task-conflict-detector.ts` 只能对真正处于执行/排队态（`running` / `queued`）且排除 `in_review` / `blocked` 的任务对判定写锁冲突，严禁让历史停驻任务互相标冲突刷爆 Inbox。
4. **Watchdog self-healing**：`heartbeat-watchdog.ts` 发现 `health-<threadId>` 对应线程已恢复（`done` / `ready` / `archived`）或存在更新的同标题成功线程时，必须自动解决旧健康告警，禁止留下僵尸待决项。
5. **Internal protocol repairs stay internal**：主管 Bot 解析结构化 JSON 失败并触发内部自修复（`protocol`）时，严禁写入面向用户的 `tool_trace` 报错流。

## Traps That Already Cost Us

- **把瞬时超时直接判死并弹 3 张人工确认卡**：曾导致 `DiskSentry` 审查流在模型网关短暂超时后直接中断、工具轨迹被覆盖并弹出多条需人工点击的卡片。现由 `scoped-bot-edit.ts` 受控重试 + `heartbeat-watchdog.ts` 自动收敛保护。
- **往子线程注入残缺提示文案**：`swarm-runtime.ts` 拼接的固定模板「已派发线程「...」，小队正在独立工作区内推进。」曾被前端切片成残缺的人类提问气泡「，小队正在独立工作区内推进。」（需从根源彻底清除，禁止继续注入此类模板气泡）。
- **把用户 100 字原始提示词硬截断当 Task 组标题**：曾在 Task 页生成极难阅读的标题。现由 `deriveTaskGroupTitle` 从同组兄弟任务公共前缀提炼干净标题。
- **把目标项目 `docs/changes/` 写进 Harnessless 自身仓库**：目标项目的规格变更包永远归属目标项目工作区目录，不得污染 Harnessless 仓库根目录。
- **Windows 下子进程句柄与 SQLite 锁残留**：取消超时任务必须回收整棵子进程树；测试与隔离探测必须在 `finally` 里 `db.close()`，否则 Windows 下临时目录报 `EBUSY` / `EPERM`。
