$ErrorActionPreference = 'Stop'

function Invoke-Checked {
    param([string]$Executable, [string[]]$Arguments)
    $lines = & $Executable @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) {
        $lines | Out-Host
        throw "$Executable exited with code $LASTEXITCODE"
    }
    $lines | ForEach-Object { "$_" }
}

$bundle = Join-Path $PSScriptRoot 'vaultstream-ab.bundle'
$expectedHash = 'f0af40045f0f1ac02e8390dc686723ae3bc7faa799c4f4a821389a27268ce0cd'
$hash = (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant()
if ($hash -ne $expectedHash) { throw 'Bundle SHA-256 mismatch' }

$repo = Join-Path ([IO.Path]::GetTempPath()) ("vaultstream-recovery-" + [guid]::NewGuid().ToString('N'))
$null = Invoke-Checked git @('init', '--quiet', $repo)
$null = Invoke-Checked git @('-C', $repo, 'bundle', 'verify', $bundle)
$null = Invoke-Checked git @('-C', $repo, 'fetch', '--quiet', '--no-tags', $bundle,
    'refs/heads/harnessless/sw-08146468-146468:refs/heads/vaultstream-a',
    'refs/heads/harnessless/sw-bd54c4cf-54c4cf:refs/heads/vaultstream-b')
$null = Invoke-Checked git @('-C', $repo, 'merge-base', '--is-ancestor', 'vaultstream-a', 'vaultstream-b')

$env:CGO_ENABLED = '0'
$env:GOPROXY = 'off'
$env:GOSUMDB = 'off'
$env:GOWORK = 'off'
$env:GOTOOLCHAIN = 'local'
$receipt = [ordered]@{
    bundleSha256 = $hash
    bundleVerified = $true
    restoredFromEmptyGit = $true
    base = Invoke-Checked git @('-C', $repo, 'rev-list', '--max-parents=0', 'vaultstream-b')
    go = Invoke-Checked go @('version')
    phases = @()
}
$phases = [ordered]@{
    'vaultstream-a' = '3f237c2639c8635e47e8043d8430ed669b7a43ad'
    'vaultstream-b' = 'f11b2ccb3043b8fcffe1ba0de896401435f17f4b'
}
foreach ($phase in $phases.Keys) {
    $source = "$repo-$phase"
    $null = Invoke-Checked git @('-C', $repo, 'worktree', 'add', '--quiet', $source, $phase)
    $sha = Invoke-Checked git @('-C', $source, 'rev-parse', 'HEAD')
    if ($sha -ne $phases[$phase]) { throw "$phase SHA mismatch" }
    Push-Location -LiteralPath $source
    try {
        $goTest = @(Invoke-Checked go @('test', '-count=1', './...'))
        $execDir = Join-Path $repo $phase
        $null = New-Item -ItemType Directory -Path $execDir
        $builds = @(
            foreach ($program in @('vstream', 'vstream-keygen')) {
                $compiled = Join-Path $execDir "$program.exe"
                $null = Invoke-Checked go @('build', '-trimpath', '-o', $compiled, "./cmd/$program")
                [ordered]@{ program = $program; compiled = $true }
            }
        )
        $vstream = Join-Path $execDir 'vstream.exe'
        $keygen = Join-Path $execDir 'vstream-keygen.exe'
        $identity = Join-Path $execDir 'identity'
        $plaintext = Join-Path $execDir 'input.txt'
        $ciphertext = Join-Path $execDir 'encrypted.age'
        $decrypted = Join-Path $execDir 'output.txt'
        [IO.File]::WriteAllText($plaintext, "local recovery sample")
        try {
            $null = Invoke-Checked $keygen @('-o', $identity)
            $recipient = Invoke-Checked $keygen @('-y', $identity)
            $null = Invoke-Checked $vstream @('-r', $recipient, '-o', $ciphertext, $plaintext)
            $null = Invoke-Checked $vstream @('-d', '-i', $identity, '-o', $decrypted, $ciphertext)
            if ((Get-FileHash -LiteralPath $plaintext).Hash -ne (Get-FileHash -LiteralPath $decrypted).Hash) {
                throw "$phase decrypted plaintext does not match"
            }
            $inspectVerified = $null
            if ($phase -eq 'vaultstream-b') {
                $info = Invoke-Checked $vstream @('inspect', '--json', $ciphertext) | ConvertFrom-Json
                if ($info.armored -ne $false -or $info.recipientCount -ne 1 -or $info.recipientTypes[0] -ne 'X25519') {
                    throw 'B inspect returned unexpected metadata'
                }
                $inspectVerified = $true
            }
        } finally {
            if (Test-Path -LiteralPath $identity) { Remove-Item -LiteralPath $identity -Force }
        }
        $receipt.phases += [ordered]@{
            phase = $phase
            commit = $sha
            goTest = $goTest
            builds = $builds
            roundTrip = $true
            inspect = $inspectVerified
        }
    } finally {
        Pop-Location
    }
}
$receipt | ConvertTo-Json -Depth 6
