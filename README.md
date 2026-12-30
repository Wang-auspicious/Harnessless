<p align="center">
  <img src="./src/renderer/public/harnessless.png" width="112" height="112" alt="Harnessless" />
</p>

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

<p align="center">
  <a href="#送审">送审</a> &middot;
  <a href="#product-film">Product Film</a> &middot;
  <a href="#features">Features</a> &middot;
  <a href="#workspace-in-action">Workspace in Action</a> &middot;
  <a href="#supported-agents">Supported Agents</a> &middot;
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#documentation">Documentation</a>
</p>

---

## 送审

本章节汇总《软件工程与项目实践》课程团队项目（第 3 组）的预答辩 PPT、产品宣传视频、平台核心工程笔记与复杂项目规格示例，所有送审材料均位于本仓库 [`./送审/`](./送审/) 目录下。

### 1. 预答辩 PPT 与产品宣传视频

- **预答辩 PPT（备注栏已内嵌逐页讲稿）**：[`./送审/Harnessless_架构设计与工程实践.pptx`](./送审/Harnessless_架构设计与工程实践.pptx)
- **90 秒产品宣传视频（底部带简明字幕）**：[`./送审/Harnessless_宣传视频.mp4`](./送审/Harnessless_宣传视频.mp4)

### 2. 案例项目短介及库链接

1. **《数字黄宾虹》编年史料结构化与五屏水墨交互展厅（复杂长程全栈案例）**
   - **项目短介**：以 637 页繁体中文《黄宾虹年谱》Word 原件与本地画作地图素材为唯一输入，通过 Harnessless 从零完成史料自然分页清洗（5,192 条编年事件、364 位历史人物）、人物与地理知识图谱构建、五屏宣纸水墨交互展厅及离线问答功能。全流程拆分为 10 个阶段、74 项隔离工作树任务，人工仅在静态原型确认、边界规则拍板与成品视觉微调 3 个节点介入，全部通过五层自动化验收。
   - **案例项目仓库链接**：[`https://github.com/Wang-auspicious/hbh-test`](https://github.com/Wang-auspicious/hbh-test)（附本仓内精选 [OpenSpec 核心规格六件套](./送审/复杂项目示例-数字黄宾虹/)）
2. **《四则运算在线练习系统（Arithmetic Studio）》端到端交付案例**
   - **项目短介**：面向小学数学教学的在线出题、计时作答、错题订正与统计分析 Web 应用，完整经历多角色规格评审、隔离分支并行编码与浏览器实机回归验收。
   - **交付归档链接**：[端到端交付记录与验收日志](./evidence/整项目交付记录/)

### 3. 各辅助材料链接

- **送审目录导读**：[`./送审/README.md`](./送审/README.md)
- **多线程编排协议与 CLI 工程笔记**：[`./送审/工程笔记/orchestration.md`](./送审/工程笔记/orchestration.md) 及关联 [`./送审/工程笔记/orchestration/references/`](./送审/工程笔记/orchestration/references/)、[`./送审/工程笔记/harnessless-cli.md`](./送审/工程笔记/harnessless-cli.md)
- **三阶段系统总体架构与机制细则**：[`./送审/工程笔记/architecture/architecture.md`](./送审/工程笔记/architecture/architecture.md)（含环境与角色基础层、需求规格冻结、多波次并发编排、写隔离实机验收及配图）
- **复杂项目规格示例（《数字黄宾虹》核心六件套）**：[`./送审/复杂项目示例-数字黄宾虹/`](./送审/复杂项目示例-数字黄宾虹/)（含 `proposal.md`、`prd.md`、`design.md`、`spec.md`、`tasks.md`、`test.md`）

---

## Product Film

<p align="center">
  <a href="./docs/readme/showcase/harnessless-showcase.mp4">
    <img src="./docs/readme/showcase/harnessless-film-poster.jpg" width="960" alt="Harnessless Product Film — click to watch (02:16)" />
  </a>
</p>

<p align="center">
  点击封面观看完整 2 分 16 秒宣传片（<a href="./docs/readme/showcase/harnessless-showcase.mp4"><code>harnessless-showcase.mp4</code></a>）：全部画面取自 Harnessless 真实运行界面，完整演示从需求对话、OpenSpec 规格评审与冻结，到 74 项任务 DAG 推进、检查点回退与独立验收。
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

## Workspace in Action

<table>
<tr>
<td width="50%" valign="top">
  <img src="./docs/readme/showcase/showcase-decision-flow.png" alt="Multi-bot spec review, decision card, and parallel dispatch DAG" />
  <br />
  <strong>多 Bot 规格评审与人工拍板</strong> — 架构、产品、审校与 QA 并行核验 OpenSpec 草案，遇分歧时在对话内弹出结构化决策卡，右侧同步展示派发拓扑。
</td>
<td width="50%" valign="top">
  <img src="./docs/readme/showcase/showcase-flow-dag.png" alt="Main chat timeline paired with Flow DAG checkpoints and spec preview" />
  <br />
  <strong>主对话与 Flow DAG 联动</strong> — 原生 CLI 子线程按阶段推进 74 项冻结任务，右侧画布实时呈现阶段检查点、可回退节点与规格文档元数据。
</td>
</tr>
<tr>
<td width="50%" valign="top">
  <img src="./docs/readme/showcase/showcase-living-tasks.png" alt="Living task document view tracking 10 phases and 296 subtasks" />
  <br />
  <strong>连续活文档任务流</strong> — 多阶段子任务收敛在同一份按时间推进的活文档中，每条状态变化均可一键直达对应对话与 Flow 节点。
</td>
<td width="50%" valign="top">
  <img src="./docs/readme/showcase/showcase-acceptance-matrix.png" alt="Acceptance workspace showing 222 of 222 verified steps across 10 phases" />
  <br />
  <strong>可追溯验收矩阵</strong> — 验收面板按阶段汇总全部实测与独立复验结果（10 阶段 222/222 步通过），未通过的检查不会被口头总结覆盖。
</td>
</tr>
</table>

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
  <a href="https://github.com/MoonshotAI/kimi-code"><kbd><img src="./docs/readme/agent-icons/kimi.png" width="16" height="16" valign="middle" alt="" /> Kimi Code CLI</kbd></a> &nbsp;
  <a href="https://hermes-agent.nousresearch.com/docs/"><kbd><img src="./docs/readme/agent-icons/hermes.png" width="16" height="16" valign="middle" alt="" /> Hermes Agent</kbd></a>
</p>

**更多终端 CLI** · 在项目目录打开终端，用各工具自己的启动命令运行。点击徽章查看安装和使用说明。

<p>
  <a href="https://aider.chat/"><kbd><img src="./src/renderer/src/assets/agents/aider.svg" width="16" height="16" valign="middle" alt="" /> Aider</kbd></a> &nbsp;
  <a href="https://ampcode.com/manual#install"><kbd><img src="./docs/readme/agent-icons/amp.png" width="16" height="16" valign="middle" alt="" /> Amp</kbd></a> &nbsp;
  <a href="https://github.com/AntigmaLabs/ante"><kbd><img src="./docs/readme/agent-icons/ante.png" width="16" height="16" valign="middle" alt="" /> Ante</kbd></a> &nbsp;
  <a href="https://docs.augmentcode.com/cli/overview"><kbd><img src="./docs/readme/agent-icons/aug.png" width="16" height="16" valign="middle" alt="" /> Auggie</kbd></a> &nbsp;
  <a href="https://github.com/autohandai/code-cli"><kbd><img src="./docs/readme/agent-icons/autohand.png" width="16" height="16" valign="middle" alt="" /> Autohand Code</kbd></a> &nbsp;
  <a href="https://docs.cline.bot/cline-cli/overview"><kbd><img src="./docs/readme/agent-icons/cline.png" width="16" height="16" valign="middle" alt="" /> Cline</kbd></a> &nbsp;
  <a href="https://www.codebuddy.cn/cli/"><kbd><img src="./docs/readme/agent-icons/codebuddy.png" width="16" height="16" valign="middle" alt="" /> CodeBuddy</kbd></a> &nbsp;
  <a href="https://www.codebuff.com/docs/help/quick-start"><kbd><img src="./docs/readme/agent-icons/codebuff.png" width="16" height="16" valign="middle" alt="" /> Codebuff</kbd></a> &nbsp;
  <a href="https://commandcode.ai/docs/quickstart"><kbd><img src="./docs/readme/agent-icons/command-code.png" width="16" height="16" valign="middle" alt="" /> Command Code</kbd></a> &nbsp;
  <a href="https://docs.continue.dev/cli/quickstart"><kbd><img src="./docs/readme/agent-icons/continue.png" width="16" height="16" valign="middle" alt="" /> Continue</kbd></a> &nbsp;
  <a href="https://github.com/charmbracelet/crush"><kbd><img src="./docs/readme/agent-icons/crush.png" width="16" height="16" valign="middle" alt="" /> Crush</kbd></a> &nbsp;
  <a href="https://docs.langchain.com/oss/deepagents/code/overview"><kbd><img src="./docs/readme/agent-icons/deepagents.png" width="16" height="16" valign="middle" alt="" /> Deep Agents Code</kbd></a> &nbsp;
  <a href="https://deepseek-harness.github.io/deepseek-harness/"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/deepseek-harness-dark.svg" /><img src="./src/renderer/src/assets/agents/deepseek-harness-light.svg" width="16" height="16" valign="middle" alt="" /></picture> DeepSeek Harness</kbd></a> &nbsp;
  <a href="https://devin.ai/cli"><kbd><img src="./docs/readme/agent-icons/devin.png" width="16" height="16" valign="middle" alt="" /> Devin</kbd></a> &nbsp;
  <a href="https://docs.factory.ai/cli/getting-started/quickstart"><kbd><img src="./docs/readme/agent-icons/droid.png" width="16" height="16" valign="middle" alt="" /> Droid</kbd></a> &nbsp;
  <a href="https://freebuff.com"><kbd><img src="./docs/readme/agent-icons/freebuff.png" width="16" height="16" valign="middle" alt="" /> Freebuff</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/copilot-dark.svg" /><img src="./src/renderer/src/assets/agents/copilot-light.svg" width="16" height="16" valign="middle" alt="" /></picture> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://goose-docs.ai/docs/quickstart/"><kbd><img src="./docs/readme/agent-icons/goose.png" width="16" height="16" valign="middle" alt="" /> Goose</kbd></a> &nbsp;
  <a href="https://gptme.org/"><kbd><img src="./docs/readme/agent-icons/gptme.png" width="16" height="16" valign="middle" alt="" /> gptme</kbd></a> &nbsp;
  <a href="https://x.ai/cli"><kbd><img src="./docs/readme/agent-icons/grok.png" width="16" height="16" valign="middle" alt="" /> Grok</kbd></a> &nbsp;
  <a href="https://junie.jetbrains.com/docs/junie-cli.html"><kbd><img src="./docs/readme/agent-icons/junie.png" width="16" height="16" valign="middle" alt="" /> Junie CLI</kbd></a> &nbsp;
  <a href="https://kilo.ai/docs/cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/readme/agent-icons/kilo-dark.svg" /><img src="./docs/readme/agent-icons/kilo-light.svg" width="16" height="16" valign="middle" alt="" /></picture> Kilo Code</kbd></a> &nbsp;
  <a href="https://kiro.dev/docs/cli/"><kbd><img src="./docs/readme/agent-icons/kiro.png" width="16" height="16" valign="middle" alt="" /> Kiro</kbd></a> &nbsp;
  <a href="https://github.com/letta-ai/letta-code"><kbd><img src="./docs/readme/agent-icons/letta.png" width="16" height="16" valign="middle" alt="" /> Letta Code</kbd></a> &nbsp;
  <a href="https://mimo.xiaomi.com/coder"><kbd><img src="./docs/readme/agent-icons/mimo-code.png" width="16" height="16" valign="middle" alt="" /> MiMo Code</kbd></a> &nbsp;
  <a href="https://mini-swe-agent.com/latest/"><kbd><img src="./docs/readme/agent-icons/mini-swe.png" width="16" height="16" valign="middle" alt="" /> mini-SWE-agent</kbd></a> &nbsp;
  <a href="https://github.com/MiniMax-AI/minimax-code"><kbd><img src="./docs/readme/agent-icons/minimax.png" width="16" height="16" valign="middle" alt="" /> MiniMax Code</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="./docs/readme/agent-icons/mistral-vibe.png" width="16" height="16" valign="middle" alt="" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="./docs/readme/agent-icons/muse.png" width="16" height="16" valign="middle" alt="" /> Muse</kbd></a> &nbsp;
  <a href="https://github.com/HKUDS/nanobot"><kbd><img src="./docs/readme/agent-icons/nanobot.png" width="16" height="16" valign="middle" alt="" /> nanobot</kbd></a> &nbsp;
  <a href="https://omp.sh"><kbd><img src="./docs/readme/agent-icons/oh-my-pi.svg" width="16" height="16" valign="middle" alt="" /> oh-my-pi</kbd></a> &nbsp;
  <a href="https://github.com/openinterpreter/openinterpreter"><kbd><img src="./docs/readme/agent-icons/open-interpreter.png" width="16" height="16" valign="middle" alt="" /> Open Interpreter</kbd></a> &nbsp;
  <a href="https://openclaude.gitlawb.com/"><kbd><img src="./docs/readme/agent-icons/openclaude.png" width="16" height="16" valign="middle" alt="" /> OpenClaude</kbd></a> &nbsp;
  <a href="https://docs.openclaw.ai/cli/tui"><kbd><img src="./docs/readme/agent-icons/openclaw.png" width="16" height="16" valign="middle" alt="" /> OpenClaw</kbd></a> &nbsp;
  <a href="https://github.com/PrimeIntellect-ai/prime-agent"><kbd><img src="./docs/readme/agent-icons/prime-agent.png" width="16" height="16" valign="middle" alt="" /> Prime Agent</kbd></a> &nbsp;
  <a href="https://docs.qoder.com/cli/quickstart"><kbd><img src="./docs/readme/agent-icons/qoder.png" width="16" height="16" valign="middle" alt="" /> Qoder CLI</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./src/renderer/src/assets/agents/qwen-dark.svg" /><img src="./src/renderer/src/assets/agents/qwen-light.svg" width="16" height="16" valign="middle" alt="" /></picture> Qwen Code</kbd></a> &nbsp;
  <a href="https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/"><kbd><img src="./docs/readme/agent-icons/rovo.png" width="16" height="16" valign="middle" alt="" /> Rovo Dev</kbd></a> &nbsp;
  <a href="https://www.trae.cn/download?product_type=cli"><kbd><img src="./docs/readme/agent-icons/trae.png" width="16" height="16" valign="middle" alt="" /> TRAE CLI</kbd></a> &nbsp;
  <a href="https://docs.warp.dev/agents/cli/quickstart/"><kbd><img src="./docs/readme/agent-icons/warp.png" width="16" height="16" valign="middle" alt="" /> Warp Agent CLI</kbd></a> &nbsp;
  <a href="https://zcode.z.ai/en/docs"><kbd><img src="./docs/readme/agent-icons/zcode.png" width="16" height="16" valign="middle" alt="" /> ZCode</kbd></a>
</p>

**ACP 编辑器 Agent** · 在支持 [Agent Client Protocol](https://agentclientprotocol.com/get-started/agents) 的编辑器中使用。

<p>
  <a href="https://bob.ibm.com"><kbd><img src="./docs/readme/agent-icons/bob.png" width="16" height="16" valign="middle" alt="" /> IBM Bob</kbd></a> &nbsp;
  <a href="https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code"><kbd><img src="./docs/readme/agent-icons/cortex-code.png" width="16" height="16" valign="middle" alt="" /> Snowflake Cortex Code</kbd></a> &nbsp;
  <a href="https://github.com/rustingai/corust-agent-release"><kbd><img src="./docs/readme/agent-icons/corust-agent.png" width="16" height="16" valign="middle" alt="" /> Corust Agent</kbd></a> &nbsp;
  <a href="https://crow-ai.dev"><kbd><img src="./docs/readme/agent-icons/crow-cli.png" width="16" height="16" valign="middle" alt="" /> crow-cli</kbd></a> &nbsp;
  <a href="https://dimagent.cn/"><kbd><img src="./docs/readme/agent-icons/dimcode.png" width="16" height="16" valign="middle" alt="" /> DimCode</kbd></a> &nbsp;
  <a href="https://dirac.run"><kbd><img src="./docs/readme/agent-icons/dirac.png" width="16" height="16" valign="middle" alt="" /> Dirac</kbd></a> &nbsp;
  <a href="https://github.com/stefandevo/glm-acp-agent"><kbd><img src="./docs/readme/agent-icons/glm-acp-agent.png" width="16" height="16" valign="middle" alt="" /> GLM Agent（社区）</kbd></a> &nbsp;
  <a href="https://harnlang.com"><kbd><img src="./docs/readme/agent-icons/harn.png" width="16" height="16" valign="middle" alt="" /> Harn</kbd></a> &nbsp;
  <a href="https://kimchi.dev"><kbd><img src="./docs/readme/agent-icons/kimchi.png" width="16" height="16" valign="middle" alt="" /> Kimchi</kbd></a> &nbsp;
  <a href="https://www.compassap.ai/portfolio/nova.html"><kbd><img src="./docs/readme/agent-icons/nova.png" width="16" height="16" valign="middle" alt="" /> Compass Nova</kbd></a> &nbsp;
  <a href="https://poolside.ai"><kbd><img src="./docs/readme/agent-icons/poolside.png" width="16" height="16" valign="middle" alt="" /> Poolside</kbd></a> &nbsp;
  <a href="https://github.com/getsigit/sigit"><kbd><img src="./docs/readme/agent-icons/sigit.png" width="16" height="16" valign="middle" alt="" /> siGit Code</kbd></a> &nbsp;
  <a href="https://stakpak.dev"><kbd><img src="./docs/readme/agent-icons/stakpak.png" width="16" height="16" valign="middle" alt="" /> Stakpak</kbd></a>
</p>


**开发环境与云端编程 Agent** · 在编辑器或浏览器里开发项目、委派编码任务、搭建应用。

<p>
  <a href="https://lingma.aliyun.com/"><kbd><img src="./docs/readme/agent-icons/lingma.png" width="16" height="16" valign="middle" alt="" /> 通义灵码</kbd></a> &nbsp;
  <a href="https://comate.baidu.com/docs/vscode.html"><kbd><img src="./docs/readme/agent-icons/comate.png" width="16" height="16" valign="middle" alt="" /> 文心快码 Comate</kbd></a> &nbsp;
  <a href="https://zed.dev/docs/ai/zed-agent"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/readme/agent-icons/zed-dark.png" /><img src="./docs/readme/agent-icons/zed-light.png" width="16" height="16" valign="middle" alt="" /></picture> Zed Agent</kbd></a> &nbsp;
  <a href="https://www.miaoda.cn/"><kbd><img src="./docs/readme/agent-icons/miaoda.png" width="16" height="16" valign="middle" alt="" /> 百度秒哒</kbd></a> &nbsp;
  <a href="https://bolt.new/"><kbd><img src="./docs/readme/agent-icons/bolt.png" width="16" height="16" valign="middle" alt="" /> Bolt.new</kbd></a> &nbsp;
  <a href="https://www.figma.com/make/"><kbd><img src="./docs/readme/agent-icons/figma.png" width="16" height="16" valign="middle" alt="" /> Figma Make</kbd></a> &nbsp;
  <a href="https://jules.google/"><kbd><img src="./docs/readme/agent-icons/jules.png" width="16" height="16" valign="middle" alt="" /> Jules</kbd></a> &nbsp;
  <a href="https://docs.lovable.dev/introduction/welcome"><kbd><img src="./docs/readme/agent-icons/lovable.png" width="16" height="16" valign="middle" alt="" /> Lovable</kbd></a> &nbsp;
  <a href="https://docs.openhands.dev/"><kbd><img src="./docs/readme/agent-icons/openhands.png" width="16" height="16" valign="middle" alt="" /> OpenHands Agent Canvas</kbd></a> &nbsp;
  <a href="https://replit.com/products/agent"><kbd><img src="./docs/readme/agent-icons/replit.png" width="16" height="16" valign="middle" alt="" /> Replit Agent</kbd></a> &nbsp;
  <a href="https://v0.app/"><kbd><img src="./docs/readme/agent-icons/v0.png" width="16" height="16" valign="middle" alt="" /> v0</kbd></a>
</p>

**办公、研究与创作助手** · 通过各自的桌面端或网页处理资料、制作内容、协作办公。

<p>
  <a href="https://www.codebuddy.cn/app/"><kbd><img src="./docs/readme/agent-icons/workbuddy.png" width="16" height="16" valign="middle" alt="" /> WorkBuddy</kbd></a> &nbsp;
  <a href="https://www.doubao.com/"><kbd><img src="./docs/readme/agent-icons/doubao.png" width="16" height="16" valign="middle" alt="" /> 豆包 Doubao</kbd></a> &nbsp;
  <a href="https://docs.qoder.com/qoderwork/quick-start"><kbd><img src="./docs/readme/agent-icons/qoder.png" width="16" height="16" valign="middle" alt="" /> QoderWork</kbd></a> &nbsp;
  <a href="https://yuanbao.tencent.com/"><kbd><img src="./docs/readme/agent-icons/yuanbao.png" width="16" height="16" valign="middle" alt="" /> 腾讯元宝</kbd></a> &nbsp;
  <a href="https://ima.qq.com/"><kbd><img src="./docs/readme/agent-icons/ima.png" width="16" height="16" valign="middle" alt="" /> 腾讯 ima</kbd></a> &nbsp;
  <a href="https://www.coze.cn/"><kbd><img src="./docs/readme/agent-icons/coze.png" width="16" height="16" valign="middle" alt="" /> 扣子 Coze</kbd></a> &nbsp;
  <a href="https://skywork.ai/"><kbd><img src="./docs/readme/agent-icons/skywork.png" width="16" height="16" valign="middle" alt="" /> 天工 Skywork</kbd></a> &nbsp;
  <a href="https://flowith.io/"><kbd><img src="./docs/readme/agent-icons/flowith.png" width="16" height="16" valign="middle" alt="" /> Flowith</kbd></a> &nbsp;
  <a href="https://manus.im/"><kbd><img src="./docs/readme/agent-icons/manus.png" width="16" height="16" valign="middle" alt="" /> Manus</kbd></a> &nbsp;
  <a href="https://youmind.com/"><kbd><img src="./docs/readme/agent-icons/youmind.png" width="16" height="16" valign="middle" alt="" /> YouMind</kbd></a>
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

- [产品实机宣传片（02:16 MP4）](./docs/readme/showcase/harnessless-showcase.mp4)
- [工程交付现场与离线回放](./evidence/交付现场.md)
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
