---
id: chg-mp-stash-grounding-prd
project: Magic-Pointer-x-Software-factory
type: prd
status: approved
version: 1.0.0
depends_on:
  - chg-mp-stash-grounding-proposal@1.0.0
updated_at: 2026-12-03T11:15:00Z
---

# 产品与交互契约：跨仓知识探底与条款溯源

## 1. 核心用户与系统路径
1. 用户在主对话提出 `T2/T3` 级复杂架构诉求时，`PM Bot` 自动并发派发仓库代码探针与 `Magic Pointer Stash` 知识探针。
2. 探针在 3 秒内返回高相关度卡片结构化摘要（每张卡片 <= 800 字，带精确行号锚点）。
3. 经异构审查与人类拍板定稿的规格条款，在右侧直接附带可点击证据溯源链接，点击即可在右侧文件面板预览原始片段。

## 2. 量化验收边界
- 探底阶段主对话新增上下文体积 <= 2,400 Tokens（较全文塞入压缩 >= 88%）。
- 上游 `Magic Pointer` 并发写入新剪藏卡片时，读取错误率 = 0%，上游目录新增文件数 = 0。
