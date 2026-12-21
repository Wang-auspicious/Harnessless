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

## 用户输入的来源和版本

项目对话的 ground 操作从本机会话中读取可见的人类原帖。宿主核对项目目录身份、仓库、会话、频道、消息与用户日志。模型传入的摘要不能替换正文。工作流 rawRequest 保存收到的第一版原文，userInput 追加每版消息定位、接收时间和内容摘要，后续版本只追加补充正文。工作流和冻结清单通过同一来源指纹绑定。原文留在本地工作流，不将整段聊天、凭据或私人数据复制进项目文件。

管家通过 status 获取版本目录，按 workflowId 和从 1 开始的 sourcePage 分页读取。PM、架构师、QA 和独立审校使用同一版本的来源行，引用 S版本.行号。连续长行按 Unicode 码点分块，保留换行和位置。输入超过 96,000 字节时拒绝本次绑定并报告 SOURCE_TOO_LARGE，拆分范围后重试。身份不符、原文被编辑或旧写入覆盖新版本时阻止发布。旧记录通过工作流绑定、项目身份、原帖与用户日志交叉查证。只能恢复到历史输入时显示历史差异或来源缺口，保留既有批准。

业务补充、撤回和明确取舍通过 revise 的 recordUserInput 读取当次人类原帖。原有记录只追加，后续决策只替代对应范围。普通进度指令、工具确认和 Agent 建议不能充当业务批准。当前仍冻结时须先通过原正式变更流程。每次输入变化要求核对规格批准与受影响计划，签字和运行权限仍独立检查。

### 从来源行到实际证据

PM 在现有 prd.md 内维护唯一的 `source-map` 代码块，每行写来源行、已登记的 REQ、情态与规范化陈述。例如 `S1.2 REQ-01 must:interaction 关闭前保留待保存内容`。同一来源可对应多条义务。跨需求的共同约束按每个登记的 REQ 分别校验和追溯。同一行内逗号分隔的 REQ 与分行登记等价。情态包括 must、prohibit、should、may。使用 context 说明非需求行，用 replaced 或 excluded 引用后续用户的明确决定及受影响范围，冲突用 conflict 阻止批准。保留近似词、数字、条件、操作顺序和禁止语义，不把举例改成硬指标。仅记录规范化业务内容和位置，原文由宿主单独绑定。

宿主按原文版本、行号和行内次序分配 U 标识并记录原文起止偏移。修订时保持行内次序，追加新义务。每个标识只在所绑定的来源和有效集合指纹下有效。PRD 正文、模块规格、任务及卡片继续复用 REQ。实现卡可以承接多个细项，同一需求可以分配到多卡。QA 在 test.md 原有 acceptance-plan 中为每个条件指定 taskId、requirementId 与 sourceIds。来源行表示其在同一 REQ 下的全部义务，单项引用使用 U 标识。每条必须或禁止的义务都应落在可运行的必要检查上。宿主验证引用和覆盖，QA 与独立审校判断测试能否证明业务语义。

冻结前只检查计划。evidence.md 中的关系表由现有登记、任务依赖和验收计划生成，输入覆盖率的分母是所有非空来源行。行已处理、原子项已映射、计划可执行、实际执行、实际通过、独立签收分别判定。Phase 3 使用同一冻结清单、候选修订、树、套件摘要和实际测试报告，在验收卡中生成最新证据视图。过期结果保留历史，不抵扣本次验证。没有单独可编辑的追溯副本。

正式任务行的 `owner:core-builder` 仅指定实现者和写入范围。独立验收职责在同一行用 `verifier:qa-visual-verifier` 标注，由 `test.md` 定义方法。任务卡中的结构化职责随清单同步，作者补写的检查步骤仍由作者维护。未标注验收者的历史行继续使用原有宿主路由。文档字段不授予执行权限，宿主仍按独立身份、会话、候选和证据核验两份签收回执。

### 新项目的测试执行约束

在空 Git 项目选择 Node、需要人工签批且尚未批准 Task + Test 时，架构师初次编排和后续修订均按冻结执行器核对任务。首卡负责唯一的 `package.json`（如需），声明所有脚本和首个真实检查。其余卡依赖初始化。编程卡必须包括工程交付物，验收文件应由同一文件范围内的命令覆盖。当前宿主支持 `node --test tests/name.test.mjs` 和 `npx playwright test tests/name.spec.mjs` 等受限命令。纯文档卡可沿依赖链复用已声明的命令。本地构建及检查脚本组合仍适用于本地任务，进入正式流程时须由相应测试验证产物。

任务范围或命令不兼容时，先向架构师返回受影响的任务和约束，再同步任务卡。QA 在 test.md 内保留唯一的 `acceptance-plan` JSON 块，给出准确的引导命令，逐一绑定受管测试文件、框架和断言。计划登记和第二阶段评审重用同一检查。旧快照只用于核对既有摘要与增量范围，当前修订须通过当前校验。经独立审校参与且有回执的阻断，可让 QA 修订明确受争议的未批准条件，要求相同来源、同一任务和需求、保留强制义务，并由后续独立复核决定是否关闭。批准或冻结后的变更沿用正式变更机制。

宿主识别可往返解析的草稿时，只让架构师提交需要修订的任务行，保留原编号、依赖、检查点、需求和未改动行。对于已登记且与磁盘内容指纹相同的简单 Node / Playwright 计划，QA 提交叙述、争议条件、附加义务及完整套件映射。宿主按原有标题和来源校验，渲染单一计划并交回同一个编译器。下游集成测试承接原卡的验收项时须同时依赖原卡、满足同一需求和文件归属。宿主不推断测试场景或填造证据。
