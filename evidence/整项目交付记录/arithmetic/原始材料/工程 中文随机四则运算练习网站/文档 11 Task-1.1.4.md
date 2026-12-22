---
id: chinese-math-practice-task-1.1.4
project: arithmetic-luna-c
description: Task 1.1.4
type: tasks
version: 1.0.0
status: frozen
depends_on: [tasks@1.0.0]
updated_at: 2026-12-17T06:59:54.375Z
---

# Task 1.1.4 串接练习与持久化流程

对应需求：REQ-01
目标文件：src/app.mjs, src/storage.mjs, tests/math.test.mjs, tests/storage.test.mjs, tests/history-concurrency.spec.mjs
依赖：1.1.3
检查点：cp-1.1.4

## 具体任务内容

1. 串接设置、题目、作答、成绩与重练状态。
2. 普通练习或错题重练完成时生成独立记录并尝试保存；历史页显示两类记录。
3. 处理无错题、存储不可用、损坏历史及重复提交。
4. 补足并运行 `tests/history-concurrency.spec.mjs` 实际并发交错验收：同一 origin 的两个独立页面先读取同一旧记录，经可控屏障交错保存不同 ID；释放屏障并重新加载后，断言旧记录及两条新记录保留且各出现一次，再重复保存一个已有 ID 并断言不增加副本。
5. 显式定义检查点 CP cp-1.1.4：端到端状态衔接完成，逻辑与存储测试均通过。
6. 验收：练习流程、历史读取、异常提示及重练记录隔离均有自动化测试验证；两个页面并发测试通过。

## 禁止事项
限制：沿用 init 已声明脚本；保持纯练习逻辑与存储适配职责分离，存储异常时保留成绩；不得以未经协调的读改写宣称并发安全。
仅修改目标文件，遵守已审规格及其 Non-Goals。禁止修改验收契约。

## 完成校验命令

~~~sh
node --test tests/math.test.mjs && node --test tests/storage.test.mjs && npx playwright test tests/history-concurrency.spec.mjs
~~~
