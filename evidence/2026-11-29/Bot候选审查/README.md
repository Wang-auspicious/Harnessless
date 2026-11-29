# Bot 候选审查

2026-11-29，在隔离 Windows Electron 窗口和真实本地 HTTP、SQLite、Git、npm 环境中复验。东西两个临时仓库共用 `Desk` 目录名和项目标题，各有自己的登记会话。固定测试响应分别提出针对 `result.mjs` 的不同修改。前后测试均通过产品聊天框提交 `/delegate-edit`，由产品执行仓库登记的 `npm test`。模型网关的回复来自本地 fixture，实际模型调用为零。

## 桌面复验

- 修改前，限定派工通过验收，Git 已生成候选提交。Bot 工作组只显示提交 SHA 和分支文本，差异需在产品外查看。原工作区仍位于父提交。
- 修改后，从全局搜索选中东侧工程并发起派工。成功后可从同一条人类消息下的 Bot 工作组或工作线程抽屉打开「审查候选改动」。两个入口显示的补丁逐字匹配 `git show --format= --no-ext-diff --no-textconv <SHA> -- result.mjs`，显示的 SHA、父提交和验收命令也与对应候选一致。
- 从全局搜索切至西侧同名工程，发送第二次派工。西侧补丁只显示西侧候选，两个工程的 SHA 不同。刷新窗口并重新进入东侧会话，审查仍读到原东侧 SHA 和原补丁。两个原工作区的 `result.mjs` 都保留基线内容。
- 中间版本复现了成功摘要先出现、工作组仍显示进行中的竞态。最终实现先提交线程完成态与收据再发布工作回复，并在当前会话的限定派工返回后刷新工作组数据。最终复验通过。

## Git 和收据校验

接口用相同的会话绑定、实际 Git 根和公共目录、原人类消息、工作线程、获准文件及收据校验来约束读取范围。新收据固定已验收的 SHA 和 Git 树。旧收据仅在对应的原线程分支、父提交、改动集与 Git blob 全部吻合时提供差异。历史记录缺少可核对的旧分支或收据时，界面说明无法审查。Git 行尾转换等过滤也可能导致旧收据的原始内容与实际 blob 不吻合。

真实 SQLite/Git 回归覆盖两个同名仓、跨会话和未授权文件拒绝、指定 SHA 的分页、长中文与表情补丁拼接、原分支移动后新收据仍固定 SHA、旧分支移动后拒绝、服务器重启恢复及登记验收命令更新后的明示。审查入口只读取 Git 对象及收据。

```powershell
node --experimental-strip-types --test --test-concurrency=1 verify/bot-candidate-review.verify.ts verify/task-dispatch.verify.ts verify/coordinator-bot.verify.ts verify/scoped-build-output.verify.ts
npm run typecheck
```
