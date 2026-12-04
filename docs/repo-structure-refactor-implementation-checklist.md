# Repository structure refactor implementation checklist

> 临时过程文档：重构收官后随 `docs/repo-structure-refactor-design.md` 一并移除。

Status: Phase 0 & Phase 1 complete (merged on `main`); Phase 2 ready to begin.

Last updated: 2026-12-04.

本清单将 [`docs/repo-structure-refactor-design.md`](./repo-structure-refactor-design.md) 拆解为按顺序推进、每步可独立验收的检查项。勾选 `[x]` 代表仓库中已有可核验的文件或实测输出，不代表整个大阶段已完成。

## Definition of done

- [x] 仓库具备完整的根目录治理契约（`AGENTS.md`、`.github/*`）、工程参考规范（`docs/agents-md-refs/*`）与视觉/UX 规范（`docs/STYLEGUIDE.md`、`docs/styleguide/*`）。
- [x] 仓库具备完整的编排操作手册（`skill-guides/orchestration.md` + 7 份 references）与 CLI 手册（`skill-guides/harnessless-cli.md` + 核心 references）。
- [x] 热区模块具备就近的 `AGENTS.md`，记录不变量与历史踩坑。
- [x] Phase 1 目录搬迁全部完成：`src/{main,preload,renderer,shared,cli}` 与 `tests/` 分层清晰，`src/engines/` 拆解完毕，零行为回归。
- [ ] Phase 2 Bots / BotGroup 与阶段一 Requirement-to-Spec 闭环分别完成 `-design.md` 审阅、编码落地与真实 Electron CDP 验收。

## Phase 0. Governance, styleguide & design baseline

- [x] 编写根目录 `AGENTS.md`、`README.md`、`.github/CONTRIBUTING.md`、`.github/pull_request_template.md`、`.github/SECURITY.md`。
- [x] 编写 `docs/agents-md-refs/{test-antipatterns,git-workflow,cross-platform-support,component-fixtures}.md`。
- [x] 编写 `docs/STYLEGUIDE.md` 与 `docs/styleguide/{color,components,native-chat,ux-rules,ux-review-rubric}.md`。
- [x] 编写 `docs/development.md`、`docs/readme/{unit-test-input-ownership,worktree-storage-maintenance}.md`。
- [x] 编写 `docs/repo-structure-refactor-{design,review,implementation-checklist}.md`。
- [x] 编写 `docs/bug-reproductions/{native-chat-tool-pairing/README,delayed-agent-launch}.md`。
- [x] 编写 `skill-guides/orchestration.md` + 全部 7 份 `references/*.md` + `skills/orchestration/SKILL.md`。
- [x] 编写 `skill-guides/harnessless-cli.md` + `references/{bots,artifacts,automations}.md` + `skills/harnessless-cli/SKILL.md`。
- [x] 编写 4 份模块级 `AGENTS.md`（运行引擎、对话渲染层、测试根目录、E2E 目录）。
- [x] 用户审阅 Phase 0 文档与目录映射表并确认放行 Phase 1。

## Phase 1. Pure folder hierarchy alignment (Zero behavior changes)

### PR 1A: Renderer & Preload alignment

- [x] 全仓检索 `renderer/` 与 `src/electron/preload.ts` 的全部配置与构建引用。
- [x] `git mv renderer src/renderer` 与 `git mv src/electron/preload.ts src/preload/index.ts`。
- [x] 更新 `tsconfig.json`、`tsconfig.renderer.json`、`scripts/build.mjs`、`scripts/dev.mjs`、`eslint.config.mjs`、`package.json`。
- [x] 跑通 `npm run lint`、`npm run typecheck`、`npm run build` 及 Electron 启动验证。

### PR 1B: Persistence, Electron entry & Daemon/Runtime alignment

- [x] `git mv src/store src/main/persistence`、`git mv src/electron/main.ts src/main/electron/main.ts`。
- [x] 将 `src/server/`、`src/adapters/` 与运行时看门狗/工作进程模块收拢至 `src/main/daemon/`，并迁移 `src/engines/AGENTS.md` → `src/main/daemon/AGENTS.md`。
- [x] 跑通全量类型检查、构建与持久化/运行时门禁。

### PR 1C: Decompose `src/engines/` into domain directories

- [x] 拆出 `src/main/providers/` 与 `src/main/git/`。
- [x] 拆出 `src/main/bots/` 与 `src/main/orchestration/`。
- [x] 拆出 Harnessless 专有域：`src/main/spec-workflow/`、`src/main/core/`、`src/main/verification/`、`src/main/memory/`。
- [x] 清理空目录 `src/engines/`，跑通类型检查、构建与核心回归。

### PR 1D: Tests & legacy docs hygiene

- [x] 将 `verify/` 按职责迁移至 `tests/{unit,e2e,visual,fixtures}`，迁移对应 `AGENTS.md` 并同步 `package.json` 脚本。
- [x] 检查 `docs/changes/chg-mp-*` 引用并迁入 `tests/fixtures/changes/`，明确运行时目标项目变更包写进目标项目工作区。
- [x] 将 `src/cli/forge-orch.ts`、`scripts/forge-orch.mjs` 与 `package.json` `bin` 统一收口为 `harnessless`，移除旧 `skills/forge-orch/`。
- [x] 归档 `docs/` 根目录与仓库根的 22 份历史草稿至 `docs/archive/`，并完成全仓 81 个单测文件与真实 Electron CDP 回归核验（临时重构文档组待 Phase 2 全部收官后移除）。

## Phase 2. Core feature refactors (Design-first, milestone-gated)

### Milestone 2A: Bots, BotGroup & Sidebar hygiene

- [ ] 编写并审阅 `docs/bots-and-bot-group-design.md` 与 `-review.md`。
- [ ] 侧边栏彻底分离 `Bots` 与 `Projects`；Bot 折叠为单行汇总，展开列表设显示上限并支持隐藏休眠线程。
- [ ] 落地真实 `BotGroup` 多 Bot 同室 `@mention` 对话与 `BotItems` 静默状态流。
- [ ] 删除 `swarm-runtime.ts` 注入的残缺「，小队正在独立工作区内推进。」占位气泡。

### Milestone 2B: Stage 1 Requirement-to-Spec & Living Task document

- [ ] 编写并审阅 `docs/stage1-spec-workflow-design.md` 与 `-review.md`。
- [ ] 打通 M1 并行代码库摸底 → M2 `BotGroup` 零历史跨模型批判评审 → M3 目标项目 `docs/changes/<id>/` 规格包冻结。
- [ ] 将 `Tasks` 视图重构为「同组子任务合并在一份按时间顺序推进的连续活文档」展示，时间戳精确到分钟。
