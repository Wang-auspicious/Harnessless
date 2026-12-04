param([Parameter(Mandatory=$true)][string]$Evidence)
$ErrorActionPreference='Stop'
$root=(Get-Location).Path
$folder=(Resolve-Path -LiteralPath $Evidence).Path
$record=Get-Content -LiteralPath (Join-Path $folder '施工实录.json') -Raw | ConvertFrom-Json
$trial=Join-Path $root ('.isolated/短链独立检出-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $trial | Out-Null
git -C $trial init --quiet
git -C $trial fetch --quiet (Join-Path $folder 'shortmark.bundle') refs/heads/shortmark-windows
if($LASTEXITCODE){throw '无法从 bundle 取出候选'}
git -C $trial checkout --quiet --detach FETCH_HEAD
if((git -C $trial rev-parse HEAD) -ne $record.候选){throw '候选提交不符'}
$deps=(Resolve-Path node_modules).Path
New-Item -ItemType Junction -Path (Join-Path $trial 'web/node_modules') -Target $deps | Out-Null
$env:GOPROXY='off'
$env:GOTOOLCHAIN='local'
$steps=@()
Push-Location (Join-Path $trial 'web')
try {
  & node (Join-Path $deps 'typescript/bin/tsc') -b
  if($LASTEXITCODE){throw '前端严格类型检查失败'};$steps+='tsc -b'
  & node (Join-Path $deps 'vite/bin/vite.js') build
  if($LASTEXITCODE){throw '前端生产构建失败'};$steps+='vite build'
}finally{Pop-Location}
$exe=Join-Path $trial 'shortmark.exe'
Push-Location $trial
try{
  go build -mod=readonly -o $exe .
  if($LASTEXITCODE){throw 'Windows 不改写依赖清单的离线构建失败'};$steps+='go build -mod=readonly -o shortmark.exe .'
  if(git diff --name-only){throw '构建期间候选源码发生变化'}
}finally{Pop-Location}
node --experimental-strip-types (Join-Path $root 'tests/e2e/shortmark-browser.mjs') $exe $folder
if($LASTEXITCODE){throw 'Windows 实际浏览器流程失败'}
[ordered]@{基线=$record.原始提交;候选=$record.候选;构建步骤=$steps;源码在构建后未改写=$true;Go=(go version);Node=(node --version);前端依赖=(node -e "console.log(['typescript','vite','react','react-dom'].map(p=>p+'@'+require(p+'/package.json').version).join(', '))");二进制SHA256=(Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash.ToLower()} | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $folder 'Windows构建.json')
