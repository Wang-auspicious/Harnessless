---
id: spec-stash-grounding-contract
project: Magic-Pointer-x-Software-factory
type: canonical-spec
status: active
version: 1.0.0
depends_on:
  - sf-constraints@1.3.0
  - sf-decisions@1.4.0
updated_at: 2026-12-03T11:42:00Z
---

# 跨仓共享规格：Magic Pointer Stash 零侵入探底契约

## 1. 适用范围与读写边界
- 上游数据源：`D:\MagicPointerData\stash\index.json` 及按月分片 Markdown 正文。
- 物理权限：`Software-factory` 仅持有 `O_RDONLY` 读取权限（遵循 `ADR-09`），严禁在上游目录创建 `.lock`、`.sqlite` 或临时文件。

## 2. 核心契约条款
- **[REQ-MP-01] 原子快照读取**：读取 `index.json` 时校验字节长度与 JSON 闭合完整性；若遇上游重命名窗口导致解析失败，在 120ms 退避后重试最多 2 次。
- **[REQ-MP-02] 行号级证据锚定**：返回给 `PM Bot` 的每条文献或架构卡片摘要必须携带精确本地路径与起止行号（`file:///D:/MagicPointerData/stash/...#L10-L28`），单条快照上限 800 字。
- **[REQ-MP-03] 断链硬拦截**：写入 `proposal.md` 或 `spec.md` 前由 `ConsistencyGate` 校验所有外部引用路径在磁盘真实存在，失配即阻断签发。
