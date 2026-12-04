---
name: orchestration
description: >-
  Run work in separate Harnessless native CLI worker threads and collect structured
  receipts. Use when splitting parallel tasks, running cross-model reviews, building
  task DAGs, coordinating BotGroup workflows, or acting as a dispatched worker.
---

# Harnessless Orchestration

本文件为轻量发现存根（discovery stub），负责定位当前会话匹配的 `harnessless` 可执行文件并加载版本一致的编排手册。

## Resolve the CLI for this session

在会话开始时解析一次可执行命令并在后续全部命令中复用：

- 若环境变量 `HARNESSLESS_CLI_COMMAND` 已设置，直接使用其值；
- 否则若全局 `harnessless` 在 `PATH` 中可执行，使用 `harnessless`；
- 否则在仓库源码检出目录内，使用 `node dist/cli/harnessless.mjs`。

如果选定的 CLI 无法执行，直接原样报告错误并停止，禁止静默切换到其他未构建版本。

## Load the version-matched guide before running commands

```text
harnessless skills get orchestration
```

仓库内直接调用：

```text
node dist/cli/harnessless.mjs skills get orchestration
```

或直接阅读仓库内对应的完整手册 [`skill-guides/orchestration.md`](../../skill-guides/orchestration.md)，按需加载 `skill-guides/orchestration/references/*.md` 中对应的专题参考（`coordinator-loop`、`parallel-start`、`messaging-and-gates`、`recovery-and-cleanup`、`worker-teardown`、`placement-and-remote`、`low-level-topology`）。

调用机器解析的编排命令时始终携带 `--json`。若遇到瞬时服务忙错误，等待数秒检查目标操作是否已生效后再决定是否重试，绝不盲目重复创建相同任务。
