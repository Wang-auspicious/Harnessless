---
id: chinese-math-practice-task-1.2.2
project: arithmetic-luna-c
description: Task 1.2.2
type: tasks
version: 1.0.0
status: frozen
depends_on: [tasks@1.0.0]
updated_at: 2026-12-17T06:59:54.375Z
---

# Task 1.2.2 执行真实浏览器验收

对应需求：REQ-01, REQ-02, REQ-03
目标文件：
- `tests/visual-acceptance.spec.mjs`
- `docs/changes/chinese-math-practice/verification.md`
- `artifacts/visual-acceptance/settings-320.png`
- `artifacts/visual-acceptance/settings-1280.png`
- `artifacts/visual-acceptance/answering-320.png`
- `artifacts/visual-acceptance/answering-1280.png`
- `artifacts/visual-acceptance/results-320.png`
- `artifacts/visual-acceptance/results-1280.png`
- `artifacts/visual-acceptance/history-320.png`
- `artifacts/visual-acceptance/history-1280.png`
依赖：1.2.1
检查点：cp-1.2.2
负责人：`core-builder`（实施并运行浏览器验收）；独立目视检查负责人：`qa-visual-verifier`（不得由实现者代签）。

## 具体任务内容

1. `core-builder` 在本地实际启动应用，实施 `tests/visual-acceptance.spec.mjs` 并运行 `npx playwright test tests/visual-acceptance.spec.mjs`。在 `docs/changes/chinese-math-practice/verification.md` 记录日期、浏览器、启动及测试命令、操作步骤、结果、发现的缺陷及修复复测情况。
2. 使用真实浏览器依序验证有效设置、含错题练习、成绩、错题重练、刷新后历史；另行验证无错题，以及存储不可用时结果仍可查看并显示保存失败提示。
3. 在 320 CSS px 与 1280 CSS px 分别检查设置、答题、成绩、历史页面的 `scrollWidth <= clientWidth`，并确认主要操作在当前状态下可见、未遮挡且可操作。
4. 由 Playwright 实际生成并保存下列八张截图：
   - 设置：`artifacts/visual-acceptance/settings-320.png`、`artifacts/visual-acceptance/settings-1280.png`
   - 答题：`artifacts/visual-acceptance/answering-320.png`、`artifacts/visual-acceptance/answering-1280.png`
   - 成绩：`artifacts/visual-acceptance/results-320.png`、`artifacts/visual-acceptance/results-1280.png`
   - 历史：`artifacts/visual-acceptance/history-320.png`、`artifacts/visual-acceptance/history-1280.png`
   在 `verification.md` 记录截图对应日期、浏览器、页面、视口、文件名、执行步骤和结果。
5. 截图生成后，由独立的 `qa-visual-verifier` 逐张目视检查上述八张截图，并在 `verification.md` 对每张分别记录检查者姓名与角色、检查日期、截图文件名及通过/失败结论。检查者必须独立于实现者；`core-builder` 不得自签或代替独立检查。若检查失败，记录失败结论及后续处理，不得标为通过。
6. 显式定义检查点 CP cp-1.2.2：Playwright 实际运行；完整浏览器流程及两种视口检查有记录；八张授权路径截图均已生成；独立 QA 对每张截图的检查记录齐全。若环境阻塞，须在 `verification.md` 标明未执行项及阻塞，不得宣称通过。

AC-01 CRIT-R1-2 REQ-02 Task-1.2.2 保持为独立标记：320 与 1280 CSS px 下留存带日期、浏览器、页面和视口标注的新截图，并由独立 QA 逐张目视复核；不得并入任务行元数据。

## 禁止事项

限制：任务行元数据仅按序使用 `id`、`parent`、`deps`、`owner`、`scope`、`req`、`cp`；Stage 注释独占一行，Mermaid 仅绘制 Task DAG，CP 在文中显式定义。CRIT-R1-2 不属于任务元数据。`test.md` 保持只读验收契约，不得创建或编辑；这不限制将本任务执行证据及独立目视检查记录写入已授权的 `docs/changes/chinese-math-practice/verification.md`。仅可创建或修改本卡“目标文件”列出的文件；不得修改其他任务卡、上游文件或其他范围外文件。不得由实现者自签独立目视检查。未执行或阻塞项不得宣称通过。遵守已审规格及其 Non-Goals，禁止修改验收契约。

## 完成校验命令

~~~sh
npx playwright test tests/visual-acceptance.spec.mjs
~~~