---
id: chinese-math-practice-task-1.1.3
project: arithmetic-luna-c
description: 建立练习界面与历史存储
type: tasks
version: 1.0.0
status: frozen
depends_on: [tasks@1.0.0]
updated_at: 2026-12-17T06:59:54.375Z
---

# Task 1.1.3 建立练习界面与历史存储

对应需求：REQ-01, REQ-02
目标文件：src/app.mjs, index.html, src/style.css, src/storage.mjs, tests/storage.test.mjs, tests/history-concurrency.spec.mjs
依赖：1.1.2
检查点：cp-1.1.3

## 具体任务内容

1. 建立轻量本地浏览器应用，包括中文设置、逐题答题、成绩、错题重练和历史查看界面。
2. 实现响应式布局、可辨识表单标签、键盘焦点状态及文字正误反馈。
3. 在 `src/storage.mjs` 封装 localStorage 读写、无效数据降级和失败提示；保存失败时保留当前结果。
4. 实现唯一 ID 历史记录的跨标签页协调与合并，避免以旧历史整体覆盖新记录，并支持其他标签页收到更新后刷新。
5. 在 `tests/storage.test.mjs` 覆盖本地存储读写、异常降级及重复 ID 去重。
6. 在 `tests/history-concurrency.spec.mjs` 实现 Playwright 同源并发验收：打开两个独立页面，让两页先读到同一条旧记录；使用可控屏障安排两页交错保存不同 ID 的记录；释放屏障后 reload 并重新读取历史，断言旧记录和两条新记录均保留且各出现一次；再重复保存一个已有 ID，断言不产生副本。
7. 显式定义检查点 CP cp-1.1.3：应用入口存在，存储测试及两个独立页面的并发测试通过。
8. 验收：核心界面和历史存储实现完成；存储读写、异常降级、并发保存及重复 ID 幂等均有自动化断言。

## 验收追踪与行为要求

- **AC-04（Storage/Persistence）**：验收套件为 `tests/storage.test.mjs`。完成记录可保存并读回；无效数据或存储不可用不导致应用崩溃或阻止查看当前结果。
- **AC-05（History/Concurrency）**：验收套件为 `tests/history-concurrency.spec.mjs`。两个独立页面从相同初始历史出发并发保存不同记录，reload 后旧记录及两条新记录各恰好出现一次；重试同一记录 ID 不产生副本。

**EARS：**当完成记录保存或读取失败时，系统必须安全降级并保留当前结果供查看；当两个同源页面从同一旧历史交错保存不同 ID 记录时，存储必须协调写入并合并最新历史，使旧记录和两条新记录在重新载入后各出现一次；当重复保存已有 ID 时，系统必须保持幂等且不得新增副本。

**验收示例（GIVEN / WHEN / THEN）：**

- **GIVEN** 同一 origin 的两个独立页面均已读取同一旧记录，**WHEN** 通过可控屏障交错保存不同 ID 的新记录并释放屏障，**THEN** reload 后旧记录及两条新记录均存在且各出现一次。
- **GIVEN** 上述历史已包含某个记录 ID，**WHEN** 再次保存相同 ID，**THEN** 历史中该记录仍只有一份。
- **GIVEN** 浏览器本地存储不可用，**WHEN** 完成练习并尝试保存，**THEN** 当前结果仍可查看且界面显示保存失败提示。

## 证据与限制

- [user_fact] REQ-01 要求练习界面、本地持久化历史及响应式体验；REQ-02 要求建立工程测试并完成实际验证。
- [code_fact: tasks.md] 当前任务清单为本任务指定目标文件、检查点和完成校验命令；测试验收契约将 AC-04、AC-05 分别映射到 `tests/storage.test.mjs` 与 `tests/history-concurrency.spec.mjs`。
- 沿用 init 已声明脚本；不声称云端同步，不以未经协调的读改写宣称并发安全；存储异常不得阻断成绩查看。
- 仅修改本任务目标文件，遵守已审规格及其 Non-Goals；禁止修改验收契约。

## 完成校验命令

~~~sh
node --test tests/storage.test.mjs && npx playwright test tests/history-concurrency.spec.mjs
~~~