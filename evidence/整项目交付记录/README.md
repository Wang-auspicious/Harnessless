# 整项目交付记录

## SE-test 系列

四个目录均包含可独立运行的源码、测试、依赖清单和使用说明。使用 Node.js 24，在对应子目录运行 `npm start` 即可体验。三个网页的本地服务可同时运行，按 Ctrl+C 停止。

| 项目 | 打开方式 | 本地验收 | 预览 |
| --- | --- | --- | --- |
| [SE-test1 · 口算练习单](SE-test1/README.md) | [浏览器访问 4311 端口](http://127.0.0.1:4311/)，也可直接打开 `index.html` | 46 项通过 | [练习单](SE-test1/docs/preview.png) |
| [SE-test2 · 命令行番茄钟](SE-test2/README.md) | 在终端输入 `start` 开始，`quit` 退出 | 8 项通过 | [命令说明](SE-test2/README.md#快速体验) |
| [SE-test3 · 学习任务管理](SE-test3/README.md) | [浏览器访问 4313 端口](http://127.0.0.1:4313/) | 31 项 Node.js 测试、8 项浏览器测试通过 | [任务列表](SE-test3/docs/preview.png) |
| [SE-test4 · 数字黄宾虹](SE-test4/README.md) | [浏览器访问 4314 端口](http://127.0.0.1:4314/) | 8 项通过 | [年谱漫读](SE-test4/docs/preview.png) |

### 验收范围

2026 年 12 月 29 日在 Windows 和 Node.js 24.11.1 上运行各项目的 `npm test`，共 101 项通过。三个网页均在独立浏览器环境下实测，未观察到控制台或资源加载错误。

- **口算练习单**初始生成 10 道题，显示答案后可逐题核对，换题后答案重新隐藏。
- **番茄钟**以 1.2 秒倒计时验证启动、暂停、继续、完成和退出。
- **学习任务管理**录入 3 条示例任务，完成其中一条，刷新后任务及完成状态保留。
- **数字黄宾虹**从原始 Word 文档重新构建的数据与收录的 JSON 逐字节一致。实测年段切换、主题筛选和展开出处。仓库提供浏览所需的年谱数据，重新构建和完整复测需要另备[指定的原始文档](SE-test4/README.md#重新生成数据)。

## 其他项目的交付与复核

[中文随机四则运算练习网站](arithmetic/README.md) · [Graphlens](graphlens/index.html) · [Shortmark](shortmark/index.html) · [Vaultstream](vaultstream/index.html)

各版本的验收结论及后续修复见[工程交付现场](../交付现场.md)。
