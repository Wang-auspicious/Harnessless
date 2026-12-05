# TestPilot-QA 后端接口

使用现有 HTTP 服务和鉴权配置。`GET` 读取接口无需请求体。

| 路径 | 返回 |
| --- | --- |
| `/api/missions/:id/testing` | Mission 当前关联的 Changes，以及各 Change 的计划、图、历史报告、指标和验收追踪 |
| `/api/changes/:id/testing` | 相同结构，`changes` 只包含指定 Change |
| `/api/changes/:id/testing/:reportId/artifacts/:index` | 本条测试报告中的 PNG 或 ZIP 文件，按报告的 `artifacts[].index` 下载 |
| `/api/missions/:id/evidence` | 现有签名摘要和事件链。包含 QA 记录时，附加 `bundle.testing` |
| `/api/missions/:id/events` | 通过原游标读取有序 Mission 事件 |

### 数据及版本

`changes[]` 包含 `changeId`、`repoId`、`executionMode`、`executionEpoch`、`nodes`、`edges`、`reports`、`traceability` 和 `metrics`。在联合 WBS/Execution Graph 使用 `nodes[].testing.role` 标识 `generation`、`gate` 或 `regression`，用 `developerCode` 查同阶段的开发任务。`nodes[].status` 延续正常 Change 状态。`reports[].decision` 细分为 `PASS`、`FAIL`、`NOT_RUN`、`SKIPPED`、`BLOCKED`、`REVIEW_REQUIRED`。`reports[].cases` 提供文件、名称和状态。`coverage.lines` 或 `coverage.branches` 为 `null` 时表示不可采集。

报告记录 `id`、`missionId`、`repoId`、`changeId`、`nodeId`、`executionEpoch`、`changeVersion`、`executionMode`、`attempt`、`baseCommit`、`tree`、`suiteDigest`、冻结需求基线引用、规格和策略摘要、运行环境、时间、退出码、执行时长、缺陷和有界日志。通过报告需绑定 Git tree 和独立套件 blob 摘要。PNG 和 Trace ZIP 提供媒体类型、大小、SHA-256 和索引。报告 JSON 只含媒体元数据。`handoff.testedSourceRevisions` 与 `handoff.evidenceRefs` 提供现有回归树和当前测试证据的引用。

验收追踪返回开发任务关联的 FR/NFR、AC，及测试通过与历史证据引用。`verified` 表示对应测试门禁通过且报告属于当前 epoch。`unverified` 表示已有运行但尚未满足验证条件，`planned` 表示已关联但尚无执行，`manual_review` 表示没有配置自动测试映射。验收验证率分母是 Change 登记的全部 AC。代码覆盖率由测试工具独立测量。

### 审核与流式更新

实时进度走现有 SSE `change.progress`。收到门禁状态更新后可刷新报告接口。Mission 域事件 `testing.executed` 包含 `changeId`、`nodeId`、`reportId`、`reportSha256`、`executionEpoch`、`attempt`、门禁结果和候选版本。`testing.source_repair_requested` 记录人工选择修复的 Coding 节点。统一界面可利用这些引用绘制测试历史。独立 Evaluation 可以从 evidence 查询候选版本和实际 Pass/Fail 证据。

继续生产修复时沿用 `POST /api/missions/:id/decisions` 的门禁 ID、目标摘要及幂等键。该门禁的 `kind` 为 `build_escalation`。审核确认的修复提交 `action: "resume"`，`feedback` 以 `repair_source ` 开头并附上基线依据，如 `repair_source AC-1 要求拒绝空报名`。普通 `resume` 会重试当前阻断节点。跨阶段需求修订应从现有基线演进入口处理。

## 集成报告与修复

测试查询中的 `integrations[]` 返回集成组计划、阶段、层级、节点状态、当前报告及已放行的树。`reports[].integration` 包含成员或依赖组的 `sources[]`（任务或组键、树和来源报告）、`stagingTree`、集成范围、`regressions[]`、`failedSuite` 和 `snapshotRef`。顶层 `tree` 是实际受测的拼装树，`baseCommit` 是拼装基线。`snapshotRef` 只出现在所有集成和回归测试通过的报告。`testing.executed` 事件也包含 `groupId` 和 `snapshotRef`。报告里的 `double` 标记局部 Driver、Stub 或 Mock。

审核集成失败时，`feedback` 使用 `repair_source <阶段/任务> <依据>`，例如 `repair_source P1/1.2 保持原有首座预约行为`。任务必须是当前阶段、仍有预算的本组成员。重跑会重新执行其任务门禁、组集成和相关回归。相同幂等键返回已有决定。超过组预算的恢复请求返回 `409`，旧快照继续保留。

## Staging 调用契约

可信宿主中可给 `executeTestSuite` 或现有候选执行入口传入 `target: {id, baseUrl, revision}`。执行器给目标测试传递 `HARNESSLESS_TEST_ENVIRONMENT`、`HARNESSLESS_TEST_BASE_URL` 和 `HARNESSLESS_EXPECTED_REVISION`，并在报告写入 `target`。Playwright 的 `use.baseURL` 从该变量读取。实际部署版本由套件通过健康或业务响应断言，报告中的 `target.revision` 表示调用者的期望版本。运行仍受套件超时和现有 Runner 资源控制。

需要结构化浏览器诊断时，通过 `testInfo.attach` 提供名为 `harnessless-browser-diagnostics`、类型为 `application/json` 的附件，正文包含 `consoleErrors` 和 `networkErrors` 字符串数组。结果写入 `browserDiagnostics`。截图和 Trace 使用既有 Artifact 接口。
## Mission 工程文档与一致性

沿用现有 Mission 服务的认证和生命周期。以下路径中的 `id` 为 Mission ID。

| 请求 | 结果 |
| --- | --- |
| `GET /api/missions/{id}/engineering/documents` | 所有 Markdown 版本及其 Artifact ID、摘要、审批状态、上游引用、源码基线和版本下载地址 |
| `GET /api/missions/{id}/engineering/documents/{name}.md` | 指定文档当前版本，响应类型 `text/markdown` |
| `GET /api/missions/{id}/engineering/documents/{name}.md/{revision}` | 下载不可变的历史版本，使用 Artifact Hash 作为 ETag |
| `GET /api/missions/{id}/engineering/bundle` | 返回 `files` 字典，键为文件名，值为带产物元数据的完整 Markdown |
| `GET /api/missions/{id}/engineering/planning` | 结构化 QA 策略与历史、基线及 Pre-Coding 报告、当前门禁判定、批准回执及变更影响 |
| `GET /api/missions/{id}/events` | 原生 Mission 事件流，包括 `planning.model_invoked`、`qa_lead.planned`、`consistency.checked`、`consistency.baseline_reviewed`、`consistency.admitted`、`consistency.invalidated`、`coding.started` |

文档名为 `requirement`、`spec`、`task`、`test`、`test-report`、`traceability`、`consistency-report` 或 `change-impact-report`。尚未产生的文档下载返回 404。增量流程产生影响报告。技术上仍使用 `plan_review` 人工门禁，`targetId` 与 `targetHash` 指向具体一致性报告。使用原有 `POST /api/missions/{id}/decisions` 处理 `approve_plan`、`resume` 或 `reject`。可用操作以当前门禁返回的 `options` 为准。用失效的报告提交批准会返回 409。
