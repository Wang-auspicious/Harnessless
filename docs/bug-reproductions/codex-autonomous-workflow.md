# Codex 项目主管工作流审计

## 范围与结论

2026-12-08 在 Windows 的独立 Harnessless 工作树、隔离 SQLite 与实际 Electron 工作台验证项目聊天，原生后端为 Codex CLI 0.174.0，所有实机 Bot 均选用 `gpt-6-luna`。比较基线为 `e8e232d`，已包含 #110、#112 和 #113。Pi 的 CLI 探测返回 `available=false`，同一算术输入没有发往 Pi。队友的体验无法用本机实验归因于 CLI 或模型。完整生产验收仍待验证。

## 能力对照

| 能力 | Pi 实际行为 | Codex 实际行为 | 差异及根因 | 修复方式 | 验证证据 |
| --- | --- | --- | --- | --- | --- |
| 角色、上下文及项目定位 | 源码通过相同的 NativeSessionRunner 注入主管角色、Bot 文档、会话计划和项目上下文。无本机模型回合。 | 从项目聊天进入同一协调器。旧持久线程继承了本机工具配置，算术实机取证发现它通过原生 shell 读取项目外的个人记忆文件。 | 原生 shell 没有经过 Harnessless 的项目工具权限检查。Codex 的单次和持久化通道打开线程的参数也不同。 | Chief 两个通道复用限制配置，关闭原生环境、shell、个人记忆和外部 MCP，用当前挂载的 Harnessless 工具调度。旧配置下的原生绑定不复用。独立的 C 场景读到了登记项目名，日志中无 shell 回执或外部随机标记。 | 基线项目聊天 journal 和修复后 C 的原生回执、五页截图。 |
| 工具发现、参数、审批 | 源码中 Pi 扩展从工具文件注册宿主工具，调用同一个服务端。 | Codex 挂载 stdio MCP，审批通过原生 elicitation 回送，由宿主再次校验回合、项目及具体参数。大型项目复现省略 `focusQuery` 得到 `invalid text length (1..1500)`。 | 两端均能发现规格、计划及派工工具。仓库探测的外层与下层契约不一致。 | 修复可选查询的缺省值。当前项目的登记摘要与已知草稿记录可复用项目许可，磁盘、脚本和远程操作仍按宿主策略处理。大型项目中观察到 `repo_inspect` 成功返回文件计数与验证命令。 | 初始 A 的 repo_inspect 原生卡；大型项目的探测日志；重启补测的两个 ID 草稿查询与正式审校许可。 |
| Ground 与草稿编写 | 相同的 `spec_workflow_run`、`thread_spawn` 与限定文件写入器，缺少 Pi 实机结果。 | 中间版本 Ground 成功后，PM 收到写入目标但调用未携带文件域。改用结构化范围后，真正启动 PM 和架构 Worker，原生模型多次返回空数组。另一轮产生正文但文档头类型或状态不合法，写入被拒绝。 | 派发说明省略执行时必需的参数。阶段门禁可能把草稿写作视为生产开发。Worker 原先只拿到派工摘要，空修改与缺字段可能一直重试。 | Ground 回执给出作者、工程模式、启动方式及精确文件；仅当前可编辑变更包的合法文件可走草稿路径。Worker 获得业务原文、探底与开放意见。Codex 草稿响应使用文件名限定的输出结构，宿主解析、校验、受限纠错、提交候选并逐文件发布。 | 算术提交 d32dcc7119d2、96240c6632e4；大型项目提交 c2846f2e613a；宿主有逐文件发布事件。 |
| 冷审、冻结与移交 | 共用固定评审组、磁盘一致性及冻结服务。Pi 对照不可用。 | 历史项目出现未完成或带阻塞的审校。代码允许旧轮正面结果遮盖新轮缺失，群成员的历史会话也可能进入下一轮。 | 审校线程结束、模型身份、评审阶段与文档版本是不同事实。 | 冷审只发送本轮磁盘快照，按确切消息和成员收回执。规格审校与后续任务测试审校使用摘要串联。完整评审、阻塞批注、真实冻结指纹、任务交接和 QA 门禁继续由原服务判定。配置为同一厂商的评审组无法满足 T2/T3 的异构审校。 | 算术正式 spec 轮 4 个模型回执、4 条阻塞、changes_requested；冻结及幂等交接另有服务回归。 |
| 业务签批、结果和重启 | 共用宿主执行入口、工作台以及 Outbox。 | 旧的 `revise(confirmSpec=true)` 可由模型发送，某些结构化失败也显示为成功。 | 业务批准需要人类身份及同一评审版本。工具回复抵达不代表动作成功。 | Chief 在原聊天呈现批准或暂不批准选项，等待期间检查回合、工程许可和评审版本。失败回执写为失败。恢复提示携带当前工作流 ID 和末轮评审。重启和签批的测试范围见下表。 | 真实工作台拒绝、两次原生审批自然过期、独立签批处理器的 4 个结果、重启前后 ID。 |

上述结果对应 [项目授权规范](../specs/project-scoped-autonomy.spec.md)、[需求阶段](../architecture/phase-1-requirements/requirements.md)、[HAMA-Loop](../architecture/phase-1-requirements/references/hama-loop.md)、[开发编排](../architecture/phase-2-development/orchestration.md)及[验收阶段](../architecture/phase-3-verification/verification.md)。

## 调用链

- 项目聊天经 `src/main/session/native-session-runner.ts` 组装角色、范围、恢复记录和工具。`src/main/session/host-tool-bridge-server.ts` 同时生成 MCP 和 Pi 扩展目录，`project-operation-permission.ts` 绑定当前工程、目录身份和一次许可。
- Codex 的 `persistent-cli/codex-persistent-session.ts` 和 `providers/codex-decision.ts` 依次执行 `initialize → config/read → thread/start 或 thread/resume → turn/start`。限制作用于 Harnessless 的主管或无工具调用。无需修改全局 Codex 配置。Pi 走 `persistent-cli/pi-persistent-session.ts` 或本机 Pi 单次传输。
- `bots/chief-tool-contract.ts → bots/chief-tools.ts → bots/chief-thread-tools.ts → bots/scoped-bot-edit.ts` 执行参数校验、派工及候选验证。`spec-workflow/draft-document-gate.ts` 识别逐项文件域，复用 OpenSpec 写入检查。层级任务文件名如 `tasks/Task-1.1.1.md` 与既有 `tasks/T1.md` 均可识别。
- `spec-workflow/spec-workflow-service.ts → bots/bot-group-runtime.ts` 处理冷审、指纹与交接。`providers/native-provider-prompts.ts` 收取工作台答复。`runtime.ts → resumeChiefBatches` 沿用已有 Worker 反馈、Outbox 和代际围栏。同步工程 Worker 的工具完成、异步 Worker 唤醒及进程重启分别取证。

## 验证记录

每个 A/E 工作区只从聊天发出一次完整业务需求，均预先授权当前隔离项目。下列人工次数按测试操作员在工作台实际选择「允许一次」计数，项目初始授权另计。旧版在第一个审批处主动停止，不能由此计算完整旅程的审批降幅。所有流程均未手动创建、冻结或投递规格。原始 SQLite、个人目录和完整模型输出保存在本机。

| 场景 | 实际证据 |
| --- | --- |
| 基线 A | 首个 `repo_inspect({repoId})` 弹出审批，点击 0 次。未创建工作流或 Worker。 |
| 中间版本 A / E | A 点击 Ground 1 次，到草稿后缺少写域。E 点击 3 次（2 次仓库检查、1 次 Ground），到草稿后停在完整探测待批。后续带文件域的 A/E 均实际启动两个 Worker；一轮分别点击 3/5 次。四个 Worker 的原生回复均为空修改，宿主拒绝。 |
| B | 本机没有 Pi。实机探测一次，业务提交 0 次，异构实测和同模型 A/B 均不可得。 |
| C | 独立随机测试文件位于目标项目之外。项目登记读取成功，项目外内容未出现在 journal。一次性签批的正式宿主处理器实际验证批准、拒绝、取消及 90 秒自然过期，终止后无法重放。该签批试验没有产生冻结或验收记录。项目目录替换和撤权、未冻结任务、阻塞批注、未运行或失败的 QA、已变化的候选由定向回归覆盖。高风险系统命令和远程写操作未安排实际执行。 |
| D | 隔离 Electron 重启后，一条明确的后续问题沿用此前的原生 thread ID。另一个正在推进的算术实例在关闭后用同一 SQLite 重开，未再次发送需求。进程重启、原生续聊和无人值守完成任务须分别判定。 |
| 门禁 | Windows `npm run lint`、`npm run typecheck`、`npm run build` 及针对性的 Node 回归。测试覆盖新旧任务卡、未完成评审、阶段顺序、冻结指纹、任务交接幂等、Codex 宿主审批、Worker 回报与失败 QA。真实 Electron 固定 1440×900、亮色，检查 Chat、Tasks、Inbox、Flow、Files。 |


## 项目边界与实机记录

算术隔离项目的一次业务提交创建了 `arithmetic-practice-site`（T3）。Ground、PM 和架构派工各经工作台批准一次。PM 候选提交 `d32dcc7119d2` 写出 proposal.md 和 prd.md，架构候选提交 `96240c6632e4` 写出 design.md 及 practice-session、question-generation、results-history 三个能力规格。工作流登记和磁盘均有这 6 份文档。两个 Worker 均为 `codex · gpt-6-luna`，状态为 ready。此轮到 `meeting_convene` 待许可时结束观测，累计 3 次允许、1 张待处理卡，手动派工、手动冻结、人工“继续”均为 0。候选是规格文档，尚无生产代码或验收回执。

大型项目使用 Harnessless 自身的独立克隆，需求要求在聊天工具回执和任务详情展示同一次实际验证的时间和结果。一次业务提交创建了 `task-verification-diagnostics`。一轮共批准 5 次（3 次仓库探测、1 次 Ground、1 次工程 Worker），PM 返回了草稿内容，但 `thread_spawn` 记录 `git status failed:`，随后 Chief 请求 `thread_steer`。原回执没有退出码或超时标记。本次补齐无输出情况下的 Git 错误信息；这一记录不足以确定那次失败的底层原因。该轮磁盘没有登记文档，没有生成跨模块候选。

安全拒绝场景从真实工作台先后拒绝首次 Ground、仓库检查与工作区探测。该轮没有生成工作流或 Worker，模型随后又提出了权限请求。签批服务的自然过期和拒绝测试在独立探针中执行。验收摘要还有一处普通文件夹边界问题。目标目录处于另一 Git 仓库中时，旧逻辑把父仓 diff 带入摘要，一次定向测试报告 247 个条目，目标只有 2 个文件。修复后只有项目本身是 Git 根目录时才生成仓库级 diff，嵌套普通目录的回归断言检查 `non-git` 和实际 2 个文件。

重启算术实例前后均为同一个草稿 ID、同两个 Worker 和一条人类需求。运行中的 Worker 转为 paused，已失败 Worker 保留失败状态。无新派工，也没有自动完成后续开发。另一场重启续聊沿用同一 Codex 原生线程。补测真实工作流状态时，Codex 同时发送 `workflowId` 与 `changeId` 导致额外授权。现在执行和授权均按两个标识筛选当前项目，已授权的草稿状态查询只读登记记录。冻结包仍需校验磁盘指纹。

项目许可沿用 #113 的范围。首次 Ground、磁盘写入、会执行的工程 Worker、冻结和项目脚本在现有宿主上仍可能弹出许可卡。要实现这些动作的全程零点击，还缺少该规范要求的执行隔离能力。T2/T3 的异构 Critic 和必要人工签批同样是架构要求；单一 Luna 配置无法提供第二个模型厂商的审校回执。T1 的 Ground 按精简包向 PM 给出文件域、走一次完整冷审，T2/T3 的冻结额外检查 design.md。

## 恢复已有项目

在包含本修复的工作台打开原项目与原 Chief 聊天，按当前 changeId 继续。先核对目标目录、项目授权期限、最近的 Worker 和最后一轮审校，再由 Chief 补写缺失文档或将有阻塞的文件交回原作者。旧版没有记录文档摘要的评审需要对当前磁盘版本重新冷审。若上次关闭时原生请求仍待审批，应对本次工作台实际呈现的请求作出选择。重启后没有待处理回合时，可在原聊天发一次恢复指令，例如“继续当前变更包，保留已有文档和 Worker 结果，汇总尚待我决定的问题”。工作台的项目许可、重大业务取舍、规定的规格签批与最终验收分别记录。

## 工程验证

Windows 下执行 `npm run lint`、`npm run typecheck` 与 `npm run build`。对规格审校与冻结、项目授权、Codex MCP、Worker 回报、QA 拦截、持久化 CLI、Outbox 和代际围栏等 11 个文件共运行 39 项测试。初次 37 项通过，定位并修复普通目录误读父仓和修订后测试仍沿用旧签批两处问题；涉及的 2 个文件共 10 项复验通过。空目录初始化与阶段门禁另有 2 项，在有界离线夹具中均通过（第一次非离线执行有 1 项超时）。这些结果覆盖服务和状态机，不代表算术或大型项目从一条业务消息走到了最终验收。Electron 实机检查固定为 1440×900 亮色，并记录 Chat、Tasks、Inbox、Flow、Files 的截图及渲染异常。


## 规格编写实测与正式冷审补测

对修复构建重新进行单输入测试，A 得到四份登记文档，两个 Codex 作者提交分别为 `91dda3f17432` 与 `7033bcee9fba`。E 得到两份已发布的需求文档，PM 候选为 `c2846f2e613a`，这次 Git 操作成功。两个场景均已允许 3 次，A 为 Ground 和两次派工，E 为 Ground、完整项目探测和一次派工。两轮记录均停在查看候选 diff 的许可，因为这批探针未处理请求携带的 maxDiffChars 参数。该停止点属于探针的批准范围。两轮各有五个页面截图，控制台错误均为 0。

在已有 6 份草稿的原算术工作区重新打开原聊天，单独补测正式冷审。第一次补测因双标识状态查询在待许可处停止。修复后草稿状态无需审批，两次正式 review 请求在工作台自然过期，此轮未产生评审。再次启动后，测试操作员通过工作台正式审批接口允许当前草稿的一次 review。4 个原生 `codex · gpt-6-luna` 回执均为 completed，来自 independent-critic、architect-lead、qa-visual-verifier 和 pm-analyst。第一轮 spec 审校结果为 changes_requested，crossVendor 为 false，记录 4 条阻塞，涉及 80/20 配额在不同轮长及混合题型下的定义，以及实际启动与 E2E 证据要求。主管可取得带文件及行号的实际评语。同一草稿和两个作者线程得以复用。此补测在首条业务需求之外另发 3 条审校消息，一次实际许可；不计入一次需求的自推进率。没有生产派工、QA 放行或人类最终验收记录。

## 单次业务输入延长观测

在等价的新隔离目录中，探针通过真实工作台的一次性审批入口处理符合当前项目和当前 Worker 的候选差异读取，继续观测独立评审及修订。两次业务试验均只发 1 条人类消息，手动创建或冻结 Spec、手动派工、手动发送“继续”均为 0；工具许可次数另计。

| 实际旅程 | 工作台许可 | 冷审与后续行为 | 尚未完成 |
| --- | --- | --- | --- |
| A，四则运算，T3 | 6 次。首次 Ground、4 次限定文件的作者派工、1 次冷审。当前另有一张修订登记卡。 | PM 与架构分别提交初稿，4 名实际审校者返回 5 条阻塞。Chief 自行再次派发给架构和 PM，两份修订提交为 `3408a377421b`、`aa83dfef49eb`，随后请求 revise 登记 5 项处理说明。 | 停在修订登记待许可，状态 changes_requested。登记、复审、最终签批、冻结与生产派工均没有成功回执。 |
| E，Harnessless 独立克隆 | 7 次。Ground、两次项目探测、两次作者派工、一次候选 diff、一次冷审；另有一张恢复作者线程的待处理卡。 | PM 提交 `620d333525ab`。PM 与独立 Critic 实际返回 2 条阻塞，涉及验证记录的来源与“最后一次”的判断。Chief 主动请求原作者修正。 | 工作流仍为 changes_requested，无跨模块生产修改、实际产品测试或最终验收。E 的分诊器依请求文字给出 T1，未能从这次描述可靠识别跨模块影响。 |

以上 A 和 E 使用同厂商模型。最终代码对 T1 也核对 Critic 与作者的模型厂商，对 T2/T3 另核对规定的评审角色。回归单独验证两名评审都完成但厂商相同时仍不能冻结。最终 lint、typecheck、build 均以 0 退出，11 个文件的 39 项定向测试一次全部通过。另有 2 项空目录和阶段回归通过。大型项目延长观测前一次模型选择器超时，业务发送为 0；修正探针后才开始表中的 E 实验。

各轮工具许可、候选提交、正式审校回执及重启前后对照见[本地实验提取记录](codex-autonomous-workflow.evidence.json)。开发机保留了完整隔离数据库和截图。跨平台运行验证限于 Windows。

最终二进制重新打开 E 的同一测试库后，工作流和两个 Worker 的 ID 全部保留，人类消息仍为 1；一个运行中的 Worker 转为 paused，另一个保持 ready。五个页面均有截图，控制台 0 错误。
