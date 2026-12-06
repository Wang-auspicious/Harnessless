# Spec Artifacts

目标项目的规格文件树是贯穿三阶段的唯一控制面。所有模板、字段校验与拆分规则由写入层原生执行，不依赖人工反复提醒。

![Modular Artifact Spine](../../assets/artifact-spine.jpg)

## Layout

```text
<project>/docs/                          # 默认规格根目录，老仓库可按配置映射
├─ CONSTRAINTS.md                        # 工程红线与技术栈约束（每次启动注入）
├─ CONTEXT.md                            # 极简指针地图与构建/测试入口（归档刷新）
├─ DECISIONS.md                          # 只追加的 ADR 拍板账本
├─ HANDOFF.md                            # 压缩与跨会话恢复单（系统自动维护）
├─ changes/<change-id>/                  # 短生命周期活跃变更包
│  ├─ proposal.md                        # Why / What Changes / Capabilities / Non-Goals
│  ├─ prd.md                             # EARS 需求 + 正常/异常 Scenario + 非功能边界
│  ├─ design.md                          # 技术上下文、备选淘汰、PoC 评分、回滚计划（T2/T3）
│  ├─ specs/<capability>/spec.md         # 按能力拆分的 Delta Spec
│  ├─ tasks.md                           # 层级任务清单（直驱多波次 DAG）
│  ├─ test.md                            # 黑盒验收环境与探针矩阵（编码 Worker 只读）
│  └─ evidence.md                        # 冻结指纹与实机验收证据索引
├─ specs/<capability>/spec.md            # 结项合入后的长期领域主规格库
└─ archive/<date>-<change-id>/           # 已归档变更包（默认折叠）
```

## Frontmatter

`changes/<change-id>/` 下每份文档顶部强制带 8 字段 YAML 头，写入前确定性校验，缺项或非法枚举直接拒写。

```yaml
---
id: chg-pdf-slice-prd
project: Magic-Pointer
description: Cross-page PDF annotation slicing requirements
type: prd
version: 1.0.0
status: approved
depends_on:
  - proposal@1.0.0
updated_at: 2026-12-05T20:15:00Z
---
```

- `type`：`proposal`、`prd`、`design`、`spec`、`tasks`、`test`、`evidence`、`constraints`、`context`、`decisions`、`handoff`。
- `status`：`draft`、`in_review`、`approved`、`frozen`、`stale`、`archived`。
- 版本语义：`Patch` 只修措辞不改行为；`Minor` 增改局部 `REQ-ID`；`Major` 改范围或破契约。

## Templates

### 1. `proposal.md`

```markdown
# Proposal: <Change Title>

## Why
<解决什么具体问题，为什么现在做，附代码或业务依据>

## What Changes
<总体技术与行为变更摘要>

## Capabilities
### New Capabilities
- `<capability-slug>`: <职责边界>
### Modified Capabilities
- `<existing-capability-slug>`: <变更点>

## Non-Goals
- <本期明确不做的事项>
```

### 2. `prd.md`

严禁两行空壳和口语化小标题。每条需求必须具备 `REQ-ID`、EARS 规范句与覆盖正常/异常路径的 `GIVEN / WHEN / THEN` 场景。

```markdown
# PRD: <Feature Name>

## Problem & Users
- Target users: <受众与场景>
- Success metric: <量化指标>

## Functional Requirements

### REQ-PDF-01: Cross-Page Highlight Merge
When the user selects continuous text across two PDF pages and creates an annotation,
the slicing engine SHALL merge the selection into one semantic card within 200ms
and preserve an ordered bounding-box array for both pages.

#### Scenario: Continuous paragraph spans page N and page N+1
- **GIVEN** a two-page PDF loaded with selectable text layers
- **WHEN** the user drags a selection from page 1 bottom to page 2 top
- **THEN** the engine SHALL emit 1 card with both page rects in reading order
- **AND** repeated header/footer tokens SHALL be stripped

#### Scenario: Selection crosses a scanned page without text layer
- **GIVEN** page 2 has no extractable text stream
- **WHEN** the user drags across page 1 onto page 2
- **THEN** the engine SHALL keep page 1 text and attach a page-2 image anchor without crashing

## Non-Functional Bounds
| Dimension | Hard Bound |
| --- | --- |
| Latency | Single cross-page merge <= 200ms (p95) |
| Data Safety | Temp-file write + atomic rename; 0% partial read |

## Out of Scope
- OCR on scanned PDFs without embedded text layer
```

### 3. `specs/<capability>/spec.md`

按能力自然拆分，单文件短小精悍，绝不堆出万字单体文档。每条必带 `## ADDED / MODIFIED / REMOVED Requirements`、`### Requirement:`（强制 `MUST` / `SHALL`）与 `#### Scenario:`。

```markdown
# Delta: pdf-cross-page-slicing

## ADDED Requirements

### Requirement: Atomic Stash Markdown Export
The exporter SHALL write slice cards to a sibling `.tmp` file and atomically rename into the target shard.

#### Scenario: Concurrent reader opens shard during export
- **GIVEN** an external indexer polls the Stash directory every 100ms
- **WHEN** the exporter saves a new card
- **THEN** the reader SHALL see either the complete old file or the complete new file

## MODIFIED Requirements

### Requirement: Page Header Deduplication
The normalizer SHALL strip repeated text within the top and bottom 6% viewport band. (Previously: fixed 40px.)

## REMOVED Requirements

### Requirement: Legacy Single-Page Rect String
**Reason**: Cannot represent multi-page boxes without lossy truncation.
**Migration**: Auto-wrap legacy single rect into a 1-element `rects[]` array on read.
```

### 4. `tasks.md`

每条一行、20 到 35 字，隐藏 HTML 注释直接驱动多波次执行图、文件域租约与检查点，UI 直接投影此文件，不额外发明占位废话。

```markdown
<!-- stage: P1 | name: Viewport Parser | gate: inner-loop -->
- [ ] **1.1** 解析 PDF 视口变换矩阵并输出归一化坐标 <!-- id:1.1 parent:- deps:- owner:core-builder scope:src/pdf/viewport.ts req:REQ-PDF-01 cp:cp-1.1 -->
- [ ] **1.2** 定义跨页选区锚点序列化契约 <!-- id:1.2 parent:- deps:1.1 owner:core-builder scope:src/pdf/anchor.ts req:REQ-PDF-02 cp:cp-1.2 -->
```

## EARS examples

| Pattern | Bad (口语模糊) | Good (EARS 规范) |
| --- | --- | --- |
| 常驻 `The X shall...` | “导出不能写坏。” | `[REQ-PDF-01]` 导出器写入分片时**必须**先写 `.tmp` 再原子 `rename`，并发读错率为 `0%`。 |
| 事件 `When..., X shall...` | “跨页划词合并一下。” | `[REQ-PDF-02]` **当**用户跨页划词并批注时，引擎**必须**在 `200ms` 内合并为单卡片并保留双页坐标。 |
| 状态 `While..., X shall...` | “冻结后别乱改。” | `[REQ-GATE-03]` **当**变更包处于 `frozen` 期间，派发器启动线程前**必须**校验全文件 SHA-256。 |
| 异常 `If..., then X shall...` | “失败了优雅重试。” | `[REQ-MSG-04]` **如果** Webhook 返回 `503`，**则**发送器**必须**指数退避最多重试 `3` 次并在耗尽后记为 `failed`。 |
| 条件 `Where..., X shall...` | “没 Git 也得能跑。” | `[REQ-WS-05]` **在**目录含 `.git` 时分配隔离 worktree；无 `.git` 时自动降级为目录写锁。 |

## Compaction

验收全绿合入后，系统原子执行：将 `changes/<id>/specs/<cap>/spec.md` 合入长期 `docs/specs/<cap>/spec.md`，刷新 `CONTEXT.md`，将变更包文档标为 `archived` 并移入 `docs/archive/<date>-<id>/`。
