import {isAbsolute, join} from 'node:path';

// Bind the launcher before starting Node. Windows then owns even grandchildren
// whose npm/cmd parent exits before the test runner does.
const launch = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class BrowserTestJob {
  [StructLayout(LayoutKind.Sequential)]
  public struct BasicLimits {
    public long ProcessTime, JobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcesses;
    public UIntPtr Affinity;
    public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct Limits {
    public BasicLimits Basic;
    public ulong Reads, Writes, Other, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
  }
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  public static void Bind() {
    var job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    var limits = new Limits();
    limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (job == IntPtr.Zero ||
        !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)) ||
        !AssignProcessToJobObject(job, System.Diagnostics.Process.GetCurrentProcess().Handle))
      throw new Win32Exception();
    // The launcher holds the sole, non-inheritable job handle until process exit.
  }
}
'@
[BrowserTestJob]::Bind()
$start = [Diagnostics.ProcessStartInfo]::new($env:HL_TEST_BINARY, $env:HL_TEST_ARGUMENTS)
$start.WorkingDirectory = $env:HL_TEST_DIRECTORY
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $start.RedirectStandardError = $true
$env:HL_TEST_BINARY = $env:HL_TEST_ARGUMENTS = $env:HL_TEST_DIRECTORY = $null
$child = [Diagnostics.Process]::Start($start)
$out = $child.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
$err = $child.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
$child.WaitForExit()
$null = [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($out,$err), 1500)
exit $child.ExitCode
`;

export function windowsTestJob(binary: string, args: string[], cwd: string) {
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  if (!isAbsolute(system) || !isAbsolute(binary) || !/\.exe$/i.test(binary))
    throw Error('Expected an absolute browser test executable.');
  const quote = (arg: string) =>
    '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
  return {
    cwd: system,
    file: join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launch],
    env: {
      HL_TEST_BINARY: binary,
      HL_TEST_ARGUMENTS: args.map(quote).join(' '),
      HL_TEST_DIRECTORY: cwd,
    },
  };
}
