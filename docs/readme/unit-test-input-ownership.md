# Unit test input ownership

说明 Harnessless 中测试文件的输入归属与触发范围约定。增量定向测试只用于本地快速迭代，PR 合并前与 CI 仍以完整构建与全量必选门禁为准。

## Ownership principles

每条位于 `verify/` 的回归脚本只应归属明确、最小化的生产模块边界，禁止因为读取整仓隐式路径导致无关改动触发误报或漏报：

- **Direct module imports**：静态导入的生产源码闭包决定了该验证文件所守卫的核心逻辑；修改这些文件时必须定向跑对应的 `*.verify.ts`。
- **Explicit fixture inputs**：涉及静态文档、Markdown 样本、SQLite 迁移样本或构建产物的脚本（如 `twin-graph-geometry.verify.mjs`、`tasks-zero-form.verify.mjs`），必须显式声明所依赖的输入目录或构建产物路径，不得隐式扫描用户桌面或全局应用数据目录。
- **Clean env boundary**：依赖环境变量开关的测试必须在用例内部显式设置并在 `finally` 块恢复，避免并发用例之间串扰。

## Indirect inputs that require full-gate runs

修改以下全局输入时，不得仅跑单文件定向测试，必须跑 `npm run typecheck` + `npm run build` + `npm run verify:gates`：

- `package.json`、`tsconfig.json`、`tsconfig.renderer.json`、`scripts/build.mjs`
- `src/shared/` 下的核心持久化、线程、Bot 与任务共享契约
- `src/main/persistence/` 下的 SQLite Schema 与迁移脚本
- `src/main/daemon/adapters/cli-stream.ts` 与原生 CLI 启动/解码管线

## Preventing false savings

定向测试只用来缩短本地编写代码时的反馈闭环，不替代合并前的构建与真实 Electron CDP 检查。任何省略了跨进程启动或渲染检查的定向单测结果，都不能作为「整页 UI 正常」的证明。
