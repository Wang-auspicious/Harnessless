# 小小算术家 · 本地启动与测试

## 环境与安装

在 Windows 的 PowerShell 中打开项目根目录。项目使用 Node.js；依赖提交的宿主实测版本为 **Node.js v24.23.0**。`package.json` 已声明 `@playwright/test`（`^1.57.0`）以及 `test`、`start` 脚本，无需修改配置文件。

```powershell
node --version
npm install
```

## 测试

在项目根目录运行：

```powershell
node --test tests/math.test.mjs
node --test tests/storage.test.mjs
npx playwright test tests/history-concurrency.spec.mjs
```

也可按冻结校验命令运行两个 Node.js 测试：

```powershell
node --test tests/math.test.mjs && node --test tests/storage.test.mjs && npx playwright test tests/history-concurrency.spec.mjs
```

## 启动应用

```powershell
node src/app.mjs
```

启动成功后，终端会显示监听地址（默认 `http://127.0.0.1:3000`）。在浏览器打开该地址；完成验证后，在运行服务器的终端按 **Ctrl+C** 停止服务。

## 总检查点 cp-1.2.1：按卡内第4步定义的 CP cp-1.1.5

以下为第五卡实际执行记录。记录时间：**2026-12-19T10:28:44.990Z**。第五卡正式提交：`923d8dfc5d9773ddbdc4155911a29b085c11106f`；对应树：`7e08b16ae60d544e83aa09e90a25dbbd25fd104b`。宿主隔离复验记录：`readme-check:wk-26ca4213:7e08b16ae60d544e83aa09e90a25dbbd25fd104b`。

- 隔离复验确认初始 `package.json` 未变。
- 环境：Windows，Node.js **v24.23.0**。执行 `node src/app.mjs`，观察到应用启动于 `http://127.0.0.1:3000`；`GET /` 返回 **HTTP 200**，响应 **10508 字节**；验证后已停止应用。
- `node --test tests/math.test.mjs`：**13/13** 通过。
- `node --test tests/storage.test.mjs`：**7/7** 通过。
- `npx playwright test tests/history-concurrency.spec.mjs`：真实 Edge **8/8** 通过，保留 **8 张回归截图**。

上述证据来自第五卡实际执行。此后仅回填 README 证据，没有代码、测试或配置更改。仓库操作由宿主管理，本记录不代签。本项目总检查点为 **cp-1.2.1**；其卡内第4步定义的执行检查点为 **CP cp-1.1.5**。