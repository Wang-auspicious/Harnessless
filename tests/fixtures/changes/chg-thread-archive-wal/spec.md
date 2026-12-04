---
id: chg-thread-archive-wal-spec
project: Software-factory
type: spec
status: approved
version: 1.2.0
depends_on:
  - chg-thread-archive-wal-prd@1.1.0
  - sf-decisions@1.4.0
updated_at: 2026-12-03T10:48:00Z
---

# 增量技术规格：三级作用域解析与 Git 流式管道 (v1.2 · 含中途变更记录)

## [ADDED] REQ-FS-01 · 三级文件作用域回退链
- 优先级 1：归档快照包 `archivedThreadFileScope`（针对未提交草稿线程，遵循 `ADR-08`）。
- 优先级 2：存活工作树 `realpath(candidateRoot)`（校验防目录穿越，阻断 `..` 与 `.git`）。
- 优先级 3：工作树已清理时，从 `chief_thread_events` 逆序提取已通过门禁的 `commitSha`，验证 `git merge-base --is-ancestor base_commit sha` 后直接读取 Git Commit Tree。

## [MODIFIED] REQ-FS-02 · Git 历史对象流式传输（v1.1 -> v1.2 自底向上变更）
- ~~[v1.1 旧条款] 统一通过 `execFile('git', ['show', sha + ':' + path])` 读取历史文件内容返回前端。~~
- **[v1.2 现行条款]**：文本预览限额 50MB；媒体资产采用 `spawn('git', ['cat-file', 'blob', ...])` 配合 Node `pipeline()` 流式直出 `ServerResponse`，上限提升至 512MB，消除 `execFile` 8MB `maxBuffer` 溢出崩溃（由 `T1` Worker 实测撞墙触发 `escalate_spec_obstruction` 修订）。

## [ADDED] REQ-FS-03 · 虚拟滚动与百行分块语法着色
- 前端 `WorkspaceFileBrowser` 每 128 行建立偏移索引，仅对视口可见区调用 Oniguruma WASM 语法着色，超 1,000 字符单行自动跳过分词防卡死。
