# shortmark 洁净室产物复核

同一个空仓经 harnessless REST 派工生成两份候选。实际唯一在线模型为 Pi 的 `opencode-go/deepseek-v4.1-flash`。Pass B 从已冻结的 Pass A 提交继续。

| 检查点 | Bundle 分支 | Git SHA |
| --- | --- | --- |
| Pass A | `pass-a` | `17b9f7483968de89e9a7802d9234bcb9607d2e34` |
| Pass B | `pass-b` | `af17eeffe85b84a6b43b1d4eeaf0aaf1d58c27ec` |

## 从空 Git 仓离线恢复

在本目录打开 PowerShell。下面的命令将两个分支导入一个全新的临时仓。

```powershell
$bundle = (Resolve-Path -LiteralPath '.\shortmark-pass-a-b.bundle').Path
$restore = Join-Path ([IO.Path]::GetTempPath()) ('shortmark-restore-' + [guid]::NewGuid().ToString('N'))
git init $restore
git -C $restore bundle verify $bundle
git -C $restore fetch --no-tags $bundle refs/heads/pass-a:refs/heads/pass-a refs/heads/pass-b:refs/heads/pass-b
git -C $restore rev-parse pass-a pass-b
git -C $restore merge-base --is-ancestor pass-a pass-b
Get-FileHash -Algorithm SHA256 -LiteralPath $bundle
```

用上表核对两行 SHA，用 [校验值和模型回执](checksums-and-models.json) 核对 bundle 的 SHA-256。仓库恢复不需要网络。离线构建使用预先填充的 Go 模块与 npm 缓存。空缓存环境需先按候选的 `go.mod`、`go.sum` 和 `web/package.json` 取得公开依赖。本机复核使用 Go 1.27.0、Node.js 24.13.1 和 npm 11.8.0。

## 运行原生测试与生产工件

要复核 Pass A，将命令中的 `pass-b` 替换为 `pass-a`，启动时去掉 `--catalog`。每次使用独立的 SQLite 路径，验证升级时使用从 Pass A 实际创建的同一数据库。

```powershell
git -C $restore switch pass-b
Set-Location -LiteralPath $restore
$env:CGO_ENABLED = '0'
$env:GOPROXY = 'off'
$env:GOSUMDB = 'off'
go test ./...
go build -o .\shortmark.exe .
Push-Location .\web
npm install --offline --ignore-scripts --no-audit --no-fund
npm run build
Pop-Location
.\shortmark.exe --addr 127.0.0.1:8080 --db .\review.sqlite --web .\web\dist --catalog
```

工作台访问 `http://127.0.0.1:8080/`，启用的目录访问 `http://127.0.0.1:8080/catalog`。候选仓的 README 说明了 `--accounts` 本地登录配置。用 Ctrl+C 停服务后，重新用同一命令即可核对 SQLite 持久性。

## 独立验收回执

- Pass A 的 [HTTP](pass-a-http.json) 和 [Edge](pass-a-browser.json) 各 10 项。包括 SQLite 真实重启、短链 307、PNG 二维码解码、真实分析及图形界面编辑、合集和维护者登录。
- Pass B 的 [HTTP](pass-b-http.json) 和 [Edge](pass-b-browser.json) 各 14 项。包括旧库迁移、到期 410、名称检查、真实十四日趋势、选中书签的 JSON 和 CSV 回放，以及按主题显示的只读公开目录。

回执使用独立生成的测试数据，省略本机进程 ID。更多运行背景见 [逐轮盲建记录](../shortmark-盲建记录.md)。

Pass A 与固定 Gold 的 10,000 样本普通业务差分，以及真实 Edge 跳转目的地复查，见 [普通业务差分](普通业务差分/README.md)。
