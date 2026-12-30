# Harnessless 平台工程笔记

本目录收录平台核心编排协议与三阶段系统架构笔记：

## 1. 多线程编排与 CLI 协作协议（`orchestration` 系列）

- [`orchestration.md`](./orchestration.md)：主协调会话派发隔离工作树线程、事件驱动唤醒、存活性核查与回执结算主规程。
  - [`orchestration/references/coordinator-loop.md`](./orchestration/references/coordinator-loop.md)：任务 DAG 与多批次运行管理。
  - [`orchestration/references/parallel-start.md`](./orchestration/references/parallel-start.md)：单命令并发启动多路独立工作线程。
  - [`orchestration/references/placement-and-remote.md`](./orchestration/references/placement-and-remote.md)：多项目工作区、非 Git 目录与工作树放置规则。
  - [`orchestration/references/messaging-and-gates.md`](./orchestration/references/messaging-and-gates.md)：常驻角色讨论室 `@mention`、静默状态更新与门禁消息。
  - [`orchestration/references/recovery-and-cleanup.md`](./orchestration/references/recovery-and-cleanup.md)：失联线程排查、熔断复位与受控清理。
  - [`orchestration/references/worker-teardown.md`](./orchestration/references/worker-teardown.md)：工作线程三态终结（`settled` / `ended` / `destroyed`）。
  - [`orchestration/references/low-level-topology.md`](./orchestration/references/low-level-topology.md)：底层自定义命令与已有会话接管。
- [`harnessless-cli.md`](./harnessless-cli.md)：工作台命令行入口与跨会话移交说明（含 [`bots.md`](./harnessless-cli/references/bots.md)、[`artifacts.md`](./harnessless-cli/references/artifacts.md)、[`automations.md`](./harnessless-cli/references/automations.md)）。

## 2. 系统总体架构与三阶段细则（`architecture` 系列）

- [`architecture/architecture.md`](./architecture/architecture.md)：系统架构总览与阶段间文件交接契约。
- [`architecture/foundation/`](./architecture/foundation/)：环境隔离（`environment.md`）、常驻 Bot 模型（`bot-model.md`）与信号反馈（`signals-and-feedback.md`）。
- [`architecture/phase-1-requirements/`](./architecture/phase-1-requirements/)：需求摸底、`HAMA-Loop` 独立评审与规格文档锁定。
- [`architecture/phase-2-development/orchestration.md`](./architecture/phase-2-development/orchestration.md)：多波次并发开发编排、结构化编辑、编码预算与一致性恢复（附 `references/`）。
- [`architecture/phase-3-verification/`](./architecture/phase-3-verification/)：写隔离试验台、实机验收与风险恢复规则。
