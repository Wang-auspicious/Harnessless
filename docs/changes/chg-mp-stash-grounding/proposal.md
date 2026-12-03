---
id: chg-mp-stash-grounding-proposal
project: Magic-Pointer-x-Software-factory
type: proposal
tier: T3
status: approved
version: 1.0.0
updated_at: 2026-12-03T11:10:00Z
---

# 立项提案：Magic Pointer 本地知识库跨仓驱动需求探底 (T3)

## 1. 问题与动机
我们在 `Magic Pointer` 中沉淀了大量真实工程复盘与前沿 Agent 系统拆解（如 Claude Science、Jev Loop、RSI 验证链），但 `Software-factory` 的 `PM Bot` 在分析复杂需求时无法按主题检索这些本地一手卡片，导致方案缺少既有研究支撑。

## 2. 爆炸半径分级：T3（跨仓库契约对齐）
- 触及仓库 1：`D:\Desktop\Magic Pointer`（Stash 索引导出结构与同步写入原子性确认）
- 触及仓库 2：`d:\Desktop\Courses_27\SE\Software-factory`（只读探底探针、引用断链门禁与规格溯源批注）

## 3. 明确不做清单 (Non-Goals)
- 不做双端实时云同步服务；
- 不在 `D:\MagicPointerData` 内建立共享可写 SQLite 数据库；
- 不将全量万字长文直接灌入 `Chief Bot` 主对话上下文。
