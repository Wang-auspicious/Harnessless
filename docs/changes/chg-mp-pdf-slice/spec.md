---
id: chg-mp-pdf-slice-spec
project: Magic-Pointer
type: spec
status: approved
version: 1.1.0
depends_on:
  - chg-mp-pdf-slice-prd@1.0.0
updated_at: 2026-12-03T12:12:00Z
---

# 技术规格：PDF跨页批注切片引擎 (v1.1)

## [ADDED] REQ-PDF-01 · 跨页字符流与页眉页脚剥离状态机
- 依据页面上下 6% 重复文本特征剥离页眉页脚后合并跨页 Range。

## [ADDED] REQ-PDF-02 · 原子分片写入与幂等同步头
- 写入分片后携带 `X-Idempotency-Key: <cardId>:<rev>` 投递本地同步通道，5xx 指数退避重试 3 次。
