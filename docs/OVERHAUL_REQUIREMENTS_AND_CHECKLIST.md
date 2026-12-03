---
doc_id: overhaul-2026-12-01
status: verified
env: windows-electron-vite-node22-sqlite
owner: Harnessless Core Team
updated_at: 2026-12-01
---

# Harnessless 全面可用性与架构重构需求及核对清单

> 本文档完整保留用户原话，并将全部要求拆分为可逐项验证、可追踪的工程 Checklist。所有项全部落地并经过真实运行验收后方可交付。

---

## 一、用户原话完整留档（Verbatim）

> 我不满意的东西太多太多了。你这些做的全部不到位。
>
> 现在完全无可用性。我就说一句：
> 1. 主agent跟我对话的那个bot，他的设计，从Orca的源码里继续学习，用/poteto-mode辅助你更好的学习，你每次学到的源码都不到位，达不到100%同样，这样会很难受，后面改起来特别麻烦。你现在这个的配置，静默的干啥，我都看不到他中间是卡住了还是在干活。启动的线程，都显示在左侧栏啊。跟正常的codingagent一样。跟orca的那种一样，但只是我不需要费心一个个去监控而已。这个1是一个大任务，你开一个新线程专门去做。neon high，前期探索源码阶段可以开subagents，hydrogen模型。
> 2. 图2，图3（这玩意彻底删了，恶心死了），这些东西杜绝啊，不要有这种填空的。。。我给你参考的网站没有吧。你为什么要拿这种恶心我呢。
> 3. 图4，图5，这些完整过程太乱了啊。这些丑死了。我咋给老师展示过程啊。你都没有一个很好的细节。之前harnessless v2.2的那一版本的twin图那个样子的照样拿下来先，只允许在之前那个形态的基础上去更优化更可视化，但绝不能比这个更差。这个task分解是必须要做的。
> 4. 就是内核跟orca极其相似，我们这个编排器的设计。要有比他更灵活的调度，但不能像现在这样僵硬的连orca都不如。大抄。你就是每个线程正常放对话过程就行了。对话过程的GUI流式输出REA一下claude desktop，他的那种流动感，那些工具卡，过程中出现的todo卡，等细节，这个派至少3个subagent一起去做，一个审核是否他们找全了，这三个也必须不能乱找，要务必拿到最完整的，原始组件形态。可以并排好几个，甚至可以2*2，4*4的布局整个页面布局线程。就是说我也可以自己来监督的。。。灵活一点。
> 5. 我给你说一下流程：首先这个讨论，主要是前期proposal（不管是0到1还是增量小模块）都要经过深入的讨论，不止是一个个轮流发言这样形式化的东西。参考autogen2，参考openspec（这个必须有参考学他们spec到底怎么写。）我展示我那个三个参考测试项目跑的时候那个写的spec老师说特别乱。超级乱。这里必须分requirement md、spec md，然后后面从spec拆解他为多个task md，或是小增量的话比如只有两三个阶段，每个阶段有三个左右小task，那就写一个task md，里面用<id xxx:xx:x  或者xxx-xx-x>这类树形流程有层级的几个task来区分一个顺序。这很重要。然后这些md文件的管理也要做好，绝对不能乱了。然后后面有test md，严格说清楚验收环境，设置好的那种。每个md都要有最开头写好三五个字段，类似状态，环境，这类的。后面每次开始前必须保持进行一个状态一致性检查。严格去学openspec，并至少达到这个要求，在他基础上优化
> 6. 验收绝对不能是从编码这里结束，去审代码，这样审核不可能收敛，而且达不到工程要求。必须是比如我做了一个测试是一个agent的项目，那这个项目必须要部署落地，去用他跑真正能跑起来的任务，这些都是验收条件。不行再返回去修。
> 我目前就想到这些，你继续优化，先把这些原话写到md里。再把我的话继续拆分checklist，严格保证全部完成再交付。

### 附图问题索引（用户批注红框）
- **图 1（会议参考形态）**：点击周历中的会议项时，右侧滑出干净的会议详情抽屉（标题、时间、链接、项目、圆形头像参会人、AI 助手选择、笔记、议程），无笨重内联填空表单。
- **图 2（多 Agent 会议页底部的填空表单）**：`发言人姓名` + `点名发言` + `插话提问...` + `发言` + `记录决定` 表单，必须彻底删除。
- **图 3（主对话顶部弹出的巨型填空表单）**：`原因：选择一条项目消息` / `变更包：为此决定建立变更包` / `待决定的问题` / `选项一` / `选项二`，必须彻底删除。
- **图 4（真实对话交付现场失控）**：主总管报 `错误预算已用尽，本轮已停止` 且全程黑盒不可见；右侧项目筛选与会议区重复渲染 4 条相同的提问记录（`你能给我解答一下...`），全部显示「本次运行没有留下会议记录」。
- **图 5（三仓交付现场右侧过乱）**：右侧交付面板信息堆叠混乱（大块横幅 + 多层徽章 + 混乱工程标签 + 会议/文档/白板碎片 + 4505 字符折叠块），缺乏像 harnessless v2.2 Twin Graph 一样清晰可向老师展示的阶段/任务分解视图。

---

## 二、可执行工程 Checklist（按 6 大轨道拆分）

### 轨道 1：主 Agent 对话 Bot 与 Orca 级内核 + 左侧栏实时线程（独立顶层线程执行）
- [x] **T1.1** 创建独立顶层线程（`agy-threads`，高能力模型 + Turbo 模式：`f9b06fe9-956c-4a1e-90ec-9369fed1a644`），前期并行派出多个探索 subagents 拆解本地 Orca 源码（`app.asar` / `orcad-template` / `research-orca-local-v3.md`）并产出 `docs/ORCA_KERNEL_PARITY_DESIGN.md`。
- [x] **T1.2** 完整还原 Orca 主对话 Bot 与后台编排内核的运行机制与实时状态推送：落地 `src/engines/thread-projection.ts`、`src/shared/v4-types.ts`（`v4.chief.status` / `v4.chief.tool` / `v4.thread.updated` / `v4.thread.event`）、`chief-supervisor.ts` 5s 实时心跳与 25s 滞留检测、`heartbeat-watchdog.ts` 120s 线程滞留广播、`MasterChatPane.tsx` 实时遥测卡 + `ClaudeLiveTurnFooter`，以及 `GET /api/v4/threads`、`GET /api/v4/threads/:threadId/events`、`POST /api/v4/threads/:threadId/steer` 三组实时端点。
- [x] **T1.3** 所有主 Agent 与编排器启动的线程实时投影到左侧栏：`StudioSidebar.tsx` 接入 `sidebar-live-threads`（统一聚合 `chief_threads` 含 `BOT_INBOX_SESSION_ID` + `v4_swarm_threads`）、Orca 旋转/脉冲状态原语、Bot 品牌头像、英文模式 Zero-CJK 本地化（`studioLocale.ts`）与超限折叠；`ThreadDrawerTab.tsx` 支持点击任意侧栏线程实时打开事件流时间线与下发纠偏指令。
- [x] **T1.4** 修复图 4 中的真实派工失败与首页幽灵空项目：`chief-thread-tools.ts` 为 `thread_spawn` 增加可选 `botId`、`threadKind`、`slot`、`autoStart` 并支持无仓库轻量化 Bot 并发池；`independent-thread-calls.ts` 放宽同批次并发上限至 24 个成员；`chief-supervisor.ts` 修复观测截断与重放去重误扣错误预算问题；`ForgeStudioApp.tsx` 修复首页对话误调 `startHomeProject` 产生重复空工程。已通过 `npm run lint`、`npm run typecheck`、`npm run build`、`npm run verify:ui-probe`（8/8 视口与英文 Zero-CJK 零泄漏）、`npm run verify:task-board`、`npm run verify:gates`（104/104）、`verify/orca-chief-orchestration.verify.ts`（2/2，复现 5 Bot×3 并发早上好线程无错误预算耗尽）及真实无头浏览器 `verify/orca-sidebar-live-threads.visual.mjs`（15 条侧栏工作线程实时投影 + 抽屉 steer + 0 幽灵空项目）。

### 轨道 2：彻底删除恶心填空表单 & 对齐参考交互形态（主线程执行）
- [x] **T2.1** 彻底删除图 3 中的巨型内联表单（`ForgeStudioApp.tsx` 移除 `<FormalDecisionCreate>`）。
- [x] **T2.2** 彻底删除图 2 中的会议页底部填空表单（`EngineeringMeetingsView.tsx` 移除 `发言人姓名 / 点名发言 / 记录决定` 表单），并实现对齐图 1 的全高右侧会议详情滑出抽屉（含绿色「进入会议」按钮、关联工程与圆形 Agent 头像参会人，已实拍 `13-meetings-drawer-light.png` 验证）。
- [x] **T2.3** 全站主画布排查完毕，保持单行搜索框与无填空表单卡片形态（`verify:task-board` 与视觉实拍通过）。

### 轨道 3：恢复 harnessless v2.2 Twin Graph 基线并升级过程可视化 + 清理图 4 / 图 5 混乱交付现场（主线程执行）
- [x] **T3.1** 核对 `ba4e57c` v2.2 Twin Graph 结构，保持 12 态几何门禁 100% 通过（`[U_graph] PASS 12 measured states`）。
- [x] **T3.2** 在 `TwinGraphView.tsx` 检视器内升级层级「阶段与任务分解树」（`P1-01` 层级编码 + 状态圆点 + 进度微条 + 点击定位），并在 `DeliveryHistoryPane.tsx` 加入 v2.2 风格 `ProcessStageFlow` 阶段条（`P1-01`..`P1-04`）。
- [x] **T3.3** 修复 `src/engines/delivery-history.ts` 同会话多线程重复渲染同一标题的根因，并在 `DeliveryHistoryPane.tsx` 过滤多项目视图下的空记录占位与 React key 冲突。
- [x] **T3.4** 升级交付现场嵌入式 JSON 提取器为括号平衡扫描，将图 5 中的 4505 字符原始 JSON 墙收束为结构化徽章与折叠块，并完成 60 项三仓视觉实测通过（`Slash-会议-1440-light/dark.png` 复核通过）。

### 轨道 4：Claude Desktop 深度 REA（3+1 Subagent）+ 流式对话 GUI 与 1x1 / 2x2 / 4x4 多线程并行平铺视图
- [x] **T4.1** 完成 3 个定向 REA Subagents 并行拆解本机 `Claude_4.23118.0.0` 的 `ion-dist.asar` 与 `app.asar`（流式节律、Thinking、工具卡、Todo 进度卡）。
- [x] **T4.2** 完成第 4 个独立完整性审核 Subagent 交叉核验，修正 7 处偏差并补齐 5 个遗漏原生组件（`jump-to-latest`、上下文压缩卡、API 重试条、`tool-body-truncated-note`、`WorkingMark` 动效），产出审定蓝图。
- [x] **T4.3** 按审定蓝图实现 `ClaudeStreamCards.tsx` 与 `claude-stream-cards.css`（自适应流式节律器、ShimmerText、ClayDot、TurnStatus 思考卡、TimelineGroup 工具卡 + DiffStat、Turn-Tail Todo 进度卡、实时底部状态条、Jump-to-Latest），并接入 `MasterChatPane.tsx` 与 `DeliveryHistoryPane.tsx`。
- [x] **T4.4** 实现 `ThreadMatrixView.tsx` 多线程并行监控矩阵，支持 `1×1 / 2×1 / 2×2 / 3×3 / 4×4` 网格切换、状态筛选与单格放大（已接入侧栏「多线程矩阵」并实拍验证）。

### 轨道 5：AutoGen2 深度讨论机制 + OpenSpec 规范化文档体系与状态一致性门禁
- [x] **T5.1** 落地 AutoGen2 `SelectorGroupChat` 风格动态多 Agent 提案讨论引擎（`src/engines/proposal-discussion.ts`：按阻塞质疑路由发言权 + 共识/最大轮次组合终止条件）。
- [x] **T5.2** 落地 OpenSpec 四文档管理引擎（`src/core/openspec-manager.ts`：`requirement.md` / `spec.md` / 层级 `<id>` `tasks.md` / `test.md` + 必填 YAML Frontmatter 元数据），并在本仓库落地真实规格包 `openspec/changes/harnessless-overhaul/`。
- [x] **T5.3** 实现开工前状态一致性检查（`checkOpenSpecConsistency`）与 REST API（`/api/v4/openspec/changes` 及 `/check`），自动拦截 Frontmatter 漂移、版本不一致、断裂任务依赖与缺失运行探针。
- [x] **T5.4** 在规格文档库（`EngineeringNotesDocsView.tsx`）接入 OpenSpec 规格包卡片展示、状态一致性徽章与层级任务预览（已实拍 `14-documents-openspec-light.png` 验证）。

### 轨道 6：端到端部署落地验收闭环（绝不止步于代码审查）
- [x] **T6.1** 落地端到端部署实测验收运行器（`src/engines/e2e-runtime-verifier.ts`）与 `POST /api/v4/openspec/changes/:id/verify-runtime`，强制读取 `test.md` 的 `deploy_cmd` 与 `probe_cmd` 并真实执行。
- [x] **T6.2** 实测失败时生成结构化诊断回流包（`VerificationFeedbackPacket`：失败阶段、命令、退出码、日志尾部与建议修复的任务 ID），并用自动化测试 `verify/openspec-e2e-gate.test.mjs` 实测通过（4/4 PASS）。
- [x] **T6.3** 合并全部六条轨道并完成 Magic Pointer 级对话流重构（`MasterChatPane.tsx` + `ClaudeStreamCards.tsx` + `chat-tool-summary.ts` + `workspace_visual_system.css`），全套最终门禁 100% 通过：`npm run lint`（0 错）、`npm run typecheck`（0 错）、`npm run build` + Twin Graph 12 态几何（PASS）、`verify/openspec-e2e-gate.test.mjs`（4/4 PASS）、`verify/orca-chief-orchestration.verify.ts`（2/2 PASS）、`npm run verify:task-board`（PASS）、`npm run verify:ui-probe`（8/8 视口与英文 Zero-CJK 零泄漏）、`verify/delivery-history.visual.mjs`（60 项 PASS）、`verify/orca-sidebar-live-threads.visual.mjs`（15 条侧栏活线程 + 抽屉 steer + 0 幽灵工程 PASS）、`npm run verify:gates`（104/104 PASS）以及 Light/Dark 双主题实拍验收。
