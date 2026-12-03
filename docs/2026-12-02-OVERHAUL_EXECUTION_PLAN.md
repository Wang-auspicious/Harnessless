---
id: overhaul-plan-2026-12-02
project: Software-factory
type: execution-plan
status: completed
version: 1.0.0
updated_at: 2026-12-02T17:50:00Z
---

# Harnessless 全面架构重塑与需求工程流施工总纲（2026-12-02）

> 本文件是跨多波次自主施工的**唯一真相源（Single Source of Truth）**与**防压缩失忆锚点**。
> **硬性纪律（每次波次切换或发生 256K 上下文压缩后必须首先执行）**：
> 1. 重新读取 `C:\Users\zjz65\.gemini\config\plugins\pstack\skills\poteto-mode\SKILL.md` 与 `C:\Users\zjz65\.gemini\config\plugins\pstack\skills\reframe\SKILL.md` 及核心子原则（`experience-first`、`redesign-from-first-principles`、`model-the-domain`、`boundary-discipline`、`subtract-before-you-add`、`prove-it-works`、`test-behavior-not-implementation`），严禁压缩后退化为浅层贴图或凑合代码。
> 2. 严格遵守**不开 subagent**（全程由主 Agent 亲手完成设计与改码）。
> 3. **严禁自行 `git commit` 或 `git push`**，全部改动保留在工作区。
> 4. **命名禁区**：代码、注释、UI 文案与测试中严禁出现外部参考项目禁用名；英文模式零中文字符泄漏。
> 5. **底层与视觉双对齐**：每次对齐参考视频 UI 前，先用 `/reframe` 审视底层领域模型、数据流与状态边界，再写界面，绝不做假壳子。
> 6. **实机真实验收**：每波次必须通过 `prettier` + `eslint` + `npm run typecheck` + `npm run build`（含 `twin-graph`）+ 相关单测/集成测试 + `npm run verify:ui-probe` + 针对用户真实 SQLite 数据库副本的 Playwright 截图目视验收。

---

## 参考素材锚点

- 完整两轮讨论纪要：[docs/2026-12-02-工作台架构与需求流设计讨论.md](file:///d:/Desktop/Courses_27/SE/Software-factory/docs/2026-12-02-工作台架构与需求流设计讨论.md)
- 图 1（左侧栏红笔精简标注）：`C:/Users/zjz65/.gemini/antigravity/brain/7bb31809-a57f-470e-9502-24cc9378a5fb/.user_uploaded/media_1796223146506_2cd5d568.jpg`
- 图 2（暗色活 Task 执行详情页 `RED-1 · Sign in`）：`C:/Users/zjz65/.gemini/antigravity/brain/7bb31809-a57f-470e-9502-24cc9378a5fb/.user_uploaded/media_1796223429323_c54dc7c1.png`
- 图 3（可点击面包屑顶栏）：`C:/Users/zjz65/.gemini/antigravity/brain/7bb31809-a57f-470e-9502-24cc9378a5fb/.user_uploaded/media_1796223833695_28e9d9a9.png`
- 关键帧目录（25 张 PNG）：`C:/Users/zjz65/.gemini/antigravity/brain/7bb31809-a57f-470e-9502-24cc9378a5fb/scratch/ref-frames/`

---

## 核心已锁定决策

1. **Frontmatter 规范**：去掉奇怪的 `scope: small | large` 字段。仅保留简洁的机器可校验元数据：`id`、`project`、`type`、`status`、`version`、`depends_on`、`updated_at`（单文件与多模块子文件通过实际文件结构自动识别，无需枚举字段）。
2. **左侧栏全局入口（极简 4 项）**：`Harnessless Bot`、`Inbox`（三合一：研发收件箱 + 跨实体消息 + 需要你拍板）、`Tasks`（原工程任务改名）、`Loops`（先保留入口占位，后续演进自动化）。其余 9 项旧入口全部撤出全局侧栏。
3. **左侧栏顶/底精简**：顶行 `Harnessless` 品牌 + 紧凑搜索图标 + 新建图标；底行紧凑账户头像 + 设置图标 + 主题切换图标；中间主角是带项目色点的 3 层 `Projects` 树。
4. **响应式自动收窄图标条**：当右侧打开 `Flow` 或 `Docs` 大分屏时，左侧栏自动收窄为 44px 图标 Rail（可悬停/点击随时展开）。
5. **顶栏（方案 1）**：左可点击面包屑 `● Project / 父线程 / 子线程 ●`，右 `Chat` 常驻 + 分段分屏开关 **`Flow` | `Docs` | `Terminal`** + 上下文环。
6. **双层融合流程图**：
   - **总览层（Overview DAG）**：视频 3 风格卡片流程图，每个拆分后的 Task 为 1-2 张卡片（阶段色标、模型/厂商图标、一句职责、真实耗时/条数、蓝实线边标签与灰虚线未走分支、底部 `Logs + Input/Output/Diff` 主从联动检查器）。
   - **单 Task 钻取层（Drill-down Twin Checkpoints）**：点击任意 Task 节点原地钻入其内部步骤与检查点（保留双生图全部防跑偏与 Checkpoint 回退能力），统一视频 3 卡片美学，左上角 `总览 / <Task 名>` 面包屑一键返回。
7. **对话流内 Plan 展示**：不放 Composer 上沿，改用对话流内圆角矩形可折叠 Plan List 卡片，点开联动右侧 `Flow`。
8. **白板与 MD 资产**：全部持续维护的 MD 文件（`CONSTRAINTS.md`、`CONTEXT.md`、`DECISIONS.md`、`HANDOFF.md`、`Specs/`、`Changes/`）与白板 `.board` 文件统一收进项目 `Docs` 分屏工作台。
9. **需求分析阶段与变更一致性门禁**：不拆独立左侧菜单；在 `Harnessless Bot` 下设立专职 **`Req Lead Bot`**，采用 AutoGen 风格动态点名（Selector）+ 对抗分工 + `OpenQuestionsLedger` + `ask_human` 拍板 + 收敛门禁，产出 5 份核心变化 MD（`proposal.md` -> `prd.md` -> `spec.md` -> `tasks.md` -> `test.md`）+ 4 份项目配套 MD，且任何变更与开发派发前强制运行确定性 **Consistency Gate**。

---

## 分波次详细施工清单

### Wave 0：蓝图与防压缩锚点
- [x] 重读 `poteto-mode/SKILL.md`
- [x] 创建本施工总纲 `docs/2026-12-02-OVERHAUL_EXECUTION_PLAN.md`
- [x] 更新讨论纪要补录最终确认项

### Wave 1：左侧栏彻底瘦身 + 统一 `Inbox` + `Tasks` + 可交互面包屑顶栏 + 自动收窄 44px 图标 Rail
- [x] **领域模型**：新建 `renderer/src/components/v4/triageInboxModel.ts`，统一合并 `attentionItems`、`needsYou` 阻塞项与跨实体消息（`entityFeed`），提供 `all | needs_you | threads | entities` 分诊过滤、未读计数与排序，并编写单测 `verify/triage-inbox.verify.ts`。
- [x] **统一 `Inbox` 视图**：升级 `EngineeringInboxView.tsx`，整合「待拍板审批、研发收件箱、跨实体消息」在一个清爽分诊页里，点条目直接跳对应项目/线程或原地快速审批。
- [x] **左侧栏瘦身（`StudioSidebar.tsx` + `workspace_visual_system.css`）**：
  - 顶行合并搜索与新建为紧凑图标按钮。
  - 全局区只留 `Harnessless Bot`、`Inbox`（带统一未读数）、`Tasks`、`Loops` 4 项。
  - `Projects` 3 层树为项目名增加稳定色彩圆点（如蓝/紫/绿/琥珀），一眼区分项目。
  - 彻底移除侧栏中的「协同空间」「工程平台」两整块以及底部 3 行大设置菜单；底行改为紧凑账户 + 设置图标 + 主题切换图标（应用/MCP 市场与 Bot 配置从设置及 Bot 页头进入）。
  - 实现 `railCollapsed` 48px 极简图标 Rail 模式（打开 `Flow` / `Docs` 右分屏时自动触发，可手动切换锁定展开/收起）。
- [x] **可交互面包屑顶栏（`ForgeStudioApp.tsx` + `MasterChatPane.tsx` + `workspace_visual_system.css`）**：
  - 左：可点击面包屑 `● Project / 父会话 / 子线程 ●`（点项目弹切换/开 Docs，点父会话秒退回主对话，点状态点看运行态摘要与停止/重试）。
  - 右：极简分段分屏开关 **`Flow` | `Docs` | `Terminal`**（与右侧检查器联动，打开 `Flow`/`Docs` 时自动触发左侧 Rail 收窄）+ 紧凑上下文指示器。
- [x] **Wave 1 验收**：更新依赖旧侧栏入口的测试为新架构交互路径，`eslint` + `typecheck` + `build` + 全部测试 + `verify:ui-probe` + 真实 DB 截图目视检查（Light、Dark、Rail 收窄态）。

### Wave 2：双层 Execution DAG 画布（`Flow`）+ 底部 Logs/I-O 检查器 + 对话内圆角 Plan 卡片 + 活 `Tasks` 详情页
- [x] **领域与后端解析引擎（`src/engines/spec-task-graph.ts` + API 路由）**：
  - 实现 `tasks.md` 注释元数据解析器（`<!-- stage: S1 | name: ... | gate: ... -->` 与 `<!-- id:T1 parent:- deps:- owner:claude cp:cp-1 -->`）与运行态线程/双生检查点合并器。
  - 输出两层图数据结构：`OverviewGraph`（多 Agent / 多线程总览，每 Task 1-2 张节点卡 + 边流转标签 + 虚线跳过分支）与 `TaskCheckpointGraph`（单 Task 钻取层，含所有检查点、状态、文件改动与回退目标）。
  - 接通单节点真实 `Logs` / `Input` / `Output` / `Diff` 与 Checkpoint 一键回退 API。
  - 编写单测 `verify/spec-task-graph.verify.ts`。
- [x] **视频 3 风格双层流程图组件（`renderer/src/components/v4/ExecutionFlowCanvas.tsx`）**：
  - 白底/暗底点阵画布、缩放和平移工具条（`-`、`+`、适配、选择）。
  - 卡片 4 要素：左上彩色阶段胶囊、厂商/模型图标 + 标题 + 执行者、一句人话说明、底部真实遥测（耗时/条数/失败/未跑）+ 右上角绿勾/旋转环/琥珀警告。
  - 走过路径实蓝线 + 居中流转标注，未走分支浅灰虚线。
  - 点击任意 Task 卡片原地钻入第二层单 Task 检查点图，左上角面包屑 `总览 / <Task 名>` 一键返回，保留双生图防跑偏检查点回退按钮。
  - 底部粘性双栏检查器：左 `Logs`（按阶段分组 + 耗时），右 `Input | Output | Diff` 切换，与画布节点点击严格双向联动。
- [x] **对话内圆角 Plan List 卡片（`renderer/src/components/v4/PlanStreamCard.tsx`）**：
  - 嵌入对话流内（绝不放在 Composer 上沿），圆角矩形、可折叠展开阶段性步骤列表，显示完成进度并支持点击任意步骤打开右侧 `Flow` 并聚焦该节点。
- [x] **活 `Tasks` 详情页（升级 `EngineeringTasksView.tsx` 对齐图 2 `RED-1 · Sign in`）**：
  - 紧凑属性网格（Status、Assigned 实时 Agent 状态、Labels、Priority、Project）、需求正文、**内嵌实时 Agent 工作卡片**（实时状态 + 可折叠步骤列表）、底部 `Sub-tasks` 列表，并支持按状态筛选（含已完成/已交付视图，承接原交付现场）。
- [x] **Wave 2 验收**：单测 + `eslint` + `typecheck` + `build`（含 `twin-graph` 12 态）+ `verify:ui-probe` + 真实 DB 截图目视验收（总览 Flow、钻取层 `xxx / xxxxx`、底部 I/O 检查器、圆角 Plan 卡片、活 Task 详情）。

### Wave 3：统一项目 `Docs` 分屏工作台（全部持久 MD + `.board` 白板）
- [x] **后端工作区文档引擎（`src/engines/project-docs-workspace.ts` + HTTP 路由）**：
  - 安全沙箱内扫描与读写当前项目的 Markdown 文档与 `.board` 白板文件（严格路径越界防护）。
  - 统一目录树分类：项目基线（`CONSTRAINTS.md`、`CONTEXT.md`、`DECISIONS.md`、`HANDOFF.md`）、变更包（`changes/<id>/` 下的 `proposal.md`/`prd.md`/`spec.md`/`tasks.md`/`test.md`）、基线规格（`specs/`）、白板（`boards/*.board`），并兼容合并旧 DB 笔记与白板记录确保零数据丢失。
  - 解析每个 MD 的 Frontmatter 元数据与一致性状态徽标（`approved` / `draft` / `stale`）。
  - 编写安全与 CRUD 单测 `verify/project-docs-workspace.verify.ts`。
- [x] **前端 `ProjectDocsSplitPane.tsx`**：
  - 顶栏点 `Docs` 或点击对话内 `.md` 文件链接直接右侧滑出，支持一键全屏展开。
  - 左项目文档树（含 `+ 新建 MD` / `+ 新建白板`、Frontmatter 状态点），右实时 Markdown 渲染/源码编辑切换（预览态用紧凑头徽标渲染 Frontmatter 且隐藏 `<!-- ... -->` 任务注释），选中 `.board` 文件直接渲染可交互白板画布（复用并整合既有白板能力）。
- [x] **Wave 3 验收**：单测 + `eslint` + `typecheck` + `build` + `verify:ui-probe` + 真实 DB 截图目视验收（Chat + Docs 分屏编辑、.board 白板分屏）。

### Wave 4：需求分析内核（`Req Lead Bot` + AutoGen 收敛式会议 + 5 核心 MD + 4 配套 MD + 变更一致性门禁）
- [x] **确定性跨文档一致性门禁（`src/engines/doc-consistency-gate.ts`）**：
  - 校验 Frontmatter 版本血缘 DAG（`proposal -> prd -> spec -> tasks -> test` 的 `version` 与 `depends_on`，上游升级下游自动判 `STALE` 阻断开发派发）。
  - 校验编号可追溯性（`spec.md` 中每条 `REQ-XX` 必须映射到 `tasks.md` 任务和 `test.md` 真实环境验收用例）。
  - 校验 `tasks.md` 注释元数据（无重复 ID、无缺失依赖、无环）。
  - 校验 `test.md` 必须包含真实运行环境配置与可执行黑盒验证步骤（拒绝「仅代码审查」占位）。
  - 简洁度提示（单变更文档过长自动提示按模块拆 `specs/<module>.md` 与 `tasks/<module>.tasks.md`，不依赖 `scope` 字段）。
- [x] **专职需求分析调度器（`src/engines/req-lead-orchestrator.ts`）**：
  - 注册 **`Req Lead Bot`** 作为 `Harnessless Bot` 麾下的阶段一专职子总管。
  - 实现 AutoGen 风格收敛式多 Agent 会议：`PreScan`（只读代码仓探底）-> `Selector` 动态点名（`Product Analyst`、`Tech Architect`、`Verification Engineer`、`Critic` 职责互斥，绝不轮流念稿）-> `OpenQuestionsLedger` 追踪 -> 必要时走 Actor Mailbox `ask_human` 挂起等人类拍板 -> `ConvergenceGate`（未决清零 + Critic 无阻塞反对 + Human 确认，带 `maxRounds` 兜底）。
  - 自动生成/增量更新标准 5 份变更 MD + 4 份配套 MD（`CONSTRAINTS.md`、`CONTEXT.md`、`DECISIONS.md`、`HANDOFF.md`），每次签发与开发派发前强制运行 `ConsistencyGate`。
- [x] **CLI、HTTP 与 UI 闭环接入**：
  - 在 `src/server/orchestration-routes.ts` 和 `src/cli/forge-orch.ts` 暴露 `req` 路由与子命令（`harnessless-orch req init-baseline | start | status | check-consistency`）。
  - 在前端 `Docs` 分屏顶部与 `Flow` 顶部接入真实 **Consistency Gate 状态胶囊**（绿灯通过 / 红灯列出哪几个文件 `STALE` 或漏测并可一键定位修复）。
- [x] **Wave 4 验收**：编写并跑通 `verify/req-lead-consistency.verify.ts`（覆盖会议收敛、人机拍板、5+4 文档生成、修改 PRD 版本触发 `STALE` 阻断、同步后转绿、`tasks.md` -> `Flow` DAG 端到端闭环），最后跑完仓库全部测试矩阵 + 全套实机截图终审。
