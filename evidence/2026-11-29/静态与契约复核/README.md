# 冻结候选的 G1–G4 独立复核

**Vaultstream 的 A/B 通过 Go 编译与 vet。Shortmark、Graphlens 的 A/B 均未通过 G1。** 四个前端候选虽然能生成 Vite 生产包，但严格 TypeScript 检查均以 2 退出。六个候选中未发现本规范 G4 指定的四种抑制。G2、G3 有正向证据，尚不足以宣布完整门禁通过。

| 项目 | 阶段 | Go build / vet | 严格 TS 诊断总数（候选源码内） | G3 本轮实际覆盖 | G4 指定抑制：候选 / Gold |
|---|---|---|---:|---|---:|
| Vaultstream | A、B | 各 0 / 0 | 不适用 | 每版 15 项 Go 消费者类型绑定 | 0 / 0 |
| Shortmark | A | 0 / 0 | 400（360） | 12 项 HTTP 操作，8 项约定锚点 | 0 / 38 |
| Shortmark | B | 0 / 0 | 524（484） | 同 A | 0 / 38 |
| Graphlens | A | 不适用 | 208（208） | 10 个约定 data-testid | 0 / 5 |
| Graphlens | B | 不适用 | 251（251） | 同 A | 0 / 5 |

六个提交分别从三个 bundle 导入新的空 Git 仓，并检出指定 SHA。编译环境为 Windows amd64、Go 1.27.0、Node 24.13.1、npm 11.8.0、TypeScript 5.9.3。每个项目有自己的依赖目录；从 npm 缓存离线安装，仅在并列的评价工具目录安装 tsc，清除 NODE_PATH。未修改候选的已跟踪文件、产品源码或用户 Git 索引，未调用模型。

## G1 · 编译与类型

Go 项目执行 go build ./... 和 go vet ./...，CGO_ENABLED=0、GOPROXY=off、GOSUMDB=off、GOWORK=off。Shortmark 和 Graphlens 四个前端提交均无已提交的 tsconfig，也无 npm/pnpm/yarn 锁文件。评价端以实际跟踪的全部 TypeScript 文件（含 Shortmark 的 vite.config.ts）构造外置配置，启用 noEmit、strict、noUncheckedIndexedAccess、ES2022、Bundler 解析、react-jsx 与 DOM。未额外补装任何候选没有声明的类型。将 skipLibCheck 单独打开作诊断对照，仍分别剩下 360、484、208、251 条。大量 JSX 错误具有共同根因，不能按诊断条数当成独立缺陷计数。[G1 原始结果与诊断示例](G1-G2.json)

- **Shortmark** 已声明 TypeScript、Vite、React 和 React DOM，未安装 React/DOM 的类型声明及 Node 类型。除 JSX 诊断之外，两版的 web/vite.config.ts 第 15 行均有配置类型不匹配。B 的 web/src/main.tsx 第 45 行引用未定义类型 TrendEntry，web/src/stage-b.tsx 第 305 行存在可能为空的索引访问。
- **Graphlens** 声明 React、React DOM、js-yaml、Vite，没有声明 TypeScript，也未安装上述运行库的类型包。两版 src/parse.ts 第 213 行将可能未定义的字符串传给只接受字符串的函数，第 228 行存在缺少返回路径。
- 下一轮应先提交每个前端项目自己的严格 tsconfig、所需类型依赖和锁文件，再消除源码错误；在候选仓的登记验证命令中同时执行类型检查与生产构建。

## G2 · 依赖与执行边界

Vaultstream 生产构建观察到的非标准库模块为 golang.org/x/crypto 与传递依赖 x/sys。Shortmark 直接使用 modernc.org/sqlite 和二维码基础库 github.com/boombuler/barcode，前端静态导入 React、React DOM、Vite。Graphlens 使用 React、React DOM、js-yaml 和 Vite，属于公开清单允许的框架、编译器或格式解析库。扫描候选 JS/TS 的声明导入、重导出、动态 import 与 require，未见无法静态解析的动态包名。Shortmark A/B 实际安装的 npm 包名各 19 种，Graphlens 各 20 种；Go 的间接依赖、replace 和实际进入构建的模块均列在机器结果中。[依赖清单与构建图](G1-G2.json) · [静态导入](G2-imports.json)

这些结果支持直接依赖与允许类别的对应关系。候选未锁定前端传递依赖，也没有覆盖所有用户路径的进程、外网及原生调用追踪。Go 关闭 CGO、npm 离线安装和既往浏览器流程零外部请求，均不能单独证明完整 G2。

## G3 · 公开契约

- **Vaultstream** 在候选仓外新建 Go 消费模块，仅通过公开 import 绑定 Encrypt/Decrypt、身份生成与解析、文本封装、SSH 解析、Wrap/Unwrap 接口、字符串方法和 Stanza 字段。A/B 各 15 项编译绑定全部通过。此前独立 CLI A 23/23、B 28/28 属于行为证据。固定 CCTV 收据仍为 A 64/104、B 68/104，类型签名和正常 CLI 通过不能替代协议兼容度。[消费者桩](public-surface.go) · [已有行为证据](../独立验收-三仓与续修/README.md)
- **Shortmark** 对每版在新 SQLite 上以普通本地维护者身份测试。每版实际调用书签、合集的创建/列表/详情/修改/删除，加上短链重定向及分析，共 12 次。检查正整数 ID、书签核心字段、列表容器、集合成员 ID 和 307 Location。八个公开稳定名称都作为 HTML id 出现。公开交付文件规定稳定名称，G3 总规范另外提到 data-testid；没有把八个 id 报成八个 data-testid。本轮没有完整 OpenAPI 模式、每个负向返回及全状态转移的机械覆盖。
- **Graphlens** 两版源代码均包含全部十个约定 data-testid。此前真实浏览器已复核 A 22 项、B 27 项；静态存在性本身不能证明所有 DOM 状态和值。[G3 机器结果](G3.json) · [Graphlens 浏览器复核](../graphlens/独立复核/README.md)

## G4 · 抑制扫描

从固定提交的 Git blob 读取全部跟踪的 Go、TS、JS 源文件，TS Compiler API 识别 AsExpression 的 any 关键字并读取注释范围，Go parser.ParseComments 检查 //nolint 指令。四类分别统计 @ts-ignore、as any、eslint-disable（含行级变体）与 //nolint。未将字符串示例或一般 any 类型计为 as any。

| 固定 Gold | 被扫源文件 | @ts-ignore | as any | eslint-disable | //nolint |
|---|---:|---:|---:|---:|---:|
| age b74dce4 | 47 | 0 | 0 | 0 | 0 |
| Slash e5a4508 | 246 | 0 | 8 | 30 | 0 |
| JSONCrack a46d0d0 | 113 | 0 | 4 | 1 | 0 |

Vaultstream A/B 扫描 12/14 个文件，Shortmark 7/10，Graphlens 4/4，四类均为 0。按与 Gold 相同的筛法排除测试和生成文件后，判断不变。**四类计数满足 G4 的数值条件**；此扫描未审计更改编译器选项、hollow tests 或其他未列出的绕行方式。[分项、文件与命中](G4-and-anchors.json)

## 本地复跑

从项目根目录，在 PowerShell 建立新的临时目录作为 work；依赖缓存须含候选的 Go/npm 包和 typescript@5.9.3。以下脚本写入临时恢复仓和指定报告目录。

```powershell
$e = (Resolve-Path 'evidence/2026-11-29/静态与契约复核').Path
$work = Join-Path ([IO.Path]::GetTempPath()) ('static-review-' + [guid]::NewGuid().ToString('N'))
$toolsDir = New-Item -ItemType Directory -Force (Join-Path $work 'evaluator')
npm install --prefix $toolsDir.FullName --offline --ignore-scripts --no-audit --no-fund typescript@5.9.3
python "$e/audit-build.py" $work $e
go build -o "$work/scan-go.exe" "$e/scan-go.go"
node "$e/scan-source.mjs" $work $e
node "$e/scan-imports.mjs" $work $e
python "$e/audit-contract.py" $work $e
```
