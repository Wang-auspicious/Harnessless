# Component Fixtures

用于在不启动完整多 Bot 联调的前提下，以秒级反馈隔离渲染并截屏验证单个前端展示组件或固定状态面板。涉及真实 IPC、Electron 窗口生命周期、SQLite 持久化或本地 CLI 流式输出时，仍然使用真实 Electron + CDP 验收。

## When to Use Fixtures vs. Full Electron CDP

- **Use Fixtures / Isolated Renderer Probes**：调整单个消息卡片（如 `BotWorkGroup`、工具轨迹折叠块、Task 时间线条目、侧边栏 Bot/Thread 节点）、明暗主题 token、字体层级或窄屏换行。
- **Use Full Electron + CDP**：验证路由切换、错误边界降级与自动恢复、`lazyWithRetry`、真实 SQLite 数据加载（基于隔离克隆状态库）、主线程与渲染层实时推送。

## Authoring Rules

每个用于视觉验证的独立夹具脚本（`tests/visual/*.visual.mjs`）或组件夹具文件必须满足：

1. **Deterministic state**：固定视口宽高（桌面 `1440×900`、窄窗 `1280×720` 或组件容器宽度），固定亮/暗主题，不依赖系统时钟或真实网络。
2. **Zero console errors**：捕获 `pageerror` 与 `console.error`，任意未预期报错必须令脚本返回非零退出码。
3. **Isolated output**：截屏 PNG 输出到 `.isolated/` 或临时目录，禁止把回归截图提交进 `src/` 或 `docs/`。
4. **No production bundle leakage**：夹具与模拟数据属于开发/验证专用代码，严禁被生产渲染入口静态导入。

## Running Visual Verification

```bash
# 运行 1440×900 / 1280×720 明暗主题 UI 探针
npm run verify:ui-probe

# 运行单模块视觉验证脚本
node --experimental-strip-types tests/visual/bot-workspace.visual.mjs
node --experimental-strip-types tests/visual/orca-sidebar-live-threads.visual.mjs
```

每次修改 UI 组件后，先运行 `npm run build`，再执行对应视觉脚本，并用图片查看工具逐张检查生成的亮/暗主题截图，确认没有文字截断、元素重叠、小红点拉伸成胶囊或白屏后再提交。
