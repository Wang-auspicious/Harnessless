---
id: chg-thread-archive-wal-prd
project: Software-factory
type: prd
status: approved
version: 1.1.0
depends_on:
  - chg-thread-archive-wal-proposal@1.0.0
updated_at: 2026-12-03T10:05:00Z
---

# 产品需求契约：零断链文件回溯与 VS Code 级源码阅读

1. **历史线程零 404 回溯**：无论目标线程处于活跃工作树、已合并回收工作树，还是未提交归档态，点击对话内任意文件路径与行号（如 `src/server/v4-routes.ts#L120-L145`），右侧文件面板均须打开对应时刻的准确内容并滚动高亮目标行。
2. **大媒体与二进制安全边界**：支持图片、音视频 HTTP `206 Partial Content` 流式拖动预览（上限 512MB），二进制与超大文本明确分级提示，绝不拖垮渲染进程。
