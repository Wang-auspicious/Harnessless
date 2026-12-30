# Start independent workers in parallel

每次 `worker-start` 需要等待原生 CLI 会话就绪（通常数秒）。代理连续发起多个独立工具调用时往往串行排队，因此把彼此独立的同批工作线程（建议每批不超过 4 个）合并在一条 shell 命令中并发拉起，待本批回执收齐后再推进下一批。

Rules:

- 把每个任务的规格分别写入独立 Markdown 文件，通过 `--spec-file` 传入，彻底规避命令行引号和换行转义问题。
- 为每个并发启动分配独立的 `.out` 与 `.err` 回执文件，并逐一收集退出码。
- 无论成功还是失败，都必须读取全部回执文件：如果回执包含 `next` 或 `failedStage`，按单次启动同样规则处理。若回执缺失或截断，视为未知结果——先执行 `HARNESSLESS orchestration worker-list --json` 核查，绝不盲目重发同一份 spec。
- 下方 `HARNESSLESS` 替换为已解析的可执行路径；含空格路径需加引号。

Windows PowerShell 5.1（主力环境，禁止使用 `&&` 链式符）：

```powershell
$d = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid()))
$starts = foreach ($n in 'w1', 'w2') {
  $p = Start-Process -FilePath 'node' -NoNewWindow -PassThru -WorkingDirectory (Get-Location) `
    -ArgumentList "dist/cli/harnessless.mjs orchestration worker-start --spec-file $n.md --worktree new-child --name $n --agent pi --json" `
    -RedirectStandardOutput "$d\$n.out" -RedirectStandardError "$d\$n.err"
  $null = $p.Handle
  [pscustomobject]@{ Name = $n; Process = $p }
}
foreach ($s in $starts) { $s.Process.WaitForExit(); "$($s.Name) exit $($s.Process.ExitCode)" }
Get-ChildItem $d | ForEach-Object { "== $($_.Name)"; Get-Content $_.FullName }
```

POSIX shells（macOS / Linux / Git Bash）：

```sh
d=$(mktemp -d)
HARNESSLESS orchestration worker-start --spec-file w1.md --worktree new-child --name w1 --agent pi --json >"$d/w1.out" 2>"$d/w1.err" & p1=$!
HARNESSLESS orchestration worker-start --spec-file w2.md --worktree new-child --name w2 --agent codex --json >"$d/w2.out" 2>"$d/w2.err" & p2=$!
s=0; wait "$p1" || s=$?; echo "w1 exit $s"
s=0; wait "$p2" || s=$?; echo "w2 exit $s"
for f in "$d"/*; do echo "== $f"; cat "$f"; done
```
