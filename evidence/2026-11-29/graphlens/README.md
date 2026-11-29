# graphlens 候选与复核

| 阶段 | 冻结提交 | 独立 Chromium | 检查范围 |
| --- | --- | --- | --- |
| A | `e4dcd4f2d3cff4edef3d784d197c7953a098bc3c` | 22/22 | 四格式输入、编辑与解析状态、画布、检索、折叠、键盘及双格式导出 |
| B | `9537ddcc0ab9167d4c2b6adff6141f276295e626` | 27/27 | A 的 22 项回归，加上双 JSON 差异、实时计数、路径复制定位、设置持久化和 SVG 节点标识与坐标 |

两次 Chromium 运行均记录到 0 个页面运行异常和 0 个外部请求。逐条结果见 [chromium-results.json](chromium-results.json)。公开结果保留检查名称和状态，以及每轮统计。逐轮模型与产品证据见 [graphlens 盲建实测记录](../graphlens-盲建记录.md)。

## 从空仓恢复 A 和 B

[graphlens-ab.bundle](graphlens-ab.bundle) 包含两版提交及其从独立空仓开始的共同 Git 历史。B 的直接父提交为 A。包的 SHA-256 为 `0ed51943ecf241c2201924a21c615aab0bda0a0dcf5851c752357ec86794f35b`。

使用 Git、PowerShell 和 Node.js 24。在本说明所在目录运行以下命令。依赖准备使用本机 npm 缓存，候选声明的直接依赖是 React 19.3.1、React DOM 19.3.1、Vite 8.3.8、js-yaml 4.3.2。

```powershell
$ErrorActionPreference = 'Stop'
$bundle = (Resolve-Path -LiteralPath './graphlens-ab.bundle').Path
$sha256 = '0ed51943ecf241c2201924a21c615aab0bda0a0dcf5851c752357ec86794f35b'
if ((Get-FileHash -LiteralPath $bundle).Hash -ne $sha256) { throw '交付包校验失败' }

function Invoke-Git {
  & git @args
  if ($LASTEXITCODE -ne 0) { throw "Git 失败，退出码 $LASTEXITCODE" }
}

$repo = Join-Path ([IO.Path]::GetTempPath()) ("graphlens-" + [guid]::NewGuid().ToString('N'))
Invoke-Git init --quiet $repo
Invoke-Git -C $repo bundle verify $bundle
Invoke-Git -C $repo fetch --no-tags $bundle 'refs/heads/graphlens-a:refs/heads/graphlens-a' 'refs/heads/graphlens-b:refs/heads/graphlens-b'

$expected = [ordered]@{
  'graphlens-a' = 'e4dcd4f2d3cff4edef3d784d197c7953a098bc3c'
  'graphlens-b' = '9537ddcc0ab9167d4c2b6adff6141f276295e626'
}

foreach ($phase in $expected.Keys) {
  $source = "$repo-$phase"
  Invoke-Git -C $repo worktree add --quiet $source $phase
  if ((Invoke-Git -C $source rev-parse HEAD) -ne $expected[$phase]) { throw "$phase 提交不符" }
  Push-Location $source
  try {
    npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false
    if ($LASTEXITCODE -ne 0) { throw "$phase 依赖准备失败" }
    npm test
    if ($LASTEXITCODE -ne 0) { throw "$phase 测试失败" }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "$phase 构建失败" }
    if (-not (Test-Path -LiteralPath 'dist/index.html')) { throw "$phase 缺少构建入口" }
  } finally {
    Pop-Location
  }
  Write-Output "$phase 验证通过。构建目录为 $source/dist"
}
```

在任一恢复目录运行 `npm run dev -- --host 127.0.0.1`，从终端给出的本地地址打开应用。上述步骤复核 Git 提交、候选自测和构建。逐条 Chromium 结果来自冻结时的独立浏览器运行。
