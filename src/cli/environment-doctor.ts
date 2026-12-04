import {existsSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  pruneStaleIndexLock,
  resolveDotGitDir,
} from '../main/git/worktree-mutation-tracker.ts';
import {
  classifySqliteError,
  closeHardenedDatabase,
  openHardenedDatabase,
} from '../main/persistence/sqlite-hardening.ts';
import {discoverLocalClis} from '../main/providers/local-cli-discovery.ts';

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheckItem {
  readonly id: string;
  readonly label: string;
  readonly status: DoctorCheckStatus;
  readonly detail: string;
  readonly remediation?: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly checkedAt: string;
  readonly platform: string;
  readonly nodeVersion: string;
  readonly summary: {
    readonly pass: number;
    readonly warn: number;
    readonly fail: number;
  };
  readonly checks: readonly DoctorCheckItem[];
}

export interface EnvironmentDoctorOptions {
  readonly workspacePath?: string;
  readonly dbPath?: string;
  readonly apiUrl?: string;
  readonly apiToken?: string;
  readonly pruneStaleGitLock?: boolean;
  readonly skipCliProbe?: boolean;
}

function checkNodeRuntime(): DoctorCheckItem {
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  if (major < 24) {
    return {
      id: 'node-runtime',
      label: 'Node.js runtime',
      status: 'fail',
      detail: `Detected Node ${process.version}; Harnessless requires Node >= 24 (for node:sqlite and strip-types).`,
      remediation: 'Upgrade Node.js to v24 or newer.',
    };
  }
  return {
    id: 'node-runtime',
    label: 'Node.js runtime',
    status: 'pass',
    detail: `Node ${process.version} on ${process.platform}/${process.arch}.`,
  };
}

function checkWorkspaceAndGit(
  workspacePath: string,
  pruneStaleGitLock: boolean,
): DoctorCheckItem {
  const resolved = resolve(workspacePath);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    return {
      id: 'git-workspace',
      label: 'Workspace & Git lock health',
      status: 'fail',
      detail: `Workspace directory does not exist: ${resolved}`,
      remediation: 'Pass an existing directory via --workspace <dir>.',
    };
  }

  const dotGitDir = resolveDotGitDir(resolved);
  if (!dotGitDir) {
    return {
      id: 'git-workspace',
      label: 'Workspace & Git lock health',
      status: 'pass',
      detail: `Non-Git folder workspace ready: ${resolved}`,
    };
  }

  const indexLockPath = join(dotGitDir, 'index.lock');
  if (!existsSync(indexLockPath)) {
    return {
      id: 'git-workspace',
      label: 'Workspace & Git lock health',
      status: 'pass',
      detail: `Git workspace healthy (${dotGitDir}); no index.lock present.`,
    };
  }

  const ageMs = Math.max(0, Date.now() - statSync(indexLockPath).mtimeMs);
  if (pruneStaleGitLock) {
    const pruned = pruneStaleIndexLock(resolved, {staleThresholdMs: 15_000});
    if (pruned.removed) {
      return {
        id: 'git-workspace',
        label: 'Workspace & Git lock health',
        status: 'pass',
        detail: `Removed stale .git/index.lock (age ${Math.round(ageMs / 1000)}s) at ${pruned.lockPath}.`,
      };
    }
    return {
      id: 'git-workspace',
      label: 'Workspace & Git lock health',
      status: 'warn',
      detail: `Kept .git/index.lock (${pruned.reason}, age ${Math.round(ageMs / 1000)}s).`,
      remediation:
        'Wait for the active Git operation to finish or re-run once the lock ages past 15s.',
    };
  }

  return {
    id: 'git-workspace',
    label: 'Workspace & Git lock health',
    status: ageMs >= 15_000 ? 'warn' : 'pass',
    detail:
      ageMs >= 15_000
        ? `Stale .git/index.lock detected (${Math.round(ageMs / 1000)}s old) at ${indexLockPath}.`
        : `Fresh .git/index.lock (${Math.round(ageMs / 1000)}s old) at ${indexLockPath}; active Git command likely running.`,
    ...(ageMs >= 15_000
      ? {
          remediation:
            'Re-run with --prune-stale-git-lock after verifying no Git process is running.',
        }
      : {}),
  };
}

function checkSqliteHealth(dbPath: string): DoctorCheckItem {
  const resolved = resolve(dbPath);
  if (!existsSync(resolved)) {
    return {
      id: 'sqlite-store',
      label: 'SQLite store & WAL health',
      status: 'fail',
      detail: `Database file not found: ${resolved}`,
      remediation: 'Verify --db path or start Harnessless to initialize it.',
    };
  }

  try {
    const db = openHardenedDatabase(resolved, {timeoutMs: 3_000});
    try {
      const journalRow = db.prepare('PRAGMA journal_mode').get() as
        {journal_mode?: string} | undefined;
      const quickRow = db.prepare('PRAGMA quick_check(1)').get() as
        {quick_check?: string} | undefined;
      const journal = String(journalRow?.journal_mode ?? 'unknown');
      const quick = String(quickRow?.quick_check ?? 'unknown');
      const walPath = `${resolved}-wal`;
      const walBytes = existsSync(walPath) ? statSync(walPath).size : 0;

      if (quick.toLowerCase() !== 'ok') {
        return {
          id: 'sqlite-store',
          label: 'SQLite store & WAL health',
          status: 'fail',
          detail: `PRAGMA quick_check reported: ${quick}`,
          remediation:
            'Back up the SQLite file and rebuild from a clean export or backup.',
        };
      }

      const walMb = walBytes / (1024 * 1024);
      if (walMb > 64) {
        return {
          id: 'sqlite-store',
          label: 'SQLite store & WAL health',
          status: 'warn',
          detail: `SQLite quick_check=ok (journal=${journal}), but WAL is large (${walMb.toFixed(1)} MB).`,
          remediation: 'Stop active readers/writers so WAL can checkpoint.',
        };
      }

      return {
        id: 'sqlite-store',
        label: 'SQLite store & WAL health',
        status: 'pass',
        detail: `SQLite quick_check=ok, journal_mode=${journal}, wal=${walBytes} bytes.`,
      };
    } finally {
      closeHardenedDatabase(db, {dbPath: resolved, readOnly: true});
    }
  } catch (error) {
    const kind = classifySqliteError(error);
    const msg = error instanceof Error ? error.message : String(error);
    return {
      id: 'sqlite-store',
      label: 'SQLite store & WAL health',
      status: 'fail',
      detail: `SQLite open/check failed (${kind}): ${msg}`,
      remediation:
        kind === 'contended'
          ? 'Close conflicting writers or retry after active writes complete.'
          : 'Inspect filesystem permissions and database file integrity.',
    };
  }
}

async function checkDaemonHealth(
  apiUrl: string,
  apiToken: string,
): Promise<DoctorCheckItem> {
  const endpoint = `${apiUrl.replace(/\/+$/, '')}/api/v4/orchestration/status`;
  try {
    const res = await fetch(endpoint, {
      headers: apiToken ? {Authorization: `Bearer ${apiToken}`} : {},
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) {
      return {
        id: 'daemon-runtime',
        label: 'Daemon HTTP & event-loop health',
        status: 'fail',
        detail: `Daemon returned HTTP ${res.status} from /api/v4/orchestration/status.`,
        remediation: 'Verify --api-url and --token match the running daemon.',
      };
    }
    const payload = (await res.json()) as {
      readonly eventLoop?: {
        readonly active?: boolean;
        readonly stallCount?: number;
        readonly hangCount?: number;
        readonly maxLagMs?: number;
      };
    };
    const el = payload.eventLoop;
    const hangCount = el?.hangCount ?? 0;
    const stallCount = el?.stallCount ?? 0;
    const maxLagMs = el?.maxLagMs ?? 0;
    return {
      id: 'daemon-runtime',
      label: 'Daemon HTTP & event-loop health',
      status: hangCount > 0 ? 'warn' : 'pass',
      detail: `Daemon reachable; eventLoop active=${Boolean(el?.active)}, stalls=${stallCount}, hangs=${hangCount}, maxLagMs=${maxLagMs}.`,
      ...(hangCount > 0
        ? {
            remediation:
              'Inspect recent eventLoop samples in /api/v4/orchestration/status for blocking synchronous calls.',
          }
        : {}),
    };
  } catch (error) {
    return {
      id: 'daemon-runtime',
      label: 'Daemon HTTP & event-loop health',
      status: 'fail',
      detail: `Unable to reach ${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
      remediation: 'Start Harnessless or verify the API port.',
    };
  }
}

function checkNativeClis(): DoctorCheckItem {
  const registry = discoverLocalClis();
  const ready = registry.clis.filter(c => c.available);
  if (ready.length === 0) {
    return {
      id: 'native-clis',
      label: 'Local native CLI engines',
      status: 'warn',
      detail:
        'No local coding CLIs detected (pi, codex, claude, gemini, opencode, agy).',
      remediation: 'Install at least one supported native CLI on PATH.',
    };
  }
  return {
    id: 'native-clis',
    label: 'Local native CLI engines',
    status: 'pass',
    detail: `Detected ${ready.length} CLI(s): ${ready.map(c => c.id).join(', ')}.`,
  };
}

export async function runEnvironmentDoctor(
  options: EnvironmentDoctorOptions = {},
): Promise<DoctorReport> {
  const checks: DoctorCheckItem[] = [checkNodeRuntime()];

  if (options.workspacePath) {
    checks.push(
      checkWorkspaceAndGit(
        options.workspacePath,
        Boolean(options.pruneStaleGitLock),
      ),
    );
  }

  if (options.dbPath) {
    checks.push(checkSqliteHealth(options.dbPath));
  }

  if (options.apiUrl) {
    checks.push(
      await checkDaemonHealth(options.apiUrl, options.apiToken ?? ''),
    );
  }

  if (!options.skipCliProbe) {
    checks.push(checkNativeClis());
  }

  const summary = {
    pass: checks.filter(c => c.status === 'pass').length,
    warn: checks.filter(c => c.status === 'warn').length,
    fail: checks.filter(c => c.status === 'fail').length,
  };

  return {
    ok: summary.fail === 0,
    checkedAt: new Date().toISOString(),
    platform: `${process.platform}/${process.arch}`,
    nodeVersion: process.version,
    summary,
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = [
    `Harnessless Doctor (${report.platform}, ${report.nodeVersion})`,
    `Status: ${report.ok ? 'HEALTHY' : 'ISSUES FOUND'} (${report.summary.pass} pass, ${report.summary.warn} warn, ${report.summary.fail} fail)`,
    '',
  ];
  for (const item of report.checks) {
    const tag =
      item.status === 'pass'
        ? '[PASS]'
        : item.status === 'warn'
          ? '[WARN]'
          : '[FAIL]';
    lines.push(`${tag} ${item.label}: ${item.detail}`);
    if (item.remediation) {
      lines.push(`       Fix: ${item.remediation}`);
    }
  }
  return lines.join('\n');
}
