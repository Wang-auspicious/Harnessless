# Native chat tool trace & retry pairing

记录主管 Bot 对话流中「内部协议自修复错误外泄、连续重复工具轨迹刷屏、工作线程重试记录重复堆叠与小红点样式拉伸」的最小复现与修复不变量。

## Problem observed

在真实 `DiskSentry` 多方审查会话中，前端对话流同时暴露出四类渲染与数据配对缺陷：

1. **内部 `protocol` 自修复泄露**：主管 Bot 在 `requirements-collab.ts` 内解析结构化 JSON 失败并触发内部自修复重试时，把内部步骤 `protocol` 当成普通工具错误写进了面向用户的 `tool_trace`，导致主对话中出现多条红色「未能调用 protocol」报错卡片，但紧接着又正常输出正文，令用户无法判断任务到底成没成功。
2. **工具轨迹重复与标签生硬**：连续多次对同一任务调用 `task_upsert`、`note_or_adr_read` 等工具时，直接裸露原始英文函数名且未合并连续重复行。
3. **后台工作卡片红点变形与重试未折叠**：`accordee_yoji_theme.css` 中宽泛的后代选择器命中了 `.cds-bot-worker-status`，把 6px 圆形状态点拉成了 20px 宽的红色胶囊；同时同一线程失败重试后在卡片里叠出多条重复标题，却缺少一键跳转完整线程记录的入口。
4. **侧边栏残留被替代的旧失败重试**：早先因瞬时超时失败的线程，在同标题新线程成功后依然平铺在活跃列表里，没有折叠进 `历史线程`。

## Reproduction

1. 克隆真实 SQLite 状态库到隔离临时目录，使用 `dist/electron/main.cjs` 启动隔离 Electron 实例。
2. 打开 `DiskSentry` 主对话页，复现包含 `protocol` 失败记录、重复 `task_upsert` 轨迹与多次 `W0-4` 重试的真实消息流。
3. 自动化断言脚本：
   - `node --experimental-strip-types --test tests/unit/chief-stream-and-retry.verify.ts`
   - `node --experimental-strip-types --test tests/unit/task-group-title-and-sidebar.verify.ts`

## Change and invariants

修复落在 PR #40（`6a4794c`）、PR #41（`2703df6`）与 PR #42（`eae3990`），建立以下永久不变量：

- **内部协议步骤绝不进入用户轨迹**：`src/engines/requirements-collab.ts` 在写入 `tool_trace` 时过滤内部 `protocol` 自修复条目；`ClaudeStreamCards.tsx` 在渲染历史消息时同样过滤旧库中的 `protocol` 条目，兼容历史数据。
- **工具名可读化与连续去重**：所有编排工具在 `ClaudeStreamCards.tsx` 的 `PROJECT_TOOL_LABELS` 中映射为可读标签，连续完全相同的工具轨迹行合并展示。
- **状态点样式严格限定子代作用域**：`.cds-bot-worker-heading > .cds-bot-worker-status` 禁止宽泛后代选择器误伤其他状态点；`BotWorkGroup.tsx` 对重试尝试折叠去重并始终提供「查看线程记录」直达按钮。
- **被新成功替代的旧失败线程自动折叠**：`sidebarProjectTree.ts` 将 `createdAt` 早于同标题成功线程的旧失败记录收拢进 `historyNodes`。

## Verification evidence

- 单元/契约回归：`tests/unit/chief-stream-and-retry.verify.ts`、`tests/unit/task-group-title-and-sidebar.verify.ts` 全部通过。
- 真实 Electron CDP 复验（基于隔离克隆的真实状态库）：0 console error，`protocolErrors: false`，`BotWorkGroup` 状态点尺寸与重试折叠符合预期。
