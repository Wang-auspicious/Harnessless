# Bottom-Up 增量集成实验报告

实验日期为 2026-12-01。基准是 `feat/test_qa` 的 `06128be12ebfbffc6f7a96bd9b1d55c9f3b5010c`，开始时工作区干净。使用本机 Node 24、Git、SQLite、已有 Python 和 JS 测试框架以及 Edge。测试代码和目标 Git 提交均位于临时样例仓。

## 基线与回归

通过 `git archive` 将 `06128be` 导出到 `.isolated/` 后运行上一轮测试。框架、历史样例和浏览器基线共 8 项通过。将 Mission 测试与浏览器一起在提升权限的进程运行时，旧 Mission 夹具有一次遗漏 QA 节点。对隔离副本以普通执行环境单独运行 `verify/testpilot-qa.verify.ts` 后，2 项均通过。增量完成后的 Mission 测试沿用这个普通执行环境，浏览器测试单独使用允许启动本机服务和 Edge 的环境。

| 验证 | 结果 |
| --- | --- |
| 原有 Mission 和任务级门禁 | 2 项通过 |
| 新增 Bottom-Up 验证 | 3 项通过，覆盖计划校验、Mission 局部修复和预算耗尽阻断 |
| 真实框架与浏览器 | 9 项通过，包括 pytest、Vitest、Jest、四个历史样例和两个 Playwright 用例 |
| 定向平台回归 | 9 项通过，覆盖 Twin-Graph、Git 工作树、Checkpoint、MCP 和候选复验 |
| 静态检查 | `npm run lint`、`npm run typecheck` 和 `git diff --check` |

## 原生 Mission 的真实 Git 与测试执行

样例包含 Database、工具、Service、前端和两个无关任务。应用实际通过 `MissionOrchestrator`、`RequirementClosureEngine` 和 `ContinuityEngine` 执行。Worker 响应和 Phase 独立认证由确定性夹具提供，Git 拼装、检出、进程执行、数据库和审批决议都使用真实实现。

时间摘录采用 UTC+8。该轮日志保存在本地 `.isolated/integration-mission-final.log`。

| 时间 | 观察结果 |
| --- | --- |
| 13:10:11.290 | Service 已开始编码 |
| 13:10:16.250 | Database Driver 发现首座缺陷并暂停，审核后只重做 Database |
| 13:10:20.168 | 前端 Stub 局部测试通过 |
| 13:10:21.866 | 工具集成组放行 |
| 13:10:22.778 | Database 集成组放行，慢任务仍在运行 |
| 13:10:22.782 | Service 正式集成开始 |
| 13:10:23.212 | 无关慢任务完成 |
| 13:10:26.285 | Service 局部套件已通过，集成后的 P1/A Driver 回归失败。前端组继续等待 |
| 13:10:32.435 | 审核后只重做 Service，第二次集成与 5 个回归套件通过 |
| 13:10:36.586 | 前端使用已放行的 Service 树完成真实模块级系统测试 |
| 13:10:38.202 | 末阶段前端系统套件在完整项目树上回归通过 |

Database 已放行树是 `ec090cda69004a1eb3c3cf703d8c076f8d01fc08`。实验用 `git ls-tree` 检查它包含 Database，排除了已暂存的无关任务和随后加入的 Service。Service 第一次执行对应 `ab4d5dbfe5a9b724b964a2e8a776f69ad4d01b5e`，保留失败报告。第二次放行树是 `a86673be41de396b6fc8821789d44e252a70ec65`，出现在前端组的来源报告中。Database 只产生一条正式集成报告，其 Git 引用经过校验并保持原版本。

另外验证了陈旧源树被拒绝、错误归属的修复请求被阻断、同一审批幂等键复放，以及尝试预算为 1 时禁止再运行失败的 Service。下游仍等待，已放行的 Database 引用保持可用。

## 真实浏览器与 Staging 调用

独立 Playwright 实验实际启动两个回环 HTTP 服务。前端向后端发送报名请求。接口错误字段导致浏览器错误，修复后同时验证空姓名与正常报名、后端响应以及目标版本。Playwright 报告包含截图、Trace 和结构化 Console/Network 诊断。运行结束后两个回环服务均已退出。

启用 `TESTPILOT_INTEGRATION_EVIDENCE_DIR` 可保存成功与失败报告及原始 PNG、ZIP。本次证据保存在 `.isolated/integration-browser-evidence/real-registration-vbSess`，四个媒体文件的 SHA-256 与报告匹配。失败报告有 1 条控制台错误，修复后的控制台和网络错误列表均为空。运行入口和环境变量见 [配置与运行](./README.md#本地演练)。

## 验证边界

原生 Mission 实验使用 Node 套件验证真实合成树，双服务浏览器实验直接调用同一测试执行器。尚未联跑由真实 LLM 驱动且以 Playwright 作为正式组门禁的完整工作台交付。跨 Phase 有计划和执行边支持，跨 Change 继续使用现有 Mission 依赖和上游版本同步。跨仓失效、部署环境的远程验收和 Big Bang 对照没有实测。本轮运行定向平台回归，没有重跑全量 `npm run verify`。
