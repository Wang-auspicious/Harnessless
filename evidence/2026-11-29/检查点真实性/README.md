# 检查点真实性复验

在独立应用数据目录启动真实服务和 Chromium，打开刚创建的空 Git 工程。工程阶段为 `intent`，SQLite 无任务计划，未运行模型或工程任务。

| 观察项 | 修复前 | 修复后 |
| --- | --- | --- |
| 聊天标题栏及工程侧栏 | 双生图与工程行均显示 `6/13` | 均显示「待拆解」 |
| 双生图 | 经验模板标记 6 个已通过，显示 34% 上下文和 2 次压缩 | 「暂无计划检查点」，无占用或压缩数值 |
| 工程驾驶舱已通过门禁 | 3 | 0 |
| 双生图 SQLite 行数 | 读取前 0，读取后 1 | 读取前后均为 0 |
| Chromium 页面异常 | 0 | 0 |

[修复前对话](before-chat.png) · [修复前双生图](before-twin.png) · [修复后对话](after-chat.png) · [修复后双生图](after-twin.png)

修复前使用 Git 基线 `767e350` 的 `POST /api/v4/onboard-folder`，修复后使用同样无计划的 `POST /api/v4/new-project`。另在变更前通过真实新版新建入口复现了同样的 6/13、34% 及首次 GET 写行。截图对应启动的真实产品服务和生产构建，不同入口对应基线已有的 API。双生图进度含任务节点，驾驶舱门禁指标仅统计门禁、检查点及决策节点。[前测回执](before.json) · [后测回执](after.json)

## 旧记录与后续执行

- 对真实项目，双生图读取当前任务计划、匹配任务和前后树 SHA 的持久化执行快照，以及计划保存的仓库验证结果。草案和只有 `completed` 的旧记录不会给出已通过证明。人工确认附带人工来源，回退保存原因和历史节点。
- 旧图在读取时按同一证据重新投影。旧模板固定哈希与人工推进记录分别识别。旧图实际执行过的人工操作和回退可见，SQLite 原始记录在 GET 和重启后保留。显式 Demo 继续展示模拟进度和 Ghost 回退，可通过生成的演示工作目录识别，演示检查点不计入工程统计。
- 工程 Bot 保持独立收件入口。打开该会话不会增加工程统计，也不会生成工程检查点。真实 HTTP 测试还检查不可对无计划会话执行人工推进。
- 复验使用本机 Git 和 SQLite。执行证据测试以真实仓库的提交和树 SHA 构造产品持久化记录，覆盖执行来源和人工来源的显示与重启恢复。本轮没有调用在线模型。

## 复跑

```powershell
node --experimental-strip-types --test --test-concurrency=1 verify/twin-checkpoint-engine.verify.ts verify/workspace-suite.verify.ts verify/new-project.verify.ts
$checkpointRenderer = Join-Path $env:TEMP 'forge-checkpoint-truth-renderer'
node node_modules/vite/bin/vite.js build --config renderer/vite.config.ts --outDir $checkpointRenderer
node --experimental-strip-types verify/twin-checkpoint-truth.visual.mjs $checkpointRenderer 'evidence/2026-11-29/检查点真实性' after
```

Chromium 探针使用项目现有的 CDP 驱动和本机 Playwright Chromium。前测可将同一探针复制到基线源码副本，编译基线 renderer 后以 `before` 运行。[HTTP 和 SQLite 验证](../../../verify/twin-checkpoint-engine.verify.ts) · [截图探针](../../../verify/twin-checkpoint-truth.visual.mjs)
