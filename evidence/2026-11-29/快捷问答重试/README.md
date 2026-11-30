# 快捷问答丢回包复验

通过 Chromium 打开生产渲染构建，以真实 ForgeRuntime、临时 SQLite 和可控本地模型跑两条任务记录。拦截发生在浏览器收到实际 201 响应之后。首次回包被丢弃时，SQLite 已有一问一答，模型调用一次。

| 场景 | 实测 |
| --- | --- |
| 修复前点击「重试」 | 固定基线 `d2ef974dc61f14d396fda7421a90616034d9dbce` 产生两条同源问题、两次模型调用，回归在调用次数处退出 1。[截图](./改动前-同文重试重复问答.png) · [机器记录](./改动前.json) |
| 修复后刷新并重试 | 原窗口重新打开抽屉后找回问题与请求 ID。点击「重试」拿到首次模型的答复，原任务来源链接仍在。SQLite 一条原问，模型一次调用。[截图](./改动后-取回原答.png) |
| 发送中继续输入并切记录 | 旧回包丢弃时已切到另一任务。新页面没有原任务草稿，发同文使用新任务来源。返回后仍可发送刚才继续编辑的草稿，两次答复及其来源分别可追溯。[截图](./改动后-原记录草稿独立.png) |
| 有意再次询问 | 一次答复成功后重新询问同文会新发请求。第二个独立窗口没有继承原草稿，输入相同问题也能单独发送。 |
| 模型明确未答复 | 已收到服务的「未收到模型回复」后，原问题保留，重试可以重新调用模型并成功。 |

修复沿用主聊天的 SQLite 幂等收据。首次发送固定请求 ID 和页面、记录来源，服务将首发来源快照写入原帖。回包丢失沿用同一 ID 取答。来源数据变化后的重试仍读原快照，重复使用 ID 但改变来源会收到 409。抽屉按窗口和来源保存输入与待确认 ID，继续编辑文本可开启新请求。复验中的模型调用均附着于原有只读路径。

两窗口完整回归退出 0。测试读到八个相互独立的已完成请求 ID，其中首次回包丢失的请求重试没有多占一条。原主聊天幂等、重启后的收据恢复及快捷问答权限回归同时通过。[复验机器记录](./改动后.json)

## 复跑

```powershell
node node_modules/vite/bin/vite.js build --config renderer/vite.config.ts --outDir ../.isolated/quick-chat-retry-renderer --emptyOutDir
node --experimental-strip-types verify/quick-chat-retry.verify.mjs .isolated/quick-chat-retry-renderer evidence/2026-11-29/快捷问答重试
node --experimental-strip-types --test verify/quick-chat.verify.ts verify/chat-post-idempotency.verify.ts
```
