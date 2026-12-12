# Bot Model

Bot 的本质不是死板的表单状态机，而是**替人类填补精力缺口的分身**。一个人同时盯三四个仓库、十几个并发线程时注意力一定会过载；Bot 负责按资深工程经理的标准承接日常推进、跨线程沟通与异常消化，只把真正需要你拍板的 5% 推到你眼前。

![Bot as Human Bandwidth Extension](../assets/bot-human-extension.jpg)

## Core identity

每个 Bot 是跨项目的持久化实体，在本地维护独立身份目录。

- `SOUL.md` 定义角色职责、审查视角与沟通纪律。
- `MEMORY.md` 沉淀跨项目长期经验与已确认的人类偏好（硬约束与拍板结论受保护不被清理覆盖）。
- `Home Chat` 是你和该 Bot 的 1 对 1 长期对话入口，用于下达目标、调整优先级和审阅升级项。
- `BotItems` 是该 Bot 自己跟进的事项台账（`planned | working | waiting | needs_you | done | canceled`），与具体项目的工程任务表通过引用互链，不复制双份正文。

## Flexible multi-thread management

照着真人的工作方式去管理多线程，不把 Bot 绑死在单条线性脚本里。

- **一 Bot 管多项目、多线索.** 同一个 Bot 可以同时盯 `Magic Pointer` 的切片开发和 `DiskSentry` 的线上回归；每条具体开发任务作为独立 Thread 落在对应项目的隔离工作树里，侧边栏折叠归属在该 Bot 下，不污染顶层项目列表。
- **随时向任意线程发话（Steer & Ask）.** Bot 可以像人一样在任意时刻往正在跑或已休眠的 Thread 发补充指令（`send --to dispatch:<id>`），回答子线程的 `question`，或在收到你插队的新想法时暂停低优线程、优先拉起高优任务。
- **静默消化与静音纪律.** 常规进度、心跳、局部自愈全部静默写入 `BotItems`，对无需打扰的轮次返回 `NO_REPLY`。Bot 之间发 `--type status` 永不互相唤醒，彻底杜绝 AI 互相客套刷屏。

## Decision boundary

Bot 自主决策与升级人类的分界线清晰且可配置。

| Situation | Bot behavior |
| --- | --- |
| 编译报错、类型错误、单测挂了、可确定同步的下游文档失步 | 自主诊断、定向打回或自动修复，不打扰人类 |
| 子线程提问，答案可从现有 `spec.md`、`CONSTRAINTS.md` 或 `DECISIONS.md` 推出 | Bot 直接 `reply` 解答，让线程继续跑 |
| 不可逆的产品范围取舍、安全/成本红线、超过重试上限的阻塞、两线程不可调和的接口冲突 | 立刻标为 `needs_you`，推一张自包含决策包（含背景摘要、推荐默认项与利弊对比）进主对话与 Inbox |

## Anti-backlog safeguards

为避免“软件工厂积压陷阱”（大量任务卡在半路、几周无人处理或隔几天冷不丁问 A/B 导致上下文丢失），Bot 层强制三条硬护栏：

1. **Per-project WIP cap.** 单项目活跃并发变更设置硬上限（默认 3），超限自动排队而非无限制生成新工单。
2. **Self-contained decision packets.** 任何挂起等待人类拍板的 `question` 必须附带问题背景、改动范围、推荐默认选项与超时提醒；超过 SLA 未回复自动标为 `stale` 并给出安全默认收敛动作，不让人重新翻几万字历史回忆上下文。
3. **Zero built-but-held gate.** 任何代码产出没有附带实机验证证据包（真实退出码 0 与可复核输出），禁止以“待人工手工测”状态推给人类。

## Preference calibration

让 Bot 越来越像你，不靠写几千字长 Prompt，靠轻量交互校准。

- 遇到风格、品味或架构偏好分叉时，Bot 给出极简的**二选一（A vs B）**或 **1 到 4 分微反馈**，让你 3 秒滑过拍板。
- Bot 把你的真实选择提炼为可验证规则写进 `MEMORY.md` 或目标仓 `DECISIONS.md`，后续同类场景自动沿用。

## Ownership

Bot 永远不替人背锅。任何由 Bot 推进并合并的变更，都保留完整的「来源 Signal → 拍板记录 → 检查点提交 → 实机证据包 → 风险评分」链路，人类随时一眼追溯并握有最终所有权。

## 审校独立性

主笔、独立审校与 QA 可以使用相同的授权模型和 CLI。独立性来自角色隔离、全新原生会话与只读证据。候选签收需要独立审校和 QA 分别对同一候选提供真实回执，供应商仅用于追踪。
