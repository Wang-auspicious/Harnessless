# Requirement-to-Spec Workflow Architecture

Status: Approved (post-review design baseline).

Last updated: 2026-12-04.

## Problem and evidence

当前工作台已经在 [`src/main/spec-workflow/`](../src/main/spec-workflow/) 中具备基础模块，但从原始需求到隔离工作树编码之间的闭环仍存在五处实质性断点：

1. **代码库摸底过浅且串行**：[`preScanWorkspace`](../src/main/spec-workflow/req-lead-orchestrator.ts#L108-L138) 仅列举顶层目录名与 `CONSTRAINTS.md`/`CONTEXT.md` 是否存在，缺少并行只读探针来采集技术栈脚本、架构入口、已有测试与 Git/非 Git 工作区事实，后续评审缺少可引用的真实代码证据。
2. **批判审校停留在内存假循环，未接入 `BotGroup`**：[`ReqLeadOrchestrator.advanceUntilPauseOrConverge`](../src/main/spec-workflow/req-lead-orchestrator.ts#L354-L446) 目前在同步 `while` 循环里拼接固定字符串，未调用 [`BotGroupRuntime`](../src/main/bots/bot-group-runtime.ts) 拉起零历史跨模型评审房间，也无法记录可追踪的结构化批判意见（`blocking` / `advisory`）。
3. **变更包缺少 `evidence.md`、持久化与冻结防漂移**：
   - 会议状态仅缓存在 `orchestration-routes.ts` 的 `WeakMap` 内存中，进程重启即丢失。
   - [`materializeChangePackage`](../src/main/spec-workflow/req-lead-orchestrator.ts#L452-L657) 仅输出 5 份文档，缺少 `evidence.md` 审计收据，也没有 `frozen` 状态与 SHA-256 哈希清单，无法在冻结后检测手工改动造成的规格漂移。
4. **目标项目工作区写边界与编码派发门禁未闭环**：虽然 [`project-docs-workspace.ts`](../src/main/spec-workflow/project-docs-workspace.ts) 具备路径穿越校验，但缺少对“目标项目变更包不得污染工作台自身仓库”的显式门禁，也缺少统一的 `checkDispatchReadiness` 校验冻结指纹 + [`runConsistencyGate`](../src/main/spec-workflow/doc-consistency-gate.ts#L177-L393)。
5. **前端缺少统一可视入口**：[`ProjectDocsSplitPane.tsx`](../src/renderer/src/components/v4/ProjectDocsSplitPane.tsx) 尚未挂载到主导航视图，用户无法在工作台内一站式查看并行摸底证据、直达零历史评审 `BotGroup` 房间、提交人工裁决、一键冻结 6 件套并投递到连续活文档 `Tasks` 视图。

## Target architecture

本设计完全复用现有 [`BotGroupRuntime`](../src/main/bots/bot-group-runtime.ts)、[`project-docs-workspace.ts`](../src/main/spec-workflow/project-docs-workspace.ts)、[`doc-consistency-gate.ts`](../src/main/spec-workflow/doc-consistency-gate.ts)、[`ReqLeadOrchestrator`](../src/main/spec-workflow/req-lead-orchestrator.ts) 与 [`WorkspaceSuiteEngine`](../src/main/orchestration/workspace-suite-engine.ts)，不另起一套平行引擎。

```mermaid
flowchart LR
  A["1. Parallel Grounding\nRead-only probes (Git & non-Git)"] --> B["2. Draft & OpenQuestions\nTarget project workspace"]
  B --> C["3. Zero-History BotGroup Review\nCross-vendor critic/architect/QA"]
  C -->|"Blocking findings or human Q"| D["Human Decision / Revision"]
  D --> C
  C -->|"0 blocking & human approved"| E["4. Freeze 6-Doc Package\nConsistencyGate + SHA-256"]
  E --> F["5. Handoff to Living Tasks\nIdempotent projection + dispatch gate"]
```

### Core invariants

1. **目标项目工作区归属**：所有变更包必须写入目标项目自身的 `<targetProject>/docs/changes/<change-id>/`（含 `proposal.md`、`prd.md`、`spec.md`、`tasks.md`、`test.md`、`evidence.md`），绝不写入 Harnessless 仓库根目录（除非用户显式将目标项目指向该路径并满足路径安全校验）。
2. **非 Git 普通目录一等公民**：并行摸底探针探测 `.git` 仅作可选信息，无 `.git` 时自动降级为 `isGitRepo: false`，不抛错、不阻塞后续流程。
3. **零历史跨模型独立评审**：每个变更包绑定专属评审 `BotGroup`（`Spec 评审 · <changeId>`），成员会话由 `BotGroupRuntime` 隔离为 `bot-group-member-<groupId>-<botId>`，与主对话及编码工作树完全解耦；每轮评审在房间内投递自包含摸底证据与草案摘要（便于在 `BotGroupRoomView` 中一键直览多轮交锋），成员至少包含独立审校（`independent-critic`）、架构规格（`architect-lead`）与验收（`qa-visual-verifier`），并显式标注 `crossVendor`（模型/CLI 家族多样性）。
4. **冻结即指纹锚定**：只有当所有人工问题已解决、无未决 `blocking` 批判意见、且 `runConsistencyGate(changeDir).ok === true` 时才允许 `freeze()`。冻结时把 6 份文档 frontmatter `status` 统一推进为 `frozen`，写入 `evidence.md` 与 `frozenManifest`（相对路径 → SHA-256）。后续每次校验若发现任一文件缺失、哈希漂移或一致性门禁失败，状态自动标记为 `drifted` 并阻断编码派发。
5. **幂等任务投递**：`handoff` 将冻结后的 `tasks.md` 顶层任务投影至 `WorkspaceSuiteEngine`（标记 `linkedEntityType: 'change_spec'`、`linkedEntityId: changeId` 及 `groupTitle`），按 `(linkedEntityId, taskCode)` 去重，重复调用不会产生重复任务行。

## Parallel codebase grounding

新增纯只读模块 [`src/main/spec-workflow/codebase-grounding.ts`](../src/main/spec-workflow/codebase-grounding.ts)，通过 `Promise.all` 并发运行四类轻量只读探针（均设文件数量与字节上限，防大仓库 OOM 或卡死）：

| Probe | Collected facts | Non-Git / Windows safety |
| --- | --- | --- |
| `structure` | 顶层目录、关键源码根目录（`src/`, `app/`, `packages/`）、配置文件清单 | 忽略 `.git`/`node_modules`/`dist`/构建缓存；统一用 `path.join` 与 `/` 相对路径 |
| `stackAndScripts` | `package.json`（依赖概览、脚本命令、测试/构建入口）或 `pyproject.toml`/`Cargo.toml`/`go.mod` | 仅读取前 32 KB，解析失败返回结构化摘要不抛异常 |
| `docsAndBaseline` | `docs/{CONSTRAINTS,CONTEXT,DECISIONS,HANDOFF}.md`、`AGENTS.md`、`README.md` 及现有 `docs/specs/*.md` / `docs/changes/*` | 复用 [`project-docs-workspace.ts`](../src/main/spec-workflow/project-docs-workspace.ts) 安全路径约束 |
| `testsAndVcs` | 已有测试目录与文件计数、可选 Git 分支/HEAD/脏工作区摘要 | 若无 `.git` 或 `git` 不可用，返回 `{isGitRepo: false, branch: null, dirtyCount: 0}` |

输出 `CodebaseGroundingReport`：
- `workspacePath`、`projectName`、`collectedAt`、`durationMs`
- `probes`: 四类探针结构化结果
- `evidenceItems[]`: `{id, category, path, summary}`，供评审 Prompt 与 `evidence.md` 直接引用
- `risks[]`: 自动识别的工程约束风险（例如缺少基线文档、无自动化测试目录、工作区存在未提交改动）

## Zero-history cross-vendor BotGroup review

### Review room binding

- 每个需求工作流首次触发批判评审时，通过 `BotGroupRuntime.createGroup` 创建一个绑定群聊（默认名称 `Spec 评审 · <changeId>`，设置 `projectPath: workspacePath`、`replyMode: 'mentions_only'`），成员按以下优先级从 `BotWorkspaceManager` 自动选择已启用的 Bot：
  1. `independent-critic`（独立审校）
  2. `architect-lead`（架构与规格）
  3. `qa-visual-verifier`（QA 验收）
  4. `pm-analyst`（需求边界，可选补位）
- 计算 `reviewerModels` 与 `crossVendor`: 当参审成员的 `primaryCli` 或模型提供商家族（如 `codex` / `deepseek` / `glm` / `claude` / `gemini`）不少于 2 种时为 `true`，否则给出清晰提示（允许继续但不伪造跨厂商背书）。

### Review round protocol

- 每轮复审分配全新 `reviewThreadId = req-review-<changeId>-r<round>`，向 `BotGroupRuntime.sendMessage` 投递结构化评审包：
  - 原始需求与 `nonGoals`
  - 并行摸底 `evidenceItems` 摘要（含真实文件路径）
  - 当前 `proposal.md` / `prd.md` / `spec.md` / `tasks.md` / `test.md` 摘要
  - 明确的 `@<BotName>` 点名与结构化回执约定（无阻塞问题可返回 `APPROVE` 或 `NO_REPLY`；发现阻塞问题输出 `[BLOCKING]` + 目标文档 + 文件引用 + 建议；非阻塞建议输出 `[ADVISORY]`）
- 解析每条参审 Bot 的回复为 `SpecCritiqueFinding[]`（保留 `id`、`round`、`severity: 'blocking' | 'advisory'`、`authorBotId`、`authorBotName`、`modelLabel`、`targetDoc`、`summary`、`citation`、`status: 'open' | 'resolved'`、`resolution`）。
- 若评审成员返回了有效回执且无任何 `[BLOCKING]` 项，本轮 `reviewStatus` 标记为 `approved`；若存在 `[BLOCKING]` 项，状态进入 `changes_requested`，阻断冻结直到人工/修订逐条关闭或发起下一轮零历史复审通过。
- **离线确定性模式兼容**：当 `HARNESSLESS_OFFLINE_DETERMINISTIC=1` 或测试注入自定义 `BotGroupRuntime` invoker 时，整条 `BotGroup` 群聊消息、解析、阻塞与放行路径 100% 走真实代码，无需伪造短路旁路。

## Data model and persistence

复用主运行库 SQLite，在 [`src/main/spec-workflow/spec-workflow-store.ts`](../src/main/spec-workflow/spec-workflow-store.ts) 建立幂等表：

```sql
CREATE TABLE IF NOT EXISTS req_spec_workflows (
  id TEXT PRIMARY KEY,
  change_id TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  status TEXT NOT NULL, -- 'grounding' | 'drafting' | 'reviewing' | 'awaiting_human' | 'changes_requested' | 'ready_to_freeze' | 'frozen' | 'drifted' | 'handed_off'
  review_group_id TEXT,
  record_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_req_spec_workflows_ws
  ON req_spec_workflows (workspace_path, updated_at DESC);
```

### Target-project 6-document change package

写入 `<targetProject>/docs/changes/<change-id>/`：

| File | Role | Frontmatter `depends_on` |
| --- | --- | --- |
| `proposal.md` | 目标、非目标、并行摸底摘要 | — |
| `prd.md` | 用户需求条目与预期结果 | `proposal@1.0.0` |
| `spec.md`（或多模块 `specs/<m>.md`） | 增量规格（`ADDED`/`MODIFIED`/`REMOVED`） | `prd@1.0.0` |
| `tasks.md` | 带 `<!-- id:... req:... -->` 元数据的两层可执行任务树 | `spec@1.0.0` |
| `test.md` | 真实运行环境配置与黑盒验收矩阵 | `spec@1.0.0` |
| `evidence.md` | 摸底证据清单、跨模型 `BotGroup` 评审记录、裁决台账、ConsistencyGate 报告与冻结 SHA-256 清单 | `spec@1.0.0`, `tasks@1.0.0`, `test@1.0.0` |

## API and CLI surface

### HTTP API (`/api/v4/orchestration/req/*`)

保留已有 `/api/v4/orchestration/req/meetings` 与 `/decide` 路由完全向后兼容，新增与扩展以下端点：

- `POST /api/v4/orchestration/req/ground`：对指定 `workspacePath` 执行并行只读摸底，返回 `CodebaseGroundingReport`。
- `GET /api/v4/orchestration/req/workflows`：列出全部（或按 `workspacePath` 过滤的）需求规格工作流，并在返回前对已冻结项做轻量磁盘完整性校验（及时暴露 `drifted`）。
- `POST /api/v4/orchestration/req/workflows`：创建工作流、执行并行摸底、落盘 6 件套草案并跑首轮 `ConsistencyGate`。
- `GET /api/v4/orchestration/req/workflows/:id`：获取单个工作流详情及最新冻结完整性报告。
- `POST /api/v4/orchestration/req/workflows/:id/review`：创建/复用专属零历史评审 `BotGroup` 并在新 `threadId` 触发一轮跨模型批判评审。
- `POST /api/v4/orchestration/req/workflows/:id/decide`：提交人类对 `openQuestions` 与 `blocking` 批判意见的裁决，并按需刷新草案。
- `POST /api/v4/orchestration/req/workflows/:id/freeze`：校验全部门禁、将 6 份文档标记 `frozen`、写入 SHA-256 清单到 `evidence.md` 与 SQLite。
- `POST /api/v4/orchestration/req/workflows/:id/handoff`：校验冻结完整性未漂移后，幂等投影 `tasks.md` 到 `WorkspaceSuiteEngine`（Living Tasks 文档），返回隔离工作树派发就绪包。

### CLI (`harnessless req ...`)

在 [`src/cli/harnessless.ts`](../src/cli/harnessless.ts) 同时支持 HTTP 与直连 SQLite 双模式：
- `harnessless req ground --workspace <dir>`
- `harnessless req list [--workspace <dir>]`
- `harnessless req show <id>`
- `harnessless req start --workspace <dir> --request "<text>" [--change-id <id>] [--modules a,b]`
- `harnessless req review <id> [--bots bot1,bot2]`
- `harnessless req decide <id> [--answer OQ-H1=...] [--resolve CRIT-1=...] [--confirm]`
- `harnessless req freeze <id>`
- `harnessless req handoff <id> [--session <sessionId>]`

## Workbench UI integration

1. **左侧栏新增克制入口 `Specs`**（位于 `StudioSidebar.tsx` 的 `primaryPages`，映射到现有 `activeNav === 'documents'`），不增加顶部噪音栏。
2. **新增 [`RequirementSpecWorkbenchView.tsx`](../src/renderer/src/components/v4/RequirementSpecWorkbenchView.tsx)** 作为 `documents` 主视图的核心工作台，内部仅设两个清晰标签页：
   - **Pipeline**：展示目标项目选择器、工作流列表、4 阶段进度条、并行摸底证据摘要、零历史 `BotGroup` 评审卡片（含一键跳入 `BotGroupRoomView` 查看完整跨模型对话）、待决问题与阻塞批判项就地裁决、6 份规格包一致性与冻结状态、以及「冻结规格包」/「投递到 Tasks」操作按钮。
   - **Workspace Docs**：直接挂载复用现有 [`ProjectDocsSplitPane.tsx`](../src/renderer/src/components/v4/ProjectDocsSplitPane.tsx)，展示和编辑目标项目 `<targetProject>/docs/` 目录下的基线文档与变更规格包。
3. **视觉与 token 约束**：严格使用 [`accordee_yoji_theme.css`](../src/renderer/src/styles/mp/accordee_yoji_theme.css) 的 `--cds-*` 语义变量（`--cds-surface-0..3`、`--cds-ink`、`--cds-ink-secondary`、`--cds-border`），同时通过浅色/深色主题 Electron CDP 实机截屏验证，0 console error。

## Rollout plan

1. **PR 2B-1 (Backend, CLI, and invariant tests)**：落地 `src/shared/spec-workflow.ts`、`codebase-grounding.ts`、`spec-workflow-store.ts`、`spec-workflow-service.ts`、扩展 `doc-consistency-gate.ts` 与 `req-lead-orchestrator.ts`、接入 `orchestration-routes.ts` 与 `harnessless.ts` CLI，并补齐真实 SQLite + 真实临时工作区文件系统的不变量单测。
2. **PR 2B-2 (UI workbench, Vite cleanup, and Electron CDP proof)**：挂载 `Specs` 侧栏入口与 `RequirementSpecWorkbenchView`（复用 `ProjectDocsSplitPane` + 一键跳转 `BotGroupRoomView` + 一键跳转 `Tasks` 活文档），拆分 `NewBotGroupModal.tsx` 消除 Vite 静态/动态混用警告，并运行隔离克隆库的真实 Electron CDP 浅/深主题验收。
