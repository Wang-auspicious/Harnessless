# Windows Electron 冷启动

独立新进程、空 Electron profile 和空 SQLite 数据目录。启动本机安装的 Electron，入口与 `scripts/start.mjs` 一致。每轮结束关闭进程并移除该轮的临时目录。原版第一次窗口显示为 **1286.35 ms**，首次可信输入为 **2867.80 ms**。目前尚未满足每次冷启动均小于 1 秒。

| 样本 | 进程创建至窗口 SHOW | 至编辑器可编辑 | 至第一个可信 input |
| --- | ---: | ---: | ---: |
| 原版三轮 | 1286 / 999 / 857 ms | 2480 / 2073 / 1860 ms | 2868 / 2281 / 2109 ms |
| 隔离 A 三轮，中位 | 924 ms | 2054 ms | 2085 ms |
| 隔离 B 三轮，中位 | 486 ms | 1893 ms | 2102 ms |
| 修改后根目录 dist，97.1% CPU、3 个验收进程 | 533 ms | 2040 ms | 2275 ms |
| 修改后根目录 dist，44.5% CPU、1 个验收进程 | 350 ms | 1980 ms | 2059 ms |
| 修改后根目录 dist，较安静样本，33.9% CPU、无全量验收或忙碌验收进程 | 1074 ms | 3722 ms | 4724 ms |

隔离 A/B 顺序为 ABBAAB，保持相同 renderer 和 preload。A 沿用原始启动顺序。B 先创建原生窗口、发起本地导航，再初始化数据与 HTTP 服务。preload 在真实监听就绪后取得鉴权信息。在负载较高的 B 首轮，窗口仍耗时 1272 ms。修改提高了窗口出现速度，本批样本的键盘事件中位数没有改善。未经修改的独立诊断副本记录到原版主进程在创建窗口前构造 ForgeRuntime 花费 186 ms，等待 start 花费 272 ms。详见《窗口前分段.json》。

《修改后实测.json》逐轮保留 CPU、剩余内存和识别到的验收进程。最后一轮等待系统 CPU 低于 35%，检查精确的 `npm run verify` 命令以及其他验收进程组的 CPU 活动后启动。当时有一个静止的 `npm run verify:ui-probe`，350 ms 一轮的单个验收进程也是它。启动时采样不能证明整个测试期间负载不变。初始三轮与交错 A/B 没有主机负载计数，无法据此判定空闲。未清操作系统文件缓存，结果仅代表全新应用数据的进程冷启动。外部浏览器调试通道与测试驱动也会影响绝对性能。观察器在编辑器出现后挂接的轮次，可编辑时间也仅为上界，应参考每轮的 installed 与 editable 时间戳。

## 测量口径

- 起点取 Windows 的进程创建时间。启动脚本调用时间另存，排除了创建子进程之前的等待。原生可见点取在启动前挂接的操作系统 `EVENT_OBJECT_SHOW`，只匹配该主 PID 的顶层 `Chrome_WidgetWin_1`。此事件表示窗口已显示，屏幕像素首次完成合成的时刻未单独测量。
- 页内用 `performance.timeOrigin + performance.now()` 定位本地导航、可编辑 textarea 和可信 `input` 事件。观察器检查元素有布局且可编辑。用 CDP 定向派发键盘事件，检查实际输入值。HTTP 200 鉴权验证之后再次聚焦并输入第二字符，验证 `document.activeElement`、`document.hasFocus()`、`isTrusted` 和实际 `xy`。原生前台与页面焦点分别记录，Windows 对本次后台测试的置前请求可拒绝，不能据此断言前台物理键盘实测通过。
- Windows SHOW 时间为毫秒刻度并在回调中与 epoch 时钟对齐，误差大约一个系统 tick（常见约 16 ms），另有跨时钟抖动。页面和进程时钟也独立。CDP 挂接、IPC 往返与调度使实测键盘完成时间成为最早可输入时刻的上界。没有把脚本查询往返耗时当作用户操作耗时。
- WinEvent 钩子记录桌面顶层控制台类 SHOW，窗口显示至输入后至少再覆盖 2 秒。所测轮次中 `ConsoleWindowClass`、`CASCADIA_HOSTING_WINDOW_CLASS`、`PseudoConsoleWindow` 可见事件均为 0。另在正式 bundle 的临时副本中观察主进程 child_process 调用，26 次异步 execFile/spawn 均带 `windowsHide: true`，同步调用 0 次。观察范围是本次启动及延迟探测时间段。详见《主进程子进程调用.json》。

## 复现

从仓库根目录运行以下命令。观察器需要 Windows、Python、psutil 和 websocket-client。

```powershell
python 'evidence/phase-0/启动/desktop-startup.py' --final 'dist/electron/main.cjs'
python 'evidence/phase-0/启动/desktop-startup.py' --final 'dist/electron/main.cjs' --wait-for-idle
python 'evidence/phase-0/启动/desktop-startup.py' --child-audit 'dist/electron/main.cjs'
python 'evidence/phase-0/启动/desktop-startup.py' --close 'dist/electron/main.cjs'
```

《关闭竞态复现.json》保留 B 第一次测试中窗口主动关闭取消导航的两次退出码 1。修正后的同目录重开测试在两个原生 SHOW 上立即发送 WM_CLOSE，均退出 0。首批观测器另遇到一次 CDP 超时和一次回收超时，均未计为有效样本。
