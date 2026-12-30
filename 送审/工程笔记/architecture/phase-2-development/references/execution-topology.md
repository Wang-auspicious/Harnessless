# Execution Topology

一个 Bot 同时管理多条并行 Thread，每条 Thread 下再拉出若干 Sub-Agent。没有硬并发物理规则，必然出现文件覆盖、上下文腐烂、僵尸进程和超时重派覆写。

![Multi-Tier Execution Topology](../../assets/execution-topology.jpg)

## Hierarchy

| Level | Entity | Owns | Boundary |
| --- | --- | --- | --- |
| `L0` | **Project** | 目标仓库与 `docs/` 规格文件树 | 唯一真相源 |
| `L1` | **Bot** | 持久化角色（`SOUL.md`、`MEMORY.md`）、邮箱、跨项目队列 | 绝不直接在共享检出目录修改代码 |
| `L2` | **Thread** | 单条 Task 在独立 worktree（或非 Git 租约）内的完整自治循环 | 独占 `fileScope` 租约 + 单调递增 `dispatch_epoch` |
| `L3` | **Sub-Agent** | 挂在 Thread 下的有界瞬时助手 | 强制继承 `(runId, taskId, dispatch_epoch, specVersion)` |

## Isolation

任何两个并发写者绝不共享同一个可写目录或重叠文件域。

1. **Exclusive `fileScope` lease.** 每条写 Thread 在派发前从 `tasks.md` 声明可编辑 glob 范围。调度器对同仓库所有活跃写 Thread 做两两 glob 交集检查；有重叠自动排入下一波次串行，无重叠立即并发。
2. **Isolated worktrees.** 并发写 Thread 各领独立 `git worktree`（`new-child`），自动启用 `-c core.longpaths=true` 与并行检出，记录 `branch.<branch>.base` 血缘，并按公共 `--git-common-dir` 加锁与待删冲突表（`pendingRemovals`）避免 `.git/*.lock` 与路径复用竞态。普通非 Git 目录启用进程内目录租约表，遇重叠写者串行化，不私自 `git init`。
3. **Windows safety.** 统一使用 `path.join` 与相对路径规范化，防 NTFS 数据流（`:`）、保留设备名和大小写重复标签；删除工作树前核验 `.git` 文件 `gitdir:` 标记身份，拒绝删除受保护/嵌套/未注册目录并对瞬时文件锁自动退避重试；进程终止统一清理整棵子进程树。
4. **Sub-Agent rules.**
   - **只读 Sub-Agent**（代码探针、日志排查、冷审）共享父 Thread 的只读快照，单批最多并发 4 个。
   - **可写 Sub-Agent** 严禁与父 Thread 或兄弟 Sub-Agent 共享可写工作树。要么父 Thread 暂停让渡写权，要么子 Agent 分配独立 `new-child` worktree，完成后交回 Commit SHA 由父 Thread 原子合入。

## AFK inner loop

每条编码 Thread 启动后在隔离工作树内自治推进，95% 的低级错误在内环消化，不打扰主管与人类。

```text
Edit scoped files -> Run 0-token inner loop (typecheck + lint + targeted test)
                  -> Fail: self-fix in loop (up to budget)
                  -> Pass: atomic checkpoint Git commit (cp-x.x) -> Next step or worker_done
```

## Receipts

Sub-Agent 回报采用**三层回执结构**，既不搞死板字数截断，也不把几万字节原始日志倒进父会话。

1. **Structured header.** 机器直读字段：`{ status, filesTouched, commitSha, evidenceRefs: ["path:line"], openConflict }`。
2. **Natural summary.** 常规 500 到 1500 字自然摘要，说清结论、关键取舍和发现的边界。
3. **Disk spillover.** 完整终端输出、大段 diff 与测试日志落盘在 `transcript.jsonl` 或 `artifacts/<dispatch-id>.log`，仅附路径按需读取。

工具进度、检查点与心跳直接写 SQLite 经 SSE 推给前端，不经上层大模型中转。

## Outbox and fencing

1. **Transactional Outbox.** 登记派发状态与入队启动命令在同一个 `BEGIN IMMEDIATE` SQLite 事务内提交，后台 Outbox 消费者可靠拉起进程，崩溃不留半截僵尸任务。
2. **Monotonic `dispatch_epoch`.** 每个 Task 拆分逻辑 `taskId` 与每次尝试的 `(dispatchId, dispatch_epoch)`。每次文件写入登记、Commit 关联与 `worker_done` 结算均校验代际，超时重派后旧进程的迟到回报直接丢弃。

## Cascade cancel

每个 Sub-Agent 绑定父 Thread 的 `(taskId, dispatch_epoch, specVersion)`。父 Thread 暂停、回退检查点、人工停止或被规格变更标为 `STALE` 时，运行时立即围栏当前代际并按进程树整棵中止全部子进程，不留孤儿烧 Token 或霸占文件锁。

## Mailbox

智能体之间通过持久化 SQLite 邮箱与事件推送通信，确保快速反馈且永不丢信。

- `--type status` 仅静默写台账与更新 UI，**绝不唤醒**接收方。
- 仅 `--type question`、`--type handoff`、`--type worker_done` 与 `--type escalation` 通过事件回调（< 500ms）即时唤醒主管或队友；休眠会话通过 `orch_mail_wake_attempts`（`INSERT OR IGNORE`）确保同一目标同时至多触发一次唤醒。
- 读信与认领问题在同一个 SQLite 事务内原子写入 `taken_by` 并校验 `consumer_generation`，防止双答或旧代际偷信。
- **Dynamic parent fallback.** 子线程回报动态解析活着的 `dispatch:<creatorId>`；若父派发或临时群聊已关闭，自动回落至 `run:<runId>` 或 Bot `Home Chat`，绝不产生孤儿回报。
- **History search and resume.** 主管与 Bot 可按关键词、仓库与状态检索历史 Thread 与会话记录，并按血缘原位 `resume` 恢复上下文继续推进。

### 主聊天子线程的归档与删除

归档的线程仍可在主聊天的历史列表中查看。用户确认删除已停止的子线程后，工作区列表、搜索和详情不再显示该线程，重新打开项目后保持生效。正在运行、排队或等待处理的线程须先停止。删除仅针对选中的线程，保留主聊天、其他线程、任务证据、原生 CLI 记录及项目文件。验收覆盖取消、删除当前选中项、重启及并发状态变化。
