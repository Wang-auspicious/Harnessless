# Repository structure alignment refactor

> 临时过程文档：仅用于指导本次目录重构与命名清理，待 Phase 1 全部合并收官后从 `docs/` 中删除，不长期保留。

## Problem and evidence

当前 Harnessless 仓库经过多轮快速迭代，目录层级出现明显的职责混杂与命名漂移，直接导致新功能和修 Bug 不断返工：

1. **`src/engines/` 沦为 71 个文件的平铺大杂烩**：Bot 人格（`bot-soul.ts`）、主管调度（`chief-supervisor.ts`、`swarm-runtime.ts`）、底层 CLI 探针与网关（`agent-model-probe.ts`、`model-gateway.ts`）、需求工程（`req-lead-orchestrator.ts`、`requirements-collab.ts`）、Git 候选审查（`task-git-candidate.ts`）、实时看门狗（`heartbeat-watchdog.ts`）全部堆在同一层，模块边界模糊，极易在修 A 时意外破坏 B。
2. **前后端根层级割裂**：Electron 主进程和服务端在 `src/` 下，渲染层却独立悬在顶层 `renderer/src/`，预加载脚本夹在 `src/electron/preload.ts`，与清晰的 `src/{main,preload,renderer,shared,cli}` 分层不一致。
3. **测试与文档碎片化**：`verify/` 下平铺 99 个 `.verify.ts` / `.visual.mjs` / `e2e.mjs` 文件，没有区分纯单元测试、E2E 与视觉回归；`docs/` 混放了二十多份带日期和旧版本号的历史草稿（`PROGRESS_V5.md`、`UI_REFRAME_SHARPEN_V6.md`、`SDLC_STUDIO_V4_DEV_SPEC.md`），且根目录的 `docs/changes/` 混入了针对其他演示项目（Magic Pointer）的变更包，混淆了「Harnessless 自身工程文档」与「目标项目运行时工作区产出」。
4. **缺少模块级契约文档**：热区模块没有就近的 `AGENTS.md` 记录核心不变量与踩坑史，导致跨会话开发反复踩同一个坑（例如裸 `React.lazy` 白屏、`protocol` 内部重试泄露、写锁误判）。

## Proposed policy

按「零行为改动、分批可验证」的节奏，把 Harnessless 目录重构为清晰的分层架构，同时完整保留 Harnessless 独有的软件工厂业务域：

### Target directory layout

| 目标目录 | 对应当前位置 | 职责边界 |
| --- | --- | --- |
| `AGENTS.md` + `docs/agents-md-refs/` | Phase 0 新建 | 全局工程红线、测试反模式、Git 规范、跨平台与夹具规范 |
| `docs/STYLEGUIDE.md` + `docs/styleguide/` | Phase 0 新建 | 单色克制设计系统、色值角色、组件规范、对话流字号与 UX 评审清单 |
| `docs/development.md` + `docs/readme/` | Phase 0 新建 | 本地环境、测试输入归属、worktree 存储维护 |
| `docs/bug-reproductions/` | Phase 0 新建 | 高代价历史缺陷的最小复现与不变量记录 |
| `docs/<feature>-design.md` + `-review.md` | Phase 0 建制 | 重大改动开工前的一页纸设计与独立审阅记录 |
| `skill-guides/` + `skills/` | `skills/` 重整 | 编排手册（`orchestration.md` + 7 份 references）与 CLI 手册（`harnessless-cli.md`） |
| `src/main/electron/` | `src/electron/main.ts` | Electron 窗口、菜单、应用生命周期入口 |
| `src/main/daemon/` | `src/server/` + `src/engines/{heartbeat-watchdog,runtime-watchdog,outbox-worker,persistent-pi-worker,...}` + `src/adapters/` | 后台运行时、本地服务、原生 CLI 子进程托管、看门狗与事件流 |
| `src/main/persistence/` | `src/store/` | SQLite 连接、Schema、迁移、写围栏与会话/任务持久化 |
| `src/main/bots/` | `src/engines/{bot-*,chief-*,coordinator-*,master-agent,superagent-hub,swarm-runtime,...}` | Bot Home（`SOUL.md`/`MEMORY.md`）、Bot 编排调度、BotGroup 群聊与 BotItems |
| `src/main/orchestration/` | `src/orchestration/` + `src/engines/{execution-*,mission-*,task-*,delivery-history,...}` | 任务 DAG、拓扑路由、写锁冲突检测、执行波次与交付归档 |
| `src/main/git/` | `src/sandbox/{git-worktree,worktree-lock,repo-scanner}.ts` + `src/engines/task-git-candidate.ts` | Git worktree 隔离、候选分支、差异与工作区扫描 |
| `src/main/providers/` | `src/engines/{agent-model-probe,local-cli-discovery,model-gateway,native-transcript-decoder,provider-commentary,...}` | 原生 CLI（Pi / Codex / Claude）探针、模型目录、流式解码 |
| `src/main/spec-workflow/` *(Harnessless 专有)* | `src/requirements/` + `src/software-design/` + `src/consistency/` + `src/core/{openspec-manager,requirement-quantizer,spec-compiler,spec-validator,change-packet,...}` + `src/engines/{requirements-collab,req-lead-orchestrator,proposal-discussion,doc-consistency-gate,...}` | 阶段一需求澄清、跨模型批判审校、目标项目规格变更包生成与一致性门禁 |
| `src/main/verification/` *(Harnessless 专有)* | `src/testing/` + `src/sandbox/{node-host,process-runner,pnpm-offline-store}.ts` + `src/engines/{e2e-runtime-verifier,candidate-certification,certifier,testpilot-*}.ts` | TestPilot-QA、隔离进程验证与候选代码认证 |
| `src/main/memory/` *(Harnessless 专有)* | `src/memory/` + `src/engines/{checkpoint-memory,dreaming,continuity}.ts` | 跨轮记忆、检索与反思沉淀 |
| `src/preload/` | `src/electron/preload.ts` | Electron ContextBridge 预加载边界 |
| `src/renderer/src/` | `renderer/src/` | React 渲染层（逐步将 `components/v4/` 按领域拆为 `bots/`、`native-chat/`、`sidebar/`、`tasks/`、`flow/`、`ui/`） |
| `src/shared/` | `src/shared/` | 主进程、预加载、渲染层、CLI 共享的纯 TypeScript 契约与纯函数 |
| `src/cli/` | 旧 CLI 入口更名为 `src/cli/harnessless.ts` | `harnessless` 命令行入口（彻底清理历史遗留别名） |
| `tests/` | `verify/` | 按 `tests/unit/`、`tests/e2e/`、`tests/visual/`、`tests/fixtures/` 分层管理 |
| `config/` | 根目录零散配置（按需收纳） | 统一构建、Lint 与验证配置 |

### Target project `docs/changes/` boundary

- 运行时为外部目标项目生成的规格变更包（`docs/changes/<change-id>/{proposal,prd,spec,tasks,test,evidence}.md`）**属于目标项目自身工作区**，绝不再写入 Harnessless 仓库根目录。
- 当前 Harnessless 仓库中 `docs/changes/chg-mp-*` 属于历史演示夹具，Phase 1 迁移至 `tests/fixtures/changes/`（或由示例种子数据按需提供），不再与 Harnessless 自身文档混放。

### Legacy docs & clutter cleanup

- 将历史过时草稿（`PROGRESS_V5.md`、`UI_REFRAME_SHARPEN_V6.md`、`SDLC_STUDIO_V4_DEV_SPEC.md`、`HANDOFF_ACCORDEE_YOJI_OVERHAUL.md`、`开工.md` 等）按评审结果归档至 `docs/archive/` 或删除，保持 `docs/` 根目录干净可读。
- 评估根目录遗留参考/临时目录（`accordee-demo-clone/`、`.pnpm-cross-volume-*`）并在确认无代码引用后清理。

## Scope and compatibility

- **Phase 0（本阶段）**：仅落地治理文档、样式规范、开发与排障指南、编排/CLI 手册、模块 `AGENTS.md` 以及本设计与审阅文档。**零业务源码移动、零运行时行为变化**。
- **Phase 1（目录对齐重构）**：严格按 4 个独立小 PR 分步搬迁目录，每个 PR 只做路径移动与 import/tsconfig/build 脚本同步更新，**严禁在搬迁 PR 中夹带业务功能改造**：
  - PR 1A：`renderer/` → `src/renderer/` 与 `src/electron/preload.ts` → `src/preload/`（同步 `tsconfig.renderer.json`、`scripts/build.mjs`、`package.json`）。
  - PR 1B：`src/store/` → `src/main/persistence/`，`src/electron/main.ts` → `src/main/electron/main.ts`，`src/server/` + `src/adapters/` + 看门狗 → `src/main/daemon/`。
  - PR 1C：将 `src/engines/` 剩余文件按领域拆入 `src/main/{bots,orchestration,git,providers,spec-workflow,verification,memory}`。
  - PR 1D：`verify/` → `tests/{unit,e2e,visual,fixtures}`，清理 `docs/changes/` 演示夹具与过时草稿。
- **Phase 2（核心架构功能重构）**：目录干净后，再按独立的 `docs/bots-and-bot-group-design.md` 与 `docs/stage1-spec-workflow-design.md` 分里程碑重构 Bots/BotGroup 与阶段一需求到 Spec 闭环。
- **Compatibility**：Phase 1 保持现有 SQLite 表结构、HTTP/IPC 路由与 CLI 子命令语义 100% 向后兼容，已有用户数据无缝打开；同时在 Phase 1 同步清理历史遗留 CLI/脚本命名，统一收口为 `harnessless`。

## Verification

- **Phase 0**：确认所有新增文档内部相对链接有效、与实际 `package.json` 脚本及源码路径一致；确认 `npm run lint`、`npm run typecheck`、`npm run build` 无回归。
- **Phase 1 每个子 PR**：
  1. `npm run lint` 退出码 0；
  2. `npm run typecheck` 退出码 0；
  3. `npm run build` 退出码 0 且 `dist/electron/main.cjs`、`dist/renderer/index.html`、`dist/cli/` 完整生成；
  4. `npm run verify:gates` 全部通过，且在隔离克隆的真实状态库上通过 Electron CDP 验证核心页面 0 console error。

## Results

- Phase 0：文档体系与迁移设计已编写完成，待用户审阅确认后启动 Phase 1 PR 1A。
- Phase 1：待开工。
