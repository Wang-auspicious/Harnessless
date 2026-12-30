# Messaging and gates

处理完当前整批 `check` 信箱消息后，再发起下一次 `check`，防止遗漏中途到达的阻塞提问或升级告警。

## Broadcast & BotGroup routing

- 群组目标（`@all`、`@idle`、`@codex`、`@pi`）只投递给当前 Run 中存活的工作线程；仅在确实需要统一广播（例如规格冻结通知、统一中止指令）时使用群发，日常协作优先精确点名到 `dispatch:<id>` 或 `bot:<role>`。
- 在多 Bot 协作房间（BotGroup）中，成员 Bot 之间通过显式 `@mention` 发起点对点质询（`question`）与移交（`handoff`），被点名的成员 Bot 在同一共享对话流中用 `reply` 公开作答，所有决议与分歧留痕在同一线程内，不再拆成彼此看不见的孤岛对话。

## Decision gates

- 95% 以上的瞬时超时、可重试故障和例行校验在内部消化，不弹人工阻断卡。
- 只有真正涉及**需求范围变更、破坏性操作、规格冲突拍板**时，才发出 `decision_gate` 请求用户确认；用户处理后自动关闭对应待决项并唤醒继续推进。
