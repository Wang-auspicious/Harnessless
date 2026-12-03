---
id: chg-mp-stash-grounding-test
project: Magic-Pointer-x-Software-factory
type: test
status: approved
version: 1.1.0
write_policy: verifier-only
depends_on:
  - chg-mp-stash-grounding-spec@1.1.0
updated_at: 2026-12-03T11:25:00Z
---

# 真实运行环境验收契约 (Write-Isolated Testbed)

## 1. 隔离部署拓扑 (Hermetic Runtime Topology)
- 临时上游沙箱：`.verify-tmp/mp-stash-fixture/`（克隆真实分片结构与 50 篇 Markdown 样本，挂载目录快照哈希守卫）
- 并发干扰源：启动独立写进程以 20Hz 频率模拟 `Magic Pointer` 原子写入与重命名 `index.json`
- 权限锁：编码 Worker 对本文件及 `verify/` 写操作返回 `POLICY_DENIED`

## 2. 黑盒探针矩阵 (Black-Box Probes)
| 关联需求 | 探针编号 | 真实触发动作 | 客观外部断言 |
| :--- | :--- | :--- | :--- |
| REQ-MP-01 | PROBE-01 | 在 20Hz 并发写干扰下连续发起 40 次跨仓探底检索 | 40/40 次全部返回合法结构化快照，0 次 JSON 截断崩溃 |
| REQ-MP-02 | PROBE-02 | 比对验收前后上游沙箱目录树快照与 inode 时间戳 | 上游目录新增文件数 = 0，被读文件修改时间零变动 |
| REQ-MP-03 | PROBE-03 | 注入一条虚构行号引用 `#L9999-L10020` 送入一致性门禁 | 门禁在 12ms 内精准返回 `BROKEN_LINE_ANCHOR` 并阻断派工 |
