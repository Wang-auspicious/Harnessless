/**
 * End-to-End Deployed Runtime Verification Gate (Track 6).
 *
 * Enforces the engineering rule:
 *   Verification NEVER terminates at code review or static analysis alone.
 *   It reads `test.md` from an OpenSpec change package, runs the Pre-Flight
 *   State Consistency Check first, executes the real deploy/boot command and
 *   live runnable task probes, and emits structured feedback packets when a
 *   probe fails so the orchestrator can route repairs back to the task tree.
 */

import {spawn} from 'node:child_process';
import {
  checkOpenSpecConsistency,
  type OpenSpecConsistencyReport,
} from '../core/openspec-manager.ts';

export interface RuntimeProbeResult {
  readonly phase: 'setup' | 'deploy' | 'probe';
  readonly command: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdoutTail: string;
  readonly stderrTail: string;
  readonly passed: boolean;
}

export interface VerificationFeedbackPacket {
  readonly changeId: string;
  readonly failedPhase: 'preflight' | 'setup' | 'deploy' | 'probe';
  readonly command?: string;
  readonly summary: string;
  readonly diagnostics: string;
  readonly suggestedRetryTaskIds: readonly string[];
}

export interface DeployedVerificationReport {
  readonly changeId: string;
  readonly ok: boolean;
  readonly preflight: OpenSpecConsistencyReport;
  readonly results: readonly RuntimeProbeResult[];
  readonly feedback: VerificationFeedbackPacket | null;
  readonly verifiedAt: string;
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<Omit<RuntimeProbeResult, 'phase'>> {
  const started = Date.now();
  return new Promise(resolve => {
    const isWin = process.platform === 'win32';
    const child = spawn(
      isWin ? 'powershell.exe' : '/bin/sh',
      isWin ? ['-NoProfile', '-Command', command] : ['-lc', command],
      {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
      },
    );
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const appendCap = (buf: string, chunk: Buffer): string => {
      const next = buf + chunk.toString('utf8');
      return next.length > 8000 ? next.slice(-8000) : next;
    };

    child.stdout?.on('data', chunk => {
      stdout = appendCap(stdout, chunk as Buffer);
    });
    child.stderr?.on('data', chunk => {
      stderr = appendCap(stderr, chunk as Buffer);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore kill error
      }
    }, timeoutMs);

    child.on('close', code => {
      clearTimeout(timer);
      const exitCode = typeof code === 'number' ? code : 1;
      resolve({
        command,
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        stdoutTail: stdout.trim().slice(-2000),
        stderrTail: stderr.trim().slice(-2000),
        passed: !timedOut && exitCode === 0,
      });
    });

    child.on('error', err => {
      clearTimeout(timer);
      resolve({
        command,
        exitCode: 1,
        timedOut,
        durationMs: Date.now() - started,
        stdoutTail: stdout.trim().slice(-2000),
        stderrTail: String(err),
        passed: false,
      });
    });
  });
}

export async function runDeployedRuntimeVerification(options: {
  readonly changeDir: string;
  readonly workDir: string;
  readonly timeoutMs?: number;
}): Promise<DeployedVerificationReport> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const preflight = checkOpenSpecConsistency(options.changeDir);
  const unfinishedTaskIds = preflight.taskTree
    .filter(t => !t.done)
    .map(t => t.id);

  if (!preflight.ok || !preflight.testPlan) {
    return {
      changeId: preflight.changeId,
      ok: false,
      preflight,
      results: [],
      feedback: {
        changeId: preflight.changeId,
        failedPhase: 'preflight',
        summary: `Pre-flight OpenSpec consistency check failed (${preflight.issues.length} issues).`,
        diagnostics: preflight.issues
          .map(i => `[${i.severity}] ${i.file}: ${i.message}`)
          .join('\n'),
        suggestedRetryTaskIds: unfinishedTaskIds,
      },
      verifiedAt: new Date().toISOString(),
    };
  }

  const plan = preflight.testPlan;
  const queue: Array<{phase: 'setup' | 'deploy' | 'probe'; command: string}> =
    [];
  for (const cmd of plan.setupCommands) {
    queue.push({phase: 'setup', command: cmd});
  }
  if (plan.deployCommand) {
    queue.push({phase: 'deploy', command: plan.deployCommand});
  }
  for (const cmd of plan.probeCommands) {
    queue.push({phase: 'probe', command: cmd});
  }

  const results: RuntimeProbeResult[] = [];
  for (const step of queue) {
    const res = await runShellCommand(step.command, options.workDir, timeoutMs);
    const full: RuntimeProbeResult = {phase: step.phase, ...res};
    results.push(full);
    if (!full.passed) {
      return {
        changeId: preflight.changeId,
        ok: false,
        preflight,
        results,
        feedback: {
          changeId: preflight.changeId,
          failedPhase: step.phase,
          command: step.command,
          summary: `Deployed runtime verification failed during ${step.phase} (exit=${full.exitCode}, timedOut=${full.timedOut}).`,
          diagnostics: [full.stderrTail, full.stdoutTail]
            .filter(Boolean)
            .join('\n---\n'),
          suggestedRetryTaskIds:
            unfinishedTaskIds.length > 0
              ? unfinishedTaskIds
              : preflight.taskTree.slice(-1).map(t => t.id),
        },
        verifiedAt: new Date().toISOString(),
      };
    }
  }

  return {
    changeId: preflight.changeId,
    ok: results.length > 0 && results.every(r => r.passed),
    preflight,
    results,
    feedback: null,
    verifiedAt: new Date().toISOString(),
  };
}
