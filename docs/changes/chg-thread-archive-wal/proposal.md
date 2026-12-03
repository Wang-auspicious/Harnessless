---
id: chg-thread-archive-wal-proposal
project: Software-factory
type: proposal
tier: T2
status: approved
version: 1.0.0
updated_at: 2026-12-03T09:50:00Z
---

# 立项提案：历史归档线程源码快照回溯与大文件流式预览 (T2)

## 1. 背景与真实痛点
在工作台多线程并行开发后，已结项 Worker 的临时 Git Worktree 会被回收。此前用户点击历史对话中的文件修改胶囊（`ConversationFileReceipts`）时，右侧面板直接按旧磁盘路径读取导致大量 `404 NOT_FOUND`，且读取视频/PDF/大日志时存在进程缓冲溢出风险。

## 2. 爆炸半径：T2（跨存储层、Git 对象库、HTTP Range 流与前端高亮器）
- 触及模块：`src/server/workspace-browser.ts`、`src/server/archived-thread-files.ts`、`renderer/src/components/v4/WorkspaceFileBrowser.tsx`、`verify/thread-file-links.verify.ts`。
