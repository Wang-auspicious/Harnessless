# 中文数学练习：浏览器验收记录

## 记录状态与证据边界

本文记录测试设计、授权交付范围、已提供的宿主复验发现及当前证据限制。本文作者没有运行 Playwright、启动应用、生成 PNG 或进行独立目视检查；本次修订的复验结果尚未提供，因此不宣称测试通过或缺陷已复测通过。

宿主提供的前次执行结果为：命令 `npx playwright test tests/visual-acceptance.spec.mjs` 中，第一个用例 `captures dated screenshots and independently inspects all required viewport pages` 通过；第二个用例 `reviews delivery scope and confirms no unauthorized Git operation or out-of-scope material access is recorded` 失败。失败原因是 `currentTextPaths` 将 `testInfo.file` 对应路径与已包含该路径的 `authorizedTextFiles` 再次拼接，导致测试路径出现两次；实际数组为 `docs/changes/chinese-math-practice/verification.md`、`tests/visual-acceptance.spec.mjs`、`tests/visual-acceptance.spec.mjs`。本次修订后的运行退出码、摘要和新 trace 尚未提供。

原授权要求使用真实 Microsoft Edge（Playwright `channel: 'msedge'`），测试动态导入 `createAppServer` 并监听 `127.0.0.1` 随机端口，最后关闭测试自己创建的服务。运行命令为：

```sh
npx playwright test tests/visual-acceptance.spec.mjs
```

实际 Node、Windows、Edge 版本、应用 URL、退出码及结果摘要应由宿主在真实运行后补充；版本必须来自实际运行环境和 `browser.version()`，不可预填。Playwright 截图写入 `testInfo.outputPath(...)`；宿主运行后映射到授权 PNG 路径并在最终交付清单中核验。独立目视检查由 `qa-visual-verifier` 后续逐张完成，本记录不代签。

## 测试设计及源码对应

测试依据提供的 `index.html`、`src/math.mjs` 和 `src/storage.mjs` 中实际可观察的控件、反馈及状态：设置区为 `#设置`，答题区为 `#答题`，成绩区为 `#成绩`，历史区为 `#历史`。运算值和题面使用页面实际输出的 `+ - * /` 字符；运算选项逐个设置。答案由实际随机题面计算，除法额外断言除数非零且整除。

主流程设定加法和除法、3 题、范围 1–12；第一题提交错误答案，其余题提交正确答案。按实际反馈检查 `再接再厉，正确答案是` 和 `答对了，真棒！`，按实际成绩检查 `2 / 3`、`67%` 及错题列表。重练流程检查 `错题重练`、恰有 1 题、答对反馈、`错题重练成绩` 和保存成功反馈 `成绩已保存在此浏览器。`。完成保存后进入历史并刷新；刷新后仍在历史页，不再点击可能指向隐藏区段的导航链接，直接检查普通练习和重练记录。

全答对流程单独完成 2 题，检查 `太棒了，全都答对！`、`本轮没有错题，继续保持！`、重练按钮隐藏及保存成功反馈。存储失败流程明确选中加法、取消其他运算，设置 1 题、范围 1–12；通过初始化脚本使 localStorage 写入抛出 `QuotaExceededError`，再从页面实际题面计算答案，检查成绩 `1 / 1` 仍可见，以及实际失败反馈 `本次结果未能保存到此浏览器；你仍可查看当前成绩。`。

测试有真实负例：将有效设置的正整数题数不变量变异为 0，并用 `assert.throws` 断言 `validateSettings` 拒绝该设置。320 和 1280 CSS px 下分别对设置、答题、成绩、历史执行 `scrollWidth <= clientWidth`、主区段可见及主要控件可见、启用和命中检查。每个状态的视口在检查和截图前显式设置；在 1280 检查/截图后显式恢复 320，再继续窄屏检查或交互。

## 截图映射及独立目检

测试为每个精确 basename 调用一次 `page.screenshot({ path: testInfo.outputPath(name), fullPage: true })`。截图上方的可见 caption 使用执行时日期、`browser.version()`、页面名称及视口宽度，不覆盖内容。以下是待宿主实际运行并映射的目标；当前没有可核验的 PNG，也没有 QA 结论。

| 授权目标路径 | 页面 / 视口 | 测试输出 basename | 实际生成及映射 | 独立检查者 / 角色 / 日期 / 结论 |
| --- | --- | --- | --- | --- |
| `artifacts/visual-acceptance/settings-320.png` | 设置 / 320 CSS px | `settings-320.png` | 待宿主运行核验 | 待 `qa-visual-verifier` 逐图记录 |
| `artifacts/visual-acceptance/settings-1280.png` | 设置 / 1280 CSS px | `settings-1280.png` | 待宿主运行核验 | 待 `qa-visual-verifier` 逐图记录 |
| `artifacts/visual-acceptance/answering-320.png` | 答题 / 320 CSS px | `answering-320.png` | 待宿主运行核验 | 待 `qa-visual-verifier` 逐图记录 |
| `artifacts/visual-acceptance/answering-1280.png` | 答题 / 1280 CSS px | `answering-1280.png` | 待宿主运行核验 | 待 `qa-visual-verifier` 逐图记录 |
| `artifacts/visual-acceptance/results-320.png` | 成绩 / 320 CSS px | `results-320.png` | 待宿主运行核验 | 待 `qa-visual-verifier` 逐图记录 |
| `artifacts/visual-acceptance/results-1280.png` | 成绩 / 1280 CSS px | `results-1280.png` | 待宿主运行核验 | 待 `qa-visual-verifier` 逐图记录 |
| `artifacts/visual-acceptance/history-320.png` | 历史 / 320 CSS px | `history-320.png` | 待宿主运行核验 | 待 `qa-visual-verifier` 逐图记录 |
| `artifacts/visual-acceptance/history-1280.png` | 历史 / 1280 CSS px | `history-1280.png` | 待宿主运行核验 | 待 `qa-visual-verifier` 逐图记录 |

## REQ / AC / REQUIRED 追溯

| 项目 | 覆盖及证据要求 | 当前状态 |
| --- | --- | --- |
| REQ-01 / AC-01 / REQUIRED | 有效设置、含错题练习、成绩、错题重练、刷新后历史、全答对及存储不可用；设置、答题、成绩、历史均在 320/1280 检查。 | 测试设计和断言已写入提案；修订后未运行，结果未知。 |
| REQ-02 / AC-01 / CRIT-R1-2 | 真实 Edge、逐页视口检查、八张新截图及实际日期/浏览器版本/页面/视口标注；由独立 QA 逐张目检。 | 未有本次运行或目检证据；不得记为通过。 |
| REQ-03 / AC-06 / REQUIRED | 将真实交付文件清单与基线及授权变更清单核对；依据可见审计记录评估范围。 | 测试拟核对截图生成前实际文件清单；宿主最终清单及外部审计记录未提供。 |
| CP `cp-1.2.2` | Playwright 实际运行、完整流程及两种视口有记录、八张授权图生成、独立 QA 逐图记录。 | 未核验。 |

## AC-06 交付清单核对及审计边界

本卡授权十项：

- 文本：`tests/visual-acceptance.spec.mjs`、`docs/changes/chinese-math-practice/verification.md`。
- 宿主生成的图像：`artifacts/visual-acceptance/settings-320.png`、`settings-1280.png`、`answering-320.png`、`answering-1280.png`、`results-320.png`、`results-1280.png`、`history-320.png`、`history-1280.png`。

宿主给出的基线交付文件清单为：`.gitignore`、`README.md`、`index.html`、`package.json`、`src/app.mjs`、`src/math.mjs`、`src/storage.mjs`、`src/style.css`、`tests/history-concurrency.spec.mjs`、`tests/math.test.mjs`、`tests/storage.test.mjs`。测试用项目相对路径（基于 `testInfo.file` 及项目根目录）核对测试文件在授权文本清单中恰好出现一次，并实际枚举项目文件。库存必须精确等于基线及两份授权文本，再加上零张或全部八张授权 PNG；负例断言覆盖部分截图、重复路径、大小写别名、路径越界、缺失及额外文件。枚举拒绝交付树中的符号链接；不递归读取 `.git`、依赖目录、工具目录或临时输出目录，也排除宿主生成的顶层 `package-lock.json`。这不代表审阅了这些排除位置的内容。截图生成前库存应无 PNG，最终宿主 checkout 应有全部八张；任一状态均须由实际库存匹配。

可见审计材料仅包含宿主提供的前次 Playwright 失败报告、其失败路径/trace 路径、给出的基线源码路径及 `original task responses 953, 955, 965; receipt.toolFree=1 (text-only)` 这一报告信息。未提供完整最终交付文件清单、Git 操作日志或文件访问日志。`TESTPILOT_DELIVERY_AUDIT_JSON` 不存在，未被引用或伪造。测试会核对截图前实际文件库存，但无法据此判定宿主外部 Git 操作或未提供记录中的访问行为；不得将“没有可见记录”写成“没有发生”。最终八图库存和独立检查仍须由宿主及独立 QA 分别核验。

本测试不运行 shell、Git 或跳过测试。它不声称已检查未提供的审计记录，也不把排除目录中的内容当作已审查证据。

## 缺陷修复与复测记录

- 已提供的前次失败：截图用例通过；库存用例因将 `testInfo.file` 路径重复加入授权文本路径列表而失败。
- 本次针对性修订：保留截图用例原文；库存用例独立断言测试路径在授权文本列表中恰好出现一次；精确核对基线、两份文本及零张或全部八张授权截图，并增加库存负例及符号链接拒绝。
- 修订后复测命令、日期、真实浏览器版本、退出码、结果和 trace：宿主尚未提供，状态未知。
- QA 目检：八张图均待 `qa-visual-verifier` 独立检查；检查者姓名、角色、日期及逐图结论不得由实现者填写。


## 本次浏览器执行与独立目视回执
2026-12-19T13:52:35.025Z · Microsoft Edge · npx playwright test tests/visual-acceptance.spec.mjs
- captures dated screenshots and independently inspects all required viewport pages · passed
- reviews delivery scope and confirms no unauthorized Git operation or out-of-scope material access is recorded · passed
QA request 2702f6ec-f488-4d9e-89e8-3f8958c30e90
- artifacts/visual-acceptance/settings-320.png · 2026-12-19T13:52:35.025Z · Microsoft Edge · settings-320 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示设置页；题数、四种运算、最小/最大数和“开始练习”按钮均清晰可见，卡片未超出屏幕。 · SHA256 92c573390be48c2a95b3b299b591bb9ca1f4e37cba89bc14f51e6146c729d7ac
- artifacts/visual-acceptance/settings-1280.png · 2026-12-19T13:52:35.025Z · Microsoft Edge · settings-1280 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示设置页；设置项与开始按钮完整清晰，卡片居中，未见溢出或遮挡。 · SHA256 26aae93f356ee0d7b3085d9ea6b04cadf6a2e7bef4cab95fdd72bd9133092f97
- artifacts/visual-acceptance/answering-320.png · 2026-12-19T13:52:35.025Z · Microsoft Edge · answering-320 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示答题页；题目、进度、答案输入框和提交按钮均可见。标题换行，返回设置也折成两行，但未遮挡内容。 · SHA256 bb41b95f35864acb7c4edec9ff6e4c4502efe6720060c0e59ac8ed0ae2f6ee41
- artifacts/visual-acceptance/answering-1280.png · 2026-12-19T13:52:35.025Z · Microsoft Edge · answering-1280 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示答题页；题目、进度、答案输入框、提交按钮及返回设置入口清晰可见，布局完整。 · SHA256 33d5346408e9bc7d67d373613ede7fb6711d509f6ecf48c362d9d9e067c16907
- artifacts/visual-acceptance/results-320.png · 2026-12-19T13:52:35.025Z · Microsoft Edge · results-320 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示成绩页；得分、题目与作答、保存提示及三个操作按钮均可见，纵向布局未溢出或遮挡。 · SHA256 83913d6a91c4a05b6b42909199bbd448dbb2adbc312b6dfb99f45e193859e868
- artifacts/visual-acceptance/results-1280.png · 2026-12-19T13:52:35.025Z · Microsoft Edge · results-1280 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示成绩页；得分、错题、保存提示及操作按钮清晰完整，内容位于卡片内。 · SHA256 eeb1fb0948019ca7a574df38f087141d56616dce40b2a8f763a1a06e93d49a52
- artifacts/visual-acceptance/history-320.png · 2026-12-19T13:52:35.025Z · Microsoft Edge · history-320 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示练习历史页；两条记录及开始新练习按钮清晰可见，窄屏下未见溢出或遮挡。 · SHA256 55a23ed4ee65483013fd349fc32eea4c7bd4a939583445dee99a15ab6ff7ecb3
- artifacts/visual-acceptance/history-1280.png · 2026-12-19T13:52:35.025Z · Microsoft Edge · history-1280 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示练习历史页；两条记录的名称、时间和成绩及开始新练习按钮均清晰可见，布局完整。 · SHA256 6b8b2bedf75fcad6674386ff254e8ee928fffa5b97eb3ffdcbc9f3002cf03e0c


## 本次浏览器执行与独立目视回执
2026-12-19T14:51:32.851Z · Microsoft Edge · npx playwright test tests/visual-acceptance.spec.mjs
- captures dated screenshots and independently inspects all required viewport pages · passed
- reviews delivery scope and confirms no unauthorized Git operation or out-of-scope material access is recorded · passed
QA request 19c74a72-b0d9-4432-8d04-d01315ba2669
- artifacts/visual-acceptance/settings-320.png · 2026-12-19T14:51:32.851Z · Microsoft Edge · settings-320 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示小小算术家设置页；题数、四种运算、最小数/最大数和开始练习按钮均清晰可见，卡片及内容未被截断或遮挡。 · SHA256 2407edf9c3b7939c9f50be8d8dcbc0a10c00c728824d2e0f2c969fbe170fd7ea
- artifacts/visual-acceptance/settings-1280.png · 2026-12-19T14:51:32.851Z · Microsoft Edge · settings-1280 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示设置页；题数为3、加法与除法选中，数字范围和开始练习按钮均清晰可见，布局完整且无溢出遮挡。 · SHA256 0c7646df0f20680a55230b08533d793d75aa20529a04b1097fe9423820c5b0f7
- artifacts/visual-acceptance/answering-320.png · 2026-12-19T14:51:32.851Z · Microsoft Edge · answering-320 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示答题页，题目为“2 + 3 = ?”，答案输入框和提交答案按钮可见；“返回设置”换行显示但文字完整可辨，未遮挡主要控件。 · SHA256 9dbaed5c9d76f29294a3d323d3650f47bb97763320bb886f8aa4fab070235b93
- artifacts/visual-acceptance/answering-1280.png · 2026-12-19T14:51:32.851Z · Microsoft Edge · answering-1280 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示答题页，题目、进度1/3、答案输入框、返回设置和提交答案按钮均清晰可见，内容未溢出或互相遮挡。 · SHA256 55f6dbd9c381517e29e75ede22e261e196e179926b8756c9649fe62109f433b3
- artifacts/visual-acceptance/results-320.png · 2026-12-19T14:51:32.851Z · Microsoft Edge · results-320 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示成绩页，2/3及正确率67%、错题记录和重练/查看历史/再练一轮按钮均完整可见，窄屏按钮纵向排列且无截断。 · SHA256 506dfefe7dd757b1454b6f76c5dad5cdafd02723b52b1f47234f97ffaebf4151
- artifacts/visual-acceptance/results-1280.png · 2026-12-19T14:51:32.851Z · Microsoft Edge · results-1280 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示成绩页，2/3、正确率67%及错题记录清晰；重练、查看历史和再练一轮按钮均完整可见，无溢出遮挡。 · SHA256 b7a4e2e62f73bec17d561a9a5ef4e11fe9c67ea90a7d2a990b439eb0d00e6c6e
- artifacts/visual-acceptance/history-320.png · 2026-12-19T14:51:32.851Z · Microsoft Edge · history-320 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示练习历史页，两条记录及各自日期、题数和正确率可见，开始新练习按钮完整；卡片内容未被截断或遮挡。 · SHA256 68737e22d6a61ed89a02cb2e5abeebbbdceca5858f7ff07f68e061e64332968b
- artifacts/visual-acceptance/history-1280.png · 2026-12-19T14:51:32.851Z · Microsoft Edge · history-1280 CSS px · QA 验收 Bot (qa-visual-verifier, QA) · PASS · 显示练习历史页，两条记录的名称、日期、题数和正确率均清晰可见，开始新练习按钮完整，布局无溢出遮挡。 · SHA256 dd5cc1de0a9577bbe748efa6061796c7a90296d3590c953e9e98675a7a148594
