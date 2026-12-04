# Independent repository structure refactor review

> 临时过程文档：与 `docs/repo-structure-refactor-design.md` 配套使用，待 Phase 1 收官后一并删除。

## Design verdict

对 [`docs/repo-structure-refactor-design.md`](./repo-structure-refactor-design.md) 进行独立对抗式审阅，结论：**Phase 0 与 Phase 1 分步搬迁方案可接受，无未决 P0/P1 阻断项**；以下列出所有需要提前钉死的 P1 预防边界与 P2 处置意见。

## Root cause and simplest mechanism

当前返工频发的根因并不是缺少某一个工具函数，而是：
1. `src/engines/` 单目录堆放 71 个跨领域文件，缺乏清晰的包边界与不变式文档；
2. 把外部目标项目的演示 `docs/changes/` 与 Harnessless 自身工程文档混放在同一根目录；
3. 过去多个大改 PR 同时混杂了「挪目录 + 改协议 + 改 UI」，出问题无法二分定位。

最简单、风险最低的机制就是把**纯目录对齐（Phase 1）**与**Bots/BotGroup 及阶段一业务重构（Phase 2）**彻底切开：Phase 1 严禁修改任何业务分支与 SQLite Schema，只通过 `git mv` + import 更新 + 构建脚本同步完成结构收拢。

## Challenges and dispositions

| Concern | Severity | Disposition |
| --- | --- | --- |
| `scripts/build.mjs`、`tsconfig.json`、`tsconfig.renderer.json`、`eslint.config.mjs`、`package.json` 均硬编码了 `renderer/` 与 `verify/` 路径，搬迁极易漏改导致打包产出残缺。 | P1 guard | 在 PR 1A 与 PR 1D 中强制列出全部配置与脚本检索清单（先搜索 `renderer/|verify/|src/electron`），并在合并前用真实 `npm run build` + CLI `--help` + Electron 启动验证。 |
| 一次性把 `src/engines/` 71 个文件拆完会产生上千行 diff，难以审查且容易出现循环依赖。 | P1 guard | 强制拆分为 PR 1A / 1B / 1C / 1D 四个小 PR；在 PR 1C 中按依赖从底向上迁移（先 `providers`/`git`/`persistence`，再 `orchestration`/`bots`/`spec-workflow`），每个 PR 独立跑绿全部门禁。 |
| 历史 `docs/changes/chg-mp-*` 可能被现有 `verify/` 脚本或演示初始化逻辑（`src/store/legacy-suite-samples.ts`）按相对路径读取，直接删除会导致测试红灯。 | P1 guard | PR 1D 搬迁前先全仓搜索 `docs/changes` 引用点，同步更新演示夹具读取路径，严禁盲删。 |
| 根目录 `accordee-demo-clone/`、`openspec/`、`software-design/`、`evidence/` 是否仍被脚本或课程交付材料引用。 | P2 | PR 1D 只清理确认零引用的残留临时目录；`evidence/` 与课程交付相关材料先与用户确认去留，不擅自删除。 |
| `src/main/daemon/` 在当前版本仍运行在 Electron 主进程/本地 HTTP 服务内，而非独立 OS 守护进程，目录命名为 `daemon/` 会不会引起误解？ | P2 | 在 `src/main/daemon/AGENTS.md`（Phase 0 先落于 `src/engines/AGENTS.md`）首页显式写明「当前为进程内托管运行时，未来如需进程隔离再拆独立守护进程」，诚实表达现状，不超前宣称。 |

## Invariants checked during design review

- **Zero behavioral diff in Phase 1**：所有 Phase 1 PR 不改 SQLite 表结构、不改 HTTP/IPC 路由名、不改 CLI 参数行为、不改渲染层视觉样式。
- **Git history preservation**：所有文件移动使用 `git mv`，不靠删旧建新破坏 `git blame` 追踪。
- **Windows path safety**：搬迁后的 `scripts/build.mjs` 与 `tests/` 全部使用 `path.join` / URL 规范化路径，并在 Windows 实机验证。
- **No attribution leakage**：仓库源码、注释与 PR 描述只表达 Harnessless 自身架构与问题，不夹带外部项目拷贝说明。

## Final verification

Phase 0 阶段仅审阅设计与文档体系，未改动业务代码；Phase 1 每个子 PR 合并前须按本审阅表的 P1 guard 逐项打勾并补记实测输出。
