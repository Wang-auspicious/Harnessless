---
id: chinese-math-practice-task-1.1.1
project: arithmetic-luna-c
description: Task 1.1.1
type: tasks
version: 1.0.0
status: frozen
depends_on: [tasks@1.0.0]
updated_at: 2026-12-17T06:59:54.375Z
---

# Task 1.1.1 初始化模块与断言测试

对应需求：REQ-02, REQ-03
目标文件：package.json, src/math.mjs, tests/math.test.mjs
依赖：-
检查点：cp-1.1.1

## 具体任务内容

1. 从空白工程建立独立 Node.js ES 模块 `src/math.mjs`，并新增带断言的 `tests/math.test.mjs`。
2. 在模块中实现最小设置校验，拒绝非正题数、空运算集合和无效范围；测试有效设置及拒绝情形。
3. 首次建立 `package.json`，一次性声明全部脚本和后续所需依赖：`test` 的值为 `node --test tests/math.test.mjs`；`start` 的值为 `node src/app.mjs`；并声明 `@playwright/test` 开发依赖。`start` 入口在后续任务建立；后续任务不得再修改 `package.json`。
4. 显式定义检查点 CP cp-1.1.1：首个模块测试通过，且后续任务沿用已声明脚本，不替换脚本定义。
5. 验收：独立 Node 模块和断言测试可直接运行；有效设置通过、非法设置被拒绝；`package.json` 已一次性声明 `test`、`start` 脚本及 `@playwright/test` 开发依赖。

## 禁止事项

限制：不读取范围外资料；本任务首次验证命令必须精确为 `node --test tests/math.test.mjs`；后续任务不得修改 `package.json`。
仅修改目标文件，遵守已审规格及其 Non-Goals。禁止修改验收契约。

## 完成校验命令

~~~sh
node --test tests/math.test.mjs
~~~
