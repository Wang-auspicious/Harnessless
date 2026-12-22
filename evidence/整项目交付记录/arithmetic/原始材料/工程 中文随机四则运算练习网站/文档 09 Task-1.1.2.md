---
id: chinese-math-practice-task-1.1.2
project: arithmetic-luna-c
description: Task 1.1.2
type: tasks
version: 1.0.0
status: frozen
depends_on: [tasks@1.0.0]
updated_at: 2026-12-17T06:59:54.375Z
---

# Task 1.1.2 实现出题与成绩逻辑

对应需求：REQ-01
目标文件：src/math.mjs, tests/math.test.mjs
依赖：1.1.1
检查点：cp-1.1.2

## 具体任务内容

1. 在 `src/math.mjs` 实现可注入随机源的四则运算题目生成，覆盖题数、运算类型及范围约束。
2. 确保减法结果符合范围，除法除数非零且整除；实现答案判定、重复提交防护、成绩汇总及由错题派生的重练数据。
3. 在 `tests/math.test.mjs` 补充生成边界、除法约束、计分和重练隔离断言，覆盖 AC-02（有效范围内生成算题）及 AC-03（提交答案只计分一次并由错题派生重练题）。
4. 显式定义检查点 CP cp-1.1.2：逻辑测试通过且重练不改变原练习成绩。
5. 验收：`tests/math.test.mjs` 覆盖有效题目生成、答案与成绩计算、重复提交防护及重练与原成绩隔离。

## 禁止事项

限制：沿用 init 的模块边界与 `package.json` 脚本；不引入全局随机状态或改写设置校验契约。仅修改目标文件 `src/math.mjs` 和 `tests/math.test.mjs`，遵守已审规格及其 Non-Goals。禁止修改验收契约。

## 完成校验命令

~~~sh
node --test tests/math.test.mjs
~~~