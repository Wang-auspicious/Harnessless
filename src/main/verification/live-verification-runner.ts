/**
 * Phase 3 Write-Isolated Live Verification & 30-Second Visual Evidence Bundle.
 *
 * Enforces:
 * 1. Builder Write-Isolation Guard (builders cannot tamper with frozen test.md or verify/).
 * 2. Real deployed runtime execution (no static code-review-only sign-off).
 * 3. Targeted P0/P1 audit (Security, Data Integrity, Cost/Loop) + Risk Score (0-100).
 * 4. Anti-Factory-Trap Zero Built-but-Held Gate + self-contained HTML/JSON evidence bundle.
 */

import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {basename, join} from 'node:path';
import {
  evaluateVerificationEvidenceForCompletion,
  type VerificationGateDecision,
} from '../orchestration/wip-governor.ts';
import {runConsistencyGate} from '../spec-workflow/doc-consistency-gate.ts';
import {
  type DeployedVerificationReport,
  type RuntimeProbeResult,
} from './e2e-runtime-verifier.ts';
import {
  evaluateVerificationRubric,
  scanDeterministicHygieneRules,
  type BlindChecklistEvaluationItem,
  type VerificationRubricReport,
} from './verification-rubric.ts';
import {scopesOverlap} from '../core/glob-scope.ts';

export interface WriteIsolationResult {
  readonly ok: boolean;
  readonly code: 'PASS' | 'WRITE_ISOLATION_VIOLATION';
  readonly changedFiles: readonly string[];
  readonly violatedFiles: readonly string[];
  readonly summary: string;
}

export interface TargetedAuditFinding {
  readonly severity: 'P0' | 'P1';
  readonly category: 'security' | 'data' | 'cost';
  readonly file: string;
  readonly summary: string;
}

export interface RiskAuditReport {
  readonly riskScore: number;
  readonly riskTier: 'low' | 'medium' | 'high';
  readonly findings: readonly TargetedAuditFinding[];
}

export interface LiveVerificationBundle {
  readonly changeId: string;
  readonly ok: boolean;
  readonly writeIsolation: WriteIsolationResult;
  readonly runtime: DeployedVerificationReport | null;
  readonly riskAudit: RiskAuditReport;
  readonly rubric: VerificationRubricReport;
  readonly completionGate: VerificationGateDecision;
  readonly htmlReportPath: string | null;
  readonly jsonReportPath: string | null;
  readonly verifiedAt: string;
}

const DEFAULT_FROZEN_PATTERNS = [
  /^docs\/changes\/[^/]+\/test\.md$/i,
  /^verify\//i,
];

function normalizeRel(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

export function verifyWriteIsolation(input: {
  readonly workDir: string;
  readonly baseRef?: string;
  readonly frozenPaths?: readonly string[];
  readonly allowSpecAmendment?: boolean;
}): WriteIsolationResult {
  const changed = new Set<string>();
  const runGit = (args: string[]): string => {
    try {
      return execFileSync('git', args, {
        cwd: input.workDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return '';
    }
  };

  if (input.baseRef) {
    for (const line of runGit([
      'diff',
      '--name-only',
      `${input.baseRef}..HEAD`,
    ]).split(/\r?\n/)) {
      if (line.trim()) changed.add(normalizeRel(line));
    }
  }
  for (const line of runGit(['status', '--porcelain']).split(/\r?\n/)) {
    const file = line.slice(3).trim();
    if (file) changed.add(normalizeRel(file));
  }

  const changedFiles = [...changed].sort();
  if (input.allowSpecAmendment) {
    return {
      ok: true,
      code: 'PASS',
      changedFiles,
      violatedFiles: [],
      summary: `Write-isolation bypassed via explicit spec amendment (${changedFiles.length} changed files).`,
    };
  }

  const explicitFrozen = new Set(
    (input.frozenPaths ?? []).map(p => normalizeRel(p).toLowerCase()),
  );
  const violatedFiles = changedFiles.filter(file => {
    const lower = file.toLowerCase();
    if (explicitFrozen.has(lower)) return true;
    return DEFAULT_FROZEN_PATTERNS.some(re => re.test(file));
  });

  if (violatedFiles.length > 0) {
    return {
      ok: false,
      code: 'WRITE_ISOLATION_VIOLATION',
      changedFiles,
      violatedFiles,
      summary: `Builder modified frozen verification files without amendment: ${violatedFiles.join(', ')}`,
    };
  }

  return {
    ok: true,
    code: 'PASS',
    changedFiles,
    violatedFiles: [],
    summary: `Write-isolation PASS (${changedFiles.length} changed files checked, 0 frozen test files touched).`,
  };
}

export function runTargetedP0P1Audit(input: {
  readonly changedFiles: readonly string[];
  readonly diffText: string;
}): RiskAuditReport {
  const findings: TargetedAuditFinding[] = [];
  const addedLines = input.diffText
    .split(/\r?\n/)
    .filter(l => l.startsWith('+') && !l.startsWith('+++'))
    .map(l => l.slice(1));
  const joined = addedLines.join('\n');

  if (
    /\b(?:sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----)/.test(
      joined,
    )
  ) {
    findings.push({
      severity: 'P0',
      category: 'security',
      file: input.changedFiles[0] ?? 'diff',
      summary:
        'Potential hardcoded secret or private key detected in added diff.',
    });
  }
  if (/\b(?:eval|new Function)\s*\(/.test(joined)) {
    findings.push({
      severity: 'P1',
      category: 'security',
      file: input.changedFiles[0] ?? 'diff',
      summary: 'Dynamic code execution (eval / new Function) added in diff.',
    });
  }
  if (
    /\bDROP\s+TABLE\b/i.test(joined) ||
    /\bDELETE\s+FROM\s+[a-zA-Z0-9_]+\s*;/i.test(joined)
  ) {
    findings.push({
      severity: 'P0',
      category: 'data',
      file: input.changedFiles[0] ?? 'diff',
      summary:
        'Destructive SQL statement without scoped WHERE clause detected.',
    });
  }
  if (
    /while\s*\(\s*true\s*\)\s*\{[^}]{0,120}\}/i.test(joined) &&
    !/break|return|await/.test(joined)
  ) {
    findings.push({
      severity: 'P1',
      category: 'cost',
      file: input.changedFiles[0] ?? 'diff',
      summary: 'Potentially unbounded tight while(true) loop detected.',
    });
  }

  const p0 = findings.filter(f => f.severity === 'P0').length;
  const p1 = findings.filter(f => f.severity === 'P1').length;
  const baseScopeScore = Math.min(25, input.changedFiles.length * 3);
  const riskScore = Math.min(100, baseScopeScore + p0 * 40 + p1 * 18);
  const riskTier: RiskAuditReport['riskTier'] =
    riskScore >= 65 ? 'high' : riskScore >= 30 ? 'medium' : 'low';

  return {riskScore, riskTier, findings};
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderVerificationHtmlReport(
  bundle: Omit<LiveVerificationBundle, 'htmlReportPath' | 'jsonReportPath'>,
  screenshots?: readonly {
    readonly label: string;
    readonly dataUriOrPath: string;
  }[],
): string {
  const statusColor = bundle.ok ? '#15803d' : '#b91c1c';
  const statusLabel = bundle.ok ? 'PASS · VERIFIED' : 'BLOCKED · FAILED';
  const probeRows = (bundle.runtime?.results ?? [])
    .map(
      r => `<tr>
        <td><code>${escapeHtml(r.phase)}</code></td>
        <td><code>${escapeHtml(r.command)}</code></td>
        <td style="color:${r.passed ? '#15803d' : '#b91c1c'};font-weight:600">${r.passed ? 'PASS' : 'FAIL'} (exit ${r.exitCode})</td>
        <td>${r.durationMs} ms</td>
        <td><pre>${escapeHtml((r.stdoutTail || r.stderrTail || '—').slice(-400))}</pre></td>
      </tr>`,
    )
    .join('\n');

  const auditRows =
    bundle.riskAudit.findings.length > 0
      ? bundle.riskAudit.findings
          .map(
            f =>
              `<tr><td><strong>${f.severity}</strong></td><td>${escapeHtml(f.category)}</td><td><code>${escapeHtml(f.file)}</code></td><td>${escapeHtml(f.summary)}</td></tr>`,
          )
          .join('\n')
      : '<tr><td colspan="4" style="color:#15803d">0 P0/P1 findings detected.</td></tr>';

  const rubricHardGateRows = bundle.rubric.hardGates
    .map(
      g =>
        `<tr><td><code>${escapeHtml(g.gateId)}</code></td><td>${escapeHtml(g.title)}</td><td style="color:${g.passed ? '#15803d' : '#b91c1c'};font-weight:700">${g.passed ? 'PASS' : 'FAIL'}</td><td>${escapeHtml(g.evidence)}</td></tr>`,
    )
    .join('\n');

  const rubricDimRows = bundle.rubric.dimensions
    .map(
      d =>
        `<tr><td><strong>${escapeHtml(d.dimensionId)}</strong></td><td>${escapeHtml(d.title)}</td><td><strong>${d.earnedPoints} / ${d.maxPoints}</strong></td><td><code>${escapeHtml(d.formula)}</code></td><td>${escapeHtml(d.details)}</td></tr>`,
    )
    .join('\n');

  const deductionRows =
    bundle.rubric.deductions.length > 0
      ? bundle.rubric.deductions
          .map(
            d =>
              `<tr><td><code>${escapeHtml(d.ruleId)}</code></td><td>${escapeHtml(d.dimensionId)}</td><td><strong>${d.severity}</strong></td><td style="color:#b91c1c;font-weight:600">-${d.penalty}</td><td><code>${escapeHtml(d.file ? `${d.file}${d.line ? `:${d.line}` : ''}` : '—')}</code></td><td>${escapeHtml(d.evidence)}</td></tr>`,
          )
          .join('\n')
      : '<tr><td colspan="6" style="color:#15803d">0 deductions recorded.</td></tr>';

  const blindChecklistRows =
    bundle.rubric.blindChecklistEvaluated.length > 0
      ? bundle.rubric.blindChecklistEvaluated
          .map(
            c =>
              `<tr><td><code>${escapeHtml(c.id)}</code></td><td style="color:${(c.awardedPoints ?? 0) > 0 ? '#15803d' : '#b91c1c'};font-weight:600">${(c.awardedPoints ?? 0) > 0 ? `PASS (+${c.awardedPoints})` : `FAIL (0${c.rejectionReason ? ` · ${escapeHtml(c.rejectionReason)}` : ''})`}</td><td>${escapeHtml(c.evidence || '—')}</td></tr>`,
          )
          .join('\n')
      : '<tr><td colspan="3" style="color:#6b7280">Zero-history blind checklist not supplied (0/10 awarded; never guessed).</td></tr>';

  const shotBlocks = (screenshots ?? [])
    .map(
      s =>
        `<figure style="margin:0"><img src="${escapeHtml(s.dataUriOrPath)}" alt="${escapeHtml(s.label)}" style="width:100%;border:1px solid #d1d5db;border-radius:8px" /><figcaption style="margin-top:6px;font-size:12px;color:#4b5563">${escapeHtml(s.label)}</figcaption></figure>`,
    )
    .join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Harnessless Live Verification Report — ${escapeHtml(bundle.changeId)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; margin: 24px auto; max-width: 1120px; color: #111827; background: #f9fafb; padding: 0 16px; }
  .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 20px; margin-bottom: 18px; box-shadow: 0 1px 2px rgba(0,0,0,0.03); }
  .badge { display: inline-block; padding: 4px 12px; border-radius: 999px; color: #fff; font-weight: 700; font-size: 13px; background: ${statusColor}; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin-top: 14px; }
  .metric { background: #f3f4f6; border-radius: 8px; padding: 12px; }
  .metric small { display: block; color: #6b7280; font-size: 12px; }
  .metric strong { font-size: 18px; }
  .formula { margin-top: 12px; padding: 10px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; color: #0f172a; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
  th { background: #f9fafb; color: #374151; font-weight: 600; }
  pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-size: 12px; background: #111827; color: #e5e7eb; padding: 8px; border-radius: 6px; max-height: 160px; overflow: auto; }
  .shots { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; }
</style>
</head>
<body>
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <div>
        <h1 style="margin:0;font-size:22px">Live Verification Evidence · <code>${escapeHtml(bundle.changeId)}</code></h1>
        <p style="margin:6px 0 0;color:#6b7280;font-size:13px">Rubric <code>${escapeHtml(bundle.rubric.rubricVersion)}</code> · Verified at ${escapeHtml(bundle.verifiedAt)}</p>
      </div>
      <span class="badge">${statusLabel} · Grade ${bundle.rubric.grade} (${bundle.rubric.totalScore}/100)</span>
    </div>
    <div class="grid">
      <div class="metric"><small>Rubric Quality Score</small><strong>${bundle.rubric.totalScore} / 100 (Grade ${bundle.rubric.grade})</strong></div>
      <div class="metric"><small>Derived Risk Score</small><strong>${bundle.rubric.riskScore} / 100 (${bundle.riskAudit.riskTier})</strong></div>
      <div class="metric"><small>Write Isolation</small><strong>${escapeHtml(bundle.writeIsolation.code)}</strong></div>
      <div class="metric"><small>Probes Passed</small><strong>${(bundle.runtime?.results ?? []).filter(r => r.passed).length} / ${(bundle.runtime?.results ?? []).length}</strong></div>
      <div class="metric"><small>Completion Gate</small><strong>${bundle.completionGate.allowed ? 'ALLOWED' : 'BLOCKED'}</strong></div>
    </div>
    <div class="formula">${escapeHtml(bundle.rubric.arithmeticFormula)}</div>
  </div>
  <div class="card">
    <h2 style="margin-top:0;font-size:16px">1. Deterministic Scoring Rubric Breakdown</h2>
    <h3 style="margin:12px 0 6px;font-size:14px">Hard Binary Gates</h3>
    <table>
      <thead><tr><th>Gate</th><th>Requirement</th><th>Status</th><th>Evidence</th></tr></thead>
      <tbody>${rubricHardGateRows}</tbody>
    </table>
    <h3 style="margin:16px 0 6px;font-size:14px">Weighted Dimensions (Sum = 100 pts)</h3>
    <table>
      <thead><tr><th>ID</th><th>Dimension</th><th>Points</th><th>Deterministic Formula</th><th>Details</th></tr></thead>
      <tbody>${rubricDimRows}</tbody>
    </table>
    <h3 style="margin:16px 0 6px;font-size:14px">Evidenced Deductions</h3>
    <table>
      <thead><tr><th>Rule</th><th>Dim</th><th>Severity</th><th>Penalty</th><th>Location</th><th>Evidence</th></tr></thead>
      <tbody>${deductionRows}</tbody>
    </table>
    <h3 style="margin:16px 0 6px;font-size:14px">Structured Blind Audit Checklist (D5 · No Free-Form LLM Score)</h3>
    <table>
      <thead><tr><th>Item</th><th>Award</th><th>Cited Evidence</th></tr></thead>
      <tbody>${blindChecklistRows}</tbody>
    </table>
  </div>
  <div class="card">
    <h2 style="margin-top:0;font-size:16px">2. Runtime Execution Probes</h2>
    <table>
      <thead><tr><th>Phase</th><th>Command</th><th>Result</th><th>Latency</th><th>Output Tail</th></tr></thead>
      <tbody>${probeRows || '<tr><td colspan="5">No runtime probes executed.</td></tr>'}</tbody>
    </table>
  </div>
  <div class="card">
    <h2 style="margin-top:0;font-size:16px">3. Targeted P0/P1 Audit (Security / Data / Cost)</h2>
    <table>
      <thead><tr><th>Severity</th><th>Category</th><th>File</th><th>Finding</th></tr></thead>
      <tbody>${auditRows}</tbody>
    </table>
  </div>
  ${shotBlocks ? `<div class="card"><h2 style="margin-top:0;font-size:16px">4. Visual Proof</h2><div class="shots">${shotBlocks}</div></div>` : ''}
</body>
</html>`;
}

function extractRunnableCommandsFromTestMd(testMd: string): Array<{
  readonly phase: 'setup' | 'deploy' | 'probe';
  readonly command: string;
}> {
  const out: Array<{phase: 'setup' | 'deploy' | 'probe'; command: string}> = [];
  let section = '';
  let inFence = false;
  let fencePhase: 'setup' | 'deploy' | 'probe' = 'probe';

  const classifySection = (sec: string): 'setup' | 'deploy' | 'probe' => {
    if (sec.includes('deploy') || sec.includes('部署')) return 'deploy';
    if (sec.includes('setup') || sec.includes('环境')) return 'setup';
    return 'probe';
  };

  for (const rawLine of testMd.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      if (!inFence) {
        inFence = true;
        fencePhase = classifySection(section);
      } else {
        inFence = false;
      }
      continue;
    }
    if (inFence) {
      if (trimmed && !trimmed.startsWith('#')) {
        out.push({phase: fencePhase, command: trimmed});
      }
      continue;
    }
    if (trimmed.startsWith('## ')) {
      section = trimmed.slice(3).trim().toLowerCase();
      continue;
    }
    const kv =
      /^(?:-\s+)?(setup_cmd|deploy_cmd|probe_cmd|run_cmd):\s*`?([^`]+)`?$/i.exec(
        trimmed,
      );
    if (kv) {
      const k = kv[1]!.toLowerCase();
      const phase =
        k === 'setup_cmd' ? 'setup' : k === 'deploy_cmd' ? 'deploy' : 'probe';
      out.push({phase, command: kv[2]!.trim()});
      continue;
    }
    const bulletCmd = /^-\s+`([^`]+)`/.exec(trimmed);
    if (bulletCmd?.[1]) {
      out.push({phase: classifySection(section), command: bulletCmd[1].trim()});
    }
  }
  return out;
}

function execShellProbe(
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
      {cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env},
    );
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const cap = (s: string, buf: Buffer) => {
      const next = s + buf.toString('utf8');
      return next.length > 8000 ? next.slice(-8000) : next;
    };
    child.stdout?.on('data', c => {
      stdout = cap(stdout, c as Buffer);
    });
    child.stderr?.on('data', c => {
      stderr = cap(stderr, c as Buffer);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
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

export async function runWriteIsolatedLiveVerification(input: {
  readonly changeDir: string;
  readonly workDir: string;
  readonly baseRef?: string;
  readonly frozenPaths?: readonly string[];
  readonly allowSpecAmendment?: boolean;
  readonly allowedFileScope?: readonly string[];
  readonly blindChecklist?: readonly BlindChecklistEvaluationItem[] | null;
  readonly timeoutMs?: number;
  readonly reportDir?: string;
  readonly screenshots?: readonly {
    readonly label: string;
    readonly dataUriOrPath: string;
  }[];
}): Promise<LiveVerificationBundle> {
  const verifiedAt = new Date().toISOString();
  const changeId = basename(input.changeDir);
  const writeIsolation = verifyWriteIsolation({
    workDir: input.workDir,
    baseRef: input.baseRef,
    frozenPaths: input.frozenPaths,
    allowSpecAmendment: input.allowSpecAmendment,
  });

  let diffText = '';
  try {
    diffText = execFileSync(
      'git',
      input.baseRef ? ['diff', `${input.baseRef}..HEAD`] : ['diff'],
      {cwd: input.workDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']},
    );
  } catch {
    diffText = '';
  }

  const riskAudit = runTargetedP0P1Audit({
    changedFiles: writeIsolation.changedFiles,
    diffText,
  });

  let runtime: DeployedVerificationReport | null = null;
  if (writeIsolation.ok) {
    const gate = runConsistencyGate(input.changeDir);
    const testMdPath = join(input.changeDir, 'test.md');
    const commands = existsSync(testMdPath)
      ? extractRunnableCommandsFromTestMd(readFileSync(testMdPath, 'utf8'))
      : [];
    const results: RuntimeProbeResult[] = [];
    let failedStep: RuntimeProbeResult | null = null;
    if (gate.ok && commands.length > 0) {
      const timeoutMs = input.timeoutMs ?? 120_000;
      for (const step of commands) {
        const res = await execShellProbe(
          step.command,
          input.workDir,
          timeoutMs,
        );
        const full: RuntimeProbeResult = {phase: step.phase, ...res};
        results.push(full);
        if (!full.passed) {
          failedStep = full;
          break;
        }
      }
    }
    const ok = gate.ok && commands.length > 0 && failedStep === null;
    runtime = {
      changeId,
      ok,
      preflight: {
        changeId,
        changeDir: input.changeDir,
        ok: gate.ok,
        checkedAt: verifiedAt,
        documents: [],
        taskTree: [],
        testPlan: null,
        issues: gate.issues.map(i => ({
          severity: i.severity,
          code: i.code,
          file: i.file,
          message: i.message,
        })),
      },
      results,
      feedback: ok
        ? null
        : {
            changeId,
            failedPhase: !gate.ok
              ? 'preflight'
              : (failedStep?.phase ?? 'probe'),
            command: failedStep?.command,
            summary: !gate.ok
              ? gate.summary
              : failedStep
                ? `Probe failed (exit=${failedStep.exitCode})`
                : 'No executable setup/deploy/probe commands found in test.md',
            diagnostics: failedStep
              ? [failedStep.stderrTail, failedStep.stdoutTail]
                  .filter(Boolean)
                  .join('\n---\n')
              : gate.issues.map(i => `${i.file}: ${i.message}`).join('\n'),
            suggestedRetryTaskIds: gate.pausedScope?.affectedTaskIds ?? [],
          },
      verifiedAt,
    };
  }

  const results = runtime?.results ?? [];
  const passedProbes = results.filter(r => r.passed && r.exitCode === 0).length;
  const allProbesExitedZero =
    results.length > 0 && passedProbes === results.length;

  const specMdPath = join(input.changeDir, 'spec.md');
  const tasksMdPath = join(input.changeDir, 'tasks.md');
  const specText = existsSync(specMdPath)
    ? readFileSync(specMdPath, 'utf8')
    : '';
  const tasksText = existsSync(tasksMdPath)
    ? readFileSync(tasksMdPath, 'utf8')
    : '';
  const reqIds = [...new Set(specText.match(/\bREQ-[A-Z0-9-]+\b/g) ?? [])];
  const coveredReqCount = reqIds.filter(
    id => tasksText.includes(id) && allProbesExitedZero,
  ).length;

  const staticFindings = scanDeterministicHygieneRules({
    changedFiles: writeIsolation.changedFiles,
    diffText,
  });
  const allowedScope = (input.allowedFileScope ?? [])
    .map(normalizeRel)
    .filter(Boolean);
  const outOfScopeFiles =
    allowedScope.length > 0
      ? writeIsolation.changedFiles.filter(
          f => !scopesOverlap([f], allowedScope) && !allowedScope.includes(f),
        )
      : [];

  const consistencyIssues = runtime?.preflight.issues ?? [];
  const consistencyErrorCount = consistencyIssues.filter(
    i => i.severity === 'error',
  ).length;
  const rubric = evaluateVerificationRubric({
    writeIsolationPassed: writeIsolation.ok,
    writeIsolationSummary: writeIsolation.summary,
    totalProbes: results.length,
    passedProbes,
    failedProbeCommands: results.filter(r => !r.passed).map(r => r.command),
    consistencyPassed: runtime ? runtime.preflight.ok : false,
    consistencyErrorCount,
    totalReqCount: reqIds.length,
    coveredReqCount,
    staticFindings,
    outOfScopeFiles,
    regressionPassed: allProbesExitedZero,
    blindChecklist: input.blindChecklist ?? null,
  });

  const calibratedRiskAudit: RiskAuditReport = {
    riskScore: rubric.riskScore,
    riskTier:
      rubric.riskScore >= 40
        ? 'high'
        : rubric.riskScore >= 15
          ? 'medium'
          : 'low',
    findings: riskAudit.findings,
  };

  const hasP0 =
    calibratedRiskAudit.findings.some(f => f.severity === 'P0') ||
    rubric.hardGateFailed;
  const completionGate = evaluateVerificationEvidenceForCompletion({
    ok:
      writeIsolation.ok &&
      runtime?.ok === true &&
      !hasP0 &&
      rubric.verdict !== 'FAIL',
    probeCount: results.length,
    allProbesExitedZero,
    writeIsolationPassed: writeIsolation.ok,
  });

  const core: Omit<
    LiveVerificationBundle,
    'htmlReportPath' | 'jsonReportPath'
  > = {
    changeId,
    ok: completionGate.allowed,
    writeIsolation,
    runtime,
    riskAudit: calibratedRiskAudit,
    rubric,
    completionGate,
    verifiedAt,
  };

  let htmlReportPath: string | null = null;
  let jsonReportPath: string | null = null;
  if (input.reportDir) {
    mkdirSync(input.reportDir, {recursive: true});
    htmlReportPath = join(input.reportDir, 'verification-report.html');
    jsonReportPath = join(input.reportDir, 'verification-report.json');
    writeFileSync(
      htmlReportPath,
      renderVerificationHtmlReport(core, input.screenshots),
      'utf8',
    );
    writeFileSync(jsonReportPath, JSON.stringify(core, null, 2), 'utf8');
  }

  return {
    ...core,
    htmlReportPath,
    jsonReportPath,
  };
}
