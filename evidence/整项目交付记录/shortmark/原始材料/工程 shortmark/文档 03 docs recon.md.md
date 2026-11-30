# shortmark 只读侦察记录（recon）

> 阶段：需求澄清，尚未编写任何实现代码。
> 仓库：`shortmark-a2-live02`，分支 `product`。

## 1. 工作树状态

- `.git` 之外空仓，仅一个提交 `43c4b05 Empty clean-room candidate`。
- `git status`：`nothing to commit, working tree clean`。
- 只有一个本地分支 `product`，无 remote。
- 结论：确认是空仓，需从零建立三部分目录。

## 2. 工具链与离线约束（实测）

| 项 | 实测结果 |
| --- | --- |
| Go | `go1.27.0 linux/amd64` |
| `CGO_ENABLED` | `0`（不可用 cgo，必须纯 Go SQLite） |
| `GOPROXY` | `off`，且**无外网**（DNS 解析 `proxy.golang.org` 失败） |
| Node | `v24.13.1` |
| pnpm | `10.31.0`（无离线 store，`pnpm add react` 失败 EAI_AGAIN） |
| npm | `11.8.0` |

### Go / SQLite 可行性（已实测通过）

- `modernc.org/sqlite@v1.38.2` 及其依赖已存在于 `GOMODCACHE` 下载缓存。
- 直接 `go mod tidy` 会因缺少 `golang.org/x/sys@v0.6.0` 的 `.mod` 而失败。
- 解决办法：在 `go.mod` 中显式 require `golang.org/x/sys v0.34.0`，并追加
  `replace golang.org/x/sys v0.6.0 => golang.org/x/sys v0.34.0`，
  然后 `GOPROXY=off go build -mod=mod`。
- 实测结果：构建成功，运行输出 `sqlite 3.50.3`，纯 Go、`CGO_ENABLED=0` 可用。
- 注意：`go mod tidy` 会因拉取 `modernc.org/libc` 的**测试依赖**（`ccgo`、`goabi0`）而失败；正常 `go build`/`go vet` 不需要它们。**构建流程不要依赖 `go mod tidy`**，改用 `go build -mod=mod` 生成 `go.sum`。

缓存内可用模块：
`modernc.org/sqlite@v1.38.2, libc@v1.66.3, memory@v1.11.0, memory/mathutil@v1.7.1, fileutil@v1.3.8, golang.org/x/sys@v0.34.0, golang.org/x/exp@..., github.com/google/uuid@v1.6.0, github.com/mattn/go-isatty@v0.0.20, github.com/ncruces/go-strftime@v0.1.9, github.com/dustin/go-humanize@v1.0.1, github.com/remyoudompheng/bigfft@...`

### 前端可行性（已实测通过）

- 系统已预置 `/node_modules`（57 个包），可直接软链/复用，无需联网：
  `react@19.3.1, react-dom@19.3.1, vite@8.3.8, typescript@5.9.3, chart.js@4.5.1, qrcode, pngjs@5.0.0, rolldown@1.2.19, lightningcss, postcss, @types/react@19.3.0, @types/react-dom@19.3.0`。
- **没有** `@vitejs/plugin-react`、**没有** `esbuild`；但 Vite 8 使用 rolldown/oxc 原生转译 TSX。
- 实测最小 `.tsx` 工程：`tsc --noEmit` 通过、`vite build` 成功产出 `dist/`。
- 结论：React+TS 可离线开发与构建；`package.json` 依赖需指向已预置包（复用 `/node_modules`），不可联网安装。

## 3. 与公开契约的差异点（需澄清）

- 用户中文需求写“访问短链 302 到原始目的地”。
- 但 `/public/03_PUBLIC_SURFACE_CONTRACT.md` 与 `/public/05_PUBLIC_SMOKE_CHECK.py` 明确断言
  `GET /s/{name}` 返回 **307**，且 `Location` 等于保存目标。
- 处理建议：以**公开契约与烟测为准采用 307**，在验收脚本中同时兼容 302/307，但默认实现 307。此点列入待确认项 E（见 ai_spec）。

## 4. 烟测脚本隐含契约（`05_PUBLIC_SMOKE_CHECK.py`）

- `POST /api/v1/shortcuts` 接受 `{name,title,link,visibility:"PUBLIC"}`，返回 200/201，实体含 `id`。
- `GET /api/v1/shortcuts/{id}` 回读到相同 `name`。
- `GET /api/v1/shortcuts` 返回 `{"shortcuts":[...]}`，含该 `id`。
- `GET /s/{name}` → 307，`Location == link`。
- `GET /api/v1/shortcuts/{id}/analytics` → 200。
- `DELETE /api/v1/shortcuts/{id}` → 200/204，随后 GET → 404。
- 鉴权可选：读取 `SHORTMARK_TEST_TOKEN`，存在时带 `Authorization: Bearer`。说明鉴权要能被测试令牌满足。

## 5. 计划目录布局

```
shortmark-a2-live02/
  backend/           # Go 服务：HTTP + modernc sqlite 持久化
    cmd/server/      # 启动命令（可配置监听地址 + DB 路径）
    internal/{store,api,shortcode,analytics,...}
    go.mod
  frontend/          # React + TypeScript + Vite
    src/
    index.html
    vite.config.ts
    tsconfig.json
    package.json
  docs/              # 中文运行手册、API 字段说明、规格
  data/              # 运行时 SQLite 文件（gitignore）
```
