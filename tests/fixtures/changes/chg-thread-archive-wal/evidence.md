---
id: chg-thread-archive-wal-evidence
project: Software-factory
type: evidence
status: verified
version: 1.2.0
signed_by: deterministic-e2e-verifier
depends_on:
  - chg-thread-archive-wal-test@1.2.0
updated_at: 2026-12-03T11:14:00Z
---

# 密封沙箱实测签发回执 (evidence.md)

- **关联验证脚本**：`verify/thread-file-links.verify.ts` + `verify/workspace-syntax.verify.ts`
- **探针实测结果**：**3 / 3 全绿通过**
  - `PROBE-01`：物理移除 Worker Worktree 后，凭 `chief_thread_events` 中的验证 `commitSha` 成功回溯历史源码与目录树。
  - `PROBE-02`：路径穿越、`.git` 访问与跨仓软链逃逸全部返回 `404 NOT_FOUND`。
  - `PROBE-03`：`git cat-file` 流式输出替代 `execFile` 缓冲池后，>16MB 资产无溢出通过。
