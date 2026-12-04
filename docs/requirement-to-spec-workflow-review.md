# Requirement-to-Spec Workflow Design Review

Status: Completed — all blocking findings resolved into [`docs/requirement-to-spec-workflow-design.md`](./requirement-to-spec-workflow-design.md).

Last updated: 2026-12-04.

## Review scope and adversarial lens

本次审查以独立工程评审视角，对需求到规格闭环设计逐项核查六类高风险失真点：目标项目目录污染、非 Git 目录崩溃、零历史评审串味、冻结后手工改动漂移、重复投递产生脏任务、以及向后兼容性破坏。

## Findings and resolutions

### [BLOCKING-1] 变更包可能误写进工作台自身仓库或发生路径穿越

- **风险**：若调用方未传 `workspacePath` 或传入含 `..` 的 `changeId`（例如 `../../src`），可能把目标项目的 `docs/changes/` 写进 Harnessless 自身仓库目录或越界覆盖任意文件。
- **裁决与落地**：
  1. HTTP API 与服务层要求 `workspacePath` 必填且必须为已存在的目录（或显式创建的安全目标目录），`changeId` 统一通过严格正则 `/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,80}$/` 校验并规范化，拒绝任何路径分隔符与 `..`。
  2. 所有文档写入全部经由 [`writeProjectDoc`](../src/main/spec-workflow/project-docs-workspace.ts#L297) 的 `assertSafeWorkspaceDocPath` 守卫执行。
  3. 单元测试明确断言变更包仅落盘在临时目标项目目录内，工作台仓库目录零新增文件。

### [BLOCKING-2] 零历史跨模型评审若复用同一群聊线程，会携带历史开发偏见

- **风险**：如果多轮评审或主对话共用同一个 `threadId` 或成员直接共享总管会话，独立审校 Bot 会顺着前文上下文附和，失去零历史盲审价值。
- **裁决与落地**：
  1. 复用 [`BotGroupRuntime`](../src/main/bots/bot-group-runtime.ts) 的隔离会话命名空间（`bot-group-member-<groupId>-<botId>`），绝不复用主对话线程。
  2. 每一轮评审强制使用全新 `reviewThreadId = req-review-<changeId>-r<round>`，投递完整自包含的摸底证据摘要 + 草案包摘要，保证每轮评审都在干净线程内完成。
  3. 评审结果解析必须显式记录参与成员的 `modelLabel` 与 `crossVendor` 布尔标志，同厂商单模型评审不得伪装成跨厂商覆盖。

### [BLOCKING-3] 冻结只改 SQLite 状态不校验磁盘文件，手工修改 `spec.md` 后仍可误派发

- **风险**：开发者在编辑器中修改了已冻结的 `spec.md` 或 `tasks.md`，如果 `handoff` 或派发门禁只看 SQLite 中的 `status === 'frozen'`，就会带着过期规格进入编码。
- **裁决与落地**：
  1. `freeze()` 对 6 份文档（含多模块 `specs/*.md`）逐一计算 SHA-256 哈希写入 `frozenManifest` 与 `evidence.md`。
  2. 每次读取详情、`handoff` 或调用 `checkDispatchReadiness` 时，实时重算磁盘文件 SHA-256 并重跑 [`runConsistencyGate`](../src/main/spec-workflow/doc-consistency-gate.ts#L177)；只要存在缺失、哈希不一致或一致性门禁失败，立即判定为 `drifted` 并拒绝派发，要求重新评审与冻结。

### [BLOCKING-4] 重复点击「投递到 Tasks」可能生成重复任务行

- **风险**：前端双击或网络重试触发两次 `POST /handoff`，若直接盲目调用 `engine.createTask`，会在连续活文档 `Tasks` 视图中产生两份完全相同的子任务。
- **裁决与落地**：
  1. `handoff()` 在投影前查询现有任务，按 `linkedEntityType === 'change_spec'` 且 `linkedEntityId === changeId` 匹配已投影的任务前缀（如 `[T1]`），已存在的任务直接复用其 ID 而非重复创建。
  2. 记录 `handedOffTaskIds` 与 `handedOffAt` 回写到工作流记录与 `evidence.md`，保证多次调用严格幂等。

### [ADVISORY-1] 非 Git 普通目录与 Windows 长路径/锁文件兼容性

- **风险**：`git status` / `git rev-parse` 在普通目录工作区返回非零退出码，或在缺少 `git` 的环境下抛 `ENOENT`。
- **裁决与落地**：并行摸底探针中的 VCS 探针使用 `execFile` 带 3 秒超时与 `try/catch` 兜底；无 `.git` 目录时根本不启动 `git` 子进程，直接返回 `{isGitRepo: false, branch: null, dirtyCount: 0}`。

### [ADVISORY-2] 保持现有 `ReqLeadOrchestrator` 与单测零回归

- **风险**：现有 [`tests/unit/req-lead-consistency.verify.ts`](../tests/unit/req-lead-consistency.verify.ts) 直接实例化无参 `new ReqLeadOrchestrator()` 并调用同步 `startMeeting` / `submitHumanDecision`。
- **裁决与落地**：保留 `ReqLeadOrchestrator` 现有同步 API 与导出签名完全不变（仅补充 `evidence.md` 生成且确保不影响原有断言），新的持久化异步工作流（并行摸底 + `BotGroup` 评审 + 冻结防漂移 + 幂等投递）放在同域 `SpecWorkflowService` + `SpecWorkflowStore` 中，共用 `project-docs-workspace.ts` 与 `doc-consistency-gate.ts`。

## Sign-off

所有 `BLOCKING` 与 `ADVISORY` 项均已闭环吸收进设计文档，批准进入 `PR 2B-1` 编码实现。
