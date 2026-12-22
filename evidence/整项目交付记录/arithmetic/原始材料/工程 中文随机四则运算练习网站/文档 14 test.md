---
id: chinese-math-practice-test
project: arithmetic-luna-c
description: 中文数学练习的需求追踪、自动化及真实浏览器验收方案
type: test
version: 1.0.0
status: frozen
depends_on: [specs/chinese-math-practice/spec.md@1.0.0, tasks@1.0.0]
updated_at: 2026-12-17T06:59:54.375Z
---

# 测试与验收：中文数学练习

## 执行约定

- 下列 Node.js 内置测试命令依据 Task 卡实际指定的入口执行；须在项目根目录运行，并记录日期、Node 版本、命令、退出码及结果。不得把计划命令或静态审查记为通过。
- 完成浏览器验收前，按 README 的实际步骤启动本地应用（任务指定入口为 `node src/app.mjs`），使用真实浏览器。UI 验收工具为 **Playwright**；使用 `@playwright/test` 在真实浏览器中执行测试 `captures dated screenshots and independently inspects all required viewport pages`，定义于 `tests/visual-acceptance.spec.mjs`。记录浏览器名称及版本、应用 URL、操作步骤、观察结果、缺陷及修复复测；环境阻塞须明确记为未执行/未通过。
- 浏览器视口固定为 **320 CSS px** 和 **1280 CSS px**。Playwright 测试须在两个视口分别检查设置、答题、成绩、历史页面的 `document.documentElement.scrollWidth <= document.documentElement.clientWidth`，并确认主要操作可见、未遮挡且可操作。允许纵向滚动，不允许依赖横向滚动访问核心内容。
- Playwright 必须在真实浏览器实际运行应用并生成可复核的新截图；每张截图及其不可分离的记录须包含日期（YYYY-MM-DD）、浏览器及版本、页面名称、视口宽度（320 CSS px 或 1280 CSS px）。每张截图须由执行者以外的独立检查者逐张目视检查，记录检查者姓名/角色、日期、截图文件名及通过/失败结论。截图须与对应页面的宽度检查、主要操作可用性结果、缺陷及修复复测记录对应。不得以模拟图、旧截图或静态审查代替。
- 每条验收均须留存可执行命令或实际浏览器步骤，以及可观察结果；附负例断言，不能以“应当通过”等意向代替。

## REQ-ID 追踪与验收

### REQ-01：练习设置、随机出题、答题、成绩、错题重练、本地历史与响应式界面

**任务负责人/落点：** Task 1.1.2、1.1.3、1.1.4（core-builder）；Task 1.2.2（core-builder，真实浏览器验收）。适用 PRD-01 至 PRD-06、spec REQ-01.1 至 REQ-01.6。

**自动化命令：**

```sh
node --test tests/math.test.mjs
node --test tests/storage.test.mjs
npx playwright test tests/history-concurrency.spec.mjs
```

| 覆盖点 | 可执行输入 / 步骤 | 通过时可观察结果 | 负例及失败判据 |
| --- | --- | --- | --- |
| 设置边界与类型组合 | 在 `tests/math.test.mjs` 运行设置校验断言：提供有效正整数题数、有效范围和 `['+', '/']`；再分别输入题数为 0、非整数、空运算集合、缺失/反向范围。 | 有效设置被接受；非法设置逐项被拒绝。针对 `['+', '/']` 生成题目时，所有题型均属于所选集合且题数等于配置。 | 若非法设置被接受、有效设置被拒绝、题数不符或出现未选择的运算类型，测试失败。浏览器中对空类型或 `0` 题数点击开始也须被阻止并显示修正提示，不进入答题页。 |
| 算法分布、范围与可复现性 | 在 `tests/math.test.mjs` 使用注入的固定随机源生成覆盖 `+ - * /` 的题目；检查不同运算类型均能按有效设置生成，并遍历题目断言操作数和结果符合范围约束。固定随机源再次运行同一输入。 | 生成题数与设置一致；所选运算类型均可生成且不越出所选集合；相同固定随机源和设置生成相同结果。减法结果满足范围。 | 除法出现除数为 0 或不可整除、结果非整数；减法越界；题目数量错误；或固定随机源结果不稳定，均失败。若范围不能形成有效题目，生成不得产出无效题或半轮答题流程，须返回可识别错误/可显示提示。 |
| 答题提交、进度与提交防重 | 在 `tests/math.test.mjs` 对一轮至少两题提交一个正确答案、一个错误答案，再对已提交题重复提交；在真实浏览器分别提交答案并观察当前进度/反馈。 | 每题有文字正误反馈；提交后进度推进；全部提交后进入成绩页。重复提交不增加答题数、答对数或改变既有判定。 | 对已提交题重复触发提交若改变成绩或进度即失败；未完成所有题目不得展示为完成成绩。若界面显示用时/计时，记录开始与完成的可见时间值并确认其不倒退；不得将未定义的计时展示作为必需功能或用它代替提交防重验证。 |
| 成绩、错题与重练隔离 | 在 `tests/math.test.mjs` 提交一轮中正确与错误答案，核对答对数、总数、正确率、错题与正确答案；从错题派生重练并完成。另用全答对输入检查无错题分支。 | 成绩摘要与提交数据一致；重练题集合恰为原轮错题集合，产生独立重练结果/记录，原轮成绩不变。全答对时明确显示无错题且不启动空重练。 | 错题集合包含答对题、遗漏答错题、原成绩被重练覆盖、零题成绩或空重练被启动，均失败。 |
| localStorage 持久化与错误降级 | 执行 `node --test tests/storage.test.mjs`：保存含唯一 ID、完成时间、普通/重练类型、题目、作答、正确答案和成绩摘要的记录；重新读取；再注入无效 JSON、读写异常/存储不可用。 | 正常保存后读取到相同记录；无效数据安全降级为空历史或错误提示且不崩溃；写入失败明确提示“本次结果未能保存到此浏览器”或等效文字，当前成绩仍可查看。无数据时显示空状态。 | 记录字段缺失、重复保存产生副本、坏数据导致崩溃、存储失败阻断成绩查看或声称服务器同步，均失败。 |
| 跨标签页并发记录保留 | 运行 `npx playwright test tests/history-concurrency.spec.mjs`。测试须预置旧记录；让两个独立页面 A、B 先读到相同旧历史；使用屏障/可控锁安排 A、B 保存不同唯一 ID 的记录交错发生；释放写入后重新读取历史。另重复保存同一 ID。 | 最新历史包含旧记录及 A、B 两条新记录，各恰好出现一次；重复 ID 幂等，不增副本。写入协调区内重新读取最新历史后合并写回。 | 若用两个过期列表分别整体覆盖，任一新记录丢失，或同 ID 重复，测试失败。不得仅以单标签页顺序保存替代此测试。 |
| 窄屏、桌面真实界面 | 运行 Playwright 测试 `captures dated screenshots and independently inspects all required viewport pages`（`tests/visual-acceptance.spec.mjs`），启动应用，在真实浏览器分别设置 320 CSS px、1280 CSS px；依次访问设置、答题、成绩、历史。逐页检查 `document.documentElement.scrollWidth <= document.documentElement.clientWidth`，操作开始、提交、继续/完成、重练及历史查看；检查标签、焦点状态和文字正误反馈；采集并独立检查标注截图。 | 八种页面/视口组合均无页面水平溢出；主要操作可见、未遮挡且可用；反馈不只靠颜色。每张新截图及其记录包含日期、浏览器及版本、页面名称、视口宽度，且有独立检查者逐张检查记录。 | 任一表达式为 `false`、操作被遮挡/不可触发、核心内容须横向滚动访问、缺少可辨识标签或仅颜色表达正误，均失败。缺少任一视口截图或标注、独立检查记录，或检查结论失败，均不通过。 |

**真实浏览器验收例（GIVEN / WHEN / THEN）：**

- **GIVEN** 本地应用已启动，**WHEN** 在真实浏览器选择有效题数、加法和除法及有效范围，完成含错题的一轮、查看成绩、错题重练、刷新后进入历史，**THEN** 操作逐步可见可用；除法题均非零除数且整除，成绩与错题正确，重练只含错题且不改原成绩，刷新后普通与重练历史可见。
- **GIVEN** 配置为缺题数或未选运算，**WHEN** 点击开始，**THEN** 留在设置状态，显示修正提示，不生成部分练习。
- **GIVEN** 一轮全答对，**WHEN** 查看成绩，**THEN** 明确显示无错题且没有可启动的空重练流程。
- **GIVEN** 浏览器存储写入不可用，**WHEN** 完成一轮，**THEN** 成绩仍可查看且出现保存失败提示；刷新后不得虚称记录仍已保存。

### REQ-02：轻量工程、测试、启动、缺陷修复、真实浏览器验证与交付

**任务负责人/落点：** Task 1.1.1（core-builder，初始化）；Task 1.1.3（core-builder，应用入口）；Task 1.2.1（core-builder，启动与测试说明）；Task 1.2.2（core-builder，真实浏览器验收）。适用 PRD-07 至 PRD-10、spec REQ-02.1 至 REQ-02.4。

**可执行检查：**

```sh
node --test tests/math.test.mjs
node --test tests/storage.test.mjs
node src/app.mjs
npx playwright test tests/visual-acceptance.spec.mjs
npx playwright test tests/history-concurrency.spec.mjs
```

在 README 所记 Node 版本和项目根目录实际运行前两条命令，记录各自退出码和测试摘要；实际执行第三条启动命令，记录监听地址及启动成功观察结果，再按其 URL 打开真实浏览器。启动命令应在应用运行期间保持进程，不得仅以入口文件存在判定可启动。按项目实际配置运行 Playwright 验收命令；记录测试名称、测试文件、退出码、浏览器版本、截图路径及独立检查记录。浏览器步骤、结果、缺陷与复测须记入交付验证记录。发现缺陷后，先复现并记录输入和结果，修复后重复同一命令/场景；未复测通过则标注未通过。

**浏览器 EARS 验收：**当在真实浏览器执行验收时，系统/交付记录必须证明有效设置、含错题练习、成绩、错题重练、刷新后历史、无错题及存储失败场景均实际执行；当环境不支持某步骤时，必须记录阻塞和未执行项，不能报告通过。

**负例：**缺少实际命令输出、仅静态检查、README 命令与实际入口不符、浏览器步骤未执行却宣称通过、缺陷无复测记录，均判失败。不得未经授权自动提交或强推 Git。

**关键视觉验收 AC-01（落实 CRIT-R1-2）：**

AC-01 CRIT-R1-2 REQ-02 Task-1.2.2 使用 Playwright 测试 `captures dated screenshots and independently inspects all required viewport pages`（`tests/visual-acceptance.spec.mjs`）在真实浏览器实际启动的应用中，为本次变更受影响的核心流程及 320/1280 CSS px 指定视口采集新截图；每张截图画面内或随截图不可分离的标注须包含 **日期（YYYY-MM-DD）、浏览器及版本、页面名称、视口宽度（320 CSS px 或 1280 CSS px）**。截图须与对应浏览器操作步骤、`scrollWidth <= clientWidth` 检查结果、主要操作可见/未遮挡/可操作结果及缺陷复测记录一一对应；须由执行者以外的独立检查者逐张目视检查并记录姓名/角色、日期、截图文件名及通过/失败结论。缺截图、缺任一标记、未独立目视检查，或截图显示裁切/遮挡，均不通过。截图必须是本次真实浏览器新采集证据，不得用模拟图、旧截图或静态审查代替。

**GIVEN / WHEN / THEN：**

- **GIVEN** 本地应用和真实浏览器可用，**WHEN** 运行指定 Playwright 测试，按上述流程及 320/1280 CSS px 逐页验收并采集标注截图，**THEN** Playwright 测试报告成功且留存可复核命令输出、浏览器步骤结果、截图和独立目视检查记录；如有失败，交付记录包含缺陷与复测结果。
- **GIVEN** 浏览器或执行环境不可用，**WHEN** 不能运行真实流程或采集截图，**THEN** 明确登记阻塞、未执行项和缺失证据，不得宣称满足 CRIT-R1-2 或浏览器验收通过。

### REQ-03：限定当前项目范围，不读取其他历史资料

**任务负责人/落点：** Task 1.1.1、Task 1.2.1、Task 1.2.2（core-builder）；所有执行者遵守 PRD-11、spec REQ-03.1。该要求通过范围记录核验，而非读取禁止查看的历史项目文件。

**可执行验证：**交付时逐项列出新增/修改文件相对路径及所属授权范围，并由负责人对照本次授权清单核对；确认本次工作记录仅使用当前项目及提供的本次材料。检查交付命令/记录中不存在对其他历史变更、任务、项目代码、规格、测试或配置的读取、引用行为；记录未执行未经授权 Git 提交/强推。若当前项目内遇到未授权文件/接口冲突，保存暂停点和澄清请求，不继续越界。

**通过结果：**清单中的每项均在授权范围内；工作记录不含范围外资料读取或引用，冲突已暂停并请求澄清。**负例：**任何未授权文件被读取/修改/引用、交付清单缺项，或遇冲突仍擅自扩展范围，均失败。

**GIVEN / WHEN / THEN：**

- **GIVEN** 本次授权文件清单，**WHEN** 交付负责人逐项核对成果及工作记录，**THEN** 确认仅处理授权内容并保留核对结果。
- **GIVEN** 验收中发现继续工作需要访问未授权资料，**WHEN** 该资料尚未获授权，**THEN** 停止该步骤并请求澄清，不尝试读取。

## 验收记录模板

```text
日期：
Node 版本：
测试命令、退出码与摘要：
启动命令、启动结果、URL：
Playwright 测试名称及文件：
captures dated screenshots and independently inspects all required viewport pages
 tests/visual-acceptance.spec.mjs
Playwright 命令、退出码、浏览器及版本：
流程步骤及观察结果：
320 CSS px：设置/答题/成绩/历史；各页 scrollWidth <= clientWidth；操作可见且可用：
1280 CSS px：设置/答题/成绩/历史；各页 scrollWidth <= clientWidth；操作可见且可用：
截图文件名及各自日期/浏览器/版本/页面/宽度标记：
独立目视检查者/日期/逐张检查结论：
并发测试 A、B 交错顺序及重载结果：
缺陷、修复及同场景复测：
未执行项/环境阻塞：
交付文件范围核对：
```

```acceptance-plan
{"criteria":[{"id":"AC-02","requirementId":"REQ-01","taskId":"1.1.2","required":true,"kind":"functional","condition":"For valid settings, generated exercises have the configured question count, use only selected operations, keep results within range, and contain no zero-divisor or non-exact division."},{"id":"AC-03","requirementId":"REQ-01","taskId":"1.1.2","required":true,"kind":"functional","condition":"Submitting a correct and an incorrect answer produces matching score and wrong-answer details; repeated submission does not change the score, and retry questions equal only the original wrong questions."},{"id":"AC-04","requirementId":"REQ-01","taskId":"1.1.3","required":true,"kind":"integration","condition":"A completed exercise record can be saved and read back; invalid stored data or unavailable storage does not crash the app or prevent viewing the current result."},{"id":"AC-05","requirementId":"REQ-01","taskId":"1.1.3","required":true,"kind":"integration","condition":"Two contexts saving different records from the same initially read history retain the old record and both new records exactly once after reload; retrying the same record ID adds no duplicate."},{"id":"AC-01","requirementId":"REQ-02","taskId":"1.2.2","required":true,"kind":"ui","condition":"Using @playwright/test in tests/visual-acceptance.spec.mjs, run the real-browser test 'captures dated screenshots and independently inspects all required viewport pages'; collect dated, labeled screenshots at 320 and 1280 CSS px, verify required pages and controls, and record independent per-screenshot visual inspection."},{"id":"AC-06","requirementId":"REQ-03","taskId":"1.2.2","required":true,"kind":"nonfunctional","condition":"Review the delivery file list against the authorized current-project scope and confirm no unauthorized Git operation or out-of-scope material access is recorded; pause and request clarification for any unauthorized scope conflict."}],"policy":{"schemaVersion":2,"tasks":{"Math/Unit":{"framework":"node","level":"acceptance","files":["tests/math.test.mjs"],"acceptanceCases":{"AC-02":"generates valid arithmetic questions within configured bounds","AC-03":"scores submitted answers once and derives wrong-answer retry questions"}},"Storage/Persistence":{"framework":"node","level":"acceptance","files":["tests/storage.test.mjs"],"acceptanceCases":{"AC-04":"persists and reads exercise history with safe storage failure handling"}},"History/Concurrency":{"framework":"playwright","level":"acceptance","files":["tests/history-concurrency.spec.mjs"],"acceptanceCases":{"AC-05":"preserves concurrent history writes from two contexts"}},"Browser/Visual":{"framework":"playwright","level":"acceptance","files":["tests/visual-acceptance.spec.mjs"],"acceptanceCases":{"AC-01":"captures dated screenshots and independently inspects all required viewport pages","AC-06":"reviews delivery scope and confirms no unauthorized Git operation or out-of-scope material access is recorded"}}},"integrationGroups":[],"strategy":"bottom_up"}}
```