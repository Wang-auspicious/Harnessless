---
id: chg-mp-stash-grounding-tasks
project: Magic-Pointer-x-Software-factory
type: tasks
status: completed
version: 1.1.0
depends_on:
  - chg-mp-stash-grounding-spec@1.1.0
updated_at: 2026-12-03T11:30:00Z
---

# 任务分解与写域分配 (tasks.md)

- [x] **T1 · Magic Pointer 索引快照契约核验** <!-- id:T1 req:REQ-MP-01 role:project-pm-mp scope:D:/MagicPointerData/stash/index.json(read-only) -->
- [x] **T2 · 实现只读 Stash Grounding 探针与退避重试** <!-- id:T2 req:REQ-MP-01,REQ-MP-02 depends:T1 role:core-builder scope:src/engines/req-lead-orchestrator.ts -->
- [x] **T3 · 接入行号锚点真实性校验门禁** <!-- id:T3 req:REQ-MP-03 depends:T2 role:core-builder scope:src/engines/doc-consistency-gate.ts -->
- [x] **T4 · 跨仓并发写入与零侵入黑盒验收** <!-- id:T4 req:REQ-MP-01,REQ-MP-02,REQ-MP-03 depends:T2,T3 role:qa-visual-verifier scope:verify/ -->
