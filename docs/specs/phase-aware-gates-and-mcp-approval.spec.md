# 阶段感知门禁与 Codex MCP 表单

## 复现与架构依据

基线为 `0d99ec1`，包含 #109 和 #110。复现目标是尚未配置构建命令的 Git 工作区。由 Chief 执行 Ground，然后让 PM 写 proposal.md、prd.md，让架构 Bot 写 design.md 和模块 spec.md。

原会话日志记录了两次 thread_spawn 失败。声明了 targetFiles 的 engineering 和 bot_task 均进入隔离工程写入路径。scoped-bot-edit 在读取提案前统一检查仓库命令，返回“请先在「验证与交付」登记实际的测试或构建命令”。在新空仓重复验证时，还观察到两个 bot_task 调用省略 autoStart。工具均返回成功，线程停在 ready，规格目录没有 Markdown 文件。

[总体架构](../architecture/architecture.md)和 [Phase 1](../architecture/phase-1-requirements/) 将磁盘规格、独立评审和冻结指纹作为交接依据。[Phase 2](../architecture/phase-2-development/) 使用冻结任务、隔离候选和确定性验证。[Phase 3](../architecture/phase-3-verification/) 需要独立执行和验收证据。创建线程、校验文档、运行项目测试分别产生不同证据。

## 文档派工与工程验证

- Chief 从当前已登记项目查找同一变更的 drafting 或 changes_requested 工作流。只有没有冻结清单、线程逐项授权的规格路径才能使用文档校验。依据来自工作流和文件范围。
- 新的正式草稿派工在省略 autoStart 时启动 Worker；显式 false 保留等待。重用已存在的线程时可通过 thread_steer 继续。
- Worker 读取草稿基线，在隔离的 Git 树提交提案。宿主复查实际暂存文件、文档类型、Frontmatter 和现有 OpenSpec 内容约束。提交后复查工作流状态和目标文件基线，将内容写回项目的变更目录。文档回执不能代替冻结、QA 或交付批准。
- Node 空仓初始化支持一种明确的契约。必须关联已冻结且指纹有效的 coding 任务，tasks.md 中恰好一项声明与写入范围完全相同，并规划 `node --test <具体文件>.test.mjs`（也支持 .js、.cjs）。可创建根 package.json，scripts 仅含匹配该命令的 test。候选需要实际测试、断言和非零通过数。候选集成后宿主用项目配置修订号登记命令。独立测试范围仍受原准入规则约束。
- 已有项目可以调用 verify_run_gates 的 fast 套件并设置 registerDiscovered。缺失配置时，宿主对照登记项目的干净 HEAD 和隔离树，运行现有扫描器发现的入口，检查测试结果、命令修订号和基线后保存。命令发现、配置登记和成功执行须分别取证。只输出构建成功、没有可识别测试计数的项目当前不能用此入口自动登记。

### 无 package.json 的首次验证

空项目的首个任务可能同时交付模块和 Node 内置测试。此时仓库探测看不到测试文件，`git status --short` 也不能证明实现正确。项目应在首次真实测试成功后自动保存验证命令。

- 仅当冻结任务没有规划根 `package.json`、首项是唯一无依赖的顶层任务、范围与派工一致时，才识别直接运行的 `node --test` 命令。优先读任务的 `verify`，兼容旧格式中该任务缩进正文内的唯一命令。任务卡和测试计划必须分别给出同一条完整命令，每个测试文件都必须在授权范围内。
- 派工复用冻结指纹、空仓检查、隔离候选、断言检查与真实 Node 测试计数。禁止额外创建清单文件。所有测试通过且候选树与验证树相同时，按仓库 ID 和预期修订号补齐缺失的配置。已有有效命令保持原值。
- 验收覆盖旧格式、结构化格式、歧义与越界拒绝、失败后重试、成功后重读配置及隔离树复验。首次登记不代替后续任务的独立验收。

2026-12-16 在 Windows 的临时 Git 克隆与隔离 SQLite 中复现。首项范围为 `engine.js` 和 `tests/engine.test.js`，旧版任务正文、任务卡与测试计划都指定了 `node --test tests/engine.test.js`。使用固定的最小代码提案，经真实线程派工、Git 工作树和 Node 测试执行。首次断言失败，配置保留 `git status --short` 和版本 0。原线程修正后 1 项通过，自动登记为版本 1。复验、重复继续和重启均保持版本 1，跨项目与旧版本写入均被拒绝。该实验只验证宿主登记流程，未调用在线模型或验收实际业务实现。

同次 lint、typecheck 和 build 通过。定向回归 15 项通过，缺少 Go 跳过 1 项混合项目用例。真实 Electron CDP 在亮色 1440×900 与暗色 1280×720 下核对了登记值，Chat、Tasks、Inbox、Flow、Files 和实机验收页均无控制台错误。截图和运行摘要保存在本机 `.isolated/standalone-command-proof/`。

## MCP 证据与协议

原工作台记录的服务是 node_repl，消息为“Allow Codex to use electron?”，Schema 是无字段对象。Codex 日志记录了原 elicitation 的 Cancel，工作台记录 expired。原记录没有完整的 _meta。旧转换器把非已知工具审批的 form 生成为单一文本问题，再对用户输入直接 JSON.parse，yes 在 IPC 处理处抛错。

工具调用审批使用正式的 Codex 标记和服务名；普通 form、openai/form、openaiForm 使用表单 Schema。零字段对象需要人确认。标准类型的非空表单使用字段、选项与必填校验。无法支持的 Schema 提供原因，保留拒绝和取消。已挂载宿主的有限只读操作可以复用授权，指定仓库的探测须匹配当前项目。普通外部服务的空表单没有自动许可。

在 Windows 的真实 Electron 及 Codex GPT-6-Luna 中，测试用本地 MCP 工具先请求调用许可，再通过 elicitation/create 独立请求零字段表单。实际卡片没有输入框。样本服务在允许和拒绝两轮分别收到了以下脱敏回执。

```json
{"jsonrpc":"2.0","id":"sample-consent","result":{"action":"accept","content":{}}}
{"jsonrpc":"2.0","id":"sample-consent","result":{"action":"decline"}}
```

单独的真实 CLI 超时实验设置 25 秒流式空闲阈值。审批挂起约 90 秒后记录 expired，样本工具执行次数为零，模型调用结果 timedOut 为 false。上述样本没有执行 Electron 计算机控制操作。真实项目使用的 node_repl 工具及其请求详情仍应按原会话授权。

## 回归与开放验收

Windows 的定向套件覆盖草稿范围、初始化计划、MCP 请求 ID 与单次回传、持久会话、派工、冻结漂移、TestPilot 及失败验收阻断。实际截图和私人工作区日志保存在本机。项目 PR 记录本轮运行结果、基线对照与尚未闭环的步骤。

恢复四则运算实验时，从原项目会话查询现有 arithmetic-practice 的 status，检查线程、文件与版本后继续对应的 PM 和架构派工。磁盘文档齐备后进入 review、revise 和人工冻结。超时的旧 RPC 已结束，应从原会话针对那一个动作重新申请许可。

### 本轮实测结果

- Windows 上 lint、typecheck、build 成功。30 个定向测试通过。最终 verify:gates 共 324 项，通过 294、失败 18、跳过 12。未修改基线共 319 项，通过 289、失败 18、跳过 12。按用例名逐项比对，两组失败完全一致。
- 真实 Electron 中，空仓与 Harnessless 隔离克隆的 Chief 均完成 Ground、派发并启动 PM 与架构 Worker。两个渲染进程均记录 0 console errors。最终 SQLite 记录四个线程均 failed，模型返回空编辑列表或不完整 JSON，两处工作流均停在 drafting，授权目录中没有产出的 Markdown。未完成独立评审、修订、人工冻结与交付。
- 单独的真实 Codex 初始化实验产生了候选，未满足已规划脚本与断言检查，验证命令未登记。Brownfield 主管路径没有取得登记和执行成功回执。早期副本有 Worker 模型路由配置不一致，最终两组使用团队许可的 Codex Luna。
- 空字段 MCP 的接受、拒绝与过期有真实回执。带类型字段有协议回归覆盖，单独工作台未能选定授权模型，缺少该次 UI 成功提交的证据。当前验收状态为阻塞。
