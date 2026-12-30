# 命令行番茄钟

一个使用 Node.js 标准库的交互式计时器。默认专注 25 分钟，支持暂停、继续、重置和完成提醒。

## 快速体验

在项目目录用 Node.js 24 运行以下命令，无需安装依赖。

```sh
npm start
```

出现 `status=ready` 后输入 `start` 并回车。想先体验一次短倒计时，可以退出后用以下命令启动 5 秒演示。

```sh
npm start -- --duration-ms 5000
```

| 输入 | 效果 |
| --- | --- |
| `start` | 开始计时，结束后也可用它开始新一轮 |
| `pause` | 保持当前剩余时间，持续报告暂停状态 |
| `resume` | 从暂停位置继续 |
| `reset` | 恢复初始时长，等待下一次开始 |
| `quit` | 退出程序 |

运行中的读数以毫秒为单位。倒计时结束后会显示 `remaining=0ms status=completed Pomodoro complete!`，程序留在终端等待下一条指令。

## 实现与测试

[计时器](src/pomodoro.mjs) 使用单调时钟计算截止时间，通过标准输入接收指令。还可以在其他 ES 模块中导入 `Pomodoro`，传入正整数毫秒数创建实例。

```sh
npm test
```

[测试](test/pomodoro.test.js) 会启动真实的命令行进程，检查倒计时、暂停期间的连续读数、继续、重置、完成和退出。
