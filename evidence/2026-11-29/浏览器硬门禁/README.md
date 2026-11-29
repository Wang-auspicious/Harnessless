# 冻结 A/B 候选的浏览器硬门禁

**四个候选均未通过 G9，不能判定通过前端全部硬门禁。** Shortmark 有文字对比度和触控目标尺寸问题；Graphlens 的可交互画布嵌套了分支操作按钮，分支热区约 15×16 px，B 的暗色模式还出现低对比度文字。

测试通过本机 Microsoft Edge（Chromium 158.0.4370.45）、Playwright Python 1.58.0、Pillow 12.2.0 运行，视口 1280×800，设备像素比 1。四个候选分别使用独立进程、浏览器上下文和临时目录。Shortmark 使用重建的 Go 二进制、生产前端和新 SQLite，Graphlens 使用冻结提交的生产构建。没有改候选代码或调用模型。

## G7、G8、G10 实测

| 候选 | 最终 50 步 | 首屏可交互 | 首屏可见控件 | 全页 PNG 灰阶熵（bits） | G10 已验范围 |
|---|---:|---:|---:|---:|---|
| Shortmark A | 50/50 | 563.6 ms | 12 | 1.454 | 刷新后 17/17 条书签完整保留；二维码下载为有效 304×304 PNG |
| Shortmark B | 50/50 | 621.6 ms | 16 | 1.455 | 17/17 条保留；PNG 可解码，选中记录的 JSON/CSV 可解析且未混入抽查的未选中项 |
| Graphlens A | 50/50 | 689.3 ms | 10 | 2.381 | PNG 可解码；导出 SVG 有有限 viewBox，7 节点、6 边与 DOM 一致 |
| Graphlens B | 50/50 | 786.2 ms | 12 | 2.578 | 同 A；设为向下、暗色后刷新，两项偏好均保留 |

- **G7** 每轮固定随机种子 20261129。Shortmark 从浏览器真实创建、筛选、选中、编辑取消、刷新、查看二维码与分析；Graphlens 切输入格式、编辑、选择节点、收展分支、检索、切布局、适配视口、打开再取消导出。每个编号动作、成功标记和耗时都在 JSON。开机、旅程及下载期间，四个最终记录均为零 pageerror、零 console.error、零 HTTP 5xx、零静态资源 404、零外部请求。
- Shortmark A 有一次独立运行在第 12 步未在 5 秒内观察到新书签出现在列表，49/50，错误计数仍为零。相同程序、种子、新 SQLite 与新浏览器上下文复跑 50/50。保留[早先的异常回执](shortmark-A-首次异常复测.json)。证据不足以归为稳定产品缺陷。
- **G8** 计时从页面导航起点到首个主交互控件通过 Playwright 可见、稳定、可命中检查。每个候选的最终采样均低于 3000 ms；不表示 P95，也不含应用服务器启动时间。用完整页面 PNG 像素直方图计算灰阶 Shannon 熵，同时记录联合 RGB 熵与截图尺寸；四版均超过 1.2 bits。冻结规范未给出最少可见控件的具体数字，故只报告可见计数，不签完整 G8。
- **G10** 下载走 Chromium 对应操作的实际 Download 对象，等写完后读取并记录 SHA-256。SVG 做 XML 解析、viewBox 有限性与节点/连线数量匹配；PNG 校验格式和尺寸，JSON/CSV 走各自解析器。Graphlens 两版都不保存输入原文，A 没有声明持久实体；B 只将方向、主题列为已验证的持久契约。这里的通过范围限于表内观察，不将 A 的原文刷新清空计为“保留 100%”。

## G9 · 可读性与命中

每格为浅色 / 深色。A 版本使用系统配色偏好分别运行，未观察到主界面变为暗色配色，不能将另一次浅色样式的运行视作暗色覆盖。Shortmark B 通过系统偏好，Graphlens B 通过产品主题开关进入暗色。

| 候选 | axe 严重或关键违规节点数 | 热区不足 24×24 px | 可点击控件中心命中 | 实测最小绝对 Lc |
|---|---:|---:|---:|---:|
| Shortmark A | 1 / 1 | 1 / 1 | 53/53 · 53/53 | 66.95 / 66.95 |
| Shortmark B | 2 / 5 | 18 / 18 | 74/74 · 74/74 | 66.95 / 47.33 |
| Graphlens A | 1 / 1 | 3 / 3 | 20/20 · 20/20 | 58.48 / 58.48 |
| Graphlens B | 1 / 4 | 4 / 3 | 23/23 · 22/22 | 58.48 / 0.00 |

- **axe** 从本机缓存安装 axe-core 4.14.1，由 Playwright 注入后在实际文档执行 WCAG 2.0/2.1 A、AA 标签。这次使用 axe 原引擎，没有使用 Node 的 @axe-core/playwright 包装器。门槛为零 serious/critical；表按违规节点在各规则中的命中计数，未把待人工确认项计为违规。
- **APCA** 使用冻结 Buzz 参考仓 4276f5e 的 APCA 0.1.9 实现，门槛为 |Lc| ≥45。采样当前视口可见文本颜色对，按计算样式叠加纯色祖先背景。复杂背景或透明度无法可靠合成时保留跳过数；Graphlens B 两主题各跳过 6 处。未对占位符、伪元素或 SVG 文本做全量像素取色，亦不把采样通过视作全站通过。
- **几何** 检查稳定页面可达且未禁用的常见交互元素；滚动入视后用 elementFromPoint 检查中心。输入框有可点击的关联标签时另测标签有效热区。Shortmark B 的 1 px 隐藏文件输入能通过可见“导入清单”标签操作，未误判为导入入口被遮挡。未声称覆盖一切弹窗状态。
- **建议先修** Shortmark 暗色下的保存按钮与登录动作对比度、趋势区键盘可达性，以及列表选择框的热区。Graphlens 应将画布选择和分支操作从嵌套按钮语义中拆开，扩大分支按钮，修复 B 暗色下状态/缩放数字的前景色。两项目修完后使用同一脚本复测。

[机器汇总](gate-summary.json) · [Shortmark A](shortmark-A.json) · [Shortmark B](shortmark-B.json) · [Graphlens A](graphlens-A.json) · [Graphlens B](graphlens-B.json)

[Shortmark B 暗色](shortmark-B-dark.png) · [Graphlens B 浅色](graphlens-B-light.png) · [Graphlens B 暗色](graphlens-B-dark.png)

## 本地复现

从仓库根目录运行。按各归档中的说明，在独立临时仓恢复相应 SHA，并先完成生产构建。Shortmark 目录需要 shortmark.exe 与 web/dist；Graphlens 目录需要 dist。脚本启动时检查 Git HEAD 和已跟踪文件差异。数据服务器仅绑定 loopback，候选页面的外部请求会记录并拦下。无登录凭证或用户数据库被复制进报告。

```powershell
$toolsDir = Join-Path $env:TEMP ('browser-gate-tools-' + [guid]::NewGuid().ToString('N'))
npm install --prefix $toolsDir --offline --ignore-scripts --no-fund --no-audit axe-core@4.14.1
$e = (Resolve-Path 'evidence/2026-11-29/浏览器硬门禁').Path
$axe = Join-Path $toolsDir 'node_modules/axe-core/axe.min.js'
$apca = (Resolve-Path '.isolated/benchmark-vault/gold/buzz-app/scripts/design-system/apca.mjs').Path
# 每次测试用 project、phase、相应已还原的仓库路径替换下面三个变量。
python "$e/browser-gates.py" $project $phase $restoredRepository $axe $apca $e
# 四份收据齐备后聚合。当前冻结版本会返回 1，表示已观察到硬门禁失败。
python "$e/summarize.py"
```

project 可选 shortmark、graphlens；phase 可选 A、B。截图为人工定位用的正常应用画面；熵值取导航后的全页截图，不取本报告的插图。
