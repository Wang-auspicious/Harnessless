# Placement and multi-project workspaces

说明多目标项目、普通非 Git 目录工作区与隔离 `git worktree` 的放置规则。

## Folder workspaces vs. Git repositories

- **普通目录工作区合法**：不要假设每个打开的目标项目都已初始化 Git。`new-child` 与 `new-top-level` 只用于 Git 仓库创建隔离 worktree，**绝不对普通非 Git 目录执行 `git init`**。普通目录项目统一使用 `--worktree current` 或显式已有目录选择器。
- **目标项目边界**：一个常驻 Bot 可以同时服务多个目标项目（例如 `DiskSentry`、`Magic Pointer`、`Software-factory`）。派发工作线程前必须确认目标仓库 ID 或绝对路径准确匹配用户意图，绝不把发给项目 A 的改动派发到项目 B，也不把目标项目的 `docs/changes/<change-id>/` 写进 Harnessless 仓库自身。

## Choosing worktree placement

```text
# 在当前目标仓库下创建隔离的子 worktree（推荐用于代码改动）
HARNESSLESS orchestration worker-start --task <task_id> --worktree new-child --name <short-name> --agent <agent> --json

# 跨项目或从 Bot 根目录指定目标仓库创建独立 worktree
HARNESSLESS orchestration worker-start --task <task_id> --worktree new-top-level --repo id:<repoId> --name <short-name> --agent <agent> --json
```

决策顺序（命中第一条即停止）：

1. **用户显式指定了目标项目或分支/worktree**：严格使用指定目标；若路径不存在或不可用，直接停下来报告，不擅自替用户换仓库。
2. **只读摸底/代码审查任务**：优先复用 `--worktree current`（无写冲突，启动最快，不产生多余 worktree）。
3. **写代码/改测试任务**：默认创建独立 `new-child` worktree 并声明允许修改的文件范围，避免并行线程互踩工作树。
4. **跨项目并行派发**：每次启动显式传入 `--repo id:<repoId>`，并在任务规格末行记录放置信息，便于回溯审计：

```text
--spec "<task>
Placement: <project_name> (<repoId>, <worktree_mode>), <reason>."
```

## Single-host local-first boundary

当前 Harnessless 默认以本机单机本地优先运行（Windows / macOS / Linux），所有原生 CLI、Git worktree 与 SQLite 状态均在本机受控目录执行。禁止在未接入真实远程执行后端的情况下，于规格或 UI 中假装支持远端服务器放置。
