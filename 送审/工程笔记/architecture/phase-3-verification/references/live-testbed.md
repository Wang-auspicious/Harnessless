# Live Testbed and Evidence

不信 Agent 口头宣称的“已验证通过”。一切验收都在独立隔离环境中实机跑通，并把结果压缩成人类 30 秒一眼能看懂的视觉与客观证据包。

## Write isolation

- 编码 Worker 对 `docs/changes/*/test.md` 与 `verify/` 目录物理只读，任何修改测试契约的企图在工具层直接返回 `POLICY_DENIED`。
- 验收 Runner 在**全新的零历史会话**里启动，不读取编码过程里的推理和辩解，只看规格文档、`test.md`、进程退出码、回环捕获报文、临时库状态与实机画面。

## Executable testbed

`test.md` 同时是人眼清晰的验收单和机器可执行的隔离试验台声明：

1. **Hermetic runtime.** 独立 worktree、动态空闲端口 `{{FREE_PORT}}`、临时隔离数据库（绝不污染开发者日常库）、脱敏环境变量白名单（剥离宿主机真实生产凭证）。
2. **Protocol loopback sinks.** 内置本地真实监听的 HTTP Webhook Sink、SMTP 捕获器、WebSocket 录制器与故障注入器（模拟超时、HTTP `503`、畸形载荷）。被测服务走真实协议栈和重试逻辑，不向公网发垃圾消息。
3. **Browser Use / Computer Use & API scenario mocking.**
   - 对前端与桌面应用，通过无头或非抢焦 CDP 拉起真实渲染进程，固定视口、亮暗双主题与目标状态，检测 `0 console error`、DOM 越界与交互路径。
   - 支持按场景拦截并动态 Mock 后端 API 响应（空态、超长数据、权限拒绝、网络超时），无需真实服务端配合就能一次跑完所有边界状态并截图。

## 30-second visual evidence bundle

人的验收带宽是整个系统最稀缺的资源。验收器自动把实测结果组装为低负担证据包，落盘并索引进 `evidence.md`：

- **新功能**：关键交互路径的实机截图、操作录屏与状态摘要。
- **修 Bug / 外部 PR**：同视口、同状态的「改前 vs 改后」并排对比截图（或像素差异高亮）。
- **后端 / CLI / 多场景矩阵**：一份自包含的可视化 HTML 验收报告（每条 `PROBE-XX` 的通过状态、耗时、捕获报文摘要与日志锚点）。

## Held-out blind cases

`spec.md` 公开全部业务规则与公式；`test.md` 公开环境拓扑和验收维度；具体随机边界输入与属性测试用例保存在验收器专属盲测集里，杜绝编码 Agent 针对固定样例硬编码作弊。

## Targeted rework

- 全部探针通过时，宿主机确定性代码签发 `evidence.md`（含 Git Commit SHA、探针结果、截图哈希），推进至风险评估与交付。
- 任一探针失败时，按 `PROBE-XX -> REQ-XX -> Task` 生成精准诊断包（stderr 尾部 + 实收/期望对比 + 失败截图）直接打回责任线程修复。连续 2 次因架构约束失败则自动转为 `PatchProposal` 上诉。
