# TestPilot-QA 设计与源码审计

第一轮以 `main` 的 `cebe182e275568efeb3609575bee55d59735b179` 为开发基准，审计时工作区干净。两个历史项目从相邻 `hw1` 与 `hw2` 只读审计，对应 [SE1-TestPilot](https://github.com/ycwang-April/SE1-TestPilot) 和 [SE2-TestPilot-WF](https://github.com/ycwang-April/SE2-TestPilot-WF)。

| 审计对象 | 真实入口及复用 |
| --- | --- |
| Mission 与冻结规格 | `src/server/runtime.ts` 装配 `MissionOrchestrator`。`compileAndValidateMission` 调 `compileBaselineToChangeBlueprints`、`RequirementClosureEngine.createAndPlanChange`、规格校验与试跑。复用 FR/NFR、AC、阶段和跨仓依赖 |
| Change 执行 | `ContinuityEngine.startChangeExecution` 跟随 Twin-Graph 运行任务和阶段门禁。原任务 Worker 提交成功会认证节点。新的必选 QA 节点要求框架执行证据，之后才释放依赖任务 |
| 工程总管交付 | `MasterAgentEngine` 的工作台线程，经 `chief-thread-tools` 或 `workspace-suite-engine` 进入 `executeScopedBotEdit`。沿用 `TaskGitCandidate.verifyTree` 的候选版本，补充已登记的测试策略。独立 `certifyScopedCandidate` 在单独候选工作树复跑 |
| 质量和交付 | `CompletionCertifier.certifyNode` 已执行硬门禁、静态检查、JQA/SQA。`runtime-watchdog.guardCandidatePatch` 保护已有测试和配置。候选审校及 Mission 交付审批仍经原路径 |
| 平台测试与目标验证 | `verify/**/*.verify.ts`、任务页与 Twin Graph 探针回归 Harnessless 自身。目标仓原先通过登记命令、候选验证和已有项目探针验证，局部测试计划、案例证据、覆盖阈值及自动补测是此次新增 |
| 历史 TestPilot | SE1 `RepositoryScanner`、`ASTAnalyzer`、`ContextSelector` 提供上下文选择参考，`CoverageAnalyzer` 和 runner 提供 pytest 报告模式。SE2 `GenerationAgent`、`ExecutionAgent`、`controller.decide` 提供生成与执行分离、证据核对、返工预算和测试版本绑定思路。实际实现复用 Harnessless 工具，不引入历史 Python 模块、LangGraph 或独立数据库 |
| 设计产物 | 当前 `software-design/` 保留独立设计流程。本实现消费 `TaskBlueprint` 的需求、验收、输入输出契约及目标仓说明，允许既有设计输出先进入这些契约 |

## 联合规划与执行

Master 的规划入口沿用已有任务分解。现有 Lead 提供实现范围与接口，QA Lead 职责由 `planJointTesting` 在引擎收到已批准的目标策略后确定性执行。任务图中 `A.tests` 读取 A 的开发契约与验收标准，在有明确接口时与 A 并行。`A.qa` 等待两者。原本依赖 A 的 C 改为等待 `A.qa`，独立 B 可继续运行。后续集成可按策略配置专门套件，末阶段在既有硬门禁前重跑受管套件。复用 `task` 节点种类和可选 `testing` 元数据兼容现有前端。

测试读范围包含开发文件范围和独立套件路径。未声明的开发范围按全仓处理。应在计划中表达跨模块契约依赖，隔离快照不包含尚未发布的其它并行节点变更。加入 QA 的 Change 在原执行循环中等待任一节点结果后再次调度，继续检查原并行和预算约束。测试进程与 Agent 共用 Adapter Hub 资源槽。没有 QA 策略的 Change 继续原批次行为。模拟运行继续使用原模拟图并且不会写入 live QA 证据。

Coding 与 Testing 在不同的快照上工作。发布前校验作用域、已批准策略、现有防篡改与测试文件所有权。发布时复查共享索引与候选写入路径是否冲突。测试执行后检查 Git HEAD、索引与受控文件，结果与源码树、测试文件 blob 摘要、Change、节点、尝试和执行代际绑定。检查点及回退沿用已有 Git 路径。过期结果不会释放任务。手工回退后旧 epoch 的报告可查，用于历史解释。

测试诊断依靠进程退出、实际案例、覆盖率和有界日志。测试语法错误及需求案例/覆盖缺口可重排原测试生成节点。达到尝试上限或无法判断测试和实现谁有错时，暂停给人审核。操作员确认生产缺陷后可通过现有 `build_escalation` 让原 Coding Worker 修复，再跑保持原版本所有权的套件。规约歧义和设计缺陷交由已有需求和设计流程处理。

## 边界

首次接入使用版本化、人工确认的目标策略。QA Lead 为规划职责，现阶段没有独立 QA Lead 模型调用、AST 专用上下文选择器或自动分析任意仓库的框架风险。验收标准没有关联案例时报告为 `manual_review`。自动返工针对可安全归类的测试错误和覆盖缺口，归因不明的实现问题由人工确认。真实模型、跨仓测试失效、Chrome/其它平台矩阵及部署冒烟路径见验证报告。

## Bottom-Up 增量集成

本轮基准是 `feat/test_qa` 的 `06128be`。上一轮的任务门禁从共享 Change 索引读取快照，在最终阶段执行项目回归。Change 通过阶段检查点推进，Mission 根据跨 Change 依赖及上游版本继续执行。`software-design/` 提供设计和评审文档，实际执行依赖以 `TaskBlueprint.dependsOnCodes` 及已批准的目标策略为准。工程总管的 scoped edit 路径仍对完整候选运行登记套件，增量集成的调度入口是 Mission/Change。

`integration-plan.ts` 校验成员、源文件所有权、真实依赖和循环，自底向上计算层级。独立组没有互相依赖的执行边。组可横跨 Phase，正式门禁放在其成员与依赖均可到达的最早 Phase，现有 Phase 屏障、Checkpoint 和双层审校保持有效。明确标注 `earlyCoding` 的成员可以先开发，任务门禁按策略使用真实依赖或局部替身。

已批准范围内的候选补丁先进入 Change 索引。任务门禁在目标 Change 初始基线上，通过已有 Git worktree 拼装本模块及已验证的真实依赖。正式组门禁用其成员门禁的版本、已放行依赖组的 Git 树和当前受控的真实测试文件生成新的 Git 树。本组及相关回归都使用这个版本，执行前后核对跟踪内容。通过的树以 `refs/harnessless/testpilot/` 下的内部引用保留，下游通过报告中的快照引用和确切树摘要取用。其他并行任务的暂存改动不会进入该树。

回归选择覆盖本组和传递依赖组的真实套件及 Driver，沿依赖图保守扩大范围。Stub 和 Mock 保留为局部结果。最终阶段在完整项目快照重跑目标集成套件。当前实现采用组作用域选取回归，适用于已明确声明的文件所有权与依赖。需要共享写入文件的模块应先合并其任务范围，或拆分共享契约的所有权。

源码、测试文件或阶段代际变化触发版本和范围核对。超出快照范围的变更可与集成并行，触及已验证输入的变更会阻断陈旧快照使用。发生代际推进时，先重新验证缺少当代报告的门禁。集成失败保留先前快照，真实断言归因不明时走现有人工审核。复用现有任务级修复能力，已获准组的接口变更和跨阶段修复走现有重新规划和检查点流程。组预算耗尽后保持阻断，原结论和证据仍可查询。
## 第三轮 QA Lead 与规划一致性

第三轮使用 `feat/test_qa` 的 `3da8bb9`，包含 `06128be` 的 TestPilot-QA 和 `3da8bb9` 的 Bottom-Up 集成。审计的工作区原先干净。

原生 Mission 由 `MissionOrchestrator` 协调。HAMA 仍发布同一套带 SHA-256 的 Requirements Baseline。现有 Software Design 资料包括案例、模板和 PM 导入说明，当前分支原生编译并无对应的结构化冻结入口。第三轮在该链路加入逐仓结构化设计，使用历史资料作为带来源的背景。设计冻结后将模块、契约和文件范围交接给 Change Blueprint。

`qa-lead-agent.ts` 开启独立 `qa_lead` 会话，沿用已配置的模型适配器。每次调用有输出及时间上限，非法输出有一次重试。现有 `readJointTestPolicy` 解析策略，`planJointTesting` 生成测试节点，`planBottomUp` 计算实际集成依赖，Twin-Graph 编译最终任务图。角色职责在会话记录与 `qa_lead.planned` 事件中可追踪。

Master 通过公共 `ConsistencyCapability` 负责基线和 Pre-Coding 两个检查点。结构检查复用 Spec Validator 和 Trial Simulator，并检查产物引用、摘要、版本、需求及 AC 映射、任务内容和实际图。源码检查使用 Git 版本和选择性源码片段，复用现有 Python 与 JS/TS 导入和导出提取器。历史接口行为的判断以证据和人工确认作为依据。

历史设计可声明具体的文件、符号、参数、字面量 API 路由和字段。基线检查按 Git 提交检查这些引用以及曾执行的测试文件。有限的静态匹配失败会产生待审核问题。源码、需求和已有任务的影响通过范围键、需求依赖及跨仓 Change 依赖传递，受影响的历史测试证据进入重跑范围。

语义检查使用短生命周期、只读的模型会话。单仓需求按批次检查，多仓另查跨仓契约。Master 获取已验证的结构化 Finding、范围限制及模型用量摘要。完整输入与原始输出不追加到 Master 会话。能力随 Mission 管理，其语义调用复用适配器中的 evaluator 传输角色。

一致性报告记录 `PASS`、`FAIL`、`REVIEW_REQUIRED`、`BLOCKED` 或 `NOT_RUN`。进入 Coding 需要通过报告和适用的计划审批回执。其指纹包含需求基线、四份规划文档、源码基线、任务图、编排配置和检查策略版本。Mission 调度、Change 启动和 Worker 调度波次分别校验当前回执。规划门禁决策带原生的目标哈希，旧回执失效时不能批准新图。

修改设计或测试计划可从门禁提交修订反馈。Master 带 Finding 的责任、证据及建议重新规划，最多两次门禁重试。尚未执行的旧 Change 保留历史并归档。需求变化通过已有 `evolve_baseline` 发起，并重新执行下游检查。源码或文档权威冲突由基线人工确认处理。JQA、SQA 和正式 Testing Gate 继续由原执行链路处理。

工程文档由版本化的 HAMA Artifact 存储持久化。需求复用 `renderPrdMarkdown`，开发和测试计划从实际图渲染，执行报告及追踪表从节点、checkpoint 和测试证据渲染。批准会产生可追踪的前四份规划文档版本。最终报告保留实测树、测试摘要、证据编号及证据可用性。论文式完整接口正确性需要运行验证，源码摘录与静态引用只能定位候选问题。
