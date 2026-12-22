# Evidence-Driven QA 与人工验收

## 背景与验收范围

以 `c9dd34f` 为基线。新版 Bot 由 `bot_task`、Run、Task DAG 和 Dispatch 驱动。TestPilot 的执行、覆盖率、结果解析、缺陷分类与 Bottom-Up 规划已有实现，主要由 Mission 和候选认证调用。新版 DAG 的普通 Worker 回执只证明执行线程结束。

四则运算 v2 的评审记录包含难度与配额、轮内去重、答题锁定、错题重练及缺少验收入口等问题。现有目录只有文档，第二轮为 `partial`，没有冻结记录和可启动候选。

| 验收项 | 可观察行为 |
| --- | --- |
| QA-01 | 冻结的验收计划关联稳定需求、AC 和真实测试用例，必需客观 AC 缺少映射时阻断 |
| QA-02 | TestPilot 结果控制依赖推进，失败、跳过、零用例与过期证据阻断；独立分支仍可推进 |
| QA-03 | 持久化版本、执行报告、原失败和人工决定，新候选需要重新验收 |
| QA-04 | 项目主聊天可以查看报告、预览真实图片、批准符合条件的候选或退回反馈 |
| QA-05 | 使用现有测试运行器、Bot Worker、任务派发、数据库和图片查看器验证链路 |
| QA-06 | 规格复审通过后，未确认、未冻结且未交接的草稿可在原套件中追加新决定所需的可执行断言。原有条件、来源、任务、用例名、执行文件及套件配置须保留。登记新计划后仍须通过任务与验收复审。 |
| QA-07 | 一次发起项目内后台验收。独立场景重置状态，连续场景保留上下文。桌面和窄屏统一取证，运行期间不打开前台窗口、不操作用户桌面。 |
| QA-08 | 同一轮中，版本、规格、环境和测试内容相同的成功套件只执行一次。保留分阶段证据和原始失败。复测只补失败、缺证或已失效的部分。 |

### 项目内后台验收

规格生成、任务卡和验收草稿统一约定项目相对路径和可执行命令。应用的双击启动能力可由后台直接加载真实本地入口验证。禁止把反复打开文件管理器、操作日常浏览器或调用系统打印对话框写成 QA 操作步骤。页面测试复用无头浏览器，通过隔离上下文或重置状态区分独立分支。需要实体设备等后台无法取得的证据时保留待验状态。明确排除项单列，不能记为通过。

优先在核对过的项目根目录执行。尚未落盘的 Git 候选在项目内的临时独立工作树执行，禁止覆盖用户目录。新旧任务都应检查提交、文件、验收映射和执行环境。旧冻结卡按用户明确变更的操作方式复核，保留原卡和原有断言。汇总真实命令、结果、截图、失败与重试范围，独立 QA 和审校复核后交给用户决定是否批准。

使用 SE-test1 的冻结回执验收 QA-07、QA-08，覆盖三套 Node 测试、七条 AC、两种视口和十四个独立输入错误。核实缺图、未执行、目录漂移与不匹配回执仍会阻断。

QA-06 由 QA 在 `test.md` 增补带来源的独立验收项，并把用例绑定到任务范围内的现有测试文件。主管登记修订，再发起独立复审。`tests/unit/acceptance-draft.verify.ts` 校验追加与篡改的边界，真实项目用冻结清单和首条编码派发记录核实交接。

发布验收草稿时复用冻结前的运行环境检查。若历史草稿通过独立复审后仍有一致性错误，保留作者的修订入口。补充运行条件和实际执行步骤后重新复审，冻结确认仍绑定本次评审的文档版本。

冻结后的 Node 任务支持 `test/` 或 `tests/` 下的单层测试文件。仅当冻结任务、验证命令和验收套件指向同一个文件时，开发者才能随生产代码创建该测试。派工按实际父目录检查符号链接，禁止覆盖独立测试或改写已集成的断言。

G0 文件范围拒绝属于派发前阻塞。旧版本把它累计为重复执行失败时，须在原线程显式恢复并重新通过 G0。首次派发前要确认没有派发或 Worker 记录。已集成任务的返修还要核实原工作树、最后一次成功派发、未变更的集成回执和独立拒收记录，且还有返修额度。实际执行失败的计数、重试预算和验收结果不变。

## 实施设计

```mermaid
flowchart LR
  S[规格评审与冻结] --> C[开发任务]
  C --> M[TestPilot 模块执行]
  M --> I[TestPilot 增量集成与回归]
  I --> Q[候选系统验收]
  Q --> H[Electron 人工验收]
  H -->|退回| R[主管协调修订]
  R --> Q
```

### 源码审计与复用

| 路径 | 已有能力与本轮接入 |
| --- | --- |
| `src/main/verification/testing/` | 已有 QA Lead 规划、Node / pytest / Vitest / Jest / Playwright 适配、结果解析和缺陷分类。本轮让 QA 验收 Bot 的原生线程先调用主机 TestPilot，再读取执行摘要做诊断。 |
| `src/main/verification/testpilot-candidate.ts` | 已有隔离候选、受保护文件观察、框架依赖离线准备、Git 测试版本计算。本轮复用这些执行能力，Bottom-Up 组排序校验由新旧入口共用。 |
| `src/main/bots/` 与 `src/main/orchestration/` | 现有六个角色、BotGroup、原生会话、Run/Task DAG、Dispatch 能力票据与失败回执继续承载工作流。绑定任务通过 `thread_spawn` 或 `worker-start --task` 进入现有 Worker。 |
| `src/main/spec-workflow/` | 既有工作区探测、需求草案、零历史评审、六件套冻结和 Tasks 投递继续生效。`prd.md` 与 `test.md` 加入 AC 和 TestPilot 映射，计划变更使既有评审指纹和批准失效。 |
| `src/renderer/src/components/v4/` | 项目主聊天显示验收卡，复用 Markdown、执行线程导航和图片轮播。现有 Chat / Tasks / Inbox / Flow / Files 仍是工程工作面。 |

此前 Arithmetic v2 有来自 PM、架构、审校、QA 的同类 Finding，也有仅依靠退出码 0 的默认验证条目。新计划在规格冻结前要求每个需求至少有一项必需 AC，并校验每项必需客观 AC 都有可执行用例。评审上下文包含计划、受影响条目和原始 Finding。相似意见的语义归并仍由负责人在评审阶段收敛。

### 证据与放行

| 门禁 | 控制点 | 阻断条件 |
| --- | --- | --- |
| G0 | 绑定 Coding 任务进入限定文件域的原生 Worker 前 | 规格缺少当前评审、人工确认或有效冻结指纹，工作区不匹配，写域覆盖独立测试 |
| G1 | 模块验证任务结算 | 缺少实施依赖或冻结单测，报告缺失、失败、跳过、未收集或当前候选改变 |
| G2 | 集成验证任务结算 | 模块或上游集成未通过，真实集成或关联模块回归失败 |
| G3 | 系统验收任务结算 | 缺少相同候选和规格的独立审查，必需测试或 AC 验证失败，浏览器套件缺少截图 |
| G4 | Electron 人工操作提交 | 当前客观证据未通过、候选版本过期、执行已被替代，或同一份证据已经决定 |

主机在 `orch_quality_attempts` 逐次持久化执行记录，截图与 Trace 存入项目会话约束的证据文件表。每项证据关联 Run 任务和 Dispatch，并记录候选 Commit、Tree、冻结规格和策略摘要、测试文件摘要、环境、时间、实际命令、退出码、测试明细、覆盖率及附件哈希。项目聊天中的 `evidence.md` 读取视图追加运行索引，冻结文档保持可校验。候选来自项目内干净 Git HEAD 或该项目的受控候选线程，Git checkout 隔离执行。测试结果只能由主机执行入口写入，Worker 报告的 `succeeded` 仍会保留在 Dispatch。DAG 只有在可信证据通过后才推进。

测试断言失败时，QA Bot 读取报告与失败断言，向主管提出修复建议。主管可以协调责任 Bot，并在同一个 Run 任务上建立新的 Dispatch。连续重试受预算限制，集成使用已批准的 `maxAttempts`。旧执行和人工决定仍可查看。独立测试内容变更会触发重新审查与冻结。退回修改通过受信 Electron 入口保存结构化反馈，写入 Run 信箱并投递至项目主聊天。

独立审查保留完整文件。冻结 Node 套件中登记的新测试文件超过一批时，可以独占两批的字符额度，仍保留总计十二批的上限。其余文件限额不变，缺失、截断或脱敏后超限的证据均须拒绝。

复审保留未解决项时，审校在 `unresolvedReason` 中写明原问题 ID 和本次仍未满足的要求。空白否决可以在当前派发内纠正一次。保留问题的理由只能支持拒收，关闭旧问题仍须提交可核实的修复引文。

### 人工验收

卡片展示必需 AC、通过/执行用例数、候选摘要、执行报告、验收证据索引和历史记录。Playwright 使用项目测试配置在真实候选上采集截图。项目测试应声明实际场景和视口，记录浏览器诊断，并将截图写入 Playwright 执行输出目录。非 UI 项目在冻结计划内写明不适用原因。用户可以查看历史失败的证据、切换图片、复制或保存图片。只有当前系统验收通过时才启用确认与退回。

```mermaid
stateDiagram-v2
  [*] --> 未执行
  未执行 --> 阻断: 测试失败或证据缺失
  阻断 --> 未执行: 新派发
  未执行 --> 待人工确认: 客观门禁通过
  待人工确认 --> 已批准: 批准当前候选
  待人工确认 --> 已退回: 提交反馈
  已退回 --> 未执行: 新候选重新验证
  已批准 --> 已过期: 版本或规格变化
  已过期 --> 未执行: 新派发
```

## 使用入口

1. 在实际目标项目确认需求、AC、测试文件和用例名、集成依赖与视口。CLI 的 `req start --acceptance-plan <文件>` 接收包含 `requirements` 和 `acceptancePlan` 的 JSON。`acceptancePlan.criteria` 使用 `id`、`requirementId`、`condition`、`kind`、`required`。`acceptancePlan.policy` 复用 TestPilot policy，浏览器不适用时填写 `visualNotApplicable`。
2. 让 QA 和独立审校参加 `req review`。处理评审阻断项，在 Specs 完成确认与冻结。对于新版链路，使用已登记项目的会话创建 Run，通过 `task create --quality-stage`、`--workflow`、`--suite`、`--deps` 绑定门禁任务。受控候选工作树可用 `--candidate-thread` 指定。
3. 通过主管 Bot 的 `thread_spawn` 绑定 `orchTaskId`。实现任务走限定文件域的 `engineering` 线程。独立审查使用 `independent-critic`，测试任务使用 `qa-visual-verifier`。也可在有效的项目对话下使用 `orchestration worker-start --bot qa-visual-verifier --task <任务 ID>`。实际执行需要主机已经授权可信 TestPilot 执行，且目标测试框架和浏览器可用。
4. 在项目主聊天打开验收卡，核对当前候选和报告。客观门禁通过后，可批准交付或填写具体反馈退回。用户批准后有实质变化时，对更新候选重新执行独立审查与测试。

## 验证记录与限制

- Windows 上 `npm run lint`、`npm run typecheck`、`npm run build` 通过。针对 Run 证据、规格工作流、编排内核和 TestPilot 集成的检查通过。新增回归使用真实 Node 断言，覆盖缺少映射、无执行证据、Worker 完成后 DAG 仍阻断、独立任务可继续、修复后重试、模块通过后解锁集成与下层回归，以及源码变化后的批准失效。
- 在隔离的 Arithmetic 浏览器实验项目中，真实 Edge Chromium 在桌面与移动端各重现一次除法缺陷。修复生产代码后，两种视口均通过整除、非法输入、重复提交、刷新持久化及布局溢出检查，控制台错误和失败请求均为空。截图来自实际测试运行；评审回复和 Worker 回执在实验中用于确定性布置。
- 真实 Electron 使用克隆的 SQLite 数据库和独立 profile。在亮色 1440×900 与暗色 1280×720 检查 Chat、Flow、Files、Tasks、Inbox，渲染控制台错误为 0。验收卡已验证打开 Markdown、放大与切换真实截图、复制与保存、测试候选批准、重启后恢复批准、退回及保存反馈。退回后在隔离项目中修改生产代码，再次执行桌面和移动测试，重新提交到原任务。更新候选使原批准显示为过期并禁用批准操作。
- 用户指定的 `D:\Harnessless-Arithmetic` 只有草案规格，没有可运行候选。当前 Windows 进程环境的 Codex CLI 未登录，Pi 不在 PATH，原生模型驱动的完整 Arithmetic 流程尚待真实环境验证。上述浏览器实验只覆盖已列出的子集。
- 非 Git 目录仍可做规格摸底与评审。新版正式质量验收目前依赖可定位的 Git 候选。集成和交付使用显式 Run 任务绑定，现有六件套的自动投递仍写入工程 Tasks。按六件套自动生成完整 QA DAG、自动语义归并、原生模型自主修复和完整端到端合流仍需验收。

交付随附实际运行文件。浏览器报告将失败候选、修复候选与返工后的候选绑定至独立证据 ID。

| 文件 | 对应检查 |
| --- | --- |
| `browser-report.json`、`arithmetic-failed-*.png`、`arithmetic-passed-*.png` | 实际浏览器断言、桌面与移动端失败/修复证据 |
| `electron-light-acceptance.png`、`electron-dark-acceptance.png` | 项目主聊天的待验收卡 |
| `electron-dark-report.png`、`electron-light-visual-evidence.png` | Markdown 执行索引和真实目标页面轮播 |
| `electron-dark-approval-persisted.png`、`electron-dark-returned.png` | 重启后的批准记录和退回修改 |
| `electron-light-stale.png`、`electron-light-resubmitted.png`、`electron-dark-resubmitted.png`、`browser-resubmission-report.json` | 原批准失效、新候选重新提交和真实测试结果 |
| `electron-*-chat.png`、`electron-*-flow.png`、`electron-*-files.png`、`electron-*-tasks.png`、`electron-*-inbox.png` | 两种主题的工作台页面 |
