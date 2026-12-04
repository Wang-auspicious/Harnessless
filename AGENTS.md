# Checks

- **Gate**: 改完代码后跑一轮收敛门禁，而不是反复盲跑同一套脚本：
  - 后端或共享契约改动：`npm run lint` + `npm run typecheck` + 针对性的 `node --experimental-strip-types --test tests/unit/<file>.verify.ts`；
  - 渲染层或启动链路改动：额外补跑 `npm run build`（同步校验 `dist/electron` 与 `dist/renderer`），并用真实 Electron + CDP 截屏验过再提交；
  - 合并前确认 `npm run typecheck` 和 `npm run build` 均为 0 错误。禁止 `--no-verify`。
- **While iterating**: 只跑你改动涉及的最小文件集合，比如 `node --experimental-strip-types --test tests/unit/chief-stream-and-retry.verify.ts` 或 `npx eslint <files>`。全量门禁 `npm run verify:gates` 留给合并前或 CI（详见 [`.github/CONTRIBUTING.md`](./.github/CONTRIBUTING.md#targeting-local-tests)）。
- **Foreground execution**: 前台运行检查并带超时护栏，不要把构建或测试丢进后台再写循环 `sleep` 轮询。
- **CI**: 合并后用 `gh pr checks --watch` 或 `gh run watch <id> --compact --exit-status` 等待结果；日志过长时只过滤 `error|FAIL|✗`，不要整段吞进上下文。

# Repo Rules

- 确保 `main` 随时可构建、可启动、可演示。
- 禁止让 `main` 处于红灯状态；发现构建或类型断裂，先合修复 PR 再做新功能。
- **Tests are the exception.** 用真实运行来证明改动有效（真实 Electron CDP 截图、CLI 执行输出、最小复现脚本），而不是靠堆砌单元测试交差。只在静默回归代价高昂的核心逻辑处提交测试：解析器/编解码与往返一致性、安全边界（路径穿越、参数转义、权限隔离）、持久化与 SQLite 迁移/防数据丢失、并发与状态机不变量（如写锁判定、重试折叠、生命周期收敛）、跨平台路径。测试必须调用真实代码、极少 mock、硬编码预期，并在回滚修复时必定失败；优先写 1 条状态不变量而不是 10 条重复样本。禁止为 UI 按钮文案、IPC 胶水、mock 调用次数、静态常量或计时器写测试。核心端到端流程放进 E2E 回归（见 [`tests/e2e/AGENTS.md`](./tests/e2e/AGENTS.md)），详见 [test anti-patterns](./docs/agents-md-refs/test-antipatterns.md)。
- **Native CLI first**: 所有 Agent / Bot 执行必须直接调用本机原生 CLI（`pi`、`codex` 等）及其原生会话文件，禁止自己再造一套半成品 Agent Runtime 或用假回退吞掉底层 CLI 故障。
- **Live Model Whitelist**: 做真实 Bot 联调或端到端测试时，只允许使用指定模型池（`pi · opencode-go/deepseek-v4.1-flash`、`pi · opencode-go/glm-5.3-flash`、`codex · gpt-6-luna`），禁止随意切到未经授权的模型或回退链。

# Design System

所有界面工作（布局、色彩、字号、间距、组件选型、交互行为）必须遵守 [`docs/STYLEGUIDE.md`](./docs/STYLEGUIDE.md)。语义化 token 统一以 `src/renderer/src/styles/theme.css` 与 `src/renderer/src/styles/mp/accordee_yoji_theme.css` 为唯一真相来源。已有语义 token 覆盖的场景，禁止在组件里硬编码新的十六进制颜色、字号或阴影层级。

# Electron UI Validation

- 代理启动 Electron 做验收时必须隔离用户数据目录（复制本地 SQLite 状态库到临时隔离目录），并在后台或非抢焦模式下运行，禁止直接污染用户日常数据库。
- 禁止在自动化脚本里调用抢占桌面焦点的 API（`app.focus()`、`bringToFront()` 等）；使用 CDP 连接真实渲染进程检查 DOM、控制台错误与截图。
- 改完主进程、preload 或渲染层代码后，必须先运行 `npm run build` 再启动 Electron 验证，禁止对着旧的 `dist/` 验收。
- 每次渲染层 E2E 验收必须固定视口尺寸与明确状态（亮/暗主题、目标项目与标签页），并将关键页面（Chat / Tasks / Inbox / Flow / Files）的 0 console error 与截图结果作为交付证据。
- 独立展示组件优先复用最小夹具脚本截图，不必每次重跑整套多 Bot 联调（详见 [component fixtures](./docs/agents-md-refs/component-fixtures.md)）。

# Code Style

## Reuse Before Reimplementing

动笔写新逻辑前，先查现有模块能否直接扩展或抽象，禁止并排再建一套功能重叠的引擎或组件（例如同时保留两套状态投影或两套冲突判定）。

## Avoid Comments

- 只在代码本身无法表达意图时写注释。
- 保持精炼，尽量一行说清「为什么」，不复述「怎么做」。

## File and Module Naming

禁止使用 `helpers`、`utils`、`common`、`misc`、`shared-stuff` 这类零信息量名字命名文件或目录，它们只会沦为垃圾场。按真实领域概念命名（例如 `task-conflict-detector.ts`、`lazy-with-retry.ts`、`sidebar-project-tree.ts`），不要叫 `task-utils.ts` 或 `ui-helpers.ts`。如果一个文件只能叫 `helpers`，说明它混了多个职责，应该拆分。

# First Class Citizens

每次改动都必须默认覆盖以下一等公民边界：

1. **Cross-Platform Support (Windows / macOS / Linux)**
   - Windows 是当前主力开发与演示环境，路径分隔符、PowerShell/cmd 转义、进程树清理、原生 CLI 路径解析必须优先在 Windows 上实测通过；平台差异做运行时守卫，使用 `path.join` 与统一进程封装。修改进程、shell、路径、快捷键或原生模块前先读 [`docs/agents-md-refs/cross-platform-support.md`](./docs/agents-md-refs/cross-platform-support.md)。
2. **Multi-Project & Non-Git Folder Workspaces**
   - Harnessless 同时管理多个目标项目，不能假设每个打开的目录都已初始化 Git 或都只有一个工作树；只读探测与普通目录工作区都必须正常工作。
3. **Bot + BotGroup + Native Thread Isolation**
   - Bot 是持久化调度实体（自带 `SOUL.md` / `MEMORY.md`），执行线程是挂在工作树下的原生 CLI 会话；禁止把后台派发的几十条瞬时子线程无上限地平铺污染顶层导航。
4. **Requirement-to-Spec Closure**
   - 任何进入编码阶段的需求都必须能追溯到目标项目工作区内的需求/规格/任务/验收证据链，禁止未对齐规格就直接盲改代码。

# Footguns

## Git / GitHub

修改 `git`、`gh`、worktree、候选分支或审查流相关代码前，必须先读 [`docs/agents-md-refs/git-workflow.md`](./docs/agents-md-refs/git-workflow.md)。

## Traps That Already Cost Us

- **Bare `React.lazy` + `<Suspense fallback={null}>` white screens**: 渲染层动态 chunk 偶发加载失败或子视图抛错时，裸 `React.lazy` 会直接把整页打白。必须统一使用 `lazyWithRetry` 与带 `resetKey` 的 `RecoverableErrorBoundary`。
- **Internal protocol repair leaking into chat**: 主管 Bot 内部 JSON 协议自修复失败（`protocol`）属于运行时内部重试，绝不能渲染为面向用户的红色工具报错卡片。
- **False write-lock conflicts on non-running tasks**: 写锁冲突检测必须只针对正在执行（`running` / `queued`）的任务对生效，绝不能把 `in_review` / `blocked` 历史任务互相标记成冲突刷爆 Inbox。
- **Target project artifacts polluting Harnessless repo**: 给目标项目（如 DiskSentry）生成的变更规格包（`docs/changes/<change-id>/`）必须写入目标项目自身的工作区目录，不能写入 Harnessless 仓库根目录。
