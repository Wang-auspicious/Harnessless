# Cross-Platform Support

Harnessless 支持 Windows、macOS、Linux，其中 **Windows 是当前主力运行与演示平台**。所有平台相关逻辑必须放在运行时守卫之后：

- **Keyboard shortcuts**：禁止硬编码 `e.metaKey`。运行时区分平台（macOS 用 `metaKey`，Windows/Linux 用 `ctrlKey`）；Electron 菜单快捷键统一使用 `CmdOrCtrl`。
- **Shortcut labels in UI**：macOS 显示 `⌘` / `⇧`，Windows 与 Linux 显示 `Ctrl+` / `Shift+`。
- **File paths**：统一使用 `path.join`、`path.resolve` 和 Node/Electron 路径工具，禁止手拼 `/` 或 `\`，也不要假设路径大小写敏感。比较两个路径是否指向同一仓库或文件前，必须先做规范化（Windows 下统一盘符大小写与斜杠）。
- **Windows child processes & `.cmd` shims**：所有子进程统一走封装好的进程运行器（当前位于 `src/sandbox/process-runner.ts` 与 `src/adapters/cli-stream.ts`），不要散落裸调用 `child_process`。必须固定 `windowsHide: true`、禁止无节制 `shell: true`，并正确解析 `pi.cmd`、`codex.cmd`、`npm.cmd` 等 `.cmd` 垫片，防止 `cmd.exe` 二次转义吞掉多行 prompt 或引号。
- **Windows process-tree cleanup & pipe inheritance**：在 Windows 上取消超时任务或关闭 Electron 时，必须连同整棵子进程树一起清理，不能只杀父 shell 留下孤儿 CLI 进程锁死 worktree 文件句柄。分离启动后台桌面端或调试服务时，必须显式切断 `stdio` 管道继承（`detached: true, stdio: 'ignore'` + `unref()`）。
- **Windows PowerShell 5.1 scripts**：仓库中面向 Windows 的调试与验证脚本禁止假设 bash 语法（`&&`、`||`、`rm -rf`、`head -n`），跨平台脚本优先用 Node `.mjs` 编写。
- **SQLite file locking on Windows**：Windows 下未关闭的 SQLite 连接会阻止临时测试目录删除（`EBUSY` / `EPERM`）；所有测试与只读克隆验证必须在 `finally` 块里显式关闭数据库连接。
- **UTF-8 encoding**：Windows 终端与子进程重定向默认可能受系统代码页影响，调用本地 CLI（Pi / Codex / Git）读取中文 prompt、文件路径和输出时必须显式按 UTF-8 解码，并处理 CRLF (`\r\n`) 换行差异。
- **Native modules (`node-pty`)**：升级 Node 或 Electron 版本时必须验证原生模块 ABI 与本地重建链路，禁止提交依赖未构建原生二进制的静默回退。
