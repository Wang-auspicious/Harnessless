# 工程 Bot 文本附件回归

## 打包桌面真实模型验收

从固定 Git 基线 `6dfe339f3376bf082237294c6e4ca2d405d1678d` 和附件功能补丁运行 `npm run build`。将构建结果和 Windows 原生依赖装入 Electron 44.11.1 的 `resources/app`，直接启动独立发行目录中的 Electron。使用独立配置、工作目录和 SQLite。应用从打包文件载入界面。[固定源码补丁](./打包桌面-附件界面和服务.patch)

通过侧栏进入「工程 Bot」，点击「添加文件、图片或视频」，用 Electron 实际触发的文件选择事件选中临时 UTF-8 Markdown「发版演练记录.md」。正文有一段随机生成的 16 字中文核对词，提问只要求按原样复述并给出来源，未包含核对词或文件名。

一次真实调用通过。回复逐字复述了核对词，并准确引用 `发版演练记录.md`。点击用户原帖中的文件卡，展开的原文与回复一致。桌面正常退出，产品将 Pi 返回的模型身份写入审计，唯一一次调用的 `actualModels` 为 `["opencode-go/deepseek-v4.1-flash"]`，结果 `ok`，该次调用用时 4.6 秒。[截图](./打包桌面-Pi真实回复与原文.png) · [模型审计](./打包桌面-Pi模型审计.json)

复建时将固定基线导出到空目录，执行 `git apply --unidiff-zero 打包桌面-附件界面和服务.patch`，补丁的 SHA-256 为 `30446858ab1663a6a4b7568f4455b07b50aa52a1aef50b59c559bd71dcd734cb`。按锁文件准备依赖并运行 `npm run build`。在独立的 Windows Electron 发行目录的 `resources/app` 下放置 `dist`、`package.json` 和运行所需的 `node_modules/@lydell`。启动时启用现有桌面审计模式 `HARNESSLESS_BENCHMARK_DESKTOP_VIEW=1` 和精确模型锁 `HARNESSLESS_BENCHMARK_MODEL_LOCK=pi@opencode-go/deepseek-v4.1-flash`。

## Chromium 回归

在 Chromium 打开实际主聊天，通过「添加文件、图片或视频」选择本地 UTF-8 文件 `发布检查.txt`。测试使用独立的 Chromium 配置和临时 SQLite，工程 Bot 通过应用现有模型网关调用本地可控桩。

| 操作 | 实测结果 |
| --- | --- |
| 修复前，选文件并发送 | 基线界面和服务从 `c981d00a878173994d9cf4e406dcdce3428a4d8f` 构建。服务将 70 字节正文写入 SQLite。用户原帖没有文件入口，模型请求没有附件正文，回归在正文断言处退出 1。[截图](./改动前-附件已保存模型未取得.png) |
| 切换工作区界面并尝试发送 | 切到「新建研发流程」看不到工程 Bot 的附件草稿，回到 Bot 草稿仍在。中断首次实际发送请求后，文本和附件均可重试。重试后 SQLite 只有一条对应用户消息。 |
| 修复后，读取模型请求 | SQLite 和模型收到的文本与本地文件字节一致，包含 CRLF、LF、中文、emoji 和引号。模型请求携带文件名、原帖 ID 和附件 ID，并标记这份短文件为完整文本。 |
| 刷新页面后找回附件 | 重新进入工程 Bot，从原帖打开文件并比对正文。再发一条无附件的新消息，模型请求不携带旧文件正文。修复后同一回归退出 0。[截图](./改动后-来源与原文.png) |

文本正文沿用聊天附件已有的文本字段。模型请求限定为当前消息中的文本文件，最多 8 份，每份最多 16,000 个 UTF-16 代码单元，合计最多 32,000 个。已知的截断会标为摘录。工程 Bot 保持只读，附件正文作为证据处理。Chromium 桩测覆盖选择器的 UTF-8 文本文件和内联预览。两轮验证均未覆盖粘贴、拖放、图片识别或二进制解析。

## 复跑

从仓库根目录执行，依赖已安装，并使用现有界面探针支持的本机 Chromium。

```powershell
node node_modules/vite/bin/vite.js build --config renderer/vite.config.ts --outDir ../.isolated/chat-attachment-renderer --emptyOutDir
node --experimental-strip-types verify/chat-text-attachment.verify.mjs .isolated/chat-attachment-renderer evidence/2026-11-29/聊天附件
```
