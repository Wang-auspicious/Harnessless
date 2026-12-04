# Automated Verification & App Launches

> 说明：本目录承载自动化回归验证、视觉探针与主链路启动脚本。

## Core Rules

- **隔离用户数据目录**：任何自动化脚本、探针或 Electron 测试启动应用时，必须使用独立临时 `userData` 目录（如需真实数据压测，先将日常 SQLite 状态库复制到独立临时目录），严禁直接读写用户日常数据库。
- **不抢占桌面焦点**：自动化验收应通过 CDP 连接隔离渲染进程并截图断言，禁止在测试脚本中主动调用 `app.focus()`、`bringToFront()` 干扰用户当前桌面操作。
- **先构建再启动**：修改主进程、preload、CLI 或渲染层后，必须先执行 `npm run build` 刷新 `dist/` 再启动 Electron 验证，严禁对着旧构建跑探针。
- **Windows 资源释放**：所有打开 SQLite 的 `.verify.ts` 与 `.mjs` 必须在 `finally` 块显式关闭连接并终止自己拉起的子进程树，避免临时目录残留与 `EBUSY` 锁定。
- **测试质量底线**：新增或保留的测试必须遵守 [`docs/agents-md-refs/test-antipatterns.md`](../docs/agents-md-refs/test-antipatterns.md)——回滚修复必败、预期值硬编码、不写空洞断言、不把生产逻辑复写进断言。
