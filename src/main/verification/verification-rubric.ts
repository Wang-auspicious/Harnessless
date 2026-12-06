/**
 * Deterministic Verification Scoring Rubric Engine (harnessless-rubric-v1).
 *
 * Eliminates arbitrary LLM-invented scores ("拍脑袋打分"). Every single point
 * is computed deterministically from:
 * - 3 Hard Binary Gates (Write Isolation, Live Probe Presence, Zero P0 Security)
 * - 5 Weighted Dimensions totaling exactly 100 points:
 *   D1 (40) Live Black-Box & Runtime Probes
 *   D2 (20) Requirement Traceability & Cross-Doc Consistency
 *   D3 (20) Deterministic Security & Hygiene Rule Audit
 *   D4 (10) Diff Scope & Regression Hygiene
 *   D5 (10) Structured Blind Audit Checklist (5 binary items x 2 pts, each
 *           requiring concrete file:line or command evidence — NO free-form score)
 */

export const RUBRIC_VERSION = 'harnessless-rubric-v1';

export type RubricGrade = 'A' | 'B' | 'C' | 'F';
export type RubricVerdict = 'PASS' | 'CONDITIONAL' | 'FAIL';

export interface RubricHardGateResult {
  readonly gateId: 'GATE-ISO-01' | 'GATE-PROBE-01' | 'GATE-SEC-P0';
  readonly title: string;
  readonly passed: boolean;
  readonly evidence: string;
}

export interface RubricDeduction {
  readonly ruleId: string;
  readonly dimensionId: 'D1' | 'D2' | 'D3' | 'D4' | 'D5';
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly penalty: number;
  readonly file: string | null;
  readonly line: number | null;
  readonly evidence: string;
}

export interface RubricDimensionScore {
  readonly dimensionId: 'D1' | 'D2' | 'D3' | 'D4' | 'D5';
  readonly title: string;
  readonly maxPoints: number;
  readonly earnedPoints: number;
  readonly formula: string;
  readonly status: 'pass' | 'partial' | 'fail' | 'not_run';
  readonly details: string;
}

export type BlindChecklistItemId =
  'CHK-01' | 'CHK-02' | 'CHK-03' | 'CHK-04' | 'CHK-05';

export interface BlindChecklistCriterion {
  readonly id: BlindChecklistItemId;
  readonly name: string;
  readonly maxPoints: number;
  readonly description: string;
}

export const BLIND_AUDIT_CHECKLIST_SPEC: readonly BlindChecklistCriterion[] = [
  {
    id: 'CHK-01',
    name: 'specBehaviorMatch',
    maxPoints: 2,
    description:
      'Implementation satisfies every EARS requirement in spec.md without omitted clauses.',
  },
  {
    id: 'CHK-02',
    name: 'edgeCasesAndErrors',
    maxPoints: 2,
    description:
      'Boundary conditions, malformed inputs, and error responses/exit paths are explicitly handled.',
  },
  {
    id: 'CHK-03',
    name: 'noHiddenStubsOrShortcuts',
    maxPoints: 2,
    description:
      'No hardcoded fake returns, TODO stubs, or shortcut bypasses in production code.',
  },
  {
    id: 'CHK-04',
    name: 'scopeDiscipline',
    maxPoints: 2,
    description:
      'Changed files stay strictly within declared change scope without unrelated churn.',
  },
  {
    id: 'CHK-05',
    name: 'testAuthenticity',
    maxPoints: 2,
    description:
      'Verification probes exercise real running behavior (HTTP/CLI/state), not tautological mocks.',
  },
];

export interface BlindChecklistEvaluationItem {
  readonly id: BlindChecklistItemId;
  readonly passed: boolean;
  readonly evidence: string;
  readonly awardedPoints?: number;
  readonly rejectionReason?: string | null;
}

export interface StaticHygieneFinding {
  readonly ruleId: string;
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly category: 'security' | 'data' | 'cost' | 'hygiene';
  readonly file: string;
  readonly line: number | null;
  readonly summary: string;
}

export interface VerificationRubricInput {
  readonly writeIsolationPassed: boolean;
  readonly writeIsolationSummary: string;
  readonly totalProbes: number;
  readonly passedProbes: number;
  readonly failedProbeCommands?: readonly string[];
  readonly consistencyPassed: boolean;
  readonly consistencyErrorCount: number;
  readonly totalReqCount: number;
  readonly coveredReqCount: number;
  readonly staticFindings: readonly StaticHygieneFinding[];
  readonly outOfScopeFiles: readonly string[];
  readonly regressionPassed: boolean;
  readonly blindChecklist?: readonly BlindChecklistEvaluationItem[] | null;
}

export interface VerificationRubricReport {
  readonly rubricVersion: string;
  readonly hardGates: readonly RubricHardGateResult[];
  readonly hardGateFailed: boolean;
  readonly dimensions: readonly RubricDimensionScore[];
  readonly deductions: readonly RubricDeduction[];
  readonly blindChecklistEvaluated: readonly BlindChecklistEvaluationItem[];
  readonly totalScore: number;
  readonly maxScore: 100;
  readonly riskScore: number;
  readonly grade: RubricGrade;
  readonly verdict: RubricVerdict;
  readonly arithmeticFormula: string;
  readonly summary: string;
}

const PENALTY_BY_SEVERITY: Record<'P0' | 'P1' | 'P2', number> = {
  P0: 20,
  P1: 8,
  P2: 3,
};

const STATIC_RULES: readonly {
  readonly ruleId: string;
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly category: StaticHygieneFinding['category'];
  readonly pattern: RegExp;
  readonly summary: string;
}[] = [
  {
    ruleId: 'SEC-01',
    severity: 'P0',
    category: 'security',
    pattern:
      /(?:api[_-]?key|secret[_-]?key|password|access[_-]?token)\s*[:=]\s*['"`][A-Za-z0-9_-]{12,}['"`]/i,
    summary: 'Hardcoded secret or credential literal detected in added diff.',
  },
  {
    ruleId: 'SEC-02',
    severity: 'P0',
    category: 'security',
    pattern: /\b(?:eval|new\s+Function)\s*\(/,
    summary:
      'Dynamic code execution (eval/new Function) detected in added diff.',
  },
  {
    ruleId: 'DATA-01',
    severity: 'P0',
    category: 'data',
    pattern: /\b(?:DROP\s+TABLE|TRUNCATE\s+TABLE|rm\s+-rf\s+\/)\b/i,
    summary: 'Destructive unguarded SQL/filesystem operation detected in diff.',
  },
  {
    ruleId: 'COST-01',
    severity: 'P1',
    category: 'cost',
    pattern: /while\s*\(\s*true\s*\)\s*\{[^}]{0,40}\}/,
    summary: 'Potential unbounded tight while(true) loop detected in diff.',
  },
  {
    ruleId: 'SEC-03',
    severity: 'P1',
    category: 'security',
    pattern: /\bexec(?:Sync)?\s*\(\s*`[^`]*\$\{/,
    summary:
      'Template-interpolated shell exec() call detected; prefer execFile with argv array.',
  },
  {
    ruleId: 'UX-01',
    severity: 'P1',
    category: 'hygiene',
    pattern: /\b(?:app\.focus|bringToFront)\s*\(/,
    summary: 'Desktop focus-stealing API call detected in added diff.',
  },
  {
    ruleId: 'STUB-01',
    severity: 'P2',
    category: 'hygiene',
    pattern:
      /\b(?:TODO|FIXME)\b.*(?:implement|finish|fix|wire|test)|throw\s+new\s+Error\(\s*['"`](?:not implemented|todo|stub)/i,
    summary: 'Unfinished TODO/FIXME or NotImplemented stub left in added diff.',
  },
];

export function scanDeterministicHygieneRules(input: {
  readonly changedFiles: readonly string[];
  readonly diffText: string;
}): readonly StaticHygieneFinding[] {
  const findings: StaticHygieneFinding[] = [];
  const seen = new Set<string>();
  let currentFile = input.changedFiles[0] ?? 'workspace';
  let currentLine: number | null = null;

  for (const rawLine of input.diffText.split(/\r?\n/)) {
    const fileMatch = rawLine.match(/^\+\+\+\s+b\/(.+)$/);
    if (fileMatch) {
      currentFile = fileMatch[1]!.trim();
      continue;
    }
    const hunkMatch = rawLine.match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)/);
    if (hunkMatch) {
      currentLine = Number(hunkMatch[1]);
      continue;
    }
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      const code = rawLine.slice(1);
      for (const rule of STATIC_RULES) {
        if (rule.pattern.test(code)) {
          const key = `${rule.ruleId}:${currentFile}:${currentLine ?? 0}`;
          if (!seen.has(key)) {
            seen.add(key);
            findings.push({
              ruleId: rule.ruleId,
              severity: rule.severity,
              category: rule.category,
              file: currentFile,
              line: currentLine,
              summary: `${rule.summary} Snippet: ${code.trim().slice(0, 120)}`,
            });
          }
        }
      }
      if (currentLine !== null) currentLine++;
    } else if (!rawLine.startsWith('-')) {
      if (currentLine !== null) currentLine++;
    }
  }

  return findings;
}

export function buildBlindAuditChecklistPrompt(input: {
  readonly changeId: string;
  readonly specExcerpt: string;
  readonly changedFilesList?: readonly string[];
  readonly diffExcerpt: string;
  readonly probeSummary: string;
}): string {
  const checklistLines = BLIND_AUDIT_CHECKLIST_SPEC.map(
    c => `- ${c.id} (${c.name}, ${c.maxPoints} pts): ${c.description}`,
  );
  const filesSection = input.changedFilesList?.length
    ? [
        '',
        '--- COMPLETE CHANGED FILE LIST ---',
        ...input.changedFilesList.map(f => `- ${f}`),
      ]
    : [];
  return [
    'You are a zero-history independent engineering auditor.',
    'STRICT RULE: Do NOT output any numeric score or risk percentage. Your score is computed deterministically by the Harnessless rubric engine from your binary checklist.',
    'Evaluate ONLY the 5 fixed criteria below and return strict JSON with NO markdown prose outside the JSON object:',
    '{"items":[{"id":"CHK-01","passed":true,"evidence":"src/server.mjs:42 ..."}, ...]}',
    'Every item with passed=true MUST cite concrete file:line or executed command output in "evidence" (at least 10 chars); otherwise the rubric awards 0 points.',
    '',
    'Checklist Criteria:',
    ...checklistLines,
    '',
    `Change ID: ${input.changeId}`,
    '',
    '--- SPEC EXCERPT ---',
    input.specExcerpt.slice(0, 3000),
    ...filesSection,
    '',
    '--- IMPLEMENTATION DIFF ---',
    input.diffExcerpt.slice(0, 5000),
    '',
    '--- LIVE PROBE OUTPUTS ---',
    input.probeSummary.slice(0, 2000),
  ].join('\n');
}

export function parseBlindChecklistJson(
  rawText: string,
): readonly BlindChecklistEvaluationItem[] | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as {
      items?: unknown;
    };
    if (!Array.isArray(parsed.items)) return null;
    const validIds = new Set<string>(BLIND_AUDIT_CHECKLIST_SPEC.map(c => c.id));
    const items: BlindChecklistEvaluationItem[] = [];
    for (const raw of parsed.items) {
      if (!raw || typeof raw !== 'object') continue;
      const obj = raw as Record<string, unknown>;
      const id = String(obj.id ?? '')
        .trim()
        .toUpperCase();
      if (!validIds.has(id)) continue;
      items.push({
        id: id as BlindChecklistItemId,
        passed: Boolean(obj.passed),
        evidence: String(obj.evidence ?? '')
          .trim()
          .slice(0, 300),
      });
    }
    return items.length > 0 ? items : null;
  } catch {
    return null;
  }
}

export function evaluateVerificationRubric(
  input: VerificationRubricInput,
): VerificationRubricReport {
  const deductions: RubricDeduction[] = [];

  // ── Hard Binary Gates ───────────────────────────────────────────────────────
  const p0Findings = input.staticFindings.filter(f => f.severity === 'P0');
  const hardGates: RubricHardGateResult[] = [
    {
      gateId: 'GATE-ISO-01',
      title: 'Write Isolation (Frozen test.md & verify/)',
      passed: input.writeIsolationPassed,
      evidence: input.writeIsolationSummary,
    },
    {
      gateId: 'GATE-PROBE-01',
      title: 'Real Runtime Execution Proof (>= 1 probe)',
      passed: input.totalProbes >= 1,
      evidence:
        input.totalProbes >= 1
          ? `${input.passedProbes}/${input.totalProbes} live probe(s) executed.`
          : '0 live probes executed; static-only sign-off is forbidden.',
    },
    {
      gateId: 'GATE-SEC-P0',
      title: 'Zero P0 Security / Data Destruction Findings',
      passed: p0Findings.length === 0,
      evidence:
        p0Findings.length === 0
          ? '0 P0 security/data findings across diff.'
          : p0Findings
              .map(f => `[${f.ruleId}] ${f.file}:${f.line ?? 0} ${f.summary}`)
              .join('; '),
    },
  ];
  const hardGateFailed = hardGates.some(g => !g.passed);

  // ── D1: Live Black-Box & Runtime Probes (40 pts) ───────────────────────────
  const d1Earned =
    input.totalProbes > 0
      ? Math.round(40 * (input.passedProbes / input.totalProbes))
      : 0;
  if (input.totalProbes === 0) {
    deductions.push({
      ruleId: 'PROBE-ZERO',
      dimensionId: 'D1',
      severity: 'P0',
      penalty: 40,
      file: null,
      line: null,
      evidence: 'No executable verification probes ran.',
    });
  } else if (input.passedProbes < input.totalProbes) {
    const failedCount = input.totalProbes - input.passedProbes;
    deductions.push({
      ruleId: 'PROBE-FAIL',
      dimensionId: 'D1',
      severity: 'P0',
      penalty: 40 - d1Earned,
      file: null,
      line: null,
      evidence: `${failedCount}/${input.totalProbes} live probe(s) failed: ${(input.failedProbeCommands ?? []).join(', ') || 'see probe log'}.`,
    });
  }
  const d1: RubricDimensionScore = {
    dimensionId: 'D1',
    title: 'Live Black-Box & Runtime Probes',
    maxPoints: 40,
    earnedPoints: d1Earned,
    formula:
      input.totalProbes > 0
        ? `round(40 * ${input.passedProbes} / ${input.totalProbes}) = ${d1Earned}`
        : '0 probes -> 0 / 40',
    status: d1Earned === 40 ? 'pass' : d1Earned > 0 ? 'partial' : 'fail',
    details: `${input.passedProbes}/${input.totalProbes} live probes exited 0.`,
  };

  // ── D2: Requirement Traceability & Cross-Doc Consistency (20 pts) ──────────
  const consistencyPts = input.consistencyPassed
    ? 10
    : Math.max(0, 10 - input.consistencyErrorCount * 5);
  if (consistencyPts < 10) {
    deductions.push({
      ruleId: 'SPEC-CONSISTENCY',
      dimensionId: 'D2',
      severity: 'P1',
      penalty: 10 - consistencyPts,
      file: null,
      line: null,
      evidence: `Cross-document consistency gate reported ${input.consistencyErrorCount} error(s).`,
    });
  }
  const reqCoveragePts =
    input.totalReqCount > 0
      ? Math.round(
          10 *
            (Math.min(input.coveredReqCount, input.totalReqCount) /
              input.totalReqCount),
        )
      : 10;
  if (reqCoveragePts < 10) {
    deductions.push({
      ruleId: 'REQ-UNCOVERED',
      dimensionId: 'D2',
      severity: 'P1',
      penalty: 10 - reqCoveragePts,
      file: null,
      line: null,
      evidence: `Only ${input.coveredReqCount}/${input.totalReqCount} requirements mapped to verified evidence.`,
    });
  }
  const d2Earned = consistencyPts + reqCoveragePts;
  const d2: RubricDimensionScore = {
    dimensionId: 'D2',
    title: 'Requirement Traceability & Consistency',
    maxPoints: 20,
    earnedPoints: d2Earned,
    formula: `consistency(${consistencyPts}/10) + reqCoverage(${reqCoveragePts}/10) = ${d2Earned}`,
    status: d2Earned === 20 ? 'pass' : d2Earned >= 12 ? 'partial' : 'fail',
    details: `Consistency=${input.consistencyPassed ? 'PASS' : 'FAIL'}, REQ coverage=${input.coveredReqCount}/${input.totalReqCount}.`,
  };

  // ── D3: Deterministic Security & Hygiene Rule Audit (20 pts) ───────────────
  let d3Penalty = 0;
  for (const f of input.staticFindings) {
    const pen = PENALTY_BY_SEVERITY[f.severity];
    d3Penalty += pen;
    deductions.push({
      ruleId: f.ruleId,
      dimensionId: 'D3',
      severity: f.severity,
      penalty: pen,
      file: f.file,
      line: f.line,
      evidence: f.summary,
    });
  }
  const d3Earned = Math.max(0, 20 - d3Penalty);
  const d3: RubricDimensionScore = {
    dimensionId: 'D3',
    title: 'Deterministic Security & Hygiene Rules',
    maxPoints: 20,
    earnedPoints: d3Earned,
    formula: `max(0, 20 - ${d3Penalty}) = ${d3Earned}`,
    status: d3Earned === 20 ? 'pass' : d3Earned >= 12 ? 'partial' : 'fail',
    details: `${input.staticFindings.length} deterministic rule finding(s) (P0=${p0Findings.length}).`,
  };

  // ── D4: Diff Scope & Regression Hygiene (10 pts) ───────────────────────────
  const scopePts = Math.max(0, 5 - input.outOfScopeFiles.length * 2);
  if (scopePts < 5) {
    deductions.push({
      ruleId: 'SCOPE-DRIFT',
      dimensionId: 'D4',
      severity: 'P2',
      penalty: 5 - scopePts,
      file: input.outOfScopeFiles[0] ?? null,
      line: null,
      evidence: `Out-of-scope files modified: ${input.outOfScopeFiles.join(', ')}`,
    });
  }
  const regressionPts = input.regressionPassed ? 5 : 0;
  if (!input.regressionPassed) {
    deductions.push({
      ruleId: 'REGRESSION-FAIL',
      dimensionId: 'D4',
      severity: 'P1',
      penalty: 5,
      file: null,
      line: null,
      evidence: 'Build, typecheck, or regression smoke gate did not pass.',
    });
  }
  const d4Earned = scopePts + regressionPts;
  const d4: RubricDimensionScore = {
    dimensionId: 'D4',
    title: 'Diff Scope & Regression Hygiene',
    maxPoints: 10,
    earnedPoints: d4Earned,
    formula: `scope(${scopePts}/5) + regression(${regressionPts}/5) = ${d4Earned}`,
    status: d4Earned === 10 ? 'pass' : d4Earned >= 5 ? 'partial' : 'fail',
    details: `Out-of-scope=${input.outOfScopeFiles.length}, regression=${input.regressionPassed ? 'PASS' : 'FAIL'}.`,
  };

  // ── D5: Structured Blind Audit Checklist (10 pts) ──────────────────────────
  const blindChecklistEvaluated: BlindChecklistEvaluationItem[] = [];
  let d5Earned = 0;
  let d5Status: RubricDimensionScore['status'] = 'not_run';
  if (input.blindChecklist && input.blindChecklist.length > 0) {
    const byId = new Map(input.blindChecklist.map(item => [item.id, item]));
    for (const spec of BLIND_AUDIT_CHECKLIST_SPEC) {
      const submitted = byId.get(spec.id);
      if (!submitted) {
        blindChecklistEvaluated.push({
          id: spec.id,
          passed: false,
          evidence: '',
          awardedPoints: 0,
          rejectionReason: 'missing_checklist_item',
        });
        deductions.push({
          ruleId: spec.id,
          dimensionId: 'D5',
          severity: 'P2',
          penalty: spec.maxPoints,
          file: null,
          line: null,
          evidence: `Blind audit omitted mandatory item ${spec.id} (${spec.name}).`,
        });
        continue;
      }
      const hasEvidence = submitted.evidence.trim().length >= 10;
      if (submitted.passed && hasEvidence) {
        d5Earned += spec.maxPoints;
        blindChecklistEvaluated.push({
          ...submitted,
          awardedPoints: spec.maxPoints,
          rejectionReason: null,
        });
      } else {
        const reason = !submitted.passed
          ? 'criterion_failed'
          : 'missing_evidence_citation';
        blindChecklistEvaluated.push({
          ...submitted,
          passed: false,
          awardedPoints: 0,
          rejectionReason: reason,
        });
        deductions.push({
          ruleId: spec.id,
          dimensionId: 'D5',
          severity: 'P2',
          penalty: spec.maxPoints,
          file: null,
          line: null,
          evidence: `${spec.id} (${spec.name}): ${reason}${submitted.evidence ? ` — ${submitted.evidence}` : ''}`,
        });
      }
    }
    d5Status = d5Earned === 10 ? 'pass' : d5Earned >= 6 ? 'partial' : 'fail';
  }
  const d5: RubricDimensionScore = {
    dimensionId: 'D5',
    title: 'Structured Blind Audit Checklist',
    maxPoints: 10,
    earnedPoints: d5Earned,
    formula:
      d5Status === 'not_run'
        ? 'blind audit not run -> 0 / 10'
        : `${blindChecklistEvaluated.filter(i => (i.awardedPoints ?? 0) > 0).length}/5 evidenced items x 2 = ${d5Earned}`,
    status: d5Status,
    details:
      d5Status === 'not_run'
        ? 'Zero-history blind checklist was not executed (0 pts awarded, never faked).'
        : `${blindChecklistEvaluated.filter(i => (i.awardedPoints ?? 0) > 0).length}/5 checklist items passed with concrete evidence.`,
  };

  const dimensions: readonly RubricDimensionScore[] = [d1, d2, d3, d4, d5];
  const rawTotal = d1Earned + d2Earned + d3Earned + d4Earned + d5Earned;
  const totalScore = hardGateFailed ? Math.min(rawTotal, 49) : rawTotal;
  const riskScore = 100 - totalScore;

  const verdict: RubricVerdict =
    hardGateFailed || d1Earned < 40 || totalScore < 70
      ? 'FAIL'
      : totalScore >= 85
        ? 'PASS'
        : 'CONDITIONAL';

  const grade: RubricGrade =
    verdict === 'FAIL'
      ? 'F'
      : totalScore >= 90
        ? 'A'
        : totalScore >= 80
          ? 'B'
          : 'C';

  const arithmeticFormula = hardGateFailed
    ? `min(49, D1(${d1Earned}) + D2(${d2Earned}) + D3(${d3Earned}) + D4(${d4Earned}) + D5(${d5Earned})) = ${totalScore} / 100 [HARD GATE FAILED]`
    : `D1(${d1Earned}) + D2(${d2Earned}) + D3(${d3Earned}) + D4(${d4Earned}) + D5(${d5Earned}) = ${totalScore} / 100`;

  return {
    rubricVersion: RUBRIC_VERSION,
    hardGates,
    hardGateFailed,
    dimensions,
    deductions,
    blindChecklistEvaluated,
    totalScore,
    maxScore: 100,
    riskScore,
    grade,
    verdict,
    arithmeticFormula,
    summary: `Rubric ${RUBRIC_VERSION}: ${verdict} (Grade ${grade}, ${totalScore}/100, Risk ${riskScore}/100) — ${arithmeticFormula}`,
  };
}
