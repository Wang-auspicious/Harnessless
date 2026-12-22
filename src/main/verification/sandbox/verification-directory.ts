import {lstat, mkdtemp, readdir, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, isAbsolute, join, relative, sep} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {SandboxProcessRunner} from './process-runner.ts';

type Purpose =
  | 'task-check'
  | 'source-check'
  | 'visual-qa'
  | 'forge-testpilot'
  | 'node-proof';

// A browser launcher can exit before the headless process that owns the private profile.
const stopPrivateBrowsers = String.raw`
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($env:HL_CHECK_ROOT) + '\'
$start = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:HL_CHECK_START)
$end = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:HL_CHECK_END)
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$selection = "Name='msedge.exe' OR Name='chrome.exe' OR Name='chromium.exe' OR Name='chrome-headless-shell.exe' OR Name='headless_shell.exe'"
$flag = '(?:^|\s)(?:"--user-data-dir=([^"]+)"|--user-data-dir="([^"]+)"|--user-data-dir=([^\s"]+))(?=\s|$)'
foreach ($item in Get-CimInstance -ClassName Win32_Process -Filter $selection) {
  $argsText = $item.CommandLine
  if (!$argsText -or $item.SessionId -ne $session -or $argsText -match '(?:^|\s)--type=') { continue }
  if ($argsText -notmatch '(?:^|\s)--headless(?:=[^\s]+)?(?:\s|$)') { continue }
  $profiles = [regex]::Matches($argsText, $flag)
  if ($profiles.Count -ne 1) { continue }
  $profile = $profiles[0].Groups[1].Value + $profiles[0].Groups[2].Value + $profiles[0].Groups[3].Value
  if (!$profile.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)) { continue }
  if ($profile -ne [IO.Path]::GetFullPath($profile) -or $profile.Length -le $root.Length) { continue }
  $birth = $item.CreationDate.ToUniversalTime()
  if ($birth -lt $start.UtcDateTime -or $birth -gt $end.UtcDateTime) { continue }
  $child = Get-Process -Id $item.ProcessId -ErrorAction SilentlyContinue
  if (!$child) { continue }
  try {
    $null = $child.Handle
    # CIM records creation times to the nearest microsecond.
    if ($child.HasExited -or [Math]::Abs(($child.StartTime.ToUniversalTime() - $birth).Ticks) -ge 10) { continue }
    $child.Kill()
    $null = $child.WaitForExit(3000)
  } catch [InvalidOperationException] {
    if (!$child.HasExited) { throw }
  } finally { $child.Dispose() }
}
`;

async function closeDetachedBrowsers(
  dir: string,
  started: bigint,
  ended: number,
) {
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  if (!isAbsolute(system)) return;
  const result = await new SandboxProcessRunner().run({
    executable: join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      stopPrivateBrowsers,
    ],
    cwd: system,
    extraEnv: {
      HL_CHECK_ROOT: dir,
      HL_CHECK_START: String(started),
      HL_CHECK_END: String(ended),
    },
    timeoutMs: 15000,
  });
  if (result.exitCode !== 0 || result.timedOut)
    console.warn(
      'Could not check for detached verification browsers',
      result.exitCode,
    );
}

async function containsWorkspace(path: string): Promise<boolean> {
  for (const entry of await readdir(path, {withFileTypes: true})) {
    if (entry.isSymbolicLink() || entry.name.toLowerCase() === '.git')
      return true;
    if (
      entry.isDirectory() &&
      (await containsWorkspace(join(path, entry.name)))
    )
      return true;
  }
  return false;
}

export async function withVerificationDirectory<T>(
  purpose: Purpose,
  run: (dir: string) => Promise<T>,
  projectRoot?: string,
): Promise<T> {
  const parent = await realpath(projectRoot ?? tmpdir());
  const dir = await mkdtemp(
    join(parent, (projectRoot ? '.hv-' : '') + purpose + '-'),
  );
  const initial = await lstat(dir, {bigint: true});

  async function release() {
    const ended = Date.now() + 1;
    let blocked = false;
    for (const delay of [0, 100, 400, 1000, 2500]) {
      if (delay) await wait(delay);
      try {
        const current = await lstat(dir, {bigint: true}).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        });
        if (!current) return;
        const cwd = relative(dir, process.cwd());
        if (
          !current.isDirectory() ||
          current.dev !== initial.dev ||
          current.ino !== initial.ino ||
          current.birthtimeNs !== initial.birthtimeNs ||
          relative(parent, await realpath(dir)) !== basename(dir) ||
          (!isAbsolute(cwd) && cwd !== '..' && !cwd.startsWith('..' + sep)) ||
          (await containsWorkspace(dir))
        ) {
          console.warn('Preserved verification workspace', dir);
          return;
        }
        if (blocked && process.platform === 'win32') {
          blocked = false;
          await closeDetachedBrowsers(dir, initial.birthtimeMs, ended);
          continue;
        }
        await rm(dir, {recursive: true, force: true});
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          delay === 0 &&
          code &&
          ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(code)
        )
          blocked = true;
        if (
          !code ||
          ![
            'ENOENT',
            'EBUSY',
            'EPERM',
            'EACCES',
            'ENOTEMPTY',
            'EMFILE',
            'ENFILE',
          ].includes(code)
        )
          throw error;
      }
    }
    console.warn('Verification files are still in use', dir);
  }

  try {
    return await run(dir);
  } finally {
    await release().catch(error =>
      console.warn('Could not release verification files', dir, error),
    );
  }
}
