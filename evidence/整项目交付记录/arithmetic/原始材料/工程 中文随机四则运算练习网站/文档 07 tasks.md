---
id: chinese-math-practice-tasks
project: arithmetic-luna-c
description: 实施清单
type: tasks
version: 1.0.0
status: frozen
depends_on: [specs/chinese-math-practice/spec.md@1.0.0]
updated_at: 2026-12-17T06:59:54.375Z
---

<!-- stage: S1 | name: 工程初始化与核心逻辑 | gate: core -->
## CP-1 工程初始化与核心逻辑

- [ ] **Task 1.1.1** 初始化模块与断言测试 <!-- id:1.1.1 parent:- deps:- owner:core-builder scope:package.json,src/math.mjs,tests/math.test.mjs req:REQ-02,REQ-03 cp:cp-1.1.1 verify:node --test tests/math.test.mjs -->
  - 从空白工程建立独立 Node.js ES 模块 `src/math.mjs`，并新增带断言的 `tests/math.test.mjs`。
  - 在模块中实现最小设置校验，拒绝非正题数、空运算集合和无效范围；测试有效设置及拒绝情形。
  - 首次建立 `package.json`，一次性声明全部脚本和后续所需依赖：`test` 脚本为 `node --test tests/math.test.mjs`，`start` 脚本为 `node src/app.mjs`，并声明 `@playwright/test` 开发依赖。`start` 入口在后续任务建立；后续任务不得再修改 `package.json`。
  - 显式定义检查点 CP cp-1.1.1：首个模块测试通过，且后续任务沿用已声明脚本，不替换脚本定义。
  - 限制：不读取范围外资料；本任务首次验证命令必须精确为 `node --test tests/math.test.mjs`，且该测试文件已列入本任务 scope。
  - 验收：独立 Node 模块和断言测试可直接运行；有效设置通过、非法设置被拒绝；`package.json` 已一次性声明 `test`、`start` 脚本及 `@playwright/test` 依赖。

- [ ] **Task 1.1.2** 实现出题与成绩逻辑 <!-- id:1.1.2 parent:- deps:1.1.1 owner:core-builder scope:src/math.mjs,tests/math.test.mjs req:REQ-01 cp:cp-1.1.2 verify:node --test tests/math.test.mjs -->
  - 实现可注入随机源的四则运算题目生成，覆盖题数、运算类型及范围约束。
  - 确保减法结果符合范围，除法除数非零且整除；实现答案判定、重复提交防护、成绩汇总及由错题派生的重练数据。
  - 补充生成边界、除法约束、计分和重练隔离断言。
  - 显式定义检查点 CP cp-1.1.2：逻辑测试通过且重练不改变原练习成绩。
  - 限制：沿用 init 的模块边界与 `package.json` 脚本；不引入全局随机状态或改写设置校验契约。
  - 验收：`tests/math.test.mjs` 覆盖有效题目生成、答案与成绩计算、重复提交防护及重练与原成绩隔离。

- [ ] **Task 1.1.3** 建立练习界面与历史存储 <!-- id:1.1.3 parent:- deps:1.1.2 owner:core-builder scope:src/app.mjs,index.html,src/style.css,src/storage.mjs,tests/storage.test.mjs,tests/history-concurrency.spec.mjs req:REQ-01,REQ-02 cp:cp-1.1.3 verify:node --test tests/storage.test.mjs && npx playwright test tests/history-concurrency.spec.mjs -->
  - 建立轻量本地浏览器应用，包括中文设置、逐题答题、成绩、错题重练和历史查看界面。
  - 实现响应式布局、可辨识表单标签、键盘焦点状态及文字正误反馈。
  - 封装 localStorage 读写、无效数据降级和失败提示；保存失败时保留当前结果。
  - 实现唯一 ID 历史记录的跨标签页协调与合并，避免以旧历史整体覆盖新记录，并支持其他标签页收到更新后刷新。
  - 新增 `tests/storage.test.mjs` 覆盖本地存储读写、异常降级及去重；新增实际 Playwright 测试 `tests/history-concurrency.spec.mjs`：在同一 origin 打开两个独立页面，两页先读取同一旧记录，再通过可控屏障交错保存不同 ID；释放屏障后重新加载历史，断言旧记录及两条新记录均保留、各出现一次，并断言重复 ID 不产生副本。
  - 显式定义检查点 CP cp-1.1.3：应用入口存在，存储及界面相关自动化测试通过。
  - 限制：沿用 init 已声明脚本；不声称云端同步，不以未经协调的读改写宣称并发安全；存储异常不得阻断成绩查看。
  - 验收：核心界面和历史存储实现完成；`node --test tests/storage.test.mjs` 与 `npx playwright test tests/history-concurrency.spec.mjs` 实际通过，覆盖存储异常和两个独立页面并发保存行为。CRIT-R3-6

- [ ] **Task 1.1.4** 串接练习与持久化流程 <!-- id:1.1.4 parent:- deps:1.1.3 owner:core-builder scope:src/app.mjs,src/storage.mjs,tests/math.test.mjs,tests/storage.test.mjs,tests/history-concurrency.spec.mjs req:REQ-01 cp:cp-1.1.4 verify:node --test tests/math.test.mjs && node --test tests/storage.test.mjs && npx playwright test tests/history-concurrency.spec.mjs -->
  - 串接设置、题目、作答、成绩与重练状态。
  - 普通练习或错题重练完成时生成独立记录并尝试保存；历史页显示两类记录。
  - 处理无错题、存储不可用、损坏历史及重复提交。
  - 补足并运行 `tests/history-concurrency.spec.mjs` 实际并发交错验收：同一 origin 的两个独立页面先读取同一旧记录，经可控屏障交错保存不同 ID；释放屏障并重新加载后，断言旧记录及两条新记录保留且各出现一次，再重复保存一个已有 ID 并断言不增加副本。
  - 显式定义检查点 CP cp-1.1.4：端到端状态衔接完成，逻辑与存储测试均通过。
  - 限制：沿用 init 已声明脚本；保持纯练习逻辑与存储适配职责分离，存储异常时保留成绩。
  - 验收：练习流程、历史读取、异常提示及重练记录隔离均有自动化测试验证；两个页面并发测试通过。CRIT-R3-4

<!-- stage: S2 | name: 启动配置与浏览器验收 | gate: delivery -->
## CP-2 启动配置与浏览器验收

- [ ] **Task 1.2.1** 编写本地启动与测试说明 <!-- id:1.2.1 parent:- deps:1.1.4 owner:core-builder scope:README.md req:REQ-02,REQ-03 cp:cp-1.2.1 verify:node --test tests/math.test.mjs && node --test tests/storage.test.mjs -->
  - 依据已实现入口和初始 `package.json` 中已声明的脚本，编写实际安装、测试和本地启动说明。
  - 记录实际使用的 Node 版本、测试命令 `node --test tests/math.test.mjs`、`node --test tests/storage.test.mjs`，并发命令 `npx playwright test tests/history-concurrency.spec.mjs`，以及启动命令 `node src/app.mjs`。
  - 核对新增成果仅属于当前项目授权范围，不执行未经授权的 Git 操作。
  - 显式定义检查点 CP cp-1.1.5：按说明实际执行测试和启动命令并记录结果。
  - 限制：不修改或重新声明 `package.json` 脚本或依赖；不得假定空白工程已有脚本，不执行未经授权的 Git 操作。
  - 验收：README 命令与初始配置及实际执行结果一致；应用可按说明启动，测试命令可执行。

- [ ] **Task 1.2.2** 执行真实浏览器验收 <!-- id:1.2.2 parent:- deps:1.2.1 owner:core-builder scope:tests/visual-acceptance.spec.mjs,docs/changes/chinese-math-practice/verification.md,artifacts/visual-acceptance/settings-320.png,artifacts/visual-acceptance/settings-1280.png,artifacts/visual-acceptance/answering-320.png,artifacts/visual-acceptance/answering-1280.png,artifacts/visual-acceptance/results-320.png,artifacts/visual-acceptance/results-1280.png,artifacts/visual-acceptance/history-320.png,artifacts/visual-acceptance/history-1280.png req:REQ-01,REQ-02,REQ-03 cp:cp-1.2.2 verify:npx playwright test tests/visual-acceptance.spec.mjs -->
  - 在本地实际启动应用并记录日期、浏览器、操作步骤、结果及发现缺陷和修复复测；将流程证据写入获授权的 `docs/changes/chinese-math-practice/verification.md`。`test.md` 是只读验收契约，不是证据写入位置。
  - 真实浏览器依序验证有效设置、含错题练习、成绩、错题重练、刷新后历史；另测无错题及存储不可用时结果保留和失败提示。
  - 在 320 CSS px 与 1280 CSS px 检查设置、答题、成绩、历史页面的 `scrollWidth <= clientWidth`，并确认主要操作可见、未遮挡且可操作。
  - 通过 `tests/visual-acceptance.spec.mjs` 在真实浏览器逐一保存以下八个带日期的实际截图，并在 verification.md 记录其文件名、页面、视口、步骤和结果：`artifacts/visual-acceptance/settings-320.png`、`artifacts/visual-acceptance/settings-1280.png`、`artifacts/visual-acceptance/answering-320.png`、`artifacts/visual-acceptance/answering-1280.png`、`artifacts/visual-acceptance/results-320.png`、`artifacts/visual-acceptance/results-1280.png`、`artifacts/visual-acceptance/history-320.png`、`artifacts/visual-acceptance/history-1280.png`。
  - 由非实现者 `qa-visual-verifier` 独立逐张目视检查上述每张截图，并在 `docs/changes/chinese-math-practice/verification.md` 逐张记录检查者姓名与角色、日期、截图文件名及通过/失败结论；实现者不得自签。CRIT-R3-1 CRIT-R3-3
  - 显式定义检查点 CP cp-1.1.6：记录启动与浏览器实际结果、视口检查、八张截图及独立 QA 逐张检查记录；如环境阻塞，标记未执行项及阻塞。
  - 限制：任务行元数据仅按序使用 id、parent、deps、owner、scope、req、cp、verify；Stage 注释独占一行，Mermaid 仅绘制 Task DAG，CP 在文中显式定义。`test.md` 为只读验收契约，所有执行证据和独立检查记录写入 scope 授权的 verification.md；未执行或阻塞项不得宣称通过。
  - 验收：`npx playwright test tests/visual-acceptance.spec.mjs` 实际运行；交付记录包含真实启动与浏览器流程结果、两种视口检查及八个明确授权路径的截图；`qa-visual-verifier` 已逐张独立检查并按要求记录检查者、日期、文件名和结论。CRIT-R3-1 CRIT-R3-3

```mermaid
flowchart TD
  T1_1_1[Task 1.1.1] --> CP-1
  T1_1_2[Task 1.1.2] --> CP-1
  T1_1_1 --> T1_1_2
  T1_1_3[Task 1.1.3] --> CP-1
  T1_1_2 --> T1_1_3
  T1_1_4[Task 1.1.4] --> CP-1
  T1_1_3 --> T1_1_4
  T1_2_1[Task 1.2.1] --> CP-2
  T1_1_4 --> T1_2_1
  T1_2_2[Task 1.2.2] --> CP-2
  T1_2_1 --> T1_2_2
```
