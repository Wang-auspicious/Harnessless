---
id: sf-decisions
project: Software-factory
type: decisions
status: active
version: 1.4.0
depends_on:
  - sf-constraints@1.3.0
updated_at: 2026-12-03T11:40:00Z
---

# 不可变架构决策账本 (DECISIONS.md · ADR)

## ADR-07 · 审批流采用「主对话内联处理 + Inbox 异步归档」双态同源模型
- **状态**：Accepted（2026-12-03）
- **背景**：旧版将同一条审批在主对话、`Inbox`、`Tasks` 三处重复平铺且包含大段未渲染 Markdown，审阅噪音极高。
- **决策**：在线监督时直接在 `Chief Bot` 主对话内联卡片一键拍板，事务同步将 `v4_inbox_items.resolved` 置为 `1` 并归入「已处理」；离线十小时归来时仅需查看 `Inbox · 待拍板` 队列。
- **放弃方案**：完全删除 `Inbox`（会导致长周期无人值守后的未读阻塞项缺少集中清点视图）。

## ADR-08 · 已清理工作树的历史线程文件预览采用 Git Commit Tree 无盘回溯 + 增量源码归档
- **状态**：Accepted（2026-12-03，由 `chg-thread-archive-wal` 异构审查触发）
- **背景**：Worker 线程完工回收 Git Worktree 后，点击历史对话中的文件回执（`ConversationFileReceipts`）若直接读 `worktreePath` 会触发 404；若为每个线程完整复制仓库副本则磁盘膨胀 20 倍。
- **决策**：已产生验证 Commit 的线程直接校对 `git merge-base --is-ancestor` 后通过 `git cat-file` 流式读取历史快照；未提交的草稿修改仅将增量文件写入 `thread-file-sources/` 只读快照包。
- **放弃方案**：永久保留全部 Worker Worktree 目录（实测 30 个并发线程即占用 >12GB 磁盘与大量文件监听句柄）。

## ADR-09 · Magic Pointer 知识库跨仓接入采用零侵入只读快照协议
- **状态**：Accepted（2026-12-03，由 `chg-mp-stash-grounding` `T3` 跨仓评审拍板）
- **背景**：`Software-factory` 的 `PM Bot` 需要检索 `D:\MagicPointerData\stash` 中的方法论与文献卡片辅助需求探底，但 `Magic Pointer` 桌面端同步器会并发重写 `stash/index.json`。
- **决策**：`Software-factory` 对 `D:\MagicPointerData\stash` 严格只读访问（读取原子快照并校验文件 `mtime + size`），倒排检索缓存独立存储于本应用 `forgeops.sqlite`，禁止向 `stash/` 写入任何临时锁或索引文件。
- **放弃方案**：双端共享同一个位于 `D:\MagicPointerData` 的读写 SQLite 索引库（存在跨进程 Electron Node 版本 ABI 与 WAL 锁争用风险）。
