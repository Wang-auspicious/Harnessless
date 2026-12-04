# Worktree storage maintenance

说明 Harnessless 为目标项目创建隔离 `git worktree`、临时测试目录与构建产物时的磁盘维护与安全回收规则。

## Scope and boundaries

- **目标项目工作树归属目标项目**：每个目标项目（如 DiskSentry、Magic Pointer）的并行执行线程使用独立 `git worktree`；对应工作树的清理只针对该目标仓库注册的受控 worktree，绝不误删用户主检出目录或未纳入 Harnessless 管理的外部目录。
- **目标项目变更包位置**：软件工厂运行时为目标项目生成的规格变更包（`docs/changes/<change-id>/`）写在**目标项目自身的工作区**中，而不是 Harnessless 仓库根目录。
- **非 Git 文件夹工作区**：对于未初始化 Git 的普通文件夹项目，不执行 `git worktree` 扫描或批量清理。

## Safe cleanup preconditions

删除任意空闲工作树、候选分支缓存或 `.isolated/` 历史运行目录前，必须同时满足以下全部前提：

1. **无活跃进程占用**：没有任何正在运行的 CLI 线程（`pi` / `codex` / `claude`）、测试进程或 SQLite 连接指向该目录（Windows 下需先确保子进程树彻底退出）。
2. **无未提交的用户改动**：若目标 worktree 存在未提交且未归档的修改，必须保留并提示，禁止静默强删。
3. **路径安全校验**：拒绝符号链接目录、拒绝越界路径、拒绝删除仓库主工作树本身。
4. **先释放锁再回收**：通过 `src/sandbox/worktree-lock.ts` 与 `cleanup-deadline.ts` 协调，避免清理脚本与新派发的线程产生竞态。

## Reclaiming local workspace clutter

在 Harnessless 自身开发仓中，临时验证输出与克隆测试库统一落在 `.isolated/` 或临时目录（均已在 `.gitignore` 中排除），定期清理超过保留期的 `.isolated/` 子目录即可释放空间：

- 保留源码、Git 分支与归档交付证据；
- 仅回收可按需重新生成的 `dist/` 临时构建副本与过期的 `.isolated/` 隔离跑批快照；
- 绝不在清理脚本里跨卷批量递归删除未经路径前缀核验的目录。
