# Contributing to Harnessless

感谢参与 Harnessless 开发。

如发现可利用的安全漏洞，请勿提交公开 Issue 或 PR，按 [`.github/SECURITY.md`](./SECURITY.md) 中的流程私下反馈。

## Local Setup

安装 Node.js 24+ 与 Git。由于部分原生依赖（如 `node-pty`）涉及本地构建，Windows 环境需具备 Visual Studio C++ Build Tools，macOS 需具备 Xcode Command Line Tools，Linux 需具备 `build-essential` 与 Electron 运行库。

```bash
npm install
npm run dev
```

在独立的 `git worktree` 中开发时，务必使用隔离的数据目录启动开发实例，避免与日常桌面端争抢同一个本地 SQLite 状态库。

各操作系统依赖、Windows 路径与编码注意事项、开发隔离库及常见排障见 [`docs/development.md`](../docs/development.md)。

## Branch Naming

使用能直接说明改动意图的短分支名，例如 `fix/chief-stream-hygiene`、`feat/bot-group-mentions`、`refactor/src-main-layout`、`docs/governance-baseline`。禁止使用 `test`、`misc`、`tmp`、`changes` 等无意义分支名。

## Code Guidelines

- 每次 PR 只聚焦一个清晰的用户体验改进、根因修复或结构重构，拒绝巨型混合 PR。
- 优先保证 Windows、macOS、Linux 三端行为一致：用 `path.join` 拼路径，平台差异用运行时守卫，快捷键在 Electron 菜单使用 `CmdOrCtrl`。修改进程、路径或原生模块前先读 [`docs/agents-md-refs/cross-platform-support.md`](../docs/agents-md-refs/cross-platform-support.md)。
- 通用编排与聊天链路保持 CLI Provider 中立（Pi、Codex、Claude 等走统一协议边界），禁止把某一个供应商的私有返回格式硬编码进公共 UI。
- 复用现有架构，避免在热路径（流式渲染、侧边栏投影、高频轮询）增加无谓计算；所有新模块必须使用具体领域名词，禁止新建 `utils` / `helpers` 文件。
- 所有界面改动必须符合 [`docs/STYLEGUIDE.md`](../docs/STYLEGUIDE.md)，并在亮/暗主题与窄屏下真机验收。

### Type Declarations: Prefer `.ts` Over `.d.ts`

仓库自有的类型定义统一放在 `.ts` 文件中（例如 `src/shared/`）；`.d.ts` 仅用于外部环境垫片（如 `vite-env.d.ts`）。`skipLibCheck: true` 会跳过自有 `.d.ts` 里的未解析引用并静默退化为 `any`。

## Checks Before Opening a PR

开 PR 前至少在本地跑通以下检查：

```bash
npm run lint
npm run typecheck
npm run build
```

若涉及底层解析器、持久化、状态机、路由或并发逻辑，再补充运行对应的目标回归脚本：

```bash
node --experimental-strip-types --test tests/unit/<target>.verify.ts
```

记住「测试是例外而非默认」原则：仅为静默回归代价高的核心不变量补测试，不要为 UI 文案或胶水代码堆测试，详见 [`docs/agents-md-refs/test-antipatterns.md`](../docs/agents-md-refs/test-antipatterns.md)。涉及界面或交互的改动，必须在真实 Electron 窗口上通过 CDP 截屏验证。

### Targeting Local Tests

迭代开发时优先按文件定向跑，不要每次改动都全量跑 `npm run verify:gates`：

```bash
# 运行单个验证文件
node --experimental-strip-types --test tests/unit/task-conflict-detector.verify.ts

# 并行跑一组相关验证
node --experimental-strip-types --test --test-concurrency=2 tests/unit/sidebar-project-tree.verify.ts tests/unit/living-task.verify.ts
```

定向测试不能替代合并前的完整构建与关键路径验证。若某个测试单独能过但并发时偶发冲突，检查它是否共享了临时目录或固定端口，改为每用例独立临时目录。

## Pull Requests

完整填写 [`.github/pull_request_template.md`](./pull_request_template.md) 中的每一节：
- **ELI5**：大白话讲清改了什么，不堆术语；
- **What Changed / Why**：说明用户可见的 Before/After 与根因机制；
- **Visual Proof**：凡涉及 UI 或交互改动，必须附 Before/After 截图或录屏；确实无视觉变化时明确写 `N/A` 并说明原因；
- **Testing / Performance / Risk**：写出真实验证命令、性能影响和回滚代价。

保持每个 PR 小而单一。大改动先在 `docs/<feature>-design.md` 写一页纸设计并对齐，再分步提交。
