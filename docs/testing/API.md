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
