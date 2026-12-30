# Environment

再强的编排器，放进混乱的仓库环境里也会疯狂返工。Harnessless 把代码与上下文环境当作一等公民来建设，目标只有一个：让 Agent 在每一次局部改动里都能靠 0 Token 工具秒级拿到真实反馈，同时永远不会在多仓之间迷路。

## Multi-repo isolation

Harnessless 自身作为中央 **Home Hub**，统一存放共享 Bot、Skills、跨仓契约、用户偏好档案与全局 Signal 队列。但所有真正干活的执行线程，必须遵守**控制面集中、执行面隔离**原则。

- 每条执行线程严格运行在各自独立的目标仓库（或独立 `git worktree`）内，不把 Agent 丢进一个包含五个仓库的总目录里任它乱逛。
- 目标仓库通过极精简的指针清单（`AGENTS.md` / `CONTEXT.md`）按需引用 Home Hub 的共享规则和本仓局部规格，上下文干净、无跨仓串味。

## Index of pointers

`AGENTS.md` 与 `docs/CONTEXT.md` 绝不写成几百行的长篇手册，而是做成**不超过 2 屏的指针索引**。

```markdown
# Context Index
- Build & check: `npm run typecheck`, `npm run lint`, `npm run build`
- Hard constraints: `docs/CONSTRAINTS.md`
- Canonical specs: `docs/specs/auth.spec.md`, `docs/specs/sync.spec.md`
- Decisions (ADR): `docs/DECISIONS.md`
- Shared rules (Hub): `hub://skills/orchestration`
```

Agent 启动时只读这张极小地图，干到哪个模块再按指针去读对应的单屏规格文件。

## Brownfield onboarding

面对半途接入、没有 `docs/` 基线、或原有文档散落在别处的老仓库，首次挂载自动跑一次冷启动建档。

1. **只读脚本发现.** 1 秒内扫出目录骨架、包管理与构建脚本、Git 状态以及既有文档位置（`README.md`、`AGENTS.md`、`wiki/`、`openspec/` 等）。绝不强迫搬迁老文档，支持每项目自定义规格根目录（默认 `docs/`）。
2. **只读探针提炼.** 派 1 个只读架构探针从 CI 配置、`tsconfig`、Linter 规则和核心入口里提炼出初始 `CONSTRAINTS.md`、`CONTEXT.md` 与空 `DECISIONS.md`。
3. **30 秒人类确认.** 一次性呈现草案供微调，确认后即刻完成建档，后续所有任务直接复用。

## Deep modules and inner loop

写代码阶段决定交付质量上限的两个环境杠杆。

- **Deep modules.** 优先设计接口极简单、实现细节全收在内部的深模块。对外暴露的选项和隐性约定越少，Agent 调错的概率越低。引入新库前走 PoC 6 维评分把关 API 复杂度。
- **Deterministic inner loop.** 把强类型检查（`typecheck`）、Linter、Schema 校验和快速局部单测配成秒级 0 Token 内环。编码线程自己循环跑到内环全绿再提交检查点，不把低级语法或类型错拖到昂贵的实机验收或人类面前。
- **Small slices.** 单个执行切片与 PR 保持小体积、单一目标，同时降低合并冲突、Agent 上下文退化和人类核验成本。
