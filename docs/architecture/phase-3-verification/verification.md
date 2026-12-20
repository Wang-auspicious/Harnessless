---
name: phase-3-verification
description: >-
  Phase 3 of Harnessless. Replaces static AI code nitpicking with write-isolated
  live verification, 30-second visual evidence bundles, risk-stratified P0/P1
  security/cost audits, spec compaction, and post-merge regression attribution.
---

# Phase 3: Verification and Delivery

代码能编译、单测全绿不等于能交付。Phase 3 砍掉空耗 Token 的静态代码风格审查，用**写隔离的真实运行环境**把改动跑通，把结果压缩成人类 30 秒一眼能判对错的证据包，再按风险分级完成合入与归档。

![Evidence-First Verification & Feedback Loop](../assets/live-verification-loop.jpg)

## Flow

1. **Boot hermetic testbed.** 新开零历史验收会话，按 `test.md` 拉起隔离 worktree、动态空闲端口、临时隔离数据库、脱敏环境变量与本地协议回环接收器（HTTP Webhook / SMTP / WebSocket / 无头或非抢焦 Chromium CDP）。
2. **Run live probes & scenario mocks.** 实跑正常交互路径、故障注入（超时、HTTP `503`、畸形输入）与盲测边界用例；前端与多态接口自动 Mock API 响应一次跑完空态、长文本、权限拒收等全场景。
3. **Pack 30-second evidence.** 自动产出低负担证据包并索引入 `evidence.md`：新功能给实机截图与录屏，修 Bug 或合 PR 给同视口「改前 vs 改后」对比截图，后端与 CLI 给可视化 HTML 验收报告。
4. **Rework or grade risk.**
   - 任一探针失败：按 `PROBE-XX -> REQ-XX -> Task` 打包 stderr 与失败画面定向打回责任线程，不全局返工。
   - 全部通过：走风险分级（`Low / Medium / High`）；若命中安全、权限、资金/成本或数据迁移高敏触发器，追加定向 P0/P1 深审。
5. **Ship, compact & learn.** 达标且通过人类确认（或满足已挣得的低风险自动合入阈值）后合入主干；把 `changes/<id>/specs/` 原子压缩进长期 `docs/specs/`，刷新 `CONTEXT.md` 并归档变更包。上线后若暴露回归，自动回溯原始变更生成修复 Signal 并补齐漏掉的约束与探针。

## Never

- **禁止编码 Worker 读写 `test.md` 与 `verify/` 目录.** 工具层硬性拒绝，防止改松断言或 Mock 骗绿灯。
- **禁止把静态 AI 看 Diff 当成验收手段.** 没有实机运行证据或对比截图不得标记 `verified`。
- **禁止对常规 PR 做风格与细枝末节拉扯.** 代码格式交给确定性 Linter，深审只盯 P0/P1 安全、成本与数据完整性。
- **禁止测试环境直连宿主机生产密钥或真实外部用户通道.** 所有外部副作用必须路由至本地回环接收器。

## REQUIRED 验收

从[两阶段评审](../phase-1-requirements/references/hama-loop.md)承接的义务必须在当前候选的 TestPilot 运行中逐项通过。验收决议绑定测试回执、候选版本及冻结计划，换版后重新核验。Worker 自述、计划执行和过期证据均不能放行。

## 候选与证据的有效期

每个冻结节点需要独立审校及 QA 在只读原生会话中分别给出回执。任务依据包含冻结身份、执行树、原责任线程和依赖回执。上游修订后，受影响节点重新核验。历史签收数量单独展示，缺少执行身份的旧回执不能解锁新候选。

系统验收核对当前集成提交、树、冻结计划、来源、测试文件与执行环境。仅当身份和环境仍匹配时复用已完成阶段。候选变化后重新执行相关阶段，系统级测试仍覆盖全部套件。已登记的测试出现字节变化时，只有基于上一版本的定向验收修订，在原范围逐文件保留原文并追加内容，才允许继续复验。所有实际断言和截图要求保留。

Playwright 的正式回执同时接收最终尝试的内嵌 PNG 和隔离输出目录下的普通文件。宿主校验图片内容和文件名，不从报告中指定的外部路径读取附件。套件证据总量上限 8 MiB，单次验收最多 16 个附件，优先保留截图。截图超限时报告证据不完整并阻止签收。工作区预览和声明写入范围的图片仍使用各自的原有限制。


显式截图步骤先取得系统实测。上游修订后须核对相同冻结链、未被改动的下游交付文件以及新候选的系统截图，并将新证据绑定到双审。当前候选的系统测试已通过但节点双审未齐时，验收卡列出待复核节点。只有节点齐备、追溯有效、当前系统证据及独立审校通过，才允许最终人工确认。

## Safety

验收失败不得被静默忽略，也不得由编码者自我签发通过。任何在合并后于真实运行中引发回滚或故障的变更，都会计入项目无悔合入率统计并自动触发门禁补漏。

## References

| Situation | Reference |
| --- | --- |
| 写隔离试验台、协议回环 Sink、API 场景 Mock、30 秒视觉证据包与定向返工 | [references/live-testbed.md](./references/live-testbed.md) |
| 风险分级、P0/P1 定向审计、三态终结、存活性衰减、熔断器与检查点回退 | [references/risk-and-recovery.md](./references/risk-and-recovery.md) |

### 节点证据与补充核验

原生工具在已交接任务上附带本地发布字段时，宿主只接受与原任务文件清单逐项完全一致的冗余引用。按冻结指纹、线程和责任角色校验后，限定命令只能在绑定的集成树上重验。更改范围、发布目标或命令均不在此授权内。

集成检查点回执仅可证明检查点步骤。测试覆盖和功能行为必须引用交付文件。若独立角色给出通过意见却没有有效引文，只允许同一角色针对相同证据进行一次格式纠正，宿主在调用前持久化预约。无法证明的步骤保持待复核，已经有效的其他步骤继续生效。存在真实拒绝时优先保留拒绝及其证据。修订涉及测试草稿时，独立审校和 QA 同时获得原失败用例材料及后续运行结果。
