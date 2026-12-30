---
name: orchestration
description: >-
  在 Harnessless 中调度独立的原生 CLI 工作线程并回收结构化回执。适用于多 Agent 并发拆分、
  任务 DAG 编排、跨模型独立审校（如用 Codex 审校 Pi 的产出）、隔离 git worktree 改动，
  以及作为已派发工作线程执行 ask/reply 与 worker_done 汇报。
---

# Harnessless orchestration

如果你的提示词开头带有包含 Task ID 与 Dispatch ID 的前置块（preamble），说明你是被派发的工作线程：严格按前置块执行。需要向主管 Bot 请示时，运行 `ask` 后立刻结束本轮对话；Harnessless 会在收到回复后重新唤醒你。单纯移交工作且不需要回传结果时，使用 `harnessless-cli`。

## Recipe

下文用 `HARNESSLESS` 指代当前会话解析出的编排 CLI（已安装全局命令时为 `harnessless`，仓库源码运行时为 `node dist/cli/harnessless.mjs`）。

写多行正文、规格或提交说明时，先用文件工具写入临时文件再通过 `--body-file`、`--spec-file` 或 `git commit -F` 传入；禁止使用 heredoc（`<<`）或 here-string（`<<<`），防止在 Windows/POSIX shell 下挂死。如果 `send`、`reply` 或 `worker-start` 失败，只按 CLI 打印的恢复指引处理并保持原文件不变，严禁私自换新 ID 盲目重试。

```text
HARNESSLESS orchestration worker-start --spec "<task>" --worktree current --agent <agent> --json
```

`<agent>` 为 Harnessless 原生 CLI 代理标识（`pi`、`codex`、`claude`）。优先使用用户显式指定的 CLI；做跨模型批判评审时按配置选用异构 CLI（例如 Pi 主建、Codex 冷审）。实机联调默认只从授权模型白名单中选取，禁止悄悄切换到未授权模型。

- **并发启动**：彼此独立的只读摸底或非冲突改动任务，单批最多并发启动约 4 个工作线程，待这一批回报后再启动下一批。同一批在单条 shell 命令里并发拉起并各自落盘回执文件（详见 `references/parallel-start.md`），拉起后**立即结束本轮**等待系统唤醒，不要原地死等。
- **遵循 `next` 指引**：如果回执包含 `next` 字段，严格按其执行；没有待办动作时直接结束本轮。
- **工作区选择**：
  - `--worktree current` 在当前目标项目工作区执行（普通非 Git 目录项目只能用 `current` 或已有目录选择器，禁止对非 Git 目录自动 `git init`）。
  - 同一目标仓库内存在并发写文件冲突风险时，使用隔离 Git worktree（`--worktree new-child --name <short-name>`），绝不在主检出目录同时让两个写线程互踩文件。
  - 若已有活着的线程在目标 worktree 里推进同一分支，直接给该线程发 `send`，不要在同一工作树重复拉起第二条写线程。
- **模型参数**：仅在用户明确指定或角色模板显式声明时传 `--model`，避免覆盖默认探针配置。
- **失败处置**：`worker-start` 失败时不要盲目重跑，先读 `failedStage` 并查阅 `references/recovery-and-cleanup.md`。
- **线程通信**：通过 `HARNESSLESS orchestration send --to dispatch:<dispatch_id> --subject "<topic>" --body "<message>"` 与任意状态的工作线程通信：运行中的线程会在当前轮次结束后收到；已结束的线程会作为续接任务重新唤醒并带着完整上下文继续推进。
- **Bots 协作纪律（status 永不唤醒）**：
  - Bot 向另一个 Bot（或自己的另一条会话）发送 `--type status` 进度更新时，只静默写入共享任务/BotItem 记录，**绝不唤醒对方**，防止 Bot 互相客套刷屏。
  - 只有确实需要对方答复或接手行动时，才发送 `--type question` 或 `--type handoff`，并用 `HARNESSLESS orchestration reply --id <message_id>` 回复待决提问。

Never:

- **禁止轮询脚本**：不要写 `while` / `sleep` 循环反复执行 `check` 轮询信箱——脚本消费掉信箱消息会导致主管会话收不到唤醒通知。等待 Harnessless 事件驱动唤醒。
- **禁止绕过编排接口直接读终端**：底层可能是结构化 JSONL/RPC 会话而非可见终端。统一用 `send` 引导、用 `worker-read` 读取最新输出。
- **禁止手搓 worktree 检出**：统一交给 `worker-start` 创建并登记受控 worktree，确保清理与写锁台账一致。

## When Harnessless wakes you

- 收到整条唤醒消息后直接按内容决策。若唤醒消息指向过长信箱批次，执行对应 `check` 命令取回完整批次。
- 收到工作线程的 `question` 时，若答案可由当前任务规格或用户既定约束推出，直接用 `HARNESSLESS orchestration reply --id <message_id> --body "<answer>"` 回复；超出授权范围或涉及重大规格取舍时，先汇总请示用户。
- 收到带 `stopReason` 的 `escalation` 表示线程未按 `worker_done` 正常收敛：
  - `lost` 或 `unverifiable`：先用 `worker-show` 核实真实存活性，未确认进程退出前**禁止擅自重发或新起替代线程**，诚实汇报不确定状态；
  - `exited`：进程已确认退出，按原因决定重试或汇报。
- `worker_done` 正式结算该 Task；**绝不把工作线程回报的 `failed` 改写为已完成**。
- 所有工作线程结算后，按 Task 汇总结果、真实命令/文件证据与未决阻塞项向用户汇报。
- 若迷失进度，运行 `HARNESSLESS orchestration inbox --run <run_id> --limit 50 --json` 复查完整信箱历史。

## Task spec

每个派发规格必须自包含：明确目标仓库、要解决的问题、允许修改的文件范围、硬约束，以及可验证的交付证据（命令输出、commit SHA 或目标项目 `docs/changes/<id>/` 文档路径）。

- 工作线程跑测试发现目标仓库原本的 Bug 或门禁不通过，只要它按要求产出完整证据报告，任务本身属于「按规汇报」而非调度故障；
- 若下游任务必须在上游「测试全绿」的前提下才启动，应由主管读完上游回执后再手动启动下游，不要把条件门禁硬塞进静态依赖边里自动放行。

## Safety

静默、超时或 `unverifiable` 存活性本身**永远不能证明进程已经退出**，也不授权自动清理或重复派发。显式取消或放弃任务前，先加载 `references/recovery-and-cleanup.md`。

## References

按需加载以下专题参考（避免一次把全部规则塞爆上下文）：

| Situation | Reference |
| --- | --- |
| 任务 DAG 与多 Run 管理 | `references/coordinator-loop.md` |
| 多项目工作区、非 Git 目录与隔离 worktree 放置 | `references/placement-and-remote.md` |
| 群组广播、BotGroup `@mention` 与门禁消息 | `references/messaging-and-gates.md` |
| 失败/失联线程恢复、熔断器与清理 | `references/recovery-and-cleanup.md` |
| 工作线程三态终结：settled / ended / destroyed | `references/worker-teardown.md` |
| 单命令并发拉起多个独立工作线程 | `references/parallel-start.md` |
| 底层自定义命令与已有会话接管 | `references/low-level-topology.md` |
