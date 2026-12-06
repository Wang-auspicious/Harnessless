# Change and Consistency

并发开发中需求变动与底层遇阻是常态。系统通过**单写者 CAS + 自愈优先的三层一致性检验 + 局部失效**维持全项目文档严格同步，同时绝不因局部失步导致全量停机。

![Concurrent Change Control](../../assets/concurrent-change-invalidation.jpg)

## Triggers

1. **Top-down.** 人类在对话里改需求，或直接编辑 `prd.md`、`spec.md` 保存。
2. **Bottom-up (`Spec Obstruction Escalation`).** 编码 Worker 撞上真实代码约束或第三方接口限制，发现原规格跑不通。Worker 严禁私改规格或写静默绕过补丁，必须挂起当前任务并提交结构化提案。

```json
{
  "kind": "PatchProposal",
  "reqId": "REQ-03",
  "expectedVersion": "1.1.0",
  "evidence": "src/server/workspace-browser.ts:50",
  "conflict": "git execFile maxBuffer overflows on files > 8MB",
  "proposedFix": "Stream via git cat-file --batch up to 512MB"
}
```

## Single-writer CAS

- 同一项目的所有规格改动进入按 `projectRoot` 串行化的提交队列，由唯一合法写者 `PM Bot`（或人类）合入。
- 每条 `PatchProposal` 携带 `expectedVersion`。若文档已被另一线程抢先升版，CAS 立即返回 `VERSION_CONFLICT`，要求基于最新版本重新核对后再提交，消除静默覆盖。
- 修改只按 `REQ-ID` 或章节锚点做条款级补丁，写入守卫拦截未授权删减与省略占位注释。

## Self-healing consistency gate

每次文档升版、任务派发前、以及冻结与合入前运行三层检验。原则是**自愈优先、局部隔离、绝不全量停机**。

### Auto-heal first (max 2 attempts)

- 遇到上游升版造成的 `STALE_DEPENDENCY`、缺少 Frontmatter 字段、新加 `REQ-ID` 未补齐 `tasks.md`/`test.md` 映射、或合法编辑导致的冻结指纹过期，系统自动唤醒 `PM Bot` 同步受影响的下游文档并重跑门禁，全程不打扰人类。
- 仅当 2 轮自动修复未收敛，或遇到不可自动裁决的硬冲突（两条并行线程对同一接口做出矛盾修改、触发 `VETO`、或删除正在运行的核心需求），才**仅暂停冲突涉及的 `REQ` 与对应 Thread**，推送 30 秒决策卡。无关并行线程照常全速运行。

### Three tiers

- **Tier A (Intra-change, 0-token, < 20ms).** 校验 Frontmatter 8 字段、`depends_on` 版本血缘 DAG、`REQ ↔ Task ↔ Test` 双向追踪、任务图无环、禁止模糊修饰词、以及冻结态 SHA-256 指纹。
- **Tier B (Project-wide, 0-token, < 50ms).** 扫描同项目所有活跃 `changes/*`，检测跨并行线程的模块/接口/`REQ-ID` 冲突；校验 `[MODIFIED]`/`[REMOVED]` 目标在 `docs/specs/` 真实存在且不违背 `CONSTRAINTS.md` 与现役 ADR；Windows 路径小写归一化防重。
- **Tier C (Semantic diff, diff-only LLM).** 仅在 `Minor`/`Major` 变更时触发，只把本次 `git diff` 片段与关联条款喂给冷读检查器，抓取隐性语义打架。

## Incremental invalidation

当 `prd.md` 仅修改 `REQ-03`（`1.1.0 -> 1.2.0`）时，门禁算出最小受影响子图：

- **Early cutoff.** 绑定 `REQ-01` 与 `REQ-02` 的并行线程保持绿灯全速运行。
- **Scoped pause & resume.** 仅绑定 `REQ-03` 的线程切入 `PAUSED_ON_SPEC` 并级联中止其 Sub-Agent；自愈同步 `spec`/`tasks`/`test` 至 `1.2.0` 后，从最近检查点注入增量 diff 自动恢复。
- **Scope cut.** `REQ-03` 标为 `[REMOVED]` 时立即中止对应线程并回收其临时 worktree。
