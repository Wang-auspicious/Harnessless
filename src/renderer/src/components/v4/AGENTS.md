# AGENTS.md — Chat composer, stream cards and neighbours

> 说明：本目录承载主对话流、消息卡片、Composer 及其相邻交互组件。

## Surrounding Components Contract

对话输入框（Composer）与消息流从不孤立渲染。修改 Composer、消息卡片、顶部挂件或底栏中的任意一项时，必须一并检查以下全部相邻组件：

- 顶部上下文面包屑栏与右侧 `Flow` / `文件` 切换按钮
- 主对话消息流与工具调用折叠块（`ClaudeStreamCards.tsx`）
- 后台协作汇总条（`BotWorkGroup.tsx`）与候选改动审查卡（`BotCandidateReview.tsx`）
- 轻量待决确认区（仅保留真正需要人拍板的事项；点击「让 Bot 处理」必须直接通过 `onPostMessage` 派发并自动归档，禁止只往 Composer 预填文字等人再敲回车）
- Composer 输入区本身与模型 / 思考档位 / 模式选择器（`MasterChatPane.tsx`）
- 局部可恢复错误边界（`RecoverableErrorBoundary.tsx` + `lazyWithRetry`）

## Visual & Layout Checklist

每次改动本目录组件后，必须对照检查：

- **禁止裸 `React.lazy` 与 `<Suspense fallback={null}>`**：所有按需加载子面板必须经过 `lazyWithRetry` 与带 `resetKey` 的 `RecoverableErrorBoundary`，点击 `Flow`、`文件`、`查看线程` 或子任务绝不能整页白屏。
- **状态点精确作用域**：`BotWorkGroup` 中的 6px 状态圆点必须使用精确子代选择器（`.cds-bot-worker-heading > .cds-bot-worker-status`），绝不允许全局样式把圆点拉成 20px 红胶囊。
- **头像诚实归属**：非 Bot 来源的历史归档或系统消息不得回退显示 Claude 星芒图标。
- **双主题与窄窗验证**：在亮色与暗色主题、常规宽屏（`1440×900`）与窄窗（`1280×720`）下检查左右对齐、行距、长中文标题单行省略（`min-width: 0`），避免元素重叠或卡片套卡片的堆叠感。
- **构建后再截图验收**：先运行 `npm run build`，再基于隔离克隆的真实 SQLite 状态库通过 Electron CDP 截屏检查 Chat / Tasks / Inbox / Flow / Files 且确认 0 console error。
