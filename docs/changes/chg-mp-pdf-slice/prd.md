---
id: chg-mp-pdf-slice-prd
project: Magic-Pointer
type: prd
status: approved
version: 1.0.0
depends_on:
  - chg-mp-pdf-slice-proposal@1.0.0
updated_at: 2026-12-03T12:05:00Z
---

# 产品契约：PDF跨页批注切片引擎

1. 跨页连续段落高亮自动合并为单一语义卡片，保留双页坐标包围盒数组。
2. 卡片导出为 Stash 分片 Markdown 时采用「临时文件写入 + 原子 rename」，并发读取错误率 = 0%。
