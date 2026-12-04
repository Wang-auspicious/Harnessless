# Independent Bots, BotGroup, and Sidebar Design Review

## Design verdict

**Accepted with revisions folded in**: 审校过程中发现的 4 项 P1 隐患与 1 项中文 `@mention` 边界缺陷（P1）均已合入 [`docs/bots-and-bot-group-design.md`](./bots-and-bot-group-design.md)，当前无未解决的 P0/P1 阻断项；3 项 P2 关注点已在下方记录明确处置边界。

被审校文档：[`docs/bots-and-bot-group-design.md`](./bots-and-bot-group-design.md)。待用户确认放行后按检查清单启动编码与实机验收。

## Root cause and simplest mechanism

对照现有代码库核实，本次重构瞄准的五项痛点均非表面样式问题，而是清晰的对象边界与协议缺口：

1. **左侧栏混叠**：[`StudioSidebar.tsx`](../src/renderer/src/components/v4/StudioSidebar.tsx) 缺失顶层 `Bots` 分区，[`sidebarProjectTree.ts`](../src/renderer/src/components/v4/sidebarProjectTree.ts) 把 Bot 派发线程直接并入 `Projects` 树。最简机制是在 `Bots` 分区消费一次聚合的 `/api/v4/bots/sidebar-summary`，并在 `buildSidebarProjectTree` 中以默认开启的 `hideBotWorkspaces` 过滤可归属到 Bot 的临时子线程。
2. **多 Bot 同室对话缺位**：`bot-bridge.ts` 已有持久化 `Bot` 与 `BotItems`，但缺少 `bot_groups` 表、群成员独立会话 ID（`bot-group-member-*`）与按 `groupId` 串行化的 `@mention` 接力引擎。
3. **残缺模板气泡泄漏**：[`src/main/bots/swarm-runtime.ts`](../src/main/bots/swarm-runtime.ts#L973-L980) 写入固定模板 `已派发线程「${spec.title}」，小队正在独立工作区内推进。`，而 [`src/shared/thread-conversation.ts`](../src/shared/thread-conversation.ts#L28) 的正则未匹配中文逗号 `，`，导致历史线程顶部残留「，小队正在独立工作区内推进。」。需源头停写模板 + 读取层兼容清洗旧库双管齐下。
4. **Tasks 强制跳页**：[`EngineeringTasksView.tsx`](../src/renderer/src/components/v4/EngineeringTasksView.tsx#L792-L829) 对 `selectedGroup` 仅渲染按钮清单。最简机制是在同组件内将其替换为按分钟级时间轴升序合并的连续文档视图，复用已有 `parseTaskDocumentBody` 与 `formatTaskTime`，无需改动后端表结构。

## Challenges and dispositions

| Concern | Severity | Disposition |
| --- | --- | --- |
| **中文无空格 `@mention` 被 Unicode 字母边界吞掉**：原规则要求 `@Name` 后必须为非 `\p{L}\p{N}_`，但在中文语境中模型与用户高频写出 `@PM 需求 Bot请核对`（汉字属于 `\p{L}`），会导致合法点名静默失效。 | P1 | **已合入设计**：在 `botGroupMentions` 中规定以 ASCII 结尾的 Bot 名称遇到紧邻汉字（`\p{Script=Han}`）视为合法边界，同时拒绝 ASCII 连写粘连（`@PM` 不匹配 `@PMBot`），并纳入单测必测用例。 |
| **`hideBotWorkspaces` 可能造成孤儿线程不可达**：若历史线程的 `botId` 为旧 `agent-*` 别名或指向已删除 Bot，简单按 `botId !== ''` 隐藏会让活跃线程在 `Projects` 和 `Bots` 两边同时消失。 | P1 | **已合入设计**：引入统一 `resolveCanonicalBotId()` 映射；仅隐藏能解析到现有已注册 Bot 的临时子线程与虚拟编排会话；无法归属的线程强制留在 `Projects`；`needs_you` 状态同时冒泡到 `Bots` 折叠汇总行。 |
| **多 Bot 群聊成员并发写同一仓库目录导致工作区损坏**：若群聊成员继承带写工具权限的原生 CLI 并共享目标项目 `cwd`，两名成员同轮发言会互相踩踏本地未提交改动。 | P1 | **已合入设计**：强制 `BotGroup` 轮次默认运行在只读/无写工具模式；任何代码修改必须派发给既有隔离 Git worktree Worker，不在群聊房间内直接改写工作区。 |
| **重启恢复与 `Stop` 竞态导致重复执行或孤儿进程**：Daemon 崩溃重启若盲目重放 `bot_group_pending`，可能复活已 Stop 的群聊或重跑已开始执行的轮次；仅改 DB 状态不杀子进程树会在 Windows 上残留后台 CLI 持续烧额度。 | P1 | **已合入设计**：启动恢复将遗留 `running` 统一转 `interrupted`，仅排空 `root_sequence > stoppedThroughSequence` 的未启动队列项；内存登记 `activeGroupTurns` 句柄，`Stop` 同步清理进程树并写 `stoppedThroughSequence` 围栏。 |
| **发帖双击或断线重发引发重复唤醒，以及 `NO_REPLY` 产生空消息气泡**：缺少幂等键与群聊静默处理会在 `replyMode: 'all'` 下制造重复调用或空白行。 | P1 | **已合入设计**：发帖接口支持 `clientMessageId` 幂等落库；`NO_REPLY` 回复持久化为 `{ reply: null, quiet: true }`，不渲染气泡、不触发接力，同时推进已读位点。 |
| **`bot_items` 与 `engineering_tasks` 双表并存的真相源边界**：两者同时存在于 SQLite 中，若职责不清易出现双写不一致。 | P2 | **明晰边界、延后合表**：本里程碑不合并两张表以免波及写锁冲突检测与既有 81 份单测；`bot_items` 负责 Bot 自主跟进与 `needs_you` 升级，`engineering_tasks` 负责项目任务与 Tasks 活文档，通过 `bot_item_links` 互链。 |
| **Tasks 连续活文档在超长任务组（20+ 子任务）下的 DOM 与滚动压力**：若每段子任务同时挂载可编辑富文本与展开全部原始日志，渲染性能会退化。 | P2 | **默认折叠长正文**：连续活文档默认以只读摘要 + 关键结论渲染每节（超长内容默认截断 8 行并提供原地「展开全文」），点击单节才进入内联编辑或跳往对应线程，保持文档流畅。 |
| **跨机器远程 Bot 群聊与外部 IM（Slack/Linear/GitHub）触发**：本设计未覆盖远程配对主机成员与外部事件入群。 | P2 | **明确列为非目标**：留待后续扩展，当前表结构 `record_json` 保持向前兼容，不为未落地的远程协议提前增加复杂度。 |

## Invariants checked during design review

- **会话上下文隔离**：群成员会话 ID 严格限定为 `bot-group-member-<groupId>-<botId>`（含可选 `threadId`），绝不复用 Bot 的 1 对 1 Home Chat 会话，避免群聊发言串入私聊记忆。
- **接力幂等与深度熔断**：`turn.handedOff`（含空数组）与被唤醒行在同一个 SQLite 事务中原子提交；同一 `rootRequestId` 下累计接力深度不超过 `6`；人工 `Stop` 推进 `stoppedThroughSequence` 后任何迟到回调都无法再唤醒新成员。
- **零假自动化**：点击「让 Bot 处理」直接触发后端执行与流式状态，绝不回填提示词到输入框要求人工按回车。
- **零新造并行引擎**：完全复用现有 `BotWorkspace`、`BotBridgeStore`、原生 CLI 适配层、`lazyWithRetry` 与 `RecoverableErrorBoundary`，不并排新增第二套状态投影或第二套 Agent Runtime。
- **旧库向前兼容与 Windows 进程安全**：新表仅使用 `CREATE TABLE IF NOT EXISTS`，老 SQLite 数据库零手工迁移即可打开；所有子进程中止复用现有跨平台进程树清理路径，防止 Windows 残留孤儿 CLI 进程。
- **前端样式零越界**：所有新组件严格消费 `src/renderer/src/styles/theme.css` 与 `accordee_yoji_theme.css` 的既有语义 token，遵守 [`docs/STYLEGUIDE.md`](./STYLEGUIDE.md) 亮/暗双主题对比度要求。

## Readiness for implementation

设计方案与审校意见已收敛（0 项未决 P0/P1）。建议编码拆分顺序：
1. **PR 2A-1（后端与共享契约）**：`src/shared/{bot-group,bot-group-mentions,bot-quiet-result}.ts`、`src/shared/thread-conversation.ts`（清洗旧模板）、`src/main/bots/{swarm-runtime,bot-group-store,bot-group-runtime}.ts`、`src/main/daemon/bot-workspace-routes.ts`、`src/cli/harnessless.ts` 及对应 3 份核心状态机单测。
2. **PR 2A-2（渲染层与实机 CDP 验收）**：`StudioSidebar.tsx` / `sidebarProjectTree.ts`（`Bots` 与 `Projects` 分离 + 折叠单行汇总 + 上限与隐藏休眠）、`BotGroupRoomView.tsx`、`EngineeringTasksView.tsx`（连续分钟时间轴活文档），以及隔离克隆实时 `DiskSentry` 数据库的真实 Electron CDP 双主题截图验收。
