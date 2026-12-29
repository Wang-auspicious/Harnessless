import type {
  SpecReviewRound as Round,
  RequirementSpecWorkflow as Workflow,
} from '../../shared/spec-workflow.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import type {traceInputs} from './requirement-trace.ts';
import {sourceLines} from './user-input.ts';

type Trace = ReturnType<typeof traceInputs>;
type Stage = 'spec' | 'tasks_and_test';
type Snapshot = readonly {file: string; content: string}[];

export function reviewToken(
  stage: Stage,
  digest: string,
  documentDigest: string,
) {
  return sha256Canonical([stage, digest, documentDigest]).slice(0, 12);
}

export function readSourceCheck(reply: string, token: string) {
  const lines = reply.trim().split(/\r?\n/);
  const rows = lines.filter(l => /^SOURCE_CHECK\b/.test(l.trim()));
  const match =
    rows.length === 1 &&
    /^SOURCE_CHECK\s+([a-f0-9]{12})$/.exec(rows[0]!.trim());
  if (!match || match[1] !== token) return;
  return {
    text: lines
      .filter(l => l !== rows[0])
      .join('\n')
      .trim(),
  };
}

export function approvedSource(round: Round | undefined) {
  return round?.outcome === 'approved' && verifiedSource(round);
}

export function verifiedSource(round: Round | undefined) {
  const check = round?.sourceCheck;
  if (
    !round?.effectiveDigest ||
    !round.documentDigest ||
    !round.reviewStage ||
    round.reviewStage === 'full' ||
    !check
  )
    return false;
  return (
    check.verdict === 'OK' &&
    check.token ===
      reviewToken(
        round.reviewStage,
        round.effectiveDigest,
        round.documentDigest,
      ) &&
    !!check.operationId &&
    !!check.sessionId &&
    !!check.actualModel &&
    round.replies.some(
      r => r.botId === 'independent-critic' && r.status === 'completed',
    )
  );
}

const signals = [
  [
    'prohibition',
    /禁止|不允许|不能|不得|无需|不应|不(?:出现|得有)|\b(?:must not|never|forbid|without|shall not)\b/i,
  ],
  ['default', /默认|\bdefault\b/i],
  [
    'qualified',
    /尽量|约为?|适当|\b(?:approximately|about|typically|roughly)\b/i,
  ],
  [
    'boundary',
    /至少|至多|上限|下限|最多|最少|不超过|不得少于|\b(?:minimum|maximum|at least|at most)\b/i,
  ],
  [
    'sequence',
    /之后|之前|再确认|确认后|后才|先.+再|前需要|\b(?:before|after|until|then)\b/i,
  ],
  [
    'exception',
    /例外|除非|异常|失败|错误|无效|\b(?:unless|except|failure|invalid|error)\b/i,
  ],
] as const;

export function sourceReviewMap(trace: Trace, clean = (s: string) => s) {
  const routes = new Map<string, Trace['rows'][number]['cases'][number]>();
  for (const row of trace.rows)
    for (const check of row.cases)
      routes.set(JSON.stringify([check.id, check.key]), check);
  return {
    approved: trace.rows.map(r => ({
      atom: r.id,
      source: r.source,
      requirement: r.requirement,
      modality: r.modality,
      statement: clean(r.statement),
      tasks: r.tasks,
      criteria: r.criteria,
    })),
    testRoutes: [...routes.values()].map(({test, ...rest}) => ({
      ...rest,
      test: test && clean(test),
    })),
  };
}

export function sourceChecks(
  w: Workflow,
  trace: Trace,
  docs: Snapshot,
  stage: Stage,
  focused: boolean,
) {
  const specification = docs
    .filter(d => d.file.endsWith('/spec.md'))
    .map(d => d.content)
    .join('\n')
    .normalize('NFKC');
  const cautions: {source: string; inspect: string[]}[] = [];
  if (stage === 'spec') {
    for (const line of sourceLines(w)) {
      const rows = trace.rows.filter(r => r.source === line.id);
      if (!rows.length) continue;
      const flags = signals
        .filter(
          ([, pattern]) =>
            pattern.test(line.text) && !pattern.test(specification),
        )
        .map(([name]) => name);
      const absent = [...new Set(rows.flatMap(r => r.constraints))].filter(
        n => !specification.replace(/\s+%/g, '%').includes(n),
      );
      const inspect = [...flags, ...absent];
      // Only point out possible shifts. A paraphrase is not a failed requirement.
      const anchors = line.text
        .normalize('NFKC')
        .split(/[\p{P}\n]/u)
        .map(part => part.trim())
        .filter(part => part.length >= 6);
      for (const anchor of anchors) {
        if (rows.some(r => r.statement.includes(anchor))) continue;
        const other = trace.rows.find(
          r => r.source !== line.id && r.statement.includes(anchor),
        );
        if (other) {
          inspect.push('check source alignment with ' + other.source);
          break;
        }
      }
      if (inspect.length) cautions.push({source: line.id, inspect});
    }
  }
  const checks =
    stage === 'spec'
      ? [
          'Independent critic: read the original numbered human lines first, even when every authored document agrees. Recover each explicit subcondition independently, then compare the source-map and the actual PRD, proposal, design and normative spec. Check each mapping against its own source ID, especially after headings or blank lines. Full structural coverage can hide shifted rows. Check every disposition, including context and claimed exclusions, against the scope of the cited later human decision. A suggestion is not authorization.',
          'Check missing cases, incorrect defaults, reversed polarity, omitted set members, weakened bounds, approximate vs absolute values, sequence, exceptions, unauthorized additions, contradictions and acceptance semantics. Surface material ambiguity. Lexical signals below are prompts to inspect, never a verdict. Equivalent wording is acceptable.',
        ]
      : [
          'Independent critic and QA: use approved source obligations as fixed constraints. Check each necessary atom against card ownership and executable acceptance semantics. Check negative paths for prohibitions, boundary values for numbers, screen sizes and evidence for responsive interfaces, reopen and refresh for persistence, and a responsible owner plus concrete proof for REQUIRED. Never equate an ID, title or grouped check with actual coverage.',
          'Follow each approved atom through its criteria to testRoutes. Check the action, the observable result and the layer the test actually exercises. For a user interaction, look for a counterexample where the model or module behaves correctly but the interface delivers a different action. For compound obligations check each input and failure mode. Accept equivalent coverage across suites, without imposing a particular tool.',
          'Do not reopen the upstream review unless a new counterexample proves an upstream defect. For a test or task gap, anchor the finding to the downstream file only.',
        ];
  return [
    ...checks,
    /(?:不重复|不得重复|唯一|去重|均衡|\b(?:unique|distinct|balanced|without replacement)\b)/i.test(
      specification,
    ) &&
    /(?:比例|阈值|配额|至少|\b(?:minimum|at least|quota|ratio|ceil)\b)/i.test(
      specification,
    )
      ? 'Check simultaneous feasibility. For every affected allowed selection, compare the smallest partition with the sum of its disjoint minima and count distinct eligible values at maximum load. A new impossible case needs the exact changed clause, input, capacity and conflicting lower bounds in the existing review vote. Prefer removing unrequested restrictions while preserving explicit user constraints.'
      : '',
    'A material omission, semantic reversal, unsupported exception or unresolved conflict is BLOCKING. Cite the S or U ID, current file clause, counterexample, impact, affected documents or tasks, responsible author and closure condition in the existing nine fields. Do not quote private input. Do not block on style or optional enhancements.',
    focused
      ? 'Apply these checks only to open issues and affected clauses. Do not repeat closed findings.'
      : '',
    JSON.stringify({
      structuralCoverage: trace.coverage,
      inspect: cautions,
      dispositions: trace.dispositions.map(d => [
        d.source,
        d.status,
        d.decision,
      ]),
      ...(stage === 'tasks_and_test' ? sourceReviewMap(trace) : {}),
    }),
  ]
    .filter(Boolean)
    .join('\n');
}

export function sourceVerdictInstruction(token: string, pending: boolean) {
  return [
    'Independent-critic only: confirm the source version you inspected by putting the exact line below FIRST. Copy all 12 characters directly, including the last one. A different identifier invalidates the whole receipt. Do not append any verdict to this line.',
    'SOURCE_CHECK ' + token,
    'Then give the normal votes and verdict. Only independent-critic must supply this receipt. Do not use NO_REPLY as critic.',
    pending
      ? 'Only the assigned pending annotation IDs can receive REVIEW_VOTE.'
      : 'There are no assigned annotations. Omit REVIEW_VOTE entirely. Reply with the finding lines alone or APPROVE after the source receipt.',
  ].join('\n');
}
