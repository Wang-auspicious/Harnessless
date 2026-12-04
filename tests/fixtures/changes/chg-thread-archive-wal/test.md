---
id: chg-thread-archive-wal-test
project: Software-factory
type: test
status: approved
version: 1.2.0
write_policy: verifier-only
depends_on:
  - chg-thread-archive-wal-spec@1.2.0
updated_at: 2026-12-03T10:50:00Z
---

# 真实运行环境验收契约 (Hermetic Git & HTTP Stream Testbed)

## 1. 隔离部署拓扑
- 临时仓库夹具：初始化真实 Git 仓库并创建独立 Worker Worktree，提交修改后**物理删除该 Worktree 目录**以复现真实回收场景
- HTTP 服务实例：拉起 `ForgeRuntime` 监听动态空闲端口 `{{FREE_PORT}}`

## 2. 黑盒探针矩阵
| 关联需求 | 探针编号 | 真实触发动作 | 客观外部断言 |
| :--- | :--- | :--- | :--- |
| REQ-FS-01 | PROBE-01 | Worktree 物理删除后请求 `GET /api/v4/workspace/preview?threadId=...` | 返回 HTTP 200 且源码内容与历史 Commit 完全一致 |
| REQ-FS-01 | PROBE-02 | 注入路径穿越请求 `../../.git/config` 与外部符号链接 | 100% 返回 HTTP 404，零宿主机敏感文件泄露 |
| REQ-FS-02 | PROBE-03 | 请求大于 16MB 的历史 Commit 媒体对象（v1.2 新增探针） | 流式管道平稳返回完整字节流，内存峰值增量 < 32MB |
