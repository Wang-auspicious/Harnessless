# Harnessless

**Single-Master-Agent Software Engineering Control Plane / 单入口工程总管软件工厂**

Harnessless 让人只和唯一的主 Agent（工程总管）沟通。需求澄清、任务拆解、多 Agent 会议、协同规格文档、架构白板、隔离工作树编码、独立克隆验收和交付归档，都由后台团队自动编排；对话、会议、工具回执、代码差异、截图和门禁结果在交付现场持续可查。

TestPilot-QA 支持在 Mission/Change 中按任务生成独立测试、执行局部门禁并在交付前回归。可信目标仓库可通过 `.testpilot-qa.json` 配置套件。工程总管的候选验证和独立复验也读取该策略。[配置与运行](./docs/testing/README.md) · [后端接口](./docs/testing/API.md) · [验证记录](./docs/testing/Validation.md)

原生 Mission 在 Coding 前冻结工程文档和任务图。QA Lead 使用独立模型会话规划测试，Master 的一致性能力校验需求、设计、开发和测试计划，并检查已有项目的 Git 基线。Mission 提供可下载的 Markdown 和历史版本。[工程流程](./docs/testing/README.md#mission-工程文档与编码前门禁) · [架构](./docs/testing/Design.md) · [导出接口](./docs/testing/API.md)

TestPilot-QA 的 v2 策略可按模块依赖逐组集成。每个组从已验证输入拼装 Git 树，执行真实集成测试和相关回归，通过后才向下游提供该快照。[Bottom-Up 配置](./docs/testing/README.md#bottom-up-增量集成) · [集成实验结果](./docs/testing/Integration-Validation.md)

## What it is | 产品定位

- **One human entry point** — 人只面对工程总管，不需要手动维护多个线程或调度多个工人。
- **Evidence-first delivery** — 每个项目保留原始委托、工人回复、会议、文档、白板、Git 差异、验证命令、日志摘要和浏览器截图。
- **Scoped parallel execution** — 每个任务按文件范围进入隔离 `git worktree`，由总管协调实现、审校和复验。
- **Live workbench** — 首页、收件箱、会议、任务、文档、白板、Bot 工作中心、快捷问答和交付现场共享同一套亮/暗主题表面。
- **Honest status** — 通过、进行中、失败和待复核分别呈现；未通过的门禁不会被总管结论覆盖。

## Core capabilities | 核心能力

| Area          | Capability                                                                                |
| ------------- | ----------------------------------------------------------------------------------------- |
| Master Agent  | 单入口对话、上下文目录、分支与 worktree、模型/CLI 选择、历史草稿恢复                      |
| Collaboration | 真实多 Agent 会议、讨论线程、批注队列、决议、任务和协同 Design Doc                        |
| Workspace     | Tiptap/Yjs 协同文档、Excalidraw 白板、双生执行图、Bot 人格文件与版本恢复                  |
| Delivery      | 工具时间线、Agent 接力、Ship 收据、结构化浏览器指标、Unified Diff、截图预览与原始证据折叠 |
| Runtime       | Pi、Codex、Claude Code、OpenCode、Gemini 等本地 CLI 与可配置模型连接                      |
| Verification  | 双 TypeScript 检查、生产构建、任务零表单、双生图几何、全量后端门禁和 UI 探针              |

## Evidence snapshot | 真实实测摘要

以下数字均来自仓库内的归档证据，不代表所有洁净室实验都已封板。

### Mature repository delivery | 成熟真实仓库交付

- **Slash** — Go + SQLite 夹具释放；独立 `go test -count=1 ./...` 退出码 0，并保留 `FailNow` 提前退出实验。
- **age** — 外部 `armor_test` 流式分块回归；独立 `go test -short -count=1 ./...` 退出码 0。
- **JSONCrack** — 十六进制透明度/越界颜色修复；离线构建记录 93/93 与 80/80 通过。

### Clean-room build and recovery | 洁净室盲建与复工

- **graphlens** — 后续候选 A1 浏览器实测 11 个节点、10 条边通过；原始 A2 失败及严格 TypeScript/无障碍未通过项仍保留。
- **shortmark** — Windows 干净克隆补齐依赖后，创建、编辑、重启持久化实测通过；严格 TypeScript/无障碍门禁未全过。
- **vaultstream** — 正常 X25519 加解密与 1,000 并发流（18,000 次往返）零差异；固定向量与标准互操作缺口仍按原始记录展示。

详细原文：

- [迭代与实测记录](./docs/2026-11-29-迭代与实测记录.md)
- [基准规范](./docs/BENCHMARK_SPEC.md)
- [中文架构规范](./docs/SPEC.zh-CN.md)
- [交付证据目录](./evidence/)
- [交付现场说明](./evidence/交付现场.md)

## Quick start | 快速启动

```bash
npm install
npm run dev
```

生产构建与桌面启动：

```bash
npm run build
npm start
```

## Verification | 验证命令

`verify:gates` 需要 PATH 中可运行的 Git 和 Go（1.20 或更高版本）。门禁使用独立进程执行测试文件，并通过 TAP 输出失败位置、断言和堆栈。

```bash
# lint + 双 tsconfig typecheck + build + postbuild 几何检查
npm run verify

# 单独执行基础链路
npm run lint
npm run typecheck
npm run build
npm run verify:task-board
npm run verify:gates

# 运行 1440×900 / 1280×720 明暗主题 UI 探针
npm run verify:ui-probe

# 生成交付现场的亮/暗主题截图与目录索引
node --experimental-strip-types verify/delivery-history.visual.mjs evidence/协作交付复跑 --catalog
```

## Repository layout | 目录

- `renderer/src/components/v4/` — 主 Agent、交付现场、Bot 工作中心、会议/任务/白板视图
- `renderer/src/styles/mp/` — 主题 token、工作台表面和通用组件样式
- `src/api/` 与 `src/shared/` — Electron/API 边界和共享数据契约
- `verify/` — 类型、视觉、门禁和运行时回归脚本
- `docs/` — 架构、流程、基准与迭代记录
- `evidence/` — 真实运行产生的交付档案和复验材料

## Status | 当前状态

当前分支是 `fix/bot-workspace-recovery`。本轮工作聚焦于交付现场可读性、主 Agent 单入口、工作台表面、白板连线、Bot 状态表达和证据归档。任何验证结果都以仓库中的原始日志和截图为准；未通过或待复核项目会明确保留边界。
