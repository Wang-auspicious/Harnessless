---
name: harnessless-cli
description: >-
  Operate Harnessless workspaces, native CLI sessions, Runs/Tasks, actor mailbox,
  target-project spec consistency gates, Bots, and Loops via `harnessless`.
---

# Harnessless CLI

本文件为轻量发现存根（discovery stub），用于解析当前环境下的 `harnessless` 可执行路径并加载对应的完整 CLI 手册。

## Resolve the CLI for this session

解析一次并在后续命令中保持复用：

- 若环境变量 `HARNESSLESS_CLI_COMMAND` 已设置，使用其值；
- 否则若 `harnessless` 位于 `PATH`，使用 `harnessless`；
- 否则在仓库源码目录中使用 `node dist/cli/harnessless.mjs`。

## Load the version-matched guide before running commands

```text
harnessless skills get harnessless-cli
```

仓库内可直接阅读 [`skill-guides/harnessless-cli.md`](../../skill-guides/harnessless-cli.md)，并按操作边界按需查阅 `skill-guides/harnessless-cli/references/{bots,artifacts,automations}.md`。

面向机器解析的命令始终加 `--json`，`skills get` 不加 `--json` 以保持 Markdown 输出。
