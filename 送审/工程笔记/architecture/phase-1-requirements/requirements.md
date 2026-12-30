---
name: phase-1-requirements
description: >-
  Phase 1 of Harnessless. Turns raw Signals into verified, modular specification
  baselines through script+probe grounding, prototype and PoC validation,
  HAMA-Loop convergence in one fixed council, and a frozen change package.
---

# Phase 1: Requirements

写错方向的漂亮代码是最大的浪费。Phase 1 的唯一目标是在写第一行生产代码之前，把“值不值得做、做什么、边界在哪、怎么证明做好了”全部钉死在磁盘文件里。

## Flow

1. **Ground.** 先跑 4 个 0 Token 本地脚本扫清目录、构建脚本、已有文档与 Git 状态；跨模块或老仓冷启动再按需派 1 到 3 个只读探针深读源码，产出带 `path:line` 引用的 `GroundingReport`。
2. **Triage.** 按爆炸半径（改错最坏波及范围）分入 `T0` 到 `T3`：`T0` 单文件小修跳过会议直出变更卡；`T1` 主笔加 1 轮冷审；`T2/T3` 进入完整 `HAMA-Loop`。
3. **Grill & Validate early.**
   - 关键范围或业务假设不清晰时，用极简二选一决策卡让人 30 秒拍板，不甩长问卷。
   - 涉及前端页面或复杂交互时，先用 Mock 数据做一版可点可看的本地原型确认方向。
   - 涉及引入新依赖或重架构选型时，在草稿 worktree 跑限时 PoC 并按 6 项 Agent 友好度指标打分。
4. **Converge (`HAMA-Loop`).** 正式语义评审分为需求与规格联合评审、任务与测试联合评审。第一阶段批准只允许继续规划。 在全局唯一的固定「需求评审组」内开一条独立话题，由 PM 主笔、Architect 补齐接口与权衡、独立 Bot 身份的零历史 Critic 针对证据冷审；纯技术漏项最多 2 轮自动收口，不可逆取舍交人类拍板并追加写入 `DECISIONS.md`（ADR）。
5. **Freeze.** 落盘完整的模块化变更包（`proposal.md`、`prd.md`、`design.md`、`specs/<capability>/spec.md`、`tasks.md`、`test.md`、`evidence.md`），过跨文档一致性检查并记录 SHA-256 指纹，移交 Phase 2。

## Output contract

Phase 1 交付的不是口语散文，而是机器与人类双可读的契约包。

- `proposal.md` 说清 `Why`、`What Changes`、`Capabilities` 与 `Non-Goals`。
- `prd.md` 每条需求带稳定 `REQ-ID`，按 EARS 句式写清触发条件、量化边界与正常/异常 `GIVEN / WHEN / THEN` 场景。
- `specs/<capability>/spec.md` 按能力拆分，只写 `ADDED / MODIFIED / REMOVED` 增量契约。
- `tasks.md` 每条一行并附隐藏 HTML 依赖与检查点元数据，直接驱动 Phase 2 多波次执行图。
- `test.md` 在写代码前就定死验收标准、隔离环境拓扑与客观断言。

## Never

- **禁止为单次需求新建群聊.** 始终复用同一个固定的「需求评审组」，每个需求在群内按独立话题推进。
- **禁止跳过代码探底写需求.** 无 `GroundingReport` 不得起草 `proposal.md` 或 `prd.md`。
- **禁止写出两行空壳或口语化 PRD.** 写入层原生拦截无 Frontmatter、口语小标题与无量化形容词的文档。
- **禁止把无统一标准的对抗争论带进实现期.** 评审只认代码事实、边界反例和事前约定的验收标准，无硬伤只回 `APPROVE` 或 `NO_REPLY`。

## Safety

共识不等于批准。任何涉及产品范围删减、数据模型破坏性变更、安全或成本红线的 `VETO` 项，均不可被模型多数投票覆盖，必须暂停等待人类显式拍板并写入不可变 `DECISIONS.md`。

## References

| Situation | Reference |
| --- | --- |
| 脚本+探针摸底、老仓建档、原型与 PoC 6 维评分、HAMA-Loop 协议与提示词 | [references/hama-loop.md](./references/hama-loop.md) |
| OpenSpec 完整文档模板、Frontmatter 契约、EARS 对比样例与合入压缩 | [references/spec-artifacts.md](./references/spec-artifacts.md) |
