---
name: harnessless-architecture
description: >-
  Complete system architecture for Harnessless. Connects cross-cutting
  foundations (Environment, Bot Model, Signals and Feedback) with the three
  end-to-end production phases (Requirements, Development Orchestration,
  Verification and Delivery).
---

# Harnessless Architecture

Harnessless 是一套以**磁盘活规格文件树**为唯一控制面、以**持久化 Bot 分身**填补人类多项目精力缺口、以**隔离实机证据**替代空谈代码审查的完整软件生产架构。所有工作从统一 Signal 进入，依次穿过三个松耦合但强契约衔接的工程阶段，再经线上反馈闭环持续加固门禁。

![Harnessless Architecture Panorama](./assets/architecture-panorama.jpg)

## System map

整套系统由**三块横切底座**托起**三大生产阶段**。每块底座和每个阶段都是自包含的模块入口，按需下钻到对应细则，不堆砌万字单体长文。

### Foundation (Cross-cutting)

| Module | What it owns | Entry |
| --- | --- | --- |
| **Environment** | 控制面集中 + 执行面隔离、指针索引、`Brownfield` 首次建档、深模块与 0 Token 确定性内环 | [foundation/environment.md](./foundation/environment.md) |
| **Bot Model** | Bot 作为人类多项目精力分身的灵活调度、多线索发消息、静音消化、微校准与决策边界 | [foundation/bot-model.md](./foundation/bot-model.md) |
| **Signals & Feedback** | 统一 Signal 入口、后台 Workstream (`Loops`)、无悔合入率回溯与渐进式自治放权 | [foundation/signals-and-feedback.md](./foundation/signals-and-feedback.md) |

### Three production phases

| Phase | Core responsibility | Phase hub |
| --- | --- | --- |
| **Phase 1: Requirements** | 脚本+探针摸底、爆炸半径分诊、原型与 PoC 6 维评分、`HAMA-Loop` 固定群组收敛、OpenSpec 完整变更包与 EARS 冻结 | [phase-1-requirements/requirements.md](./phase-1-requirements/requirements.md) |
| **Phase 2: Development** | `tasks.md` 投影多波次 DAG、1 Bot → N Threads → M Sub-Agents 并发隔离、Outbox 与代际围栏、自愈型跨文档一致性与 PR 三路分诊 | [phase-2-development/orchestration.md](./phase-2-development/orchestration.md) |
| **Phase 3: Verification** | 写隔离本地试验台、协议回环与 API 场景 Mock、30 秒视觉证据包、风险分级与 P0/P1 定向深审、Spec Compaction 归档合入 | [phase-3-verification/verification.md](./phase-3-verification/verification.md) |

## End-to-end handoff contracts

三个阶段之间不靠聊天口头传话，只通过落盘的确定性契约交接：

1. **Signal → Phase 1.** 任何想法、PR/Issue、CI 故障或定时 Workstream 归一化为 `Signal` 并触发目标仓只读摸底。
2. **Phase 1 → Phase 2.** 只有过一致性门禁、带 SHA-256 指纹的冻结变更包（含 `tasks.md` 与 `test.md`）才移交 Phase 2 编译器生成多波次执行树；外部 PR 则走独立方案推导与 A/B/C 分诊直接进入隔离工作树。
3. **Phase 2 → Phase 3.** 编码线程跑通 0 Token 确定性内环并落盘检查点提交后，移交零历史、写隔离的 Phase 3 验收 Runner 拉起真实环境核验。
4. **Phase 3 → Foundation.** 验收全绿合入后，增量规格压缩进长期 `docs/specs/` 并刷新 `CONTEXT.md`；上线后任何异常自动回溯原始变更，转化为新 Signal 与新门禁约束。

## System-wide invariants

- **文件高于对话.** 磁盘规格、检查点提交与实机证据是唯一真相，不依赖脆弱的长对话记忆。
- **隔离优先于加锁.** 多仓隔离执行、写线程独占 `fileScope`、编码与测试物理写隔离。
- **自愈优先于停机.** 编译报错、单测失败与可确定同步的下游文档失步先在局部自动闭环，绝不因单点异常拖停全项目。
- **人只做高杠杆监管.** 95% 常规运转由 Bot 静默消化，人类只花 30 秒看原型、拍不可逆决策、核视觉证据包和定自治规则。

## 审校独立性

项目权限、业务决策与质量门禁分别判定。允许发起评审不授予通过结论。供应商多样性可选，规格冻结仍要求独立冷审、版本一致、阻断收敛与必要签批。

### 验收草稿与正式签批

Requirement + Spec 联合批准后，QA 根据登记需求、模块规格、任务清单、任务卡与 REQUIRED 编写 `test.md`。需要登记 TestPilot 计划时，QA 在同一文件中维护唯一的 `acceptance-plan` JSON 代码块。管家调用 `spec_workflow_run` 的 `revise`，传入当前 `workflowId` 和 `acceptancePlan: {"fromTest":true}`。工作流保存校验后的快照。Task + Test 联合评审再次核对快照与文档，沿用上游批准，独立检查任务可执行性、测试有效性和追溯关系。

Codex 的 MCP 入口把登记交给宿主预检。Pi 直接走同一宿主检查。宿主先检查项目目录、会话、工作流、角色与阶段，再验证 QA 草稿。自动权限仅覆盖单项目内的独立登记。登记不执行测试，不安装依赖，也不授予签批。已批准或冻结的契约须走正式变更流程。登记草稿、正式评审、人工签批、冻结和 TestPilot 执行各有独立门禁。

校验失败时，仅在宿主元数据保留文档版本及失败参数摘要，供重启后阻止重复提交。QA 依据字段错误局部修订。需求或规格冲突进入影响分析，重大取舍由管家提交用户。REQUIRED 的任务、用例和套件关联只证明已规划，交付仍须核对当前候选的独立执行回执和必要截图。

### 冻结前的两阶段评审与恢复

Spec 与 Task + Test 共用 [评审诊断](../../src/main/spec-workflow/draft-document-gate.ts)。两次实质修订后重新检查文档基线、独立关闭记录、反例和有效票。技术异议的[主管裁决](../../src/main/spec-workflow/chief-review-decision.ts)仍要求当前证据。风险异议或无效票不能据此放行，符合条件的定向修订仍可继续。调度根据文件职责传递反例、关闭条件和关联文件。宿主在会话日志记录 review-recovery 系统事件，保留所有评审记录，旧版未答复卡、暂停及按轮许可继续生效。

项目决策在同一 SQLite 事务中写入回答、项目消息、会话日志和主管未读队列。活动主管释放后或宿主重启时扫描合格的未投递项。原始交付目标按项目、会话、频道、原始消息与变更来源核对。局部许可只约束当前修订。需要交付时，Spec 通过后继续任务、QA 计划和联合评审，后者通过后沿用原正式冻结卡。仅评审、暂停或取消不推导为开发授权。签批主体、指纹、分级、冻结和最终交付确认沿用原门禁。详见 [B54–B82 逐项核对与实验边界](b76-b82.md)。

### 冻结任务的首次执行

工程输入按实际执行模式组装。主管接收协作规则，文档作者接收本阶段的需求来源和任务，受限实现者接收冻结文件、依赖和候选，审校方单独取得只读材料。宿主从 engineering-brief.ts 选择版本化方法并直接写入请求。角色身份、工作流授权、正式签批与代码执行仍由原有链路管理。详见 [B54–B75 验证记录](b54-b75.md)。

项目聊天派发冻结任务时按发起会话核对绑定。同一目录的其他工作区会话不能替代它。首卡已经绑定编排任务但尚未派出 Worker 时，宿主仅在原会话、原工作树和当前冻结版本下恢复，并核查历史派工及执行记录。

当首卡同时声明生产文件和 Node 断言文件时，开发者可按冻结命令新建验收计划中尚不存在的测试。已有测试、独立配置和验收契约仍受保护。首卡可一次性声明后续依赖任务中已指定的启动入口。宿主检查脚本和真实测试结果，独立 QA 仍须对当前候选验收。
