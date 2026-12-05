<h1 align="center">
  Harnessless
</h1>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-4493F8?style=flat-square" alt="Supported platforms: macOS, Windows, and Linux" />
  <img src="https://img.shields.io/badge/Node-%3E%3D24-339933?style=flat-square" alt="Node.js 24+" />
  <img src="https://img.shields.io/badge/Architecture-Local--First-111111?style=flat-square" alt="Local-First" />
</p>

<h2 align="center">Bots inside your software engineering workbench.</h2>

<p align="center">
  Bring your own native CLI agents (Pi, Codex, Claude Code, and more). Persistent bots coordinate requirements, cross-model reviews, specifications, isolated worktrees, and verification in one calm desktop workspace.
</p>

---

## Features

<table>
<tr>
<td width="50%" valign="top">

### Persistent Bots &amp; Bot Groups

每个 Bot 拥有独立持久化目录（`SOUL.md`、`MEMORY.md` 与 `memory/`），作为侧边栏常驻角色而非刷屏的临时线程。多个 Bot 可以在同一协作房间（Bot Group）内通过 `@mention` 真实讨论、互相质询并收敛决议。

[Bots Guide →](./skill-guides/harnessless-cli/references/bots.md)

</td>
<td width="50%" valign="top">

### Native CLI Threads

所有执行线程直接驱动本机原生 CLI 会话，完整保留原始工具调用轨迹与 JSONL 上下文，不自造黑盒运行时，也不静默降级掩盖底层模型或进程错误。

[Engineering Rules →](./AGENTS.md)

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Orchestrate Agents

把复杂工程任务交给协调 Bot，它自动拆解子任务、在隔离的 `git worktree` 中并发拉起原生工作线程，并在完成后回收真实命令输出与代码差异向你汇总。

[Orchestration Guide →](./skill-guides/orchestration.md)

</td>
<td width="50%" valign="top">

### Requirement-to-Spec to Delivery

覆盖软件工程完整闭环：并行代码库摸底 → 跨模型独立批判审校 → 目标项目工作区内的规格变更包（`proposal.md`、`prd.md`、`spec.md`、`tasks.md`、`test.md`、`evidence.md`）冻结 → 隔离编码与独立回归门禁。

[Artifacts Guide →](./skill-guides/harnessless-cli/references/artifacts.md)

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Living Tasks &amp; Flow

同一任务组的子任务按时间顺序收敛在一份连续活文档中推进，告别几十条零散孤立表单；右侧 Flow 与文件视图随时对照规格进度与源码变更。

[Design System →](./docs/STYLEGUIDE.md)

</td>
<td width="50%" valign="top">

### Parallel Worktrees &amp; Verification

按文件作用域隔离 `git worktree` 并行推进实现、审校与验收；结合本地构建、测试命令与真实桌面 CDP 探针输出诚实状态，未通过的门禁不会被口头总结覆盖。

[Worktree Maintenance →](./docs/readme/worktree-storage-maintenance.md)

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Harnessless CLI

工作台内可执行的一切编排动作都可通过 `harnessless` CLI 完成：管理多项目工作区、拉起与监控受控线程、收发持久化信箱消息、执行阻塞式 `ask/reply` 协作以及触发自动化循环。

[CLI Guide →](./skill-guides/harnessless-cli.md)

</td>
<td width="50%" valign="top">

### Multi-Project &amp; Folder Workspaces

同时管理多个 Git 仓库与普通非 Git 目录工作区，各项目的变更规格与工作树严格留在目标项目自身目录，互不污染。

[Placement Guide →](./skill-guides/orchestration/references/placement-and-remote.md)

</td>
</tr>
</table>

**Also in the box:**

- **[Bot Memory in Markdown](./skill-guides/harnessless-cli/references/bots.md)**：每个 Bot 的人格与记忆都是纯 Markdown 文件（`SOUL.md`、`MEMORY.md`），随时可读可改。
- **[Automations (Loops)](./skill-guides/harnessless-cli/references/automations.md)**：定时或条件触发的巡检与回归循环，支持前置检查门禁与静默心跳。
- **[Error-Isolated Workspace](./docs/STYLEGUIDE.md)**：动态面板全部运行在可恢复错误边界内，局部异常只降级当前区域，绝不整页白屏。
- **[Cross-Platform Local-First](./docs/agents-md-refs/cross-platform-support.md)**：原生面向 Windows、macOS 与 Linux，所有数据留在本地 SQLite 与工作区文件。

---

## Supported Agents

**自动识别的 CLI** · 安装后，Harnessless 会在本机发现这些工具，可在 Bot 配置中选择。

<p>
  <a href="https://code.claude.com/docs/en/overview"><kbd><img src="./src/renderer/src/assets/agents/claude-code.svg" width="16" height="16" valign="middle" alt="" /> Claude Code</kbd></a> &nbsp;
  <a href="https://github.com/openai/codex"><kbd><img src="./src/renderer/src/assets/agents/codex.svg" width="16" height="16" valign="middle" alt="" /> Codex</kbd></a> &nbsp;
  <a href="https://pi.dev"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/pi-dark.svg" /><img src="./src/renderer/src/assets/agents/pi-light.svg" width="16" height="16" valign="middle" alt="" /></picture> Pi</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/cli/"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/opencode-dark.svg" /><img src="./src/renderer/src/assets/agents/opencode-light.svg" width="16" height="16" valign="middle" alt="" /></picture> OpenCode</kbd></a> &nbsp;
  <a href="https://github.com/google-gemini/gemini-cli"><kbd><img src="./src/renderer/src/assets/agents/gemini.svg" width="16" height="16" valign="middle" alt="" /> Gemini CLI</kbd></a> &nbsp;
  <a href="https://cursor.com/cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/cursor-dark.svg" /><img src="./src/renderer/src/assets/agents/cursor-light.svg" width="16" height="16" valign="middle" alt="" /></picture> Cursor</kbd></a> &nbsp;
  <a href="https://antigravity.google/docs/getting-started?tab=cli"><kbd><img src="./src/renderer/src/assets/agents/agy.svg" width="16" height="16" valign="middle" alt="" /> Antigravity</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html"><kbd><img src="./docs/readme/agent-icons/kimi.png" width="16" height="16" valign="middle" alt="" /> Kimi CLI</kbd></a> &nbsp;
  <a href="https://hermes-agent.nousresearch.com/docs/"><kbd><img src="./docs/readme/agent-icons/hermes.png" width="16" height="16" valign="middle" alt="" /> Hermes Agent</kbd></a>
</p>

**更多终端 CLI** · 在项目目录打开终端，用各工具自己的启动命令运行。点击徽章查看安装和使用说明。

<p>
  <a href="https://aider.chat/"><kbd><img src="./src/renderer/src/assets/agents/aider.svg" width="16" height="16" valign="middle" alt="" /> Aider</kbd></a> &nbsp;
  <a href="https://ampcode.com/manual#install"><kbd><img src="./docs/readme/agent-icons/amp.png" width="16" height="16" valign="middle" alt="" /> Amp</kbd></a> &nbsp;
  <a href="https://docs.augmentcode.com/cli/overview"><kbd><img src="./docs/readme/agent-icons/aug.png" width="16" height="16" valign="middle" alt="" /> Auggie</kbd></a> &nbsp;
  <a href="https://github.com/autohandai/code-cli"><kbd><img src="./docs/readme/agent-icons/autohand.png" width="16" height="16" valign="middle" alt="" /> Autohand Code</kbd></a> &nbsp;
  <a href="https://github.com/charmbracelet/crush"><kbd><img src="./docs/readme/agent-icons/crush.png" width="16" height="16" valign="middle" alt="" /> Crush</kbd></a> &nbsp;
  <a href="https://docs.cline.bot/cline-cli/overview"><kbd><img src="./docs/readme/agent-icons/cline.png" width="16" height="16" valign="middle" alt="" /> Cline</kbd></a> &nbsp;
  <a href="https://www.codebuddy.ai/cli"><kbd><img src="./docs/readme/agent-icons/codebuddy.png" width="16" height="16" valign="middle" alt="" /> CodeBuddy</kbd></a> &nbsp;
  <a href="https://www.codebuff.com/docs/help/quick-start"><kbd><img src="./docs/readme/agent-icons/codebuff.png" width="16" height="16" valign="middle" alt="" /> Codebuff</kbd></a> &nbsp;
  <a href="https://commandcode.ai/docs/quickstart"><kbd><img src="./docs/readme/agent-icons/command-code.png" width="16" height="16" valign="middle" alt="" /> Command Code</kbd></a> &nbsp;
  <a href="https://docs.continue.dev/cli/quickstart"><kbd><img src="./docs/readme/agent-icons/continue.png" width="16" height="16" valign="middle" alt="" /> Continue</kbd></a> &nbsp;
  <a href="https://deepseek-harness.github.io/deepseek-harness/"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/deepseek-harness-dark.svg" /><img src="./src/renderer/src/assets/agents/deepseek-harness-light.svg" width="16" height="16" valign="middle" alt="" /></picture> DeepSeek Harness</kbd></a> &nbsp;
  <a href="https://devin.ai/cli"><kbd><img src="./docs/readme/agent-icons/devin.png" width="16" height="16" valign="middle" alt="" /> Devin</kbd></a> &nbsp;
  <a href="https://docs.factory.ai/cli/getting-started/quickstart"><kbd><img src="./docs/readme/agent-icons/droid.png" width="16" height="16" valign="middle" alt="" /> Droid</kbd></a> &nbsp;
  <a href="https://freebuff.com"><kbd><img src="./docs/readme/agent-icons/freebuff.png" width="16" height="16" valign="middle" alt="" /> Freebuff</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/copilot-dark.svg" /><img src="./src/renderer/src/assets/agents/copilot-light.svg" width="16" height="16" valign="middle" alt="" /></picture> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://goose-docs.ai/docs/quickstart/"><kbd><img src="./docs/readme/agent-icons/goose.png" width="16" height="16" valign="middle" alt="" /> Goose</kbd></a> &nbsp;
  <a href="https://x.ai/cli"><kbd><img src="./docs/readme/agent-icons/grok.png" width="16" height="16" valign="middle" alt="" /> Grok</kbd></a> &nbsp;
  <a href="https://kilo.ai/docs/cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/readme/agent-icons/kilo-dark.svg" /><img src="./docs/readme/agent-icons/kilo-light.svg" width="16" height="16" valign="middle" alt="" /></picture> Kilo Code</kbd></a> &nbsp;
  <a href="https://kiro.dev/docs/cli/"><kbd><img src="./docs/readme/agent-icons/kiro.png" width="16" height="16" valign="middle" alt="" /> Kiro</kbd></a> &nbsp;
  <a href="https://mimo.xiaomi.com/coder"><kbd><img src="./docs/readme/agent-icons/mimo-code.png" width="16" height="16" valign="middle" alt="" /> MiMo Code</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="./docs/readme/agent-icons/mistral-vibe.png" width="16" height="16" valign="middle" alt="" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="./docs/readme/agent-icons/muse.png" width="16" height="16" valign="middle" alt="" /> Muse</kbd></a> &nbsp;
  <a href="https://omp.sh"><kbd><img src="./docs/readme/agent-icons/oh-my-pi.svg" width="16" height="16" valign="middle" alt="" /> oh-my-pi</kbd></a> &nbsp;
  <a href="https://openclaude.gitlawb.com/"><kbd><img src="./docs/readme/agent-icons/openclaude.png" width="16" height="16" valign="middle" alt="" /> OpenClaude</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/qwen-dark.svg" /><img src="./src/renderer/src/assets/agents/qwen-light.svg" width="16" height="16" valign="middle" alt="" /></picture> Qwen Code</kbd></a> &nbsp;
  <a href="https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/"><kbd><img src="./docs/readme/agent-icons/rovo.png" width="16" height="16" valign="middle" alt="" /> Rovo Dev</kbd></a> &nbsp;
  <a href="https://zcode.z.ai/en/docs"><kbd><img src="./docs/readme/agent-icons/zcode.png" width="16" height="16" valign="middle" alt="" /> ZCode</kbd></a>
</p>

---

## Quick Start

需要 Node.js 24+、Git（以及运行 Go 目标仓库门禁时的 Go 1.20+）。

```bash
npm install
npm run dev
```

生产构建与桌面端启动：

```bash
npm run build
npm start
```

常用校验命令：

```bash
npm run lint
npm run typecheck
npm run build
npm run verify:gates
```

---

## Documentation

- **Engineering Rules**: [`AGENTS.md`](./AGENTS.md)
- **Local Development**: [`docs/development.md`](./docs/development.md)
- **Design System & UX**: [`docs/STYLEGUIDE.md`](./docs/STYLEGUIDE.md)
- **Orchestration Guide**: [`skill-guides/orchestration.md`](./skill-guides/orchestration.md)
- **CLI Reference**: [`skill-guides/harnessless-cli.md`](./skill-guides/harnessless-cli.md)
- **Contributing**: [`.github/CONTRIBUTING.md`](./.github/CONTRIBUTING.md)
- **Security**: [`.github/SECURITY.md`](./.github/SECURITY.md)

---

## Developing

想参与本地开发、了解目录规范或运行回归门禁，请先阅读 [`.github/CONTRIBUTING.md`](./.github/CONTRIBUTING.md) 与 [`docs/development.md`](./docs/development.md)。
