# Harnessless Development Environment

超出 [`.github/CONTRIBUTING.md`](../.github/CONTRIBUTING.md) 的本地开发环境细节与排障手册。

## Prerequisites

- **Node.js 24+**（见 [`package.json`](../package.json) 的 `engines.node`）；后端回归脚本直接通过 `node --experimental-strip-types` 运行 TypeScript，无需额外 ts-node。
- **Git 2.25+**（隔离 worktree、候选分支与差异审查依赖）。
- **Go 1.20+**（仅当运行涉及 Go 目标仓库的 `verify:gates` 回归时需要）。
- **原生模块构建工具**（`node-pty` 编译所需）：
  - **Windows（主力环境）**：Python 3 + Visual Studio Build Tools（勾选「使用 C++ 的桌面开发」）。
  - **macOS**：Xcode Command Line Tools（`xcode-select --install`）。
  - **Linux**：`build-essential`、`python3`、`xvfb` 与 Electron 基础图形库。
- **本机原生 CLI Agent**：在系统 `PATH` 中安装至少一种原生 CLI（`pi`、`codex`、`claude`），并在对应 CLI 内完成一次原生登录与可用性确认。

## Dev Profiles and Isolated Databases

Harnessless 桌面端日常运行时，本地 SQLite 状态库默认位于用户 Electron 应用数据目录下。

**开发与自动化验收严禁直接读写日常库**：

- 复现线上/真实数据问题时，将用户应用数据目录下的日常 SQLite 状态库复制到临时隔离目录（保持对应子目录结构以匹配运行时命名推导）。
- 启动隔离 Electron 实例时通过独立 `userData` 与独立的远程调试端口（CDP）隔离，确保不影响主桌面端。
- 验证结束后显式关闭 SQLite 连接并回收 Electron 子进程树，避免 Windows 下文件句柄占用导致临时目录删不掉。

## Installs and Builds

```bash
# 安装依赖
npm install

# 开发模式（后端 + Vite 渲染层 + Electron）
npm run dev

# 生产构建（输出 dist/electron、dist/renderer、dist/cli）
npm run build

# 启动已构建的桌面端
npm start
```

常用校验命令：

```bash
npm run lint
npm run typecheck
npm run verify:task-board
npm run verify:gates
```

## Troubleshooting

- **改动后 Electron 没生效**：主进程、preload 与 `harnessless` CLI 从 `dist/` 加载，修改后端或入口文件后必须先执行 `npm run build`。
- **Windows 下清理临时目录报错 `EBUSY` / `EPERM`**：先检查测试或脚本是否忘记调用 `db.close()`，以及是否有残留的 `node` / `electron` / `pi` / `codex` 子进程仍指向该 worktree。
- **动态路由点击白屏**：确认组件通过 `lazyWithRetry` 加载且包裹在带 `resetKey` 的 `RecoverableErrorBoundary` 内；查看 Electron DevTools Console 是否有 chunk 404 或渲染期异常。
- **真实模型联调失败**：先脱离 Harnessless，在系统终端直接运行 `pi` 或 `codex` 验证本机认证与模型配额，再检查 Harnessless 传给原生 CLI 的参数与超时配置。
