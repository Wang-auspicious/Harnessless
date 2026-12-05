# Harnessless 对话流、线程模型、BotGroup 与品牌命名根因诊断及重构计划

> 更新日期：2026-12-04  
> 适用范围：Harnessless 桌面端主进程（`src/main/`）、共享契约（`src/shared/`）与渲染层对话流/线程/BotGroup（`src/renderer/src/components/v4/`）。

---

## 一、原始问题清单与全链路根因定位

本轮实机验收共暴露 5 类结构性缺陷，全部已追踪至端到端完整关联文件链（非单点表象）：

### 问题 0：旧品牌词残留与数据目录未迁移
- **现象**：实机数据库路径仍停留在历史遗留命名目录与库文件名，且 `src/`、`tests/`、`docs/` 中仍残存历史遗留环境变量与路径前缀。
- **全链路根因**：
  1. `src/main/daemon/runtime-ownership.ts`（L8–31）：`desktopDataDirectory()` 与 `runtimeNamespace()` 为了省事直接保留了旧 `*-v2.2` 目录的就地复用逻辑，导致只要旧目录存在就永远不切换到 `harnessless-v2.2/harnessless.sqlite`。
  2. 旧品牌字符串残留分布在：
     - `src/main/core/twin-graph.ts`（历史切片目录前缀）
     - `src/main/memory/continuity.ts`（历史环境变量、测试引用前缀与切片目录前缀）
     - `src/main/verification/testing/executor.ts`、`report.ts`、`testpilot-candidate.ts`、`testpilot-integration.ts`
     - `src/renderer/src/components/v4/livingTaskModel.ts`
     - `tests/unit/*.verify.ts`、`tests/fixtures/`、`docs/testing/`
- **修复方向**：
  - 将 `desktopDataDirectory()` 统一收敛到 `harnessless-v2.2` 与 `harnessless.sqlite`；若检测到历史旧目录且目标新目录不存在，提供显式一次性安全迁入（只复制不删除原目录），代码中不再硬编码旧品牌词。
  - 全面清理 `src/`、`tests/`、`docs/testing/` 中的旧品牌环境变量、目录名、git ref 与注释，统一改为 `HARNESSLESS_*` / `.harnessless/` / `refs/harnessless/`。

---

### 问题 1：工作线程被错建成“Bot 角色聊天”，与原生 CLI 会话流割裂
- **现象（图 1）**：
  - 左侧列表下挂出 `SQLite WAL 持久性... · 架构师`，右侧打开线程抽屉后，每条回复上方都带 `系统架构师 gpt-6.2-sol` 抬头；
  - 第一条回复甚至是假的占位消息 `系统架构师 gpt-6.2-sol` → `已发起实时模型调用。`；紧接着又是一条 `系统架构师 gpt-6.2-sol` → `核查结论...`。
- **存储分层真相说明（回答“SQLite 用来存什么”）**：
  - `node:sqlite`（`DatabaseSync`）只应承担**应用层控制面元数据与队列索引**（项目/工作树注册、Bot 身份与 `bot_items`、BotGroup 房间/消息/投递队列、线程索引元数据）。
  - **原生 CLI 工作线程的对话真相源永远是原生 CLI 自身落盘的 JSONL Transcript**（如 Pi / Codex / Claude Code 的 `.jsonl` 会话文件），前端线程视图只负责将原生 CLI JSONL 中的 user / assistant / thinking / tool_call / tool_result 投影为统一对话流 UI，而不是由应用层捏造“角色发言记录”。
- **全链路根因（两套旧/新管道并存冲突 + 前端硬塞角色抬头）**：
  1. **旧派工管道未清理**：`src/main/bots/coordinator-bot.ts`（L542–590）走旧 `swarm-runtime.ts` + `v4_collab_posts`，不仅用 `toolFree: true` 跑单次无工具模型、根本不产出原生 CLI JSONL，还在第 554–563 行主动往子线程插入一条 `authorName: agent.displayName` 的假消息 `"已发起实时模型调用。"`。
  2. **原生 Transcript 未接管线程投影**：`src/main/bots/chief-thread-tools.ts`（L2003–2035）和 `src/main/daemon/v4-routes.ts`（L315–349）虽然已落盘 `transcript_path` 并写了 `readNativeTranscriptIncremental`，但 `src/main/bots/thread-projection.ts`（L521–679）仍只读 `chief_thread_events` 与 `v4_collab_posts`，**从未在存在 `transcript_path` 时优先从原生 JSONL 解码投影**，同时历史 `v4_collab_posts` 中残留的 `"已发起实时模型调用。"` 也未被过滤。
  3. **前端线程抽屉硬加角色抬头**：`src/renderer/src/components/v4/ThreadDrawerTab.tsx`（L376–429）在 `renderMessage` 中无条件给所有非人类消息渲染了 `assistantHeading`（Bot 头像 + `系统架构师` + `modelLabel`），把纯原生 CLI 工作线程强行包装成了“Bot 角色聊天”。
  4. **侧栏项目树仍在混入 Bot 派发线程并标角色名**：`src/renderer/src/components/v4/sidebarProjectTree.ts` 对 `agent-*` 旧角色 ID 与已注册 Bot 归属判断不彻底，导致 `PulseBoard` 下仍展示 `SQLite WAL 持久性... 架构师`。
- **修复方向**：
  - 彻底删除 `coordinator-bot.ts` 中向子线程写 `"已发起实时模型调用。"` 的逻辑，并在 `thread-projection.ts` / `ThreadDrawerTab.tsx` 读取层屏蔽历史库中已落盘的同类合成占位噪音。
  - 在 `thread-projection.ts` 中打通原生 CLI JSONL 真相源：当线程绑定 `archived_transcript_path` / `transcript_path` 且文件存在时，优先调用 `readNativeTranscriptIncremental` 解码原生 JSONL 的真实对话与工具调用轨迹。
  - 重构 `ThreadDrawerTab.tsx`：工作线程内**完全移除角色头像与角色名抬头（`assistantHeading`）**，按纯原生 CLI 对话流渲染（仅用户气泡 + 助手正文 + 工具调用轨迹 + 底部标准 `MessageActions`）；Bot 名字仅在 Bot 1:1 聊天与 BotGroup 群聊中出现。

---

### 问题 2：主对话 Bot 派发与汇总被拆成外部散件，破坏 Turn 生命周期
- **现象（图 2）**：
  - 用户发 `/delegate ...` 后，主对话流里渲染出 `后台执行 3/3 已完成` + `派工分析汇总`，但 `派工分析汇总` 底部**完全没有 `MessageActions`（复制 / 回退 / 分叉 / 时间戳）**；
  - 更糟的是，在 `派工分析汇总` 下方突然独立冒出一条 `工程 Bot` 气泡：`已受理只读派工，正在请求统筹模型制定分工。`
- **全链路根因**：
  1. `src/main/bots/coordinator-bot.ts`（L508–512）：派工开始时调用 `notice('已受理只读派工，正在请求统筹模型制定分工。')` 且未绑定 `parentPostId`，将其落库为一条独立的**顶层 `v4_collab_posts` 消息**，违反 `docs/STYLEGUIDE.md`（`No synthetic chatter`）。
  2. `src/renderer/src/components/v4/BotWorkGroup.tsx`（L269–278）与 `src/renderer/src/components/v4/MasterChatPane.tsx`（L3307–3330）：`BotWorkGroup` 把 `<details>后台执行</details>` 和 `work.summary` 裸包在一个 `<section className="cds-bot-work">` 里，**脱离了 `<ConversationTurn human={false} actions={messageActions}>`**，导致最终汇总被当成附着在用户消息下的孤立区块，既没有标准助手轮次的 `MessageActions`（复制/回退/分叉），又把顶层排队在后面的垃圾 `notice` 顶到了整段汇总的下方！
- **修复方向**：
  - 删除 `coordinator-bot.ts` 中的 `"已受理只读派工，正在请求统筹模型制定分工。"` 持久消息写入，并在前端过滤历史库里遗留的同类占位消息。
  - 将后台派工进度条（`BotWorkGroup` 的 `<details>` 折叠条）收编进**该轮 Bot 回复的 `<ConversationTurn human={false} actions={messageActions}>` 内部**（紧位于助手正文上方，等同于工具轨迹块），使整轮派工+汇总成为一条完整的、带 `MessageActions`（复制、回退、分叉、时间戳）的正常对话返回。

---

### 问题 3：BotGroup UI 另起炉灶，且协议噪音外泄、回复冗长、熔断提示生硬
- **现象（图 3 & 图 4）**：
  1. **UI 彻底割裂**：`src/renderer/src/components/v4/bots/BotGroupRoomView.tsx` 与 `bot-group-room.css` 完全另造了一套简陋 UI：
     - 用户消息用纯文本白底框 `.bgr-owner-row`（`white-space: pre-wrap`，**无 Markdown 渲染、无主题气泡底色、无复制/操作栏**）；
     - Bot 消息用孤立的 `.bgr-turn`，缺乏与全局对话流一致的 `ConversationTranscript` / `ConversationTurn` / `MessageActions` 体验；
     - 底部输入框自己手搓了一个白底圆角 `.bgr-composer` + 灰色 `<button>发送</button>`，完全没有复用全局打磨好的 `ComposerSeat` / `ComposerInput` 视觉与交互。
  2. **系统协议外泄为人类消息**：`src/main/spec-workflow/spec-workflow-service.ts`（L1160–1215）把大量英文内部指令（`## Critique Protocol (Strict)`、`You are reviewing with zero prior chat history in a tool-free room...`）直接拼进了用户可见的群聊消息 `text` 中，在群里长篇裸露。
  3. **群聊回复严重冗长**：`src/main/bots/bot-group-runtime.ts`（L457–469）的 `systemPrompt` 没有给成员设定简洁发言预算与格式纪律，导致每个 Bot 动辄输出十余行密密麻麻的长段落，用户根本看不过来。
  4. **图 4 死板结束**：`src/main/bots/bot-group-runtime.ts`（L695–719）在触达接力上限后写入一条 `author.kind === 'system'` 的僵硬灰底大框文字 `已达到单轮自动接力上限（6 层），暂停自动点名；如需继续请直接在群内发消息。`，且缺少轻量化交互式续接/收口引导。
- **全链路根因**：
  - `BotGroupRoomView.tsx` 未复用 `ConversationTranscript`、`ConversationTurn`、`ConversationTail`、`MessageActions`、`MpMarkdown`、`ComposerSeat`/`ComposerInput`。
  - `spec-workflow-service.ts` 混淆了「展示给人类看的需求评审议题」与「送给模型的协议指令（应走带外 `systemPrompt` / `protocolPrompt`，绝不进入可读消息正文）」。
  - `bot-group-runtime.ts` 缺乏发言密度约束与优雅的接力收口事件模型（`pausedAfter` 轻量居中小字 + 一键「继续一轮」/「收敛结论」轻按钮，而非死板大灰框）。
- **修复方向**：
  - **彻底重构 `BotGroupRoomView.tsx`**：删除自造气泡与自造输入框，全面复用全局 `ConversationTranscript` + `ConversationTurn` + `ConversationTail` + `MessageActions` + `MpMarkdown` + 统一 `ComposerSeat`/`ComposerInput`（带 `@` 成员补全浮层与 Stop 按钮）。人类消息支持 Markdown 与统一气泡样式和复制/编辑操作；Bot 消息走同一 `ConversationTurn`（仅在上方挂紧凑的 Bot 头像 + 名称 + 模型/时间眉标，支持一键 `@Reply`、复制、折叠超长消息）。
  - **带外协议隔离**：在 `spec-workflow-service.ts` 与 `bot-group-runtime.ts` 中拆分「群内展示文本（简洁中文议题与核心要点）」与「带外评审协议指令（注入模型 `systemPrompt`）」，同时对历史库中已包含 `## Critique Protocol (Strict)` 的旧消息在渲染层自动折叠/剥离协议尾注。
  - **发言克制与优雅熔断**：在 `bot-group-runtime.ts` 的 `systemPrompt` 中加入硬性精炼规则（结论先行、分条≤5条、不复述已知上下文、不无谓互相客套 `@`）；接力达到上限时以轻量居中分割提示行（`text-xs` 弱化前景，无粗重边框）呈现，并附带一键「继续追问」轻按钮或直接回复继续。

---

## 二、`/reframe` 规范化重述

### 问题判别（为什么是架构边界错位，而非零散 UI Bug）
你的描述同时指向三种可能的问题形态：
1. **视觉样式不一致（UI Styling Drift）** — 判别标志：底层数据与状态机都正确，只是 CSS token 或组件没复用。
2. **控制面与执行面边界混淆（Control-Plane / Execution-Plane Conflation）** — 判别标志：工作线程的数据模型里混入了角色人设与编排状态消息，SQLite 既存编排元数据又充当伪聊天记录，覆盖了原生 CLI JSONL 真相源。
3. **对话轮次生命周期断裂（Broken Turn Lifecycle & Prompt-Presentation Coupling）** — 判别标志：一次用户请求产出的中间态（派工受理、工具/子线程进度、最终回复、系统协议）被拆成互不隶属的顶层消息或直接泄漏进可见消息流。

当前实证表明，Harnessless 实际同时踩中 **#2 与 #3**（#1 只是它们在前端爆发的结果）。以下 9 个专家术语按对架构改动的决定性排序：

### 1. 关键专家术语（9 项，按架构影响力排序）

1. **Control Plane vs. Data/Execution Plane Separation（控制面与执行面分离）**
   - **含义**：把“决定做什么、记住长期状态”的编排控制层，与“在隔离环境里实际运行任务”的原生执行层物理分开。
   - **对应你的描述**：“Bot 不作为工作线程，线程里都是真正的原生 CLI Agent。”
   - **真实系统**：[Kubernetes Architecture — Control Plane vs. Node Components](https://kubernetes.io/docs/concepts/architecture/)（控制面管调度与期望状态，Worker 节点只负责运行容器实例）。
   - **向 Agent 提需求的精准问法**：“严格区分控制面（Bot / BotGroup / SQLite 编排元数据）与执行面（原生 CLI 线程与 Worktree），工作线程视图禁止注入 Bot 人设抬头。”

2. **Event Sourcing / Append-Only Transcript as Source of Truth（事件溯源 / 原生日志即真相源）**
   - **含义**：把底层执行器追加写入的不可变事件日志（JSONL）作为唯一事实来源，而不是把加工后的摘要写进数据库冒充对话历史。
   - **对应你的描述**：“把 Pi、Claude Code 之前存的 JSONL 导入进来是什么样子，线程就是什么样子。”
   - **真实系统**：[Martin Fowler — Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html)（所有状态均可从不可变事件序列重放重建）。
   - **向 Agent 提需求的精准问法**：“以原生 CLI 的 `.jsonl` Transcript 为工作线程唯一真相源，通过增量解码器直接投影为对话流，停止往 `v4_collab_posts` 写入伪造的过程消息。”

3. **CQRS Read-Model Projection（读写分离与只读投影）**
   - **含义**：写入端保持原始领域记录与日志文件，读取端按视图需求投影为统一的展示模型，不为了 UI 方便去污染写入数据。
   - **对应你的描述**：“为什么旧逻辑没删冲突了？SQLite 和 JSONL 到底谁管什么？”
   - **真实系统**：[Martin Fowler — CQRS](https://martinfowler.com/bliki/CQRS.html)（命令写模型与查询读模型解耦）。
   - **向 Agent 提需求的精准问法**：“让 SQLite 只存编排元数据索引，构建单一的 `thread-projection` 读模型把原生 JSONL 映射为统一的 `UnifiedThreadEventItem[]`。”

4. **Turn-and-Item Conversation Model（轮次-条目对话模型）**
   - **含义**：一次用户发言触发一个完整的 Turn，该 Turn 内部按序包含思考、工具调用、后台子线程派发和最终文本 Item，直到 Turn 终结才挂上统一的轮次操作栏。
   - **对应你的描述**：“分配线程就应该是 Bot 对话内部的事情，而不是外部；上面没有复制操作栏，说明没判定成一个正常返回的对话。”
   - **真实系统**：[OpenAI Responses API — Conversations, Turns, and Items](https://platform.openai.com/docs/api-reference/responses)（将推理块、工具调用、输出文本统一归属到同一 Turn 的 Items 序列）。
   - **向 Agent 提需求的精准问法**：“把 `BotWorkGroup` 的后台子线程进度收编进助手 `ConversationTurn` 内部，与总结正文共享同一轮次生命周期与底部 `MessageActions`。”

5. **Ephemeral Status vs. Durable Transcript（瞬态状态与持久对话分离）**
   - **含义**：运行中的受理提示、排队状态属于瞬态 UI 状态，用完即消，绝不持久化进聊天记录变成事后残留的垃圾气泡。
   - **对应你的描述**：“突然多出一条‘已受理只读派工…’和‘已发起实时模型调用。’这种废话。”
   - **真实系统**：[Slack Web API — `chat.postEphemeral`](https://api.slack.com/methods/chat.postEphemeral)（明确区分不会进入持久历史 `conversations.history` 的瞬态反馈）。
   - **向 Agent 提需求的精准问法**：“删除所有写入 `v4_collab_posts` 的过程占位文案（受理/发起调用），仅保留内存态/SSE 瞬态进度条。”

6. **Out-of-Band System Framing / Prompt-Presentation Separation（带外系统装帧 / 提示词与展示解耦）**
   - **含义**：发给模型的格式契约、角色约束与上下文包装通过带外 `system` 通道或运行时包装层注入，绝不污染人类可见的消息正文。
   - **对应你的描述**：“图 3 上方一大段英文 `## Critique Protocol (Strict)` 直接糊在群聊气泡里。”
   - **真实系统**：[Anthropic Platform Docs — System Prompts & Prompt Engineering](https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/system-prompts)（严格分离 `system` 协议约束与 `user` 业务输入）。
   - **向 Agent 提需求的精准问法**：“把 Spec 评审协议与输出格式约束移入带外 `systemPrompt`，群聊消息正文只保存面向人类阅读的简洁中文议题与核心要点。”

7. **Actor-Session Isolation（Actor 邮箱与会话隔离）**
   - **含义**：每个 Bot 实体拥有独立的持久记忆与状态，但在每个群聊房间/子话题里只操作隔离的专属会话邮箱，互不污染且按房间串行推进。
   - **对应你的描述**：“Bot 和 BotGroup 的会话隔离与多成员接力。”
   - **真实系统**：[Akka Documentation — Actor Systems](https://doc.akka.io/libraries/akka-core/current/general/actor-systems.html)（每个 Actor 封装私有状态、仅通过有序消息邮箱协作）。
   - **向 Agent 提需求的精准问法**：“维持每个群成员独立的隔离会话与单房间串行投递队列，同时确保每个成员的回复只受本房间精炼预算约束。”

8. **Canonical Transcript Surface（统一对话渲染表面）**
   - **含义**：无论底层是主对话、原生 CLI 线程还是多 Bot 群聊，全部通过同一套消息行组件（Markdown、代码块、气泡主题、操作栏、Composer）渲染，仅靠可选的 `heading` 插槽区分是否有说话人名字。
   - **对应你的描述**：“全局都用我打磨了很久的那套对话流 UI；无非线程里没有架构师抬头，Bot/BotGroup 加一个名字而已。”
   - **真实系统**：[VS Code Chat Extension Architecture](https://code.visualstudio.com/api/extension-guides/ai/chat)（所有参与者共享统一的 Chat 渲染管道、Markdown 渲染器与输入框）。
   - **向 Agent 提需求的精准问法**：“删掉 `BotGroupRoomView` 自造的消息气泡与输入框，直接复用 `ConversationTranscript`、`ConversationTurn`、`MessageActions` 和 `ComposerSeat`/`ComposerInput`。”

9. **Graceful Circuit Breaker / Budgeted Yield（优雅熔断与预算让权）**
   - **含义**：当多方自动接力触达安全阈值时，系统应像温和的交通让行一样安静暂停并给出自然续接入口，而不是砸出一块冰冷的报错式灰框强行掐断。
   - **对应你的描述**：“图 4 那样死板地结束了，而且对话太长太多根本看不过来。”
   - **真实系统**：[Martin Fowler — Circuit Breaker](https://martinfowler.com/bliki/CircuitBreaker.html)（保护系统免于级联失控，并在半开态允许受控恢复）。
   - **向 Agent 提需求的精准问法**：“在群聊提示词里加硬性精炼与按需 `@` 纪律，触达接力预算时渲染轻量居中分割线提示并提供一键继续入口，而非粗重灰框。”

### 2. 相邻领域类比（3 个）
- **操作系统进程调度与终端复用（tmux / systemd）**：
  - **可迁移部分**：Bot 就像常驻守护服务（管理策略与状态），Worker 线程就是它拉起的独立子进程/终端会话；查看子进程日志时看到的是进程自己的 stdout/stderr 流，而不是守护进程的名字。
  - **类比失效处**：CLI Agent 线程输出的是结构化语义流（推理、工具调用、Diff），需要富前端渲染而非纯 VT100 字符流。
  - **带回术语**：Control Plane vs. Execution Plane、Append-Only Transcript。
- **现代协作通讯软件（Slack / Linear Threads）**：
  - **可迁移部分**：瞬态状态（“正在输入…” / Ephemeral Notice）不落库；群聊里同一个人或不同成员共享同一消息行组件，只差一个头像/名字头；协议自动化触发的内容只展示可读摘要卡片而非原始 JSON/Prompt。
  - **类比失效处**：Slack 群成员是人类，不需要防无限 `@` 死循环的接力预算熔断器。
  - **带回术语**：Ephemeral Status、Canonical Transcript Surface。
- **编译器前端与中间表示（IR）管线**：
  - **可迁移部分**：多种前端语言（Pi / Codex / Claude Code 的不同 JSONL 格式）都解码为同一种中间表示（`UnifiedThreadEventItem` / `NativeChatMessage`），后端渲染器只认这一种 IR，彻底杜绝“每加一种场景就重写一套 UI”。
  - **类比失效处**：对话流是实时增量流式到达且支持用户中途打断/回退，需要带生命周期状态的流式投影而非一次性静态编译。
  - **带回术语**：CQRS Read-Model Projection、Turn-and-Item Model。

### 3. 你尚未点名但必须同时收口的隐蔽盲点
1. **历史数据兼容与旧噪音清洗**：即使修复了新写入逻辑，用户实机库里已经落盘的旧消息（`已受理只读派工…`、`已发起实时模型调用。`、带 `## Critique Protocol (Strict)` 的群聊消息）如果不做读取层兼容清洗/折叠，打开老项目依然会看到残渣。
2. **Electron `userData` 品牌名与迁移原子性**：不仅 `runtime-ownership.ts` 要告别旧目录名，还必须保证从旧目录迁入 `harnessless-v2.2/harnessless.sqlite` 时先拷贝再校验，绝不破坏用户的原数据备份，同时清理所有测试和代码中残留的旧品牌环境变量名。
3. **群聊长回复的可读性护栏**：除了在 Prompt 层收敛长度，对已经产生的超长群聊单条回复或长评审议题，也应在渲染层支持清晰的结构化排版与可折叠长协议区，避免再次刷屏。

### 4. 用专家术语重写后的工程目标
> 将 **Harnessless** 的数据目录与全仓标识符彻底收敛至单一品牌，并重构其对话架构以严格执行 **控制面与执行面分离**：以原生 CLI 的 **Append-Only JSONL Transcript** 作为工作线程的唯一真相源，经由统一的 **CQRS 读模型投影** 渲染为纯粹的无角色抬头原生对话流；将主对话中的子线程派发与结果汇总收编进同一 **Turn-and-Item 生命周期**，彻底清除落库的 **Synthetic Chatter** 占位消息；同时将 **BotGroup** 迁移至全局 **Canonical Transcript Surface** 与统一 Composer，实施 **Out-of-Band System Framing** 隔离评审协议噪音，并以发言精炼约束与 **Graceful Circuit Breaker** 替代冗长刷屏与生硬截断。

---

## 三、分步工程重构计划（按可验证单元串行推进）

| 阶段 | 改造单元 | 涉及核心关联文件 | 验收标准 |
| --- | --- | --- | --- |
| **Step 1** | 彻底清除旧品牌残留与目录规范化 | `src/main/daemon/runtime-ownership.ts`, `src/main/core/twin-graph.ts`, `src/main/memory/continuity.ts`, `src/main/verification/**`, `src/renderer/src/components/v4/livingTaskModel.ts`, `tests/unit/**`, `docs/testing/**` | 全仓 `src/`、`scripts/`、`tests/`、`docs/testing/` 旧品牌命名清零；启动默认使用 `harnessless-v2.2/harnessless.sqlite` 并安全迁移历史库。 |
| **Step 2** | 对齐原生 CLI 线程模型与抽屉渲染 | `src/main/bots/coordinator-bot.ts`, `src/main/bots/thread-projection.ts`, `src/renderer/src/components/v4/ThreadDrawerTab.tsx`, `src/renderer/src/components/v4/sidebarProjectTree.ts` | 线程抽屉优先投影原生 CLI JSONL；彻底移除线程内的 Bot 角色名/头像抬头；消除 `"已发起实时模型调用。"` 假气泡；侧栏项目树不混入角色标签噪音。 |
| **Step 3** | 修复主对话 Bot 派发与 Turn 生命周期闭环 | `src/main/bots/coordinator-bot.ts`, `src/renderer/src/components/v4/BotWorkGroup.tsx`, `src/renderer/src/components/v4/MasterChatPane.tsx` | 消除 `"已受理只读派工…"` 独立顶层废话气泡；将后台执行条与派工汇总合入同一 `ConversationTurn(human=false)` 并呈现完整 `MessageActions`（复制/回退/分叉/时间）。 |
| **Step 4** | 统一 BotGroup 对话流 UI、带外协议隔离与优雅熔断 | `src/renderer/src/components/v4/bots/BotGroupRoomView.tsx`, `bot-group-room.css`, `src/main/bots/bot-group-runtime.ts`, `src/main/spec-workflow/spec-workflow-service.ts`, `src/shared/bot-group.ts` | BotGroup 全面复用 `ConversationTranscript`、`ConversationTurn`、`MessageActions`、`MpMarkdown`、`ComposerSeat`/`ComposerInput`；用户消息支持 MD 渲染与统一气泡；剥离/外置 `Critique Protocol`；加入精炼发言约束；接力上限改为轻量化居中分割提示 + 一键继续。 |
| **Step 5** | 全量门禁与隔离 Electron + CDP 实机视觉验收 | `npm run typecheck`, `npm run lint`, `npm run build`, 核心单元回归, 隔离副本 Electron CDP 截图（亮/暗主题，主对话 / 线程抽屉 / BotGroup） | `typecheck` / `build` / 核心单测全绿；CDP 0 console error，实机截图逐项对照图 1–4 确认全部缺陷清零。 |
