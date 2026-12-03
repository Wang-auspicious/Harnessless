---
id: chg-mp-stash-grounding-evidence
project: Magic-Pointer-x-Software-factory
type: evidence
status: verified
version: 1.1.0
signed_by: deterministic-e2e-verifier
depends_on:
  - chg-mp-stash-grounding-test@1.1.0
updated_at: 2026-12-03T11:36:00Z
---

# 密封沙箱实测签发回执 (evidence.md)

- **基线提交**：`c4e694e` (`fix/chat-message-actions`)
- **执行环境**：Windows NT 10.0 · Node v24.13.1 · 隔离临时工作树 `.verify-tmp/mp-stash-fixture`
- **探针实测结果**：**3 / 3 全绿通过（总耗时 1.84s）**
  - `PROBE-01`：40 次并发检索 100% 成功，触发退避重读 3 次均在 60ms 内恢复，单次平均延迟 `18.4ms`。
  - `PROBE-02`：上游目录树 SHA-256 前后完全一致（`0` 派生文件泄漏，符合 `ADR-09`）。
  - `PROBE-03`：越界行号注入被 `ConsistencyGate` 100% 拦截，退出码符合预期。
