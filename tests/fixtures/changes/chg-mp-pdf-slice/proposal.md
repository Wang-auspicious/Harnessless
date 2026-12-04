---
id: chg-mp-pdf-slice-proposal
project: Magic-Pointer
type: proposal
tier: T3
status: approved
version: 1.0.0
updated_at: 2026-12-03T12:00:00Z
---

# 立项提案：PDF跨页批注切片引擎 (Magic Pointer)

## 1. 核心问题
长篇学术 PDF 跨页高亮与公式选区在页眉页脚穿插时会断裂为两条孤立记录，且直接重写本地 Stash 全量索引存在并发截断风险。

## 2. 目标与不做边界
- 实现跨页选区几何拼接、原子分片落盘与本地 Webhook 回环黑盒验证；
- 不依赖云端 OCR，全部在本地进程内完成。
