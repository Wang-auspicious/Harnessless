---
doc_id: orca-kernel-parity-design
status: active
env: windows-electron-vite-node22-sqlite
owner: Track 1 — Chief Orchestration Kernel & Live Sidebar Threads
updated_at: 2026-12-01
---

# Orca 级主 Agent 编排内核与侧栏实时线程 — 源码实证对标与重构设计

> 本文档基于对本机 Orca 安装包真实源码（`C:\Users\zjz65\AppData\Local\Programs\orca\resources\`）与 Harnessless 当前源码的逐行逆向核查，严格区分「Orca 源码实证」「Harnessless 现存根因」与「本次重构设计」。

---

## 一、Orca 源码级机制实证（100% 源自本地真实文件）

### 1.1 Bot 内核与持久化工作区（`orcad` 守护进程 + 本地文件模型）
| 维度 | Orca 真实实现定位 | 核心数据结构与机制 |
|---|---|---|
| **Bot Manifest 与能力集** | `out/shared/bot-types.js` (`L188-284`, `BotSchema`)、`out/shared/bot-runtime-capabilities.js` (`L1-98`) | 每个 Bot 拥有 `id`、`name`、`folder`、`folderWorkspaceId`、`agent`（23 种原生 Agent）、`avatar`、`paused`、`permissionMode`、`launch`、`chatSessionId`（Home Chat 会话绑定）、`notifications`（`needsPermission` / `taskComplete` / `couldNotFinish`）、`itemsStale` 等字段，并经 `normalizePersistedBots` 容错校验。 |
| **本地目录与记忆/人格** | `out/main/chunks/bot-request-outcome-SJhoClsj.js` (`L351-353`)、`out/shared/bot-soul.js`、`out/shared/bot-memory-lines.js` (`L1-319`)、`out/shared/bot-memory-line-kinds.js` | `~/.orca/bots/<folder>` 下维护 `SOUL.md`、`MEMORY.md`（最多加载 `BOT_MEMORY_INDEX_LINE_CAP = 200` 行，自动附加 `· from: ` 溯源并保护 `rule/preference/decision` 不被后台清理覆盖）、`AGENTS.md`、`CLAUDE.md`、`bot.json` 与 `skills/<name>/SKILL.md`。 |
| **多会话路由与串行锁** | `orcad-template/orcad-server.js` (`L4145`, `L4304`, `L4855`, `L5688`, `L10797`, `L11135`) | `EFS`/`Bp` 管理 Bot Home Chat（`_FS` 单飞锁防并发开窗/重置竞态）；`K9n` (`ExternalConversationSeam`) 按 `(source, externalId)` 通过 `QFn` 串行队列路由外部消息；`bot-work.sqlite` (`bots-db-worker-entry.js:117-147`) 维护 `bot_work_current_address` 唯一活跃线程映射；`bot-items.sqlite` (`L2-116`) 跟踪 `planned/working/waiting/needs_you/done/canceled` 任务项。 |
| **静默结果 vs 显式通知** | `out/shared/bot-quiet-result.js` (`L11-93`)、`out/shared/bot-notifications.js` (`L7-17`) | 流式输出时通过 `withoutGrowingMarker` 暂扣尾部 `NO_REPLY` 前缀防止界面闪烁；仅当非 `NO_REPLY` 或 `blocked/failed` 且未静默时才向主人发通知。 |
| **`orcad` 守护进程通信** | `orcad-template/orcad.js` (`L1-8`)、`orcad-server.js` (`L10009-10021`, `L11140`)、`daemon-entry.js` | `orcad` 使用 Named Pipe (`\\.\pipe\orca-<pid>-<rt>`) / Unix Socket 提供 JSON RPC 与 `streaming: true` 流式帧推送；Electron Main 通过双 socket（`role: "control"` NDJSON RPC + `role: "stream"` `binary-v1`/NDJSON 帧）与 PTY 守护进程保持长连接和健康探活（`ping` / `ptySpawnHealth` / `asyncIoHealth`）。 |

### 1.2 编排状态机、Worker 生命周期与实时事件流
| 维度 | Orca 真实实现定位 | 核心数据结构与机制 |
|---|---|---|
| **Run / Task / Dispatch / Gate 状态机** | `orca-program-out-main-index.js` (`L79692-83550`, `L87689-89578`)、`out/cli/specs/orchestration*.js` | SQLite WAL 模式维护：<br>- `runs`（带 `consumer_generation` 防止旧消费代际错乱）；<br>- `tasks`（`pending \| ready \| dispatched \| completed \| failed \| blocked`，通过 `promoteReadyTasks` 在上游 `completed` 后自动把所有依赖满足的下游升为 `ready`）；<br>- `dispatch_contexts`（`pending \| dispatched \| completed \| failed \| circuit_broken`，`failure_count >= 3` 熔断，`last_heartbeat_at` 记录心跳）；<br>- `worker_dispatches`（`starting \| ready \| start_unknown \| failed \| succeeded \| stopping \| stop_unknown \| stopped \| abandoned`）；<br>- `decision_gates`（`pending \| resolved \| timeout`，建卡阻塞 task，解决后自动回 `ready`）；<br>- `messages` + `deliveries`（`outstanding \| acknowledged \| fenced`）。 |
| **双执行后端（PTY 与 Structured Stream-JSON）** | `orca-program-out-main-index.js` (`L38505-38840`, `L87689-87898`, `L195657-204502`)、`out/main/chunks/claude-stream-json-connection-*.js`、`structured-agent-session-host-assembly-*.js` | 1. **PTY 终端 Worker**：等待 `tui-idle` 后注入带 bracketed paste 的 preamble，通过 `AgentHookServer` HTTP Hook、OSC 9999/7501 终端序列、标题追踪与 `.jsonl` transcript 轮询四路汇聚状态，并在空闲时自动投递未读消息唤醒。<br>2. **Structured Stream-JSON Session（无终端宿主机托管会话）**：通过 `agentSession.create / send / cancel` 直接托管轻量对话与流式工具事件，标记 `structuredHostOwned: true`，不强占重型 PTY/worktree。 |
| **细粒度活跃状态机与卡住检测** | `out/shared/agent-status/contracts/agent-status-types.js`、`agent-lead-status-fold.js` (`L14-32`)、`agent-status-child-work-liveness.js` (`L34-52`)、`agent-status-freshness.js` (`L10-38`)、`agent-row-decay-state.js` (`L16-21`) | 区分原始状态 `['working', 'blocked', 'waiting', 'done']`、后台监控子工作 `workingMode: 'monitoring'`、Turn 终态判定 `['success', 'failure', 'cancellation', 'superseded', 'interruption', 'unconfirmed']`。<br>**新鲜度衰减防假死**：`AGENT_STATUS_STALE_AFTER_MS = 30m`（编排派工 `HUNG_THRESHOLD_MS = 600s`），超期无新证据自动衰减为 `'unverifiable'`（显示 `"No update in Xm"`），流式等待期间 `startCheckKeepalive` 每 `15s` 发送 `_keepalive/_heartbeat` 心跳。 |
| **增量复制型状态存储与事件推送** | `out/shared/agent-status/store/agent-status-store.js`、`orca-program-out-main-index.js` (`L237762-237823`) | 服务端权威 `AgentStatusStore` (`mode: 'authority'`) 为每次状态、子工作、工具名与进度变更分配单调递增 `{ epoch, previousRevision, revision, mutation }`，经 `agentStatus:set` / 流式信封推送给前端副本（`mode: 'replica'`），保留 tombstones 防止乱序覆盖。 |

### 1.3 左侧栏线程树与实时 UI 投影
| 维度 | Orca 真实实现定位 | 核心设计细节 |
|---|---|---|
| **父子线程树与折叠规则** | `out/renderer/assets/store-DAZBwgxq.js` (`KS/qS/GE/Dxe`)、`App-CuNND8Me.js`、`bot-sidebar-workspaces-B_3WhtmA.js` | `Dxe` 索引按 `parentPaneKey` / `parentTerminalHandle` / `coordinatorHandle` 自动构建父子谱系（`rootKeys` + `childrenKeys` + `descendants`）。同一父节点下若空闲子线程 `< 2` 个直接展示；若 `>= 2` 个则收折为 `"N idle"` 分组，同时 `signal` 冒泡保留最高优先级的活跃/告警态。 |
| **状态圆点 / 动效 / 优先级表** | `out/shared/agent-row-dot-state.js`、`out/shared/worktree/row-display/worktree-status-rollup.js`、`out/renderer/assets/background-task-words-text-BsukQhV0.js` (`Et`)、`StatusIndicator-CvoaCfrS.js` | 严格优先级：`permission > failed > working > monitoring > unconfirmed > interrupted > done > idle`：<br>- `working`: 旋转弧线 spinner（`.agent-working-spinner`）或进度环 SVG；<br>- `monitoring`: 动态活动波形图标；<br>- `waiting / blocked / permission`: 琥珀色问号/气泡图标；<br>- `done`: 翠绿对勾/圆点（未读时标题加粗 + `" · Unread"`）；<br>- `unverifiable`: 琥珀虚线圆圈（卡住/无近期更新）；<br>- `failed`: 红色圆点；`interrupted/idle`: 中性灰点。 |
| **实时标题、工具摘要与零轮询订阅** | `useWorktreeAgentRows-BtvhY13i.js`、`agent-row-pane-live-title-BfIEUctF.js`、`App-CuNND8Me.js` (`q5e`) | `React.useSyncExternalStore` 按主题键（`row\0${id}`, `list\0${sessionId}`, `roots\0...`, `children\0...`）精准订阅推送更新；行内次要信息按优先级显示 **需要关注理由 > 失败结论 > 停止中 > 后台监控 > 当前正在执行的 `toolName + toolInput` > 最后一条助手消息摘要**。 |
| **点击聚焦不打断后台编排** | `use-worktree-agent-activation-CKAC1q_s.js`、`activate-tab-and-focus-pane-E5FKOCbc.js` | 点击侧栏任意线程行仅切换/打开该线程的完整流式对话或面板，标记已读并滚动到底部；其他并发子线程与主调度器继续在后台无感推进。 |

---

## 二、Harnessless 现存缺陷的精确根因剖析

1. **错误预算耗尽与工具回执死循环（复现：「让每个 bot 安排三个线程，分别给我发一句早上好」）**：
   - **去重哈希碰撞 (`src/engines/chief-supervisor.ts:729-736`)**：`callId = sha256Canonical({ source: post.id, tool: call.tool, args: call.args })`。当主总管为同一工程/同一批 Bot 多次调用相同工具、或重复查询状态时，立即抛出 `Error('这次调用已经成功，请使用先前回执。')`。
   - **200B 历史截断致盲 (`src/engines/chief-supervisor.ts:606-609`)**：`clip(note.result, i >= notes.length - 2 ? 3000 : 200)` 导致超过 2 步之前的 `repoId` / `threadId` / `botId` 结果被截成 200 字节残片，模型无法读取早期回执只能重调，进而撞上 `completed.has(callId)`。
   - **连续错误计数熔断 (`chief-supervisor.ts:548-555`)**：每次抛错均使 `state.errors++` 与 `state.consecutiveErrors++`，连错 3 次或累计 8 次即永久写入 `v4_chief_turn_progress.stopped = '错误预算已用尽，本轮已停止。...'`，同一消息无法恢复。
   - **缺少 `botId` / `slot` 与同仓/无仓并发能力 (`chief-tool-contract.ts:57-87`, `independent-thread-calls.ts:20-62`)**：
     - `thread_spawn` 强绑定 `repoId` + Git Worktree，缺少 `botId`、轻量化 `bot_task`/`conversation` 线程类型与 `slot` 区分键，导致无法为同一个 Bot 创建 3 条独立线程，也无法在未选定代码仓库时安排纯 Bot 协同线程。
     - `independentThreadCalls` 硬限制 `2..4` 个、只允许 `thread_steer(action='continue')` 且严禁同一工程并行（`同一工程的操作必须串行`），无法同轮并行启动多个 Bot 线程或对不重叠的只读/对话任务并发执行。
   - **首页发问误建幽灵工程 (`renderer/src/views/ForgeStudioApp.tsx:1814-1827`)**：在首页直接发送指令或提问时，若未精确命中狭窄正则 `isWorkspaceProjectQuery`，前端会调用 `startHomeProject(input.content)` 在磁盘新建一个真实 Git 仓库并生成幽灵空项目，污染后续工作区列表。

2. **主 Agent 静默黑盒 (`requirements-collab.ts:2944, 3405`, `MasterChatPane.tsx:4046-4061`)**：
   - `POST /api/v4/sessions/:id/collab/posts` 同步 `await` 整个最多 48 步的 `ChiefSupervisor.respond()` 循环。
   - `V4SseEvent` (`src/shared/v4-types.ts:620-695`) 完全没有总管步进状态、模型推理中、工具开始/完成、5 秒级心跳与卡住预警事件；`HttpRouter` 仅发会被 `EventSource.onmessage` 忽略的 `: heartbeat` 注释帧。
   - 前端只能干等并显示写死的 `"主 Super-Agent 正在静默协同并同步产物…"`，直到整轮结束或崩溃。

3. **侧栏完全看不到已启动的线程 (`StudioSidebar.tsx:576-666`, `superagent-hub.ts:376-667`, `chief-thread-tools.ts:453-554`)**：
   - `SuperAgentHub.getOverview()` 仅读取 `v4_swarm_threads`，**完全忽略 `chief_threads` 表**；且 `StudioSidebar.tsx:262` 显式过滤掉 `BOT_INBOX_SESSION_ID`，`summary?.threads ?? swarmThreads` 中的空数组 `[]` 永远阻断 fallback。
   - `chief-thread-tools.ts` 与 `swarm-runtime.ts` 在线程创建、状态流转、Worker 启停或写入事件时均未广播增量 SSE 事件，且没有统一的实时线程事件查看端点与侧栏流式订阅。

---

## 三、Harnessless Orca-Parity 重构架构设计

### 3.1 后端：双轨轻量/工程线程内核 + 流式状态机
1. **扩展现有 14 个 Chief 工具契约（保持工具列表长度 = 14 以完全兼容既有契约）**：
   - `thread_spawn` 新增可选参数：`botId`（指定承担该线程的 Bot，默认 `chief-supervisor`）、`threadKind`（`'engineering' | 'bot_task' | 'research' | 'conversation'`）、`slot`（同 Bot/同标题多实例区分键，解决 1 个 Bot 安排 3 个线程的 ID 冲突）、`autoStart`（默认 `false` 保持既有测试兼容；`true` 或 `bot_task/conversation` 时立即启动后台执行首轮回复并写入流式事件）。`repoId` 改为可选：若提供 `repoId` 且为 `engineering` 线程，走完整 Git Worktree 隔离 + 门禁流水线；若省略 `repoId` 或为轻量 `bot_task`/`conversation` 线程，在独立高并发轻线程池（默认上限 16）中直接运行，不强建假 Git 仓，不阻塞 4 槽位重型 Worktree 配额。
   - `thread_list_status` 在无授权仓时也返回当前会话关联的轻量 Bot 线程状态；同时支持 `sessionId` 可选过滤。
2. **修复 `ChiefSupervisor` 调度循环与错误预算机制**：
   - **观测窗口保真**：最近 4 条观测保留 4000B，其余保留 1200B，且永远完整保留 `references` 数组，杜绝模型失忆。
   - **只读刷新与幂等重放**：
     - 对 `thread_list_status` / `workspace_list_projects` / `workspace_probe_repo` 等只读工具，允许在世界状态变化后再次查询，或返回刷新后的当前状态而不报错误、不扣错误预算。
     - 对已完成变更工具，仅当连续无意义空转重复才触发防死锁警告；首次重放直接回传已确认回执并提示继续下一步或输出 `final`，不再一刀切扣减 `consecutiveErrors`。
     - 保留对未登记工具、非法参数、未授权/只读变更的严格校验与错误预算熔断（确保所有安全护栏测试 100% 通过）。
   - **灵活并发批次 (`{"parallel": [...]}`)**：
     - `independentThreadCalls` 放宽至 `2..24` 个并发成员，支持 `thread_spawn` 与 `thread_steer(action='continue')`；
     - 允许同仓库/同收件箱下的只读线程、`bot_task`/`conversation` 线程、或文件域互不重叠的写线程同批并行；仅拦截**同一仓库且存在写入重叠**的并发写冲突。
3. **全面可观测的实时 SSE 事件流（消除静默黑盒）**：
   - 在 `src/shared/v4-types.ts` 的 `V4SseEvent` 中新增：
     - `v4.chief.status`：总管实时运行状态（`planning | thinking | tool_running | waiting_workers | stalled | done | failed`，含 `step`/`maxSteps`、`activeTool`、`toolSummary`、`activeWorkers`、`elapsedMs`、`heartbeatAt`）。
     - `v4.chief.tool`：每次工具调用开始/完成/失败事件（含 `callId`、`tool`、`status`、`summary`、`durationMs`、`threadIds`）。
     - `v4.thread.updated`：任意 `chief_threads` 或 `swarm_threads` 创建/状态跃迁/完成/失败时实时广播统一 `UnifiedThreadProjection`。
     - `v4.thread.event`：线程内部实时流事件（`worker-start`、`worker-progress`、`tool-call`、`assistant-chunk`、`worker-end`、`checkpoint`、`gate`、`stalled`、`worker-failed`）。
   - `ChiefSupervisor.respond` 启动 5 秒级实时心跳定时器（随 `signal` / `finally` 自动清理），若单步推理或工具执行超过预警阈值（默认 25s）未产出新进展则标为 `stalled` 预警并实时推送到前端。
   - `HeartbeatWatchdog` 发现卡住、自动重试、检查点回退或升级人工时同步广播 `v4.thread.updated` / `v4.thread.event`。

### 3.2 统一实时线程投影 API 与前端左侧栏 / 流式透视
1. **统一后端 API (`src/server/v4-routes.ts` & `superagent-hub.ts`)**：
   - 新增 `GET /api/v4/threads`（支持 `?sessionId=` 过滤）返回全量 `UnifiedThreadProjection[]`（聚合 `chief_threads` 含 `BOT_INBOX_SESSION_ID` + `v4_swarm_threads`，附带 `botId`、`botName`、`vendorBrand`、`modelLabel`、`activeTool`、`lastSummary`、`eventCount`、`heartbeatAt`、`isStalled`、`parentPostId`）。
   - 新增 `GET /api/v4/threads/:threadId/events` 返回该线程完整流式事件与对话时间线。
   - 新增 `POST /api/v4/threads/:threadId/steer` 允许用户点击干预任意线程（继续/暂停/重试），同时默认无需人工盯盘。
   - `SuperAgentHub.getOverview()` 同步将 `chief_threads` 合并到 `workflows[].threads` 与全局 `threads` 列表。
2. **前端侧栏实时线程树 (`StudioSidebar.tsx` + `ForgeStudioApp.tsx`)**：
   - 消费 SSE `v4.chief.status`、`v4.chief.tool`、`v4.thread.updated`、`v4.thread.event` 进行 O(1) 增量内存状态合入，不再依赖整包阻塞等待。
   - 在左侧栏展示 **实时工作线程 (`Live Threads`)** 列表（按活跃状态置顶、支持按 Bot / 运行态分组及 `N 个已完成/空闲` 一键折叠，对应 Orca `Dxe` 折叠模式）：
     - 精确复刻 Orca 状态原语：`running/working` 旋转动画圆环、`monitoring` 动态波纹、`awaiting_human` 琥珀待决标、`stalled/unverifiable` 虚线警告、`ready/done` 翠绿指示点、`failed` 红点、`queued/paused` 灰点；
     - 显示 Bot 头像/名称、模型徽章、实时正在执行的工具或最新输出摘要；
     - 点击任意线程行立即打开可随时关闭的 **实时线程对话与事件透视抽屉（Live Thread Stream Drawer）**，完整查看该线程的对话过程、工具回执、耗时与心跳状态，且绝不打断主总管与其他线程。
3. **首页对话不再误建幽灵仓库 (`ForgeStudioApp.tsx`)**：
   - 当用户在首页未选中具体项目且未主动触发新建工程时，普通提问与多 Bot 调度直接路由到主 Agent 收件箱 (`openBotInbox(language)`)，仅当用户点击「新建研发流程 / 关联本地代码目录」或调用 `new-project` API 时才初始化新 Git 仓库。
