# Bots, BotGroup, and Sidebar Architecture

Status: Implemented (merged on `main`).

Last updated: 2026-12-04.

## Problem and evidence

当前工作台已经落地持久化 Bot 身份与工作区（[`src/main/bots/bot-workspace.ts`](../src/main/bots/bot-workspace.ts)）、`BotItems` 数据表（[`src/main/bots/bot-bridge.ts`](../src/main/bots/bot-bridge.ts)）以及任务列表（[`src/renderer/src/components/v4/EngineeringTasksView.tsx`](../src/renderer/src/components/v4/EngineeringTasksView.tsx)），但在真实多项目、多 Bot 协作中暴露出五类结构性缺口：

1. **左侧栏对象混叠与线程爆炸**：[`StudioSidebar.tsx`](../src/renderer/src/components/v4/StudioSidebar.tsx) 顶部仅有一个 `Agents` 导航入口，没有独立的 `Bots` 分区。[`sidebarProjectTree.ts`](../src/renderer/src/components/v4/sidebarProjectTree.ts) 把所有由 Bot 派发的只读审查线程、编码子线程和历史重试线程直接平铺塞进 `Projects` 项目树（例如 `DiskSentry -> Bot 编排任务` 下单次审查就占据 5 行），高频调度时侧边栏很快堆叠出数十上百行噪音。
2. **缺少真正的多 Bot 同室对话（`BotGroup`）**：目前请求多角色联合审查（PM、架构、审校、QA）时，系统只能分别起 4 条互相隔离的只读子线程，各说各话、无法互相读取结论或直接 `@Name` 追问，最后再由总管二次搬运。
3. **缺少静默状态协议与残缺模板气泡泄漏**：
   - 后台巡检、例行跟进和状态回写缺少 `NO_REPLY` 静默协议，容易把无实质决策价值的系统回执直接刷进主对话流。
   - [`src/main/bots/swarm-runtime.ts`](../src/main/bots/swarm-runtime.ts#L973-L980) 在派发线程时把根消息正文写成了固定模板 `已派发线程「${spec.title}」，小队正在独立工作区内推进。`，而 [`src/shared/thread-conversation.ts`](../src/shared/thread-conversation.ts#L26-L35) 的 `cleanThreadInstruction` 正则只剥离到 `」` 后的句号/冒号、未吞掉中文逗号 `，`，导致历史线程顶部长期渲染出一条残缺的右对齐人类气泡「，小队正在独立工作区内推进。」。
4. **多批次归档回执与假自动化确认**：完成态工作流曾以多条独立系统消息分批倾倒文件列表，或把可自动处理的常规进展推给用户拍板，点击「让 Bot 处理」又只是回填输入框而不是直接执行，违背“常规进展静默写入 `BotItems`，仅不可逆决策或 `needs_you` 才升级人类”的原则。
5. **Tasks 分组停留在跳转目录，而非连续活文档**：[`EngineeringTasksView.tsx`](../src/renderer/src/components/v4/EngineeringTasksView.tsx#L792-L829) 选中任务组（`selectedGroup`）时，仅渲染一组可点击的 `<button className="eno-sheet-member">` 子任务链接，强迫用户在多个子页面间来回跳转，无法在同一份按时间顺序推进的文档里连续审阅整条工作流。

## Target architecture

本设计围绕四个一等公民对象收口边界，不引入新的并行调度引擎，全部建立在现有 `BotWorkspace`、`BotBridgeStore` 与原生 CLI 会话之上：

| 对象 | 职责边界 | 左侧栏落点 |
| --- | --- | --- |
| **Bot** | 持久化跨项目角色实体（`SOUL.md` / `MEMORY.md` / Home Chat / `BotItems`） | 顶部独立 `Bots` 分区（1 个 Bot 占 1 行） |
| **BotGroup** | 多 Bot 同室协作房间（成员各自持有独立原生会话，支持 `@Name` / `@everyone` 点名接力与人工 Stop 围栏） | 与 Bot 共处 `Bots` 分区（1 个群聊占 1 行，头像拼贴 + 最新发言） |
| **Worker Thread** | Bot 派发到具体工作树/仓库的受控原生 CLI 执行线程 | 默认折叠归属在对应 Bot 的展开树下（设行数上限与分页）；`Projects` 默认隐藏 Bot 派发线程 |
| **Project / Worktree** | 用户面向目标仓库与工作树的主对话与分支工作区 | `Projects` 分区（仅展示用户自有会话与显式放行的工作树） |

核心运行原则：
- **Bot 管角色与长记忆，Worktree 管代码与分支**：同一个 Bot（如 `PM 需求 Bot` 或 `核心实现 Bot`）可跨 `DiskSentry`、`Magic Pointer` 等多个项目工作，不在每个项目树下重复克隆身份。
- **静默优先，异常升级**：常规进度写入 `BotItems`（`planned | working | waiting | needs_you | done | canceled`），无须打扰用户时模型返回 `NO_REPLY`；只有 `needs_you`、权限/失败异常或显式人工决策点才点亮注意圆点并进入 Inbox。
- **同组子任务合为一纸活文档**：Tasks 视图将同一任务组的所有子任务按分钟级时间轴合并渲染为单页连续文档，默认无需来回切页即可通读全貌，按需展开单项编辑或跳往对应线程。

## Data model and persistence

### 1. BotGroup tables in SQLite

复用 `BotBridgeStore` 所在主数据库（[`src/main/bots/bot-bridge.ts`](../src/main/bots/bot-bridge.ts)），新增 4 张轻量表与 2 个索引，所有写操作通过单事务提交：

```sql
CREATE TABLE IF NOT EXISTS bot_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  reply_mode TEXT NOT NULL DEFAULT 'mentions_only', -- 'mentions_only' | 'all'
  revision INTEGER NOT NULL DEFAULT 1,
  sidebar_order INTEGER NOT NULL DEFAULT 0,
  record_json TEXT NOT NULL, -- members[], threads[], formerSessionIds[], latest
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_group_messages (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  group_id TEXT NOT NULL,
  thread_id TEXT NOT NULL DEFAULT '',
  root_request_id TEXT NOT NULL DEFAULT '',
  root_sequence INTEGER NOT NULL DEFAULT 0,
  record_json TEXT NOT NULL, -- author, text, turns[], requester, mentioned, fromItems
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_group_messages_room
  ON bot_group_messages (group_id, thread_id, sequence);

CREATE TABLE IF NOT EXISTS bot_group_operations (
  operation_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  status TEXT NOT NULL, -- 'queued' | 'running' | 'completed' | 'failed' | 'stopped'
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_group_pending (
  operation_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  context_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

关键字段与会话隔离约束：
- 每个群成员在 `record_json.members` 中登记 `{ botId, sessionId, joinedAt, stoppedThroughSequence }`。
- 成员会话 ID 严格采用 `bot-group-member-<groupId>-<botId>`（子话题为 `bot-group-member-<groupId>-<threadId>-<botId>`），**绝不复用该 Bot 的 Home Chat 会话**，避免群聊上下文污染 1 对 1 私聊记忆。
- `BotGroupTurn` 记录一次成员发言轮次的快照：`{ operationId, botId, botName, avatar, avatarColor, avatarOutfit, modelLabel, sessionId, reply, error, handedOff, mailed, startedAt, completedAt }`。其中 `handedOff?: string[]` 在事务内与被唤醒成员的占位消息一同提交，保证重放或崩溃恢复绝不重复唤醒。

### 2. Shared schemas and quiet status contract

新增三组共享纯模块（零 Node/Electron 依赖，主进程与渲染层共用）：

1. `src/shared/bot-group.ts`：`BotGroup`、`BotGroupMember`、`BotGroupMessage`、`BotGroupTurn`、`BotGroupReplyMode` 类型定义与 `botGroupContext()` 增量上下文裁剪器。
2. `src/shared/bot-group-mentions.ts`：`@Name` 与 `@everyone` 解析器（发送、草稿高亮与回复接力共用同一实现）。
3. `src/shared/bot-quiet-result.ts`：`NO_REPLY` 静默标记判定与流式剥离（`isQuietBotResult`、`stripQuietBotMarker`、`quietBotAnswer`）。

### 3. Existing `bot_items` extension & task ownership boundary

[`src/main/bots/bot-bridge.ts`](../src/main/bots/bot-bridge.ts) 已有 `bot_items`、`bot_item_links`、`bot_item_events`、`bot_work_bindings` 四张表，状态枚举已为 `planned | working | waiting | needs_you | done | canceled`。本次不合并 `bot_items` 与 `engineering_tasks` 表结构，而是明确二者职责边界：
- **`bot_items`**：按 Bot 归属的自主跟进事项与 `needs_you` 人工升级队列（驱动 Bot Home、侧边栏提醒汇总与静默状态更新）。
- **`engineering_tasks`**：按项目归属的工程任务与任务组文档（驱动 `Tasks` 连续活文档与写锁冲突检测），通过 `bot_item_links`（`kind: 'thread' | 'dispatch'`）与 `bot_items` 互链，不复制双份正文。

本里程碑补齐三处契约：
- 新增 `bot_items` 聚合读接口 `GET /api/v4/bots/sidebar-summary`，单次返回每个 Bot 的折叠信号（`attention | unread | working | idle`）、`needsYouCount`、`workingCount` 及最新活动摘要，避免渲染层对每个 Bot 发起 N+1 请求。
- 统一 `BotItem` 状态变更与对话流解耦：常规 `working` / `waiting` / `done` 写入 `bot_item_events` 并通过 SSE 推送，不再往主对话流追加冗余播报气泡；仅当状态切为 `needs_you` 且带结构化 `ask` 时，在主对话与 Inbox 显示确认项。
- 废弃批量「验收归档」消息注入：已产出的测试、补丁与规格文件作为 `bot_item_links`（`kind: 'file' | 'dispatch'`）挂接在所属任务/Item 与正常回复的附件区，不拆成多条独立系统消息。

## Runtime protocol and invariants

### 1. `@mention` parsing and Markdown masking

`botGroupMentions(text, members)` 遵守以下硬规则：
- **先遮罩非寻址文本**：fenced code blocks（`` ``` `` / `~~~`）、inline code（`` `...` ``）、Markdown blockquotes（`> ...`）、双引号/中文引号内字面量以及 `@path/to/file` 文件引用一律按等长空格原地遮罩，防止代码片段或引用历史误唤醒 Bot。
- **最长名称匹配与中英混排边界**：按成员名称长度降序匹配，大小写不敏感。若名称以 ASCII 字母/数字结尾（如 `PM 需求 Bot`），后接空白、标点、行尾或紧邻中文汉字（`\p{Script=Han}`，如 `@PM 需求 Bot请核对`）均视为合法边界，同时拒绝 ASCII 连写粘连（如 `@PM` 不匹配 `@PMBot`）；若名称以中文结尾，则允许紧邻标点、空白、行尾或非同名后缀。多名成员同名或 `@everyone` 与名为 `Everyone` 的成员冲突时，标记为 `ambiguous` 且不触发唤醒。
- **回复接力禁广播、禁自唤醒**：人类发帖允许 `@everyone`（以及 `replyMode === 'all'` 广播全员）；Bot 回复中的 `@everyone` 忽略不生效，Bot 提及自身名字也不触发自循环。

### 2. Serialized group handoff, idempotency, crash recovery & write isolation

新建 `src/main/bots/bot-group-runtime.ts` 与 `src/main/bots/bot-group-store.ts`，所有群聊状态变更走**按 `groupId` 串行化的内存队列**（避免两个并发完成的成员同时写同一 `group_id` 产生竞态）：

1. **人类发帖（`POST /api/v4/bot-groups/:groupId/messages`）**：
   - 支持可选 `clientMessageId` 幂等键（`bot_group_messages.id` 唯一约束），前端双击或断线重发不会重复落库、不会重复唤醒成员。
   - 解析目标成员：若显式 `@Name` / `@everyone`，唤醒对应活跃且未暂停的成员；若无 `@` 且 `replyMode === 'all'`，唤醒全部未暂停成员；若 `replyMode === 'mentions_only'` 且无 `@`，仅存消息不唤醒。
   - 在单个 SQLite 事务中写入 `bot_group_messages`、`bot_group_operations` 与 `bot_group_pending`（内含各成员自上次发言以来的增量上下文 `botGroupContext`，单条上限 16,000 字符），随后异步派发各成员原生 CLI 轮次。
2. **群聊默认只读与工作树写隔离**：
   - `BotGroup` 轮次默认运行在**只读/无写工具模式**（可绑定只读项目目录用于核查代码与规格），严禁多名群成员在同一本地检出目录并发写文件。凡涉及代码修改，统一走既有隔离工作树 Worker 派发链路。
3. **成员回复接力（`handOffGroupMentions`）与静默跳过**：
   - 若成员回复经 `isQuietBotResult` 判定为 `NO_REPLY`，持久化为 `{ reply: null, quiet: true }`，不渲染空消息气泡、不触发 `handOffGroupMentions`，但推进该成员已读序列避免重复投喂旧上下文。
   - 成员轮次完成时，在 `groupId` 串行队列内重读最新消息与成员状态：
     - 若 `turn.handedOff` 已存在（含空数组），立即跳过（幂等防重放）。
     - 若 `member.stoppedThroughSequence >= rootSequence`，立即跳过（人类 Stop 围栏生效）。
     - 若同一 `rootRequestId` 下的累计接力深度达到硬上限 `MAX_GROUP_HANDOFF_DEPTH = 6`，停止自动接力并记录 `handoff_limit_reached` 系统提示，防止两个 Bot 互相无限 `@` 死循环。
   - 通过全部守卫后，在单事务内同时标记 `turn.handedOff = targets` 并追加唤醒行（`id: handoff:<operationId>:<targetBotId>`），保证进程崩溃后恢复要么未接力、要么已落盘待执行，绝不出现半截状态。
4. **人工立即终止（`POST /api/v4/bot-groups/:groupId/stop`）与启动恢复**：
   - 每个在途成员轮次都在内存登记 `activeGroupTurns: Map<operationId, AbortHandle>`；`Stop` 在单事务内将所有成员的 `stoppedThroughSequence` 推进到当前最大 `sequence`、清理未启动的 `bot_group_pending`、将 `queued | running` 标记为 `stopped`，并立即中止对应的子进程树。
   - Daemon 启动恢复时，对遗留的 `status = 'running'` 操作统一转为 `interrupted`（绝不盲目重放可能已产生副作用的轮次），仅对未超 `stoppedThroughSequence` 的未启动 `bot_group_pending` 按队列继续排空。

### 3. Quiet status (`NO_REPLY`) and boilerplate removal

- **静默协议**：后台巡检、群聊旁听与常规协同轮次在系统提示词中明确约定：若只需安静更新 `BotItems` 或当前无新结论可汇报，整条回复仅输出 `NO_REPLY`。
  - 流式输出期间，`quietBotAnswer` 扣留可能是 `NO_REPLY` 前缀的片段，避免 UI 闪烁出原始标记。
  - 轮次结束后若判定为 `isQuietBotResult`，不写入面向用户的聊天气泡、不增加未读红点；仅当后台主动巡检且无任何工具动作时显示静默收起态，不打扰主对话。
- **彻底清除残缺派发模板**：
  - 修改 [`src/main/bots/swarm-runtime.ts`](../src/main/bots/swarm-runtime.ts#L973-L980)：派发线程写入根消息时，直接承载真实的 `spec.goal`（精简后的工程目标），删除 `已派发线程「...」，小队正在独立工作区内推进。` 与 `Dispatched thread "...". Working inside isolated scope.` 模板文案。
  - 加固 [`src/shared/thread-conversation.ts`](../src/shared/thread-conversation.ts#L26-L35)：`cleanThreadInstruction` 同时兼容剥离历史库中已落盘的旧模板前缀与残余 `^[，,。.\s]*小队正在独立工作区内推进[。.]?$` / `^Working inside isolated scope\.?$`，确保打开 `DiskSentry` 旧线程时该残缺气泡立刻消失。

### 4. HTTP and CLI surface

在 [`src/main/daemon/bot-workspace-routes.ts`](../src/main/daemon/bot-workspace-routes.ts) 扩展路由（遵循现有 `/api/v4/*` 鉴权与错误 envelope）：
- `GET /api/v4/bots/sidebar-summary` — 侧边栏 `Bots` 分区单次汇总快照（含 Bots、BotGroups、展开状态所需活跃统计）。
- `GET /api/v4/bot-groups` — 列出所有 `BotGroup`。
- `POST /api/v4/bot-groups` — 创建群聊（`name`, `memberBotIds`, `replyMode`）。
- `PATCH /api/v4/bot-groups/:groupId` — 更新群名、成员增删、`replyMode`（带 `revision` 乐观锁）。
- `DELETE /api/v4/bot-groups/:groupId` — 删除群聊并中止在途轮次。
- `GET /api/v4/bot-groups/:groupId/messages` — 按 `threadId` 与游标分页拉取同室消息流。
- `POST /api/v4/bot-groups/:groupId/messages` — 发送用户消息并触发 `@mention` / 广播路由。
- `POST /api/v4/bot-groups/:groupId/stop` — 推进 `stoppedThroughSequence` 并中止在途成员。

同步扩展 [`src/cli/harnessless.ts`](../src/cli/harnessless.ts) 子命令：`harnessless bot-group list|create|send|stop` 与 `harnessless bots item add|set|comment|done`，保证命令行与 UI 共用同一后端真相源。

## Sidebar, BotGroup, and Tasks UX

所有视觉 token 严格复用 `src/renderer/src/styles/theme.css` 与 `src/renderer/src/styles/mp/accordee_yoji_theme.css`，遵守 [`docs/STYLEGUIDE.md`](./STYLEGUIDE.md) 与 [`docs/styleguide/ux-rules.md`](./styleguide/ux-rules.md)，不新增硬编码色值或自定义阴影。

### 1. Sidebar: `Bots` separated from `Projects`

重构 [`StudioSidebar.tsx`](../src/renderer/src/components/v4/StudioSidebar.tsx) 与 [`sidebarProjectTree.ts`](../src/renderer/src/components/v4/sidebarProjectTree.ts)：

左侧导航按 Bot 或群最近活动排列。点击专家 Bot 或它的「主聊天」进入专属会话；总管继续使用工程收件对话。专家主聊天复用房间消息与原生 CLI 执行链，由固定的单一 Bot 回复，独立保存于该 Bot 的 `sessions/home/`。侧栏按当前移交绑定或线程所属 Bot 显示工作线程。项目视图按工作区会话聚合线程；来自总管且只有仓库归属的线程分别进入对应项目，未知归属进入编排工作区。

Bot 配置页的右栏参照 Orca Electron 的 `BotActivityPanel` 和 `BotChatsPanel`。动态页只呈现所选 Bot 的交付项、实际运行的线程和下一步建议。空闲时显示一条空态，新增交付项和派发线程共用加号入口。对话页按最近活动排序，可搜索标题、项目和摘要，点击整行打开原线程，子线程默认折叠。角色权限、模型和 SOUL 设置集中在中栏。

1. **顶部导航收敛**：保留 `Inbox`、`Tasks`、`Loops`（原顶层独立 `Agents` 导航收口到 `Bots` 分区标题右侧的「管理 / 新建」入口，避免双入口割裂）。
2. **独立 `Bots` 分区（位于 `Projects` 之上）**：
   - **折叠态（单行汇总）**：分区标题行内嵌紧凑头像条（`BotCollapsedPreview`），按紧急度排序 `attention > unread > working > idle`，右侧只显示一个聚合状态徽标（例如 `1 需确认` 或 `2 运行中`），整个 `Bots` 分区折叠后仅占 **1 行高度（32px）**。
   - **展开态**：Bots 与 BotGroups 共享同一有序列表：
     - **Bot 行**：1 行紧凑布局（24px 头像 + 名称 + 状态圆点 + 副标题/最新活动时间 + 仅当存在子线程时右侧显示数量折叠箭头）。点击 Bot 行打开其 Home Chat，**不自动展开子线程**；仅点击折叠箭头才展开该 Bot 派发的 Worker 列表。
     - **Worker 列表上限与分页**：每个 Bot 展开后默认最多展示 `runningShown = 5` 条进行中线程、`finishedShown = 2` 条最近完成线程，超出部分折叠在「展开其余 N 条（每次步进 8）」按钮后。
     - **`隐藏休眠`（`hideSleeping`）开关**：位于 `Bots` 分区选项菜单内，开启后隐藏无运行线程、无未读、无 `needs_you` 的空闲 Bot（始终保留当前正在查看的 Bot 或群聊）。
     - **BotGroup 行**：成员拼贴头像 + 群名 + 状态圆点 + 最新一条发言预览，点击打开同室群聊视图。
3. **`Projects` 分区去噪与防孤儿守卫**：
   - 新增 `隐藏 Bot 工作区`（`hideBotWorkspaces`）开关，**默认开启**：通过统一的 `resolveCanonicalBotId()` 将历史 `agent-*` 与正式 Bot ID 归一后，凡能归属到已注册 Bot 的临时子线程及 `Bot 编排任务` 虚拟会话，仅出现在所属 Bot 的展开树下，不再重复占满 `Projects` 项目树。
   - **零孤儿不变量**：若某条线程对应的 `botId` 无法映射到任何已注册 Bot（如已删除的自定义 Bot），该线程继续保留在原 `Projects` 会话下，确保绝无活跃线程从侧边栏彻底消失；当前正在查看的线程始终保持可达，其 `needs_you` 状态同时冒泡到 `Bots` 折叠汇总栏的提醒光环。
   - 用户的手动对话、显式项目会话与工作树继续保留在 `Projects` 下；关闭该开关后仍可按需在项目树中透视查看全部线程。

### 2. BotGroup same-room view

新增 `src/renderer/src/components/v4/bots/BotGroupRoomView.tsx`（复用 `ClaudeShell` / `ConversationTurn` 渲染原语与 `lazyWithRetry` + `RecoverableErrorBoundary`）：
- **顶栏**：群名称、成员头像条（显示谁正在回复）、`replyMode` 切换（仅 `@` 回复 / 全员回复）、成员管理入口、以及有在途轮次时一键可见的 **Stop** 按钮。
- **单流消息区**：人类消息与各 Bot 成员回复按 `sequence` 顺序混合排布，每条回复带成员头像、名字与真实模型标签；当 Bot A 在回复中 `@Bot B` 时，下方以轻量化接力标识承接 Bot B 的回复，不嵌套卡片套卡片。
- **输入框 `@` 自动补全**：输入 `@` 弹出当前群成员列表与 `@everyone`；选中后插入标准 `@Name `。
- **直接执行替代回填**：群聊或主对话中的「让 Bot 处理」类操作直接向后端派发执行请求并进入流式反馈，不再把一段模板文本填回输入框等待用户手动敲回车。

### 3. Tasks: single chronological living document per group

重构 [`EngineeringTasksView.tsx`](../src/renderer/src/components/v4/EngineeringTasksView.tsx) 与 [`livingTaskModel.ts`](../src/renderer/src/components/v4/livingTaskModel.ts)：
- 选中一个任务组（`selectedGroup`）时，**不再渲染成跳转按钮列表**，而是合并渲染为**单份按时间正序推进的连续活文档**（`ChronologicalTaskSheet`）：
  - **文档头部**：组标题（按 [`livingTaskModel.ts`](../src/renderer/src/components/v4/livingTaskModel.ts) 共享前缀清洗，绝不截取原始口语 prompt）、目标项目、参与角色、整体进度（例如 `3/4 已完成`）与最新更新时间（精确到分钟 `MM-DD HH:mm`）。
  - **连续时间轴正文**：将同组所有子任务按 `createdAt`（同分钟按 `updatedAt` 与任务编号）升序排列，每个子任务以文档章节块连续呈现：
    - 章节眉：分钟级时间戳（`12-04 02:13`）、状态图标、子任务标题、负责 Bot、以及直达原线程/提交证据的轻量链接。
    - 章节正文：直接内联渲染该子任务的 Markdown 摘要/结论、检查项（subtasks）与时间线备注（notes）；过长内容默认展示摘要与关键结论并支持原地折叠/展开，无需跳转离开当前文档。
  - **单任务兼容**：无分组的独立任务仍沿用当前单文档视图，时间格式统一精确到分钟（`MM-DD HH:mm`）。

## Migration and compatibility

- **零破坏升级**：新增 `bot_groups*` 表使用 `CREATE TABLE IF NOT EXISTS`，老数据库打开自动初始化，不改动已有 `v4_sessions`、`v4_collab_posts`、`v4_swarm_threads`、`bot_items` 的行结构。
- **历史数据平滑展示**：
  - 既有 `DiskSentry` 等项目库中的旧线程记录自动受 `hideBotWorkspaces` 与 `cleanThreadInstruction` 规则约束：旧残缺模板气泡在前端读取层即被清洗，旧 Bot 派发线程自动归拢到对应 Bot 下，用户重启即可见干净侧边栏。
  - 侧边栏偏好（`botsCollapsed`、`hideSleepingBots`、`hideBotWorkspaces`）持久化在渲染层本地设置中，缺省值保证首次升级即生效（`botsCollapsed: false`、`hideSleepingBots: false`、`hideBotWorkspaces: true`）。
- **跨平台（Windows 优先）**：所有新增代码使用 `path.join` 与标准 UTF-8 SQLite 事务，不引入平台专有路径或 shell 拼接；群成员 CLI 进程中止复用现有进程树清理封装。

## Scope and non-goals

**本里程碑包含**：
- 侧边栏 `Bots` 与 `Projects` 彻底分离、折叠单行头像汇总、Worker 行数上限与 `hideSleeping` / `hideBotWorkspaces` 过滤。
- 本地多 Bot `BotGroup` 数据表、HTTP/CLI 接口、`@mention` 解析、串行化接力、深度上限与人工 Stop 围栏，以及同室群聊视图。
- `NO_REPLY` 静默状态协议与 `BotItems` 聚合汇总；彻底清除 `swarm-runtime.ts` 模板气泡与残余切片。
- `Tasks` 分组合并为单份按分钟时间轴推进的连续活文档。

**本里程碑不包含（留待后续里程碑）**：
- 跨机器远程配对主机上的远程 Bot 群聊（`remoteMembers` / `remoteAsks`）。
- 外部 IM 连接器（Slack / Linear / GitHub）事件自动触发群聊。
- 需求到规格三段闭环工作流（并行代码库摸底 → 跨模型零历史审校 → 目标项目 `docs/changes/<id>/` 规格包冻结），将在下一份独立设计文档 `docs/requirement-to-spec-workflow-design.md` 中承接本里程碑的 `BotGroup` 能力落地。

## Verification plan

编码前先完成独立审校文档 [`docs/bots-and-bot-group-review.md`](./bots-and-bot-group-review.md) 并清零全部 P0/P1 意见。实现完成后按以下门禁逐项验收：

1. **核心状态机与边界单测（新增至 `tests/unit/`，真实 SQLite + 真实纯函数，极少 mock）**：
   - `tests/unit/bot-group-mentions.verify.ts`：覆盖代码块/行内代码/引用块/双引号/`@file` 路径遮罩、最长名称优先、同名歧义拒绝、Bot 回复禁止 `@everyone` 与自唤醒。
   - `tests/unit/bot-group-runtime.verify.ts`：覆盖真实 SQLite 持久化、并发完成回调在 `groupId` 队列下串行化、重放 `handedOff` 幂等不二次唤醒、人工 `Stop` 推进 `stoppedThroughSequence` 拦截迟到接力、以及 `MAX_GROUP_HANDOFF_DEPTH = 6` 防死循环熔断。
   - `tests/unit/bot-quiet-and-sidebar.verify.ts`：覆盖 `NO_REPLY` 流式与完成态判定、`cleanThreadInstruction` 彻底清洗历史残缺气泡、侧边栏 `Bots`/`Projects` 分离与 `runningShown=5 / finishedShown=2` 上限及 `hideSleeping` / `hideBotWorkspaces` 过滤。
2. **构建与类型门禁**：`npm run typecheck` 0 错误、`npm run build` 0 错误、改动文件 `npx eslint` 0 错误。
3. **真实 Electron + CDP 验收（隔离克隆实时数据库 `DiskSentry` 工作区，固定 1440×900 视口，亮/暗主题）**：
   - 核验左侧栏 `Bots` 与 `Projects` 彻底分离、`Bots` 折叠单行头像条与展开上限生效、`DiskSentry` 下不再出现成排冗余 Bot 子线程。
   - 核验打开历史 `DiskSentry W0-4` 线程时「，小队正在独立工作区内推进。」残缺气泡彻底消失。
   - 核验新建 3 成员 `BotGroup` 群聊并发送 `@PM Bot @架构 Bot` 触发同室对话与人工 Stop。
   - 核验 `Tasks` 中 `DiskSentry 产品审查会` 渲染为单份按分钟时间轴连续展示的活文档，且全流程 0 console error、0 未捕获异常、0 白屏。

### 主聊天、模型与等待确认

侧栏一次展开一个 Bot。打开主聊天时，历史工作线程折叠，用户可以逐批展开。输入框下选择的原生 CLI、模型和推理强度随本轮消息保存；同一 Bot 在不同 CLI 的原生会话分别续接。

命令审批停靠在来源会话的输入框上方，一次显示一个请求。关闭窗口或离开对话后，未回答的审批仍保存在 SQLite，返回时可继续处理。命令审批和不可逆规格决定由本人确认。可逆规格决定沿用现有推荐项授权。跨项目通知由收件箱集中管理。

命令审批的普通文本视图移植自 Orca 的 `NativeChatApprovalCard`、`native-chat-approval-card-frame`、`NativeChatApprovalOption` 和 `NativeChatPromptStrip`。使用相同版本的 Lucide 图标。收起仅折叠请求，详细参数超出三行才显示详情开关。项目与聊天标题栏不再重复显示同一审批计数。

### 审批的会话记录

审批保存在来源会话。会话记录用同一个审批 ID 锚定请求与结果。答复带请求版本，提交后保留答复者、理由和命令执行回执。桌面答复来自受信任的 Electron IPC。协调器工具须校验工作线程归属、正在运行的执行和理由，且只有启用代答后才可允许标明可委托的编辑。规格冻结、项目审批和不可逆决定保留本人确认。

项目审批跨退出与重启等待。工作线程结束时其审批随之关闭。工作线程可以用当前派发凭证通过编排 CLI 请求审批，并显式指定等待期限。运行时据此记录超时，超时不执行命令。Orca 对 Claude 的原生倒计时还会读取工具结果确定结案原因，当前 headless CLI 传输尚未接入该事件。
