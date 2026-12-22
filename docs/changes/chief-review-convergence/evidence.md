# 主管裁决与自动推进验证

2026-12-22 在 Windows 和 Node.js 24.11.1 上完成。对应 [规格与验收范围](./spec.md)。

## 工作流

- 隔离项目使用实际工作流服务、SQLite 记录和磁盘批注。测试提供确定的评审回执。规格初审后两次修订仍有技术分歧，主管核对证据并采纳当前版本，原反对票仍可查，下一文件为 `tasks.md`。
- 修改快照、漏报问题、附加代签参数和业务争议均无法通过裁决。模拟数据库写入中断后，批注与验收记录保持原样。裁决完成后不能重放。
- 任务与测试阶段，同一文件在复评前连续两次实质改写触发裁决，重复登记相同内容不计数。未复核的版本仅可定向修订，经独立复核进入 `ready_to_freeze`。没有执行冻结、交付或外发。
- 纯修订确认不增加需求版本，真实用户补充仍能登记。页面任务只检查其他脚本语法、提前调用浏览器安装命令的清单在发布前退回。

## 运行结果

| 范围 | 结果 |
| --- | --- |
| `npm run lint`、`npm run typecheck`、`npm run build` | 均退出 0。Vite 提示部分分块大于 500 kB |
| 12 个相关单元测试文件 | 67 项通过，0 失败，0 跳过。沙箱限制创建硬链接后，使用独立临时目录在沙箱外完成 |
| 会话引导调整后的局部复验 | 原集合中的会话与工具、主管重试、计划投影 3 个文件共 22 项通过 |
| 构建产物 | Electron 主进程、preload、CLI 的 `node --check` 通过，渲染入口已生成，主进程包包含裁决实现 |
| 本地浏览器 | 沙箱中浏览器配置目录受限。沙箱外使用 `verifyPublishedTask` 与 `SandboxProcessRunner` 运行 `node check.mjs`，已安装的 Chromium 153.0.8010.12 单次无头启动，加载本地页面、点击后状态和 1280 / 375 像素布局均通过。无下载 |
| 真实 Electron | 隐藏窗口加载新构建和隔离 SQLite 副本。CDP 在临时项目 Review-Smoke、浅色、1440 × 900 下逐页点击并截图检查 Chat、Flow、Files、Tasks、Inbox。控制台错误和页面异常均为 0，退出码 0 |

定向测试通过 `node --experimental-strip-types --import ./scripts/test-scratch.mjs --test --test-concurrency=2 --test-timeout=80000` 运行。文件位于 `tests/unit/`，后缀为 `.verify.ts`。

- 工作流与追溯覆盖 `requirement-spec-workflow`、`requirement-trace`、`user-input`、`draft-document-gate`、`doc-annotations-and-acceptance-digest`。
- 任务与验收覆盖 `acceptance-draft`、`independent-review`、`local-task-plan`。
- 权限与会话覆盖 `project-operation-permission`、`native-session-and-thread-tools`、`chief-stream-and-retry`、`session-plan-projection`。

本次没有调用在线模型或重跑目标项目。页面检查验证新包启动与导航，主管的选择由隔离工作流验证。真实多 Bot 运行的耗时仍待用户重跑后观察。
