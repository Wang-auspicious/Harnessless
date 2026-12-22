---
id: chinese-math-practice-task-1.2.1
project: arithmetic-luna-c
description: Task 1.2.1
type: tasks
version: 1.0.0
status: frozen
depends_on: [tasks@1.0.0]
updated_at: 2026-12-17T06:59:54.375Z
---

# Task 1.2.1 编写本地启动与测试说明

对应需求：REQ-02, REQ-03
目标文件：README.md
依赖：1.1.4
检查点：cp-1.2.1

## 具体任务内容

1. 依据已实现入口和初始 `package.json` 中已声明的脚本，编写实际安装、测试和本地启动说明。
2. 记录实际使用的 Node 版本、测试命令 `node --test tests/math.test.mjs` 与 `node --test tests/storage.test.mjs`、并发浏览器测试命令 `npx playwright test tests/history-concurrency.spec.mjs`，以及启动命令 `node src/app.mjs`。
3. 核对新增成果仅属于当前项目授权范围，不执行未经授权的 Git 操作。
4. 显式定义检查点 CP cp-1.1.5：按说明实际执行测试和启动命令并记录结果。
5. 验收：README 命令与初始配置及实际执行结果一致；应用可按说明启动，测试命令可执行。

## 禁止事项

限制：不修改或重新声明 `package.json` 脚本；不得假定空白工程已有脚本，不执行未经授权的 Git 操作。仅修改目标文件，遵守已审规格及其 Non-Goals。禁止修改验收契约。

## 完成校验命令

~~~sh
node --test tests/math.test.mjs && node --test tests/storage.test.mjs && npx playwright test tests/history-concurrency.spec.mjs
~~~