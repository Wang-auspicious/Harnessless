# Git and Review Work

## Git Binary Compatibility

Harnessless 直接调用用户本机环境的 `git` 二进制（Windows Git for Windows、macOS、Linux）。核心工作流命令统一以 Git 2.25 为最低兼容基线，避免依赖仅最新小版本才支持的冷门参数。

## Git Scan Safety

- 禁止先枚举仓库全部 refs 再逐一执行 `git ls-tree -r` 或 `git show`。这种 ref × tree 扇出会在大型目标仓库中瞬间吃爆内存和输出缓冲。
- 搜索当前检出源码优先用 `rg`（或受限深度的文件遍历）；查历史或分支时必须显式指定 ref、路径、`--max-count` 与输出上限，禁止直接用无界 `--all` 扫描。
- 所有仓库级命令必须明确绑定到当前目标仓库或指定 `git worktree` 目录（`-C <repoPath>`），绝不依赖隐式 cwd。

## Worktree & Candidate Branch Hygiene

- 隔离工作树目录必须受控于工作区元数据与清理期限，禁止把目标项目的临时 `git worktree` 或变更规格包（`docs/changes/`）写进 Harnessless 自身仓库。
- 合并候选分支或清理 worktree 前，必须先校验 `git status`、确认不是主分支本身，并在 Windows 下先终止占用文件句柄的子进程（避免 `EPERM` / `EBUSY` 残留半截目录）。

## Git Provider Compatibility

源码管理、PR、差异审查等通用概念保持供应商中立，避免在公共模型里硬编码 GitHub 私有字段；GitHub CLI（`gh`）专有操作放在显式适配层后面。

## GitHub CLI Usage

注意 `gh` CLI 的 API 速率限制：尽量合并查询、避免无意义轮询。所有脚本与命令必须兼容 Windows PowerShell 5.1、macOS 与 Linux。

## Merging Pull Requests

合并 PR 前必须确认：
1. 本地 `npm run lint`、`npm run typecheck`、`npm run build` 全部通过；
2. 涉及的核心回归脚本与真实 Electron CDP 视觉检查均已通过；
3. GitHub CI 必需检查全绿。

## Retrying GitHub Actions

排查失败的远程任务时，先用 `gh run view <run-id> --log-failed` 查看失败日志，再通过 `gh run rerun <run-id> --failed` 仅重跑失败任务，不要无脑重跑全部已通过的 job。若修复改了代码，直接推送新提交并验证新流水线，不要重跑旧提交的流水线。
