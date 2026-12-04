# E2E & Rendered UI Verification

> 说明：本目录约束 Electron 端到端与真实渲染 UI 验收流程。

## Build and Run

1. 修改代码后先执行完整构建：

```bash
npm run build
```

2. 运行渲染层与主链路探针：

```bash
# 1440×900 / 1280×720 明暗主题 UI 探针
npm run verify:ui-probe

# 任务页零表单与结构检查
npm run verify:task-board

# 真实原生 CLI 宿主冒烟
npm run verify:native-cli-host
```

3. 针对真实数据库回归时，将日常 SQLite 状态库复制到临时隔离目录，以独立端口与 `--remote-debugging-port` 启动 `dist/electron/main.cjs`，通过 CDP 对 Chat、Tasks、Inbox、Flow、Files 执行真实点击与断言，并在结束时彻底回收 Electron 进程树。

## Choose the Test Boundary

- **纯逻辑契约与状态机不变量**（如写锁冲突判定、标题提取、重试退避、侧边栏折叠归并）放在轻量的 `*.verify.ts`，数秒跑完。
- **真实用户旅程与渲染验证**（路由切换零白屏、错误边界自动恢复、真实点击「让 Bot 处理」直接派发、侧边栏折叠与亮/暗双主题布局）必须在真实 Chromium / Electron 渲染环境中通过 DOM 可见性与截图校验；绝不能只读写内存状态就宣称界面正常。
- **严禁静默忽略控制台错误**：E2E 脚本必须监听 `pageerror` 与 `console.error`，任何未预期异常直接判失败。
