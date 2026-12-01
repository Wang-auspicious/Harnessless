# TestPilot-QA 设计与源码审计

本地开发基准为 `main` 的 `cebe182e275568efeb3609575bee55d59735b179`，审计时工作区干净。两个历史项目从相邻 `hw1` 与 `hw2` 只读审计，对应 [SE1-TestPilot](https://github.com/ycwang-April/SE1-TestPilot) 和 [SE2-TestPilot-WF](https://github.com/ycwang-April/SE2-TestPilot-WF)。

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
