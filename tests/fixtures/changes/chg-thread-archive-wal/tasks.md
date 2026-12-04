---
id: chg-thread-archive-wal-tasks
project: Software-factory
type: tasks
status: completed
version: 1.2.0
depends_on:
  - chg-thread-archive-wal-spec@1.2.0
updated_at: 2026-12-03T10:55:00Z
---

# 任务分解与局部重路由记录 (tasks.md)

- [x] **T1 · 实现三级作用域解析与 Git Blob 流式管道 (含 v1.2 检查点重跑)** <!-- id:T1 req:REQ-FS-01,REQ-FS-02 role:core-builder scope:src/server/workspace-browser.ts,src/server/archived-thread-files.ts -->
- [x] **T2 · 实现虚拟滚动源码视图、文件树拖拽与 Markdown 预览切换 (v1.2 变更期间保留绿灯)** <!-- id:T2 req:REQ-FS-03 role:core-builder scope:renderer/src/components/v4/WorkspaceFileBrowser.tsx -->
- [x] **T3 · 归档工作树清理后文件回执端到端黑盒验证** <!-- id:T3 req:REQ-FS-01,REQ-FS-02,REQ-FS-03 depends:T1,T2 role:qa-visual-verifier scope:verify/thread-file-links.verify.ts -->
