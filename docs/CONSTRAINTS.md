---
id: sf-constraints
project: Software-factory
type: constraints
status: active
version: 1.3.0
updated_at: 2026-12-03T11:40:00Z
---

# 项目常驻工程红线 (CONSTRAINTS.md)

1. **单一对话控制面**：人类日常仅与顶层 `Chief Bot` 交互；需要人工拍板的分歧与审批直接内联渲染在主对话流，`Inbox` 仅沉淀离线未读与历史已决归档。
2. **写权限物理隔离**：执行业务编码的 `Task Worker` 对 `docs/changes/*/test.md`、`verify/` 及回环接收器目录物理只读，越权修改直接返回 `POLICY_DENIED`。
3. **禁止玩具分支与空壳 Mock**：新建分支统一使用 `feature/` 或 `fix/` 前缀，禁止使用 `codex/` 前缀；真实验收严禁以 `vi.mock` 替代数据库事务或本地网络协议栈。
4. **跨仓零侵入挂载**：读取外部关联项目（如 `D:\Desktop\Magic Pointer` 与 `D:\MagicPointerData\stash`）时严格只读，派生缓存与索引仅允许写入本工作区自有数据目录。
5. **Windows 进程树零残留**：所有验证子进程、无头 Chromium 实例与临时回环服务必须绑定超时与进程树回收，退出后不得遗留端口占用或 SQLite `-wal` 死锁句柄。
