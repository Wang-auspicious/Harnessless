---
id: chg-mp-stash-grounding-spec
project: Magic-Pointer-x-Software-factory
type: spec
status: approved
version: 1.1.0
depends_on:
  - chg-mp-stash-grounding-prd@1.0.0
  - sf-decisions@1.4.0
updated_at: 2026-12-03T11:22:00Z
---

# 增量技术规格：Stash 只读探底探针与断链门禁 (v1.1)

## [ADDED] REQ-MP-01 · 只读分片索引与退避快照读取
- 探针仅以只读文件描述符读取 `D:\MagicPointerData\stash\index.json`；若遭遇 `Magic Pointer` 桌面端原子替换窗口引发 `SyntaxError` 或 `ENOENT`，执行 `60ms -> 120ms` 两次退避重读。
- *对质溯源*：经 Codex 零历史审查修正，废除了 v1.0 草案中跨仓共用 SQLite WAL 索引的设计（见 `DECISIONS.md#ADR-09`）。

## [ADDED] REQ-MP-02 · 派生缓存本地化与增量失效
- 关键词倒排缓存落盘于本工作区自有 `harnessless.sqlite`，以 `(stash_entry_id, file_mtime_ms, byte_size)` 作为缓存键，文件未变时 0 I/O 命中。

## [ADDED] REQ-MP-03 · 引用锚点真实性门禁
- `doc-consistency-gate.ts` 扫描规格正文中的全部 `file:///` 链接与 `#L起-L止` 行号范围，越界或文件缺失直接阻断流转至 `tasks.md`。
