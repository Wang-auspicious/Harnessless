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

当审校明确要求同步 PRD 或提案且责任文件已修订时，[按文件派工](../../src/main/spec-workflow/spec-workflow-service.ts)将待同步项交给 PM。提案返修只附同一轮已发布且摘要匹配的只读输入。已审规格中的两处相同接口共同改版后，新生成的下游候选也要检查是否沿用旧声明。对共享资源造成实际风险的意见，若新约定已明确改为逐项隔离，仍保留的冲突单例假设会返回原作者澄清范围。不会据此指定实现技术或自动改写文档。

接口修订复用[评审快照及影响范围](../../src/main/spec-workflow/review-scope.ts)。宿主对照独立审校曾明确引用的声明，或上一快照两份文档中一致的行内声明。签名、默认值或显式返回结构发生变化时，把仍保留原声明的文件送回相应作者。优先同步设计和规格，通过后再核对任务、活动卡片和测试计划。新派工和原线程都使用当前只读依赖。候选、修订登记和正式复评各自在实际入口核查，复评开始前给出存留旧声明的文件及新旧内容。

管家裁定定向修复时，[修订记录](../../src/shared/spec-workflow.ts)保留已发布文件和当时可见输入的摘要。已修文件若因另一个作者随后发布的接口变化而过期，须同时验证原输入与本轮基线、当前依赖与新发布、待修文件与登记版本。旧记录缺少依据时不推定允许重派。重载、历史示例、未写明的异常行为和调用语义仍交给原专业角色独立核查。该检查不修改正式签批、已冻结文件或用户的资源上限。

Spec 与 Task + Test 共用 [评审诊断](../../src/main/spec-workflow/draft-document-gate.ts)。两次实质修订后重新检查文档基线、独立关闭记录、反例和有效票。技术异议的[主管裁决](../../src/main/spec-workflow/chief-review-decision.ts)仍要求当前证据。风险异议或无效票不能据此放行，符合条件的定向修订仍可继续。调度根据文件职责传递反例、关闭条件和关联文件。宿主在会话日志记录 review-recovery 系统事件，保留所有评审记录，旧版未答复卡、暂停及按轮许可继续生效。

明确的修订上限从版本化需求中读取，跨阶段累计或按指定阶段约束。改变候选后即使仅获得部分回执也计入，同版补票不重复计数。原审校人可以在现有定向复核中选择宿主定位的唯一引文，仍须通过原角色、消息、版本、位置和内容检查。默认规程保留分级所需的原型验证，用户要求、项目约定或已有待确认原型才进入相应确认。内置规程升级只替换已知旧版，保留本地修改。

项目决策在同一 SQLite 事务中写入回答、项目消息、会话日志和主管未读队列。活动主管释放后或宿主重启时扫描合格的未投递项，复核会话、频道、回合、工作流和权限。普通卡可独立提交，同题重送保留原答复。待确认计数使用同一有效回合条件，执行耗时扣除已知的人工等待区间。已绑定来源的旧修订卡按原工作流和评审轮次核查，服务层在复评、登记修订、编译任务卡和裁决前保留原待答与暂停。

原始交付目标按项目、会话、频道、原始消息与变更来源核对。局部许可只约束当前修订。需要交付时，Spec 通过后继续任务、QA 计划和联合评审，后者通过后沿用原正式冻结卡。仅评审、暂停或取消不推导为开发授权。签批主体、指纹、分级、冻结和最终交付确认沿用原门禁。

项目聊天在真实本人签批卡发布后，向 Codex MCP 返回未完成的等待状态。原宿主保留唯一的签批请求，不用传输层的超时替代人工决定。实际交接后重新读取冻结任务，核对当前工作流、冻结时间和任务绑定。主管能按原授权接续本轮开始时尚不存在的开发任务。CLI 的答复、普通消息和咨询都不能充当签批。

冻结前检查任务步骤中可定位的页面资源和模块导入。可由本卡写入、由本卡声明现有输入，或由已安排责任的其他卡提供。并行模块须有下游集成责任。模块验证保留在当前责任卡，跨模块行为要在集成后验收。

[重启恢复](../../src/main/spec-workflow/draft-restart.ts)只接续有当前独立评审证据、未被替代且仍有授权的首次中断。若中断时正在向作者索取提案，还要核对原生进程退出、只读提案模式、文件摘要、分支、提交和两棵工作树。不能证明安全时保留现场。原生硬超时单列，不能换线程重置。详见 [B54–B82 逐项核对与实验边界](b76-b82.md)。

### 冻结任务的首次执行

工程输入按实际执行模式组装。主管接收协作规则，文档作者接收本阶段的需求来源和任务，受限实现者接收冻结文件、依赖和候选，审校方单独取得只读材料。宿主从 [engineering-brief.ts](../../src/main/bots/engineering-brief.ts) 选择版本化方法，在实际模型请求记录所用版本、摘要、字节数与截断标志。无工具提案由宿主校验、应用和测试。已确认不存在的授权目标由原作者创建。缺少只读材料时，只补已经集成、在相同 Git 基线且因容量省略的合法依赖，不增加写权限。见[前次验证记录](b54-b75.md)。

不同编排运行中的冻结卡可共享同一项目会话。处理上游返修时，[派工预算](../../src/main/orchestration/coding-budget.ts) 核对工作流、指纹、负责人、失败发生后已通过的集成、真实变更路径和能力撤销记录。只依据失败首行明确指向的依赖核实上下游关系，不用后附说明中的文件名推导进展。每次恢复仍在原任务和工作流中计费。

项目聊天派发冻结任务时按发起会话核对绑定。同一目录的其他工作区会话不能替代它。首卡已经绑定编排任务但尚未派出 Worker 时，宿主仅在原会话、原工作树和当前冻结版本下恢复，并核查历史派工及执行记录。

当首卡同时声明生产文件和 Node 断言文件时，开发者可按冻结命令新建验收计划中尚不存在的测试。已有测试、独立配置和验收契约仍受保护。首卡可一次性声明后续依赖任务中已指定的启动入口。宿主检查脚本和真实测试结果，独立 QA 仍须对当前候选验收。
