# TestPilot-QA 验证记录

Bottom-Up 增量集成的基线复跑、版本化 Git 实验与真实前后端证据见 [增量集成实验报告](./Integration-Validation.md)。

- 日期为 2026-12-01。仓库为 `main`，起点 `cebe182e275568efeb3609575bee55d59735b179`。
- 默认 Node 18 低于项目要求。本次使用设备已有的 Node 24.22.3。根项目依赖按 lockfile 下载，安装时禁用生命周期脚本。实际 Python 和 JS 测试框架放在仓库忽略的 `.isolated/` 内。
- 本地 Docker CLI 已安装，但 Docker daemon 不可达。实验使用受信任的样例、Git 快照和已有进程 Runner。未使用真实模型。

## Mission 联合执行

`node --test verify/testpilot-qa.verify.ts` 通过。实验从 Mission 执行器启动，经 `RequirementClosureEngine` 创建联合图，并用实际 `ContinuityEngine`、SQLite 和 Git 工作树运行。开发和测试生成使用确定性 Worker，旧独立认证由测试桩返回。测试门禁实际调用 Node 测试运行器。

下表摘录 2026-12-01 本地时间（UTC+8）的 `change.progress`：

| 时间 | 事件 |
| --- | --- |
| 11:56:19.318 | A 开始编码 |
| 11:56:19.319 | A.tests 开始独立生成 |
| 11:56:19.320 | B 开始编码 |
| 11:56:20.192 | A 候选通过并合入 |
| 11:56:20.506 | A.qa 开始第一次局部测试 |
| 11:56:21.107 | 真实测试运行，但未见 AC 对应案例，返工测试生成 |
| 11:56:22.183 | A.qa 使用更新后的套件再次执行 |
| 11:56:22.884 | A.qa 通过 |
| 11:56:22.885 | C 开始 |
| 11:56:23.906 | B 完成 |

该实验断言首次测试缺口、自动补测后的测试集摘要变化、C 的解锁顺序和末阶段回归。也验证了 Coding 修改独立测试、Testing 修改生产代码及手工跳过结构化门禁均被拒绝。证据包包含三份报告和三条测试事件，事件链与包摘要校验通过。旧代际的报告不会计入当前验收验证数。

局部进程实验实际执行正常、跳过、零测试、代码语法错误、测试语法错误和业务缺陷场景。正例通过且收集行覆盖率，其余场景均阻断。报告把测试文件的语法错误路由给 Testing Worker，把归因尚需审核的失败保留给人工。测试仓内 Git 提交和检查点仅用于临时样例。

## Python、JS 和浏览器

显式启用环境配置后，`node --test verify/testpilot-frameworks.verify.ts` 的 8 个用例全部通过。

| 用例 | 实际结果 |
| --- | --- |
| pytest | Python 业务分支被实际调用，收集行覆盖率和 100% 分支覆盖率，案例映射通过 |
| Vitest 3 和 Jest 30 | 独立触发零值缺陷，修复生产函数后回归通过，两者均产生真实覆盖率报告 |
| SE1 / SE2 | `basic`、`advanced_project`、`edge_cases`、`multi_module` 的历史源码与归档测试复制到临时目录运行，全数通过 |
| Playwright 1.57.0 + Edge | 实际启动回环 Web 服务和浏览器，抓到空报名被错误接受。修复后验证空表单拒绝与正常表单提交，采集 PNG、Trace ZIP，并验证测试结束后服务已退出 |

Playwright 实验的修复由夹具写入。Mission 试验覆盖了框架执行、测试生成和覆盖缺口返工，浏览器缺陷到真实 Coding 模型的完整闭环尚未验证。

## Harnessless 平台回归

- 初始 `npm run verify` 由于缺依赖止于 lint。切换为现有 Node 24 后基线后端运行也报告 `ws` 缺失、Go 不在 PATH、跨卷用例受环境限制。
- 安装后运行全量 `verify:gates` 的一次结果为 101 通过、2 失败、5 跳过。跨卷测试最初因宿主 npm 缓存访问失败，指定工作区缓存后复跑到 pnpm 离线取包并报 `ERR_PNPM_NO_OFFLINE_TARBALL`。另一失败为 Go 命令缺失。带候选认证和防篡改的针对性测试通过。
- lint、后端及前端类型检查和构建通过。Twin Graph 几何探针使用本机 Edge 检查 12 个状态并通过。任务板浏览器探针在修改后的目录和从 `HEAD` 导出的基线副本中均在第 197 行失败，预期 `balance.ts`，实际为空。因此组合的 `npm run verify` 未全绿。

## 未验证范围

- 真实模型执行 Coding、生成和运行测试套件，以及完成工作台交付。第三轮在线规划结果见下文。
- 容器执行、跨仓上游变化后的 QA 全量重验、暂停和崩溃时的完整浏览器资源矩阵、真实审批下的生产修复与部署冒烟。
- 需求歧义及设计缺陷通过人工上游流程处理。尚未进行自动缺陷归因精度评估、真实模型 Token 对照或独立对照组基准。

## 第三轮验收

开发基准为 `feat/test_qa` 的 `3da8bb9`。用 Node 24 运行原生 Mission HTTP 服务、SQLite 和 Git 工作树。本地回归使用独立临时仓库和模型替身，在线规划单独使用真实模型。

| 检查 | 本轮证据 |
| --- | --- |
| 0→1 与增量 Mission | 原生 HTTP 流程的两条模拟 Mission 均交付。事件 `consistency.admitted` 先于首次 `coding.started`。规划门禁前检查四份工程规划文档，交付时检查导出、历史版本和审批状态。增量样例导出八类文档。 |
| 独立 QA Lead 与技术栈 | 模型替身分别提供 Python、JS/TS 和已有测试策略的输入。验证 `qa_lead` 会话、框架与案例映射、非法依赖重试、明确标识的配置回退，以及真正编译出的生成、任务门禁、Bottom-Up 集成和回归节点。 |
| 确定性检查 | 实际覆盖无效 FR、缺设计映射、必需 AC 无验证计划、非法测试依赖、旧 Artifact 引用、图循环、错误源码基线的测试证据、过期报告审批返回 409。 |
| 语义一致性与隔离 | 模型替身提交正确 ID 引用下的权限冲突，门禁阻断。修订后的对照通过。断言每次调用使用独立会话，原始上下文未写入长期对话。模型调用事件保存角色、结果、上下文和输出字节，以及适配器返回的 Token 用量。 |
| 语义服务故障 | 夹具连续返回适配器环境错误。模型调用每轮最多两次，门禁最多接受两轮修订重查。六次调用后状态为 `BLOCKED`，Coding 未启动。 |
| 历史源码漂移 | 对真实 Git 提交中的 Python 样例做静态检查。将参数和数据字段从 `user_id` 改为 `account_id` 后，检查器定位相应设计引用与源码文件。已有路由保持匹配。候选历史文档和模型替身的另一试验触发了 HAMA 之前的人工确认。 |
| 变更影响 | 报名样例改为取消后允许再次报名。影响报告记录已修改需求、活跃报名的唯一性约束、API、状态、开发任务及关联回归计划。源文件和 Git 版本使用真实夹具，设计与 QA 响应使用模型替身。 |
| 前两轮 Testing 回归 | 复跑测试生成、任务门禁、Bottom-Up、Driver/Stub、分类返工及证据绑定，并以真实 pytest、Vitest、Jest 和 Edge 运行框架回归。Edge 启动实际回环服务，保存 PNG 和 Trace ZIP。 |

新增一致性套件 12 项通过，在线用例默认跳过。将临时目录放入上级 Git 工作树后重跑一致性、工作树隔离及前两轮核心回归，合计 16 项通过。框架回归 9 项通过。全仓 ESLint、前后端 TypeScript 检查及 `git diff --check` 通过。Mission 事件、框架运行日志和 Playwright 附件的 SHA-256 保存在[本轮证据](../../evidence/testpilot-round3/)。

```powershell
node --test --test-concurrency=1 verify/engineering-consistency.verify.ts verify/testpilot-qa.verify.ts verify/testpilot-integration.verify.ts
```

框架和浏览器的环境设置沿用[测试指南](./README.md)。如有相邻 `hw1` 与 `hw2`，把 `TESTPILOT_VERIFY_HISTORY_ROOT` 指向其父目录。把 `TESTPILOT_INTEGRATION_EVIDENCE_DIR` 指向工程证据目录以留存两服务浏览器案例的执行报告和附件。

### 在线模型验收条件

2026-12-01，真实 `deepseek-flash` 经 `native-api` 完成独立 QA Lead 规划和语义检查。Mission `msn-6ad55f4d` 复用已批准的需求基线与已通过校验的软件设计，Pre-Coding Gate 的结构和语义检查均为 `PASS`。报告有 17 条文件范围重叠警告和 2 条语义警告，分别涉及模块入口和测试职责。Mission 等待人工审批，Coding 尚未启动。[在线事件与用量证据](../../evidence/testpilot-round3/deepseek-live-planning.json)

成功续跑新增 3 次调用，QA Lead 一次通过，语义检查在证据引用被拒后于第二次通过。Harnessless 记录该轮估算 0.012636 美元。本地回环回归补验了完整 JSON 重试、集成任务键、QA 失败后复用设计和语义证据引用，未追加付费请求。

为宿主配置可用模型后，以下命令用真实适配器跑到原生 Mission 的 Pre-Coding Gate 并核对 QA 调用事件。完整在线 Coding、真实测试和既有独立 JQA/SQA 认证使用[原生 Mission 运行示例](./README.md#运行示例)。

```powershell
$env:HARNESSLESS_VERIFY_LIVE_MODEL = '1'
$env:HARNESSLESS_VERIFY_LEAD_MODEL = '<已配置的模型标识>'
node --test --test-name-pattern='configured provider' verify/engineering-consistency.verify.ts
```

在线用例使用一次临时 Mission，运行到 Pre-Coding 门禁即结束。Mission 的模型费用估算预算设为 0.25 美元，实际计费由提供方决定。回环 HTTP 用例单独验证原生适配器只发送一次纯文本规划请求，无需外部提供方。

下一次操作员终端试跑通过 Git 基线，HAMA 请求在收到 HTTP 响应前失败。宿主 Node 对 DeepSeek 的无凭据 `/models` 请求收到 HTTP 401。回环实验用粘贴控制字符复现了同样的 `fetch failed`。适配器现在会在请求前识别格式错误的密钥，保留安全的连接错误码，并对明确的权限或证书错误停止传输重试。

操作员随后通过带鉴权的 `/models` 检查，并收到了真实 HAMA 模型响应。早期在线规划因根级 `id` 未通过 Schema。对 DeepSeek 的结构化步骤现使用 JSON Output，HAMA 提示包含明确的文档形状。系统仅移除 Schema 未声明的根级字符串 `id`，保留其他字段的严格校验。回环 HTTP 使用实际 native-api 传输覆盖需求澄清、提案、PRD、设计、QA Lead 和语义检查，六次请求即达到编码前门禁，保留阶段和用量摘要。[DeepSeek JSON Output](https://api-docs.deepseek.com/guides/json_mode/)

后续在线运行完成了需求阶段，软件设计因旧版 `stack` 校验阻断。设计、QA Lead 和语义检查现在有明确的 JSON 示例。技术栈允许非空文本、短列表或小型对象，并确定性写入设计文档。回环实验验证对象技术栈通过，以及完全缺失技术栈时维持阻断。恢复时从已批准的基线继续，三次需求阶段请求未重新执行。

在线验证现将检查点保存在忽略目录 `.isolated/live-planning-smoke`。同一仓库、适配器和模型的后续运行会复用已批准的需求基线。QA 模型规划失败后直接重查时，如需求、任务范围和源码提交仍然匹配，可复用已保存的设计。已有通过结果仅复查证据，失败后重查遵循原有修订预算。
