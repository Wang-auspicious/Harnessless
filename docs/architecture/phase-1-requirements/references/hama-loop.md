# HAMA-Loop

HAMA-Loop 负责把原始 Signal 收敛为经过事实核验、早期原型验证和零历史冷审的冻结规格包。

![HAMA-Loop Council](../../assets/three-bot-council.jpg)

## Ground

摸底分两层，脚本打底、探针按需深挖。

1. **Layer 1: 0-Token scripts (< 1s).** 4 个本地确定性脚本并发采集目录边界、构建测试命令、既有文档索引（支持自定义规格根目录）与 Git 状态（非 Git 目录返回 `isGitRepo: false`，不报错也不私自 `git init`）。若目标仓缺少基线文档，先触发 [environment.md](../../foundation/environment.md) 的冷启动建档。
2. **Layer 2: Read-only probe agents (on demand).** 面对 `T2/T3` 跨模块需求时，并发派 1 到 3 个只读 Sub-Agent 深读受影响模块的源码、表结构与现有测试，汇入同一份带精确 `path:line` 的 `GroundingReport`。

## Triage

按爆炸半径（出错最坏波及面）分流，小改动绝不走重流程。

| Tier | Blast radius | Actors | Early validation |
| --- | --- | --- | --- |
| `T0` | 单文件小修，不动接口与表结构 | 总管直通 | 无，直接进内环实现与验证 |
| `T1` | 单模块向后兼容特性 | PM Bot + 1 轮冷审 Critic | 精简变更包，省略 `design.md` |
| `T2` | 跨模块、状态机、表迁移或并发控制 | 固定需求评审组 + 人类拍板 | 涉及 UI 先出 Mock 原型 |
| `T3` | 0→1 新立项、跨仓契约、鉴权/资金安全 | 固定需求评审组 + QA Verifier + 强制人工签批 | 原型 + 新技术栈 PoC 6 维打分 |

## Early validation

写正式生产代码前，用最低成本验证方向与技术可行性。

### Prototype first (UI & flows)

涉及新页面或复杂交互流时，先在隔离预览里用 Mock 数据搭出可点击原型，让人类 1 分钟看清布局和交互路径。方向错了立刻推翻重来，成本不到写全栈代码的 5%。

### Tech spike PoC (new dependencies or architecture)

凡是要引入新库、新框架或重构核心引擎，先在草稿 worktree 里针对当前应用最棘手的一个真实痛点跑一次限时 PoC 并验证通过，按 6 项硬指标打分写进 `design.md`：

1. **API choice surface.** API 细碎变体越少越好，Agent 在唯一明确路径下出错率最低。
2. **Type safety.** 编译期类型约束能否直接兜住误用。
3. **Testability.** 能否在本地无外部依赖环境下快速黑盒测试。
4. **Cyclomatic complexity.** 引入的分支与状态复杂度增量。
5. **Doc quality.** 官方文档是否清晰准确、无过时陷阱。
6. **Deployment delta.** 构建、运行环境与运维成本的新增负担。

## Fixed council

全局只设**一个固定群组（需求评审组）**，在侧边栏恒定只占 1 行。每个 `T2/T3` 需求在该群组内开一条独立话题，成员持有独立只读会话，绝不污染日常私聊记忆。

| Bot | Role | Focus |
| --- | --- | --- |
| **PM Bot** | 主笔与单写者 | Working Backwards、显式 Non-Goals、EARS 句式、证据标注 |
| **Architect Bot** | 架构补充与边界校验 | 接口与迁移契约、ATAM 质量权衡、现有代码约束、被否决备选方案 |
| **Adversarial Critic** | 独立 Bot 零历史冷审 | Pre-Mortem 事前验尸、FMEA 边缘边界、EARS 歧义猎杀、STRIDE 安全检查 |

规格评审按 Bot 身份和独立回执判定。Critic 与 PM 或 Architect 可以使用同一模型，实际厂商覆盖单独记录。每名 Codex 评审者在本轮工作流的目标仓库开启零历史只读会话，核查当前草案和引用的源码。遇到原生线程写入者冲突时，用同一模型在新会话重试一次。执行失败须保留失败回执。冻结仍须关闭阻断意见和批注，并通过当前文档版本的正式复审与人工签批。

旧轮仅因供应商规则被判为 `partial` 时，正式复审可复用同阶段、同版本的完整原始冷审回执，记录原判和消息来源。每个阻断仍须匹配原作者、文档、逐项批准和角色投票。缺席、失败、版本不符或 VETO 不得据此关闭。

## Convergence loop

1. **Propose & Grill.** PM Bot 写 `proposal.md`，把前提标为 `user_fact`、`code_fact` 或 `assumption`。关键未知项用轻量二选一决策卡交给人类 30 秒拍板。
2. **Requirement + Spec 联合专项评审**（内部 spec）。在 proposal、PRD、必要的 design 与模块规格形成后统一开展。原始需求和 PRD 是正式审查对象。检查目标、遗漏、越界、歧义、Non-Goals、逻辑冲突及客观验收。核查规格在项目事实下的行为、数据、接口、状态、异常、重大风险、可实现性与可测性。逐条双向检查需求是否被正确承接。无需另开需求审查会，也不提前索要生产运行证据。
3. **Task + Test 联合专项评审**（tasks_and_test）。只在有效联合批准后执行。审查 tasks.md、任务卡和 test.md 的责任、依赖、可执行性、用例判别力、边界、隔离、清理、承接和跨文档一致性。依据已批准的需求与规格追踪到每项任务和测试。优先修复下游。上游确有矛盾时记录提出者、指纹、反例、关联需求与受影响文件，重新走修订与复核，不清空无关产物。独立一致性检查、必要人工签字和完整冻结仍是开发前置条件。
4. **批准与版本**。沿用 OpenSpec 文件树，禁止复制同义权威文档。原始输入、登记需求、决议、非目标、摸底与工程约束共同形成需求摘要。规格摘要覆盖 proposal、PRD、设计和规格。两个摘要、轮次、参与者和消息回执共同决定上游批准。仅任务或验收计划变化时保留上游批准。旧记录可读，缺失联合指纹不得当作有效批准。full 兼容请求根据当前批准选择实际阶段。
5. **收敛与预算**。每阶段首轮完整独立冷审。后续从上轮快照提取文件差异、条款和关联 ID，核查原反例、关闭条件、直接回归及重大新风险。基线不可信、范围过大或关键契约变化时扩大核查。轮次不构成批准。沿用两次自动修订上限，检查缺票、无效引用、重复项、关闭条件变化和连续零关闭，缺失回执不可当成同意。技术分歧按反例复核，真实业务取舍与 VETO 交人类。

## 问题与回执

每个正式 BLOCKING 和 REQUIRED 记录文件位置及九项内容，依次为类别、REQ-ID、证据、反例、影响、当前或后续处理原因、最小修复、关闭条件、责任人。保留原始意见。禁止仅靠相似措辞降级或合并。

|类别|必要角色|
|---|---|
|business|PM 和独立审校|
|technical、boundary|独立审校|
|test、verification|QA 和独立审校|
|risk|PM、架构、QA 和独立审校|
|未识别|沿用相应等级的保守角色集合|
|VETO|必须有人工决议|

格式、指纹、精确引用、任务图和覆盖关系由宿主核验。语义关闭使用本轮同消息、同摘要、逐条原文核验的票。仅当唯一关联、作者、文件和原始意见一致时，允许以 Finding ID 解析批注。失败角色、无效 JSON、重复票及失效引用不能贡献关闭票。

REQUIRED 允许上游通过，冻结前必须有可执行承接。任务步骤保留独立的 Finding ID，任务卡和任务元数据关联同一需求。test.md 同行写明 AC 编号、Finding ID、REQ-ID、任务号和可观察断言。用 revise 登记 acceptancePlan，关联同一必选 AC 与 TestPilot 真实套件。实现者和验收者各负其责。候选须通过当前冻结版本的真实验收与独立签收。只有验收批准时匹配的通过回执可关闭，持久化候选、任务、用例、证据 ID 与时间。候选变化或回执失效时禁止沿用。

## Preset prompts

以下指令固化在各 Bot 的 `SOUL.md` 中默认生效。

### PM Bot

```text
基于用户意图与 GroundingReport 起草 proposal.md、prd.md、design.md、specs/<cap>/spec.md 与 tasks.md。
每条前提标注 [user_fact]、[code_fact: path:line] 或 [assumption]。
prd 必须使用 EARS 句式并配 GIVEN/WHEN/THEN 正常与异常场景；spec 必须使用 ADDED/MODIFIED/REMOVED 算子。
禁用口语化小标题和模糊形容词。修订只做条款级补丁，严禁省略未修改章节。
```

### Architect Bot

```text
对照 GroundingReport、CONSTRAINTS.md 与 DECISIONS.md 核查草案。
补全接口契约、数据迁移与回滚、并发锁、延迟预算及 Windows/POSIX 差异，至少给出 1 个被否决备选方案。
无硬伤只回 APPROVE 或 NO_REPLY；有问题最多提 5 条带 file:line 证据的结构化意见。
```

### Adversarial Critic

```text
零历史冷读 GroundingReport 与草案，只在写代码前抓真硬伤：
1. Pre-Mortem：上线 6 个月后失败的前 3 个未防护根因。
2. FMEA 与边界：N=0、N=1、溢出、超时、半写入、重试风暴与并发竞态。
3. 可测性：缺少触发条件、状态转移或客观黑盒断言的条款。
4. STRIDE：伪造、篡改、抵赖、日志泄密、无界输入 DoS 与越权。
零客套，零代码风格挑刺。无问题只回 APPROVE 或 NO_REPLY；有问题最多提 5 条带反例的意见。
```

### 规格复审与历史批注

冻结时复查本变更的未结批注，兼容 v1 台账。每项指定的必需评审独立提交批注编号、意见和可核验的原文证据。仅在同一份文档的正式评审通过且逐项达成一致后，自动关闭对应批注及关联问题。缺席、证据不足和仍需修改的批注继续阻止冻结。分歧、否决和必要的最终签字在项目对话内处理，保留人工表态和决议。已确认的版本解决最后一项后继续冻结。验收覆盖旧台账、过期回执、同模型独立评审及冻结清单。
