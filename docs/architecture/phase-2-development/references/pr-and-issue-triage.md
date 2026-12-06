# PR and Issue Triage

外部 GitHub PR 和 Issue 作为 `Signal` 进入 Phase 2，不走盲目看 Diff 提风格意见的旧套路，而是先做价值判断和第一性原理独立推演，再对照决策。

## Five-step triage flow

1. **Problem extraction.** 剥离代码实现细节，先还原这个 PR 或 Issue 试图解决的真实问题与复现场景。
2. **Value gate.** 对照项目目标与 `CONSTRAINTS.md` 判断该问题是否值得解决。不值得解决（偏离产品边界、制造维护债、无复现价值）直接起草礼貌清晰的关闭说明，经人工确认后关闭。
3. **Independent derivation.** 确认值得解决后，先不急着顺着 PR 代码挑毛病，让 Agent 基于当前代码库**独立推导“如果自己来做会怎么设计”**，形成客观参照系。
4. **Compare and route.** 把外部 PR 改动与独立推导方案逐项比对，明确归入 A、B、C 三条路线之一。
5. **Local Before/After proof.** 无论走哪条路线，合并进主干前必须在隔离 worktree 本地实跑，产出「合并前 vs 合并后」的实机对比截图或验证报告。

## Three routing outcomes

| Route | Condition | Execution steps |
| --- | --- | --- |
| **A. Direct merge** | PR 思路清晰，质量不逊于甚至优于独立推导方案，无设计硬伤 | 在隔离 worktree 拉取分支跑通内环与实机对比验证 → 生成 Before/After 证据 → 合并 |
| **B. Merge + Followup** | PR 方向正确，但边界处理、测试覆盖或局部命名有小瑕疵 | 在隔离 worktree 内先合并该 PR → 立刻追加 1 个干净的 Followup Commit 补齐边界与测试 → 实机验证通过后合入 `main` |
| **C. Re-implement + Co-Author** | 问题真实有效，但 PR 设计方向不对、引入过度耦合或改动面过大 | 关闭原 PR 并清晰说明原因 → 在隔离 worktree 按更优方案重新实现并实机验证 → 提交记录强制附加 `Co-authored-by: <原 PR 作者>` 尊重贡献 |

## Small-slice discipline

- 凡是自研实现或拆分任务，单个 PR 保持单一职责与小体积，把改动面压到人类 2 分钟内能看清架构影响的尺度。
- PR 审查不做逐行代码风格纠偏，只关注设计方向、P0/P1 安全与成本风险，以及本地实机对比证据是否过关。
