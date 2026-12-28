export type WorkerErrorLayer =
  'host_ledger_error' | 'code_or_test_error' | 'mixed';

export interface SanitizedWorkerBrief {
  readonly sanitizedGoal: string;
  readonly strippedDirectives: readonly string[];
  readonly hadHostLedgerDirectives: boolean;
  readonly boundaryNotice: string;
}

export interface LedgerVsCodeClassification {
  readonly category: WorkerErrorLayer;
  readonly isHostLedgerError: boolean;
  readonly shouldForwardToWorker: boolean;
  readonly matchedLedgerSignals: readonly string[];
  readonly codeErrorLines: readonly string[];
  readonly ledgerErrorLines: readonly string[];
  readonly sanitizedFeedbackForWorker: string;
}

const BOUNDARY_MARKER = '[Host Responsibility Boundary]';
const LEDGER_BASENAMES = new Set([
  'tasks.md',
  'evidence.md',
  'verification.md',
]);

function normalizeRepoPath(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

function hasAuthorizedBasename(
  normalizedAuthorized: ReadonlySet<string>,
  filename: string,
): boolean {
  const lower = filename.toLowerCase();
  for (const entry of normalizedAuthorized) {
    if (entry === lower || entry.endsWith(`/${lower}`)) {
      return true;
    }
  }
  return false;
}

function isLedgerBasename(normalizedPath: string): boolean {
  const base = normalizedPath.split('/').pop() ?? normalizedPath;
  return LEDGER_BASENAMES.has(base);
}

function mentionsAuthorizedCodePath(
  segment: string,
  normalizedAuthorized: ReadonlySet<string>,
): boolean {
  const lower = segment.replace(/\\/g, '/').toLowerCase();
  for (const path of normalizedAuthorized) {
    if (!path || isLedgerBasename(path)) continue;
    if (lower.includes(path)) return true;
  }
  return false;
}

interface LedgerRule {
  readonly id: string;
  readonly guardedFile?: string;
  readonly pattern: RegExp;
}

const MUTATION_VERB_ZH =
  '(?:更新|修改|编辑|写入|补写|填写|勾选|打勾|标记|维护|同步|记录|追加|刷新|回写|核验|自查|检查|查询|校验|扣减|封存|冻结|签署|执行|完成|提交)';
const MUTATION_VERB_EN =
  '(?:update|edit|modify|write|append|record|check\\s*off|tick|mark|toggle|maintain|sync|verify|check|inspect|query|deduct|freeze|seal|sign\\s*off|approve|publish|authorize|execute)';

const LEDGER_DIRECTIVE_RULES: readonly LedgerRule[] = [
  {
    id: 'tasks_md_checkbox_or_status',
    guardedFile: 'tasks.md',
    pattern: new RegExp(
      `(?:${MUTATION_VERB_ZH}|${MUTATION_VERB_EN})[^\\n。；;]{0,60}(?<![\\w./-])(?:docs\\/changes\\/[^\\s\`'"]+\\/)?tasks\\.md(?![\\w.-])|(?<![\\w./-])(?:docs\\/changes\\/[^\\s\`'"]+\\/)?tasks\\.md(?![\\w.-])[^\\n。；;]{0,60}(?:复选框|勾选|\\[x\\]|checkbox|check\\s*off|状态|标为完成|mark\\s+(?:done|complete))`,
      'i',
    ),
  },
  {
    id: 'evidence_md_ledger',
    guardedFile: 'evidence.md',
    pattern: new RegExp(
      `(?:${MUTATION_VERB_ZH}|${MUTATION_VERB_EN})[^\\n。；;]{0,60}(?<![\\w./-])(?:docs\\/changes\\/[^\\s\`'"]+\\/)?evidence\\.md(?![\\w.-])|(?<![\\w./-])(?:docs\\/changes\\/[^\\s\`'"]+\\/)?evidence\\.md(?![\\w.-])[^\\n。；;]{0,60}(?:哈希|sha-?256|截图|日志|证据|hash|log|record|write|update|append)`,
      'i',
    ),
  },
  {
    id: 'verification_md_ledger',
    guardedFile: 'verification.md',
    pattern: new RegExp(
      `(?:${MUTATION_VERB_ZH}|${MUTATION_VERB_EN})[^\\n。；;]{0,60}(?<![\\w./-])(?:docs\\/changes\\/[^\\s\`'"]+\\/)?verification\\.md(?![\\w.-])|(?<![\\w./-])(?:docs\\/changes\\/[^\\s\`'"]+\\/)?verification\\.md(?![\\w.-])[^\\n。；;]{0,60}(?:哈希|sha-?256|截图|日志|证据|hash|log|record|write|update|append)`,
      'i',
    ),
  },
  {
    id: 'host_sqlite_quota_or_budget',
    pattern:
      /(?:宿主\s*(?:sqlite|数据库)?\s*(?:额度表|预算表|账本|修订预算|配额表)|(?:核验|自查|查询|检查|更新|扣减)[^\n。；;]{0,30}(?:宿主\s*(?:sqlite|额度表|预算表)|orch_coding_budget|orch_dispatches|v4_scoped_edit_receipts|v4_settings_kv|修订预算表|配额表)|(?:check|verify|inspect|query|update)[^\n.;]{0,35}(?:host\s+sqlite|sqlite\s+(?:quota|budget)\s+table|coding\s+budget\s+table|orch_coding_budget|orch_dispatches|revision\s+budget\s+table|host\s+ledger))/i,
  },
  {
    id: 'host_freeze_or_release_authorization',
    pattern:
      /(?:(?:执行|完成|签署|触发|处理)[^\n。；;]{0,24}(?:宿主封存|规格封存|发布授权|发布放行|封存清单|freeze\s*manifest)|(?:execute|run|perform|sign\s*off|approve)[^\n.;]{0,30}(?:host\s+(?:freeze|seal|release\s+authorization)|packet\.spec\.freeze|spec\s+freeze|release\s+gate|freeze\s+manifest))/i,
  },
  {
    id: 'host_freeze_metadata_write',
    pattern:
      /(?:(?:更新|修改|写入|刷新|update|modify|write)[^\n。；;]{0,35}(?:freeze\s*manifest|activeEpoch|dispatchCapability|宿主账本|宿主元数据|宿主\s*frozenAt|host\s+frozenAt|frontmatter\s+frozenAt))/i,
  },
];

function matchLedgerRule(
  segment: string,
  normalizedAuthorized: ReadonlySet<string>,
): LedgerRule | null {
  const trimmed = segment.trim();
  if (!trimmed) return null;
  for (const rule of LEDGER_DIRECTIVE_RULES) {
    if (
      rule.guardedFile &&
      hasAuthorizedBasename(normalizedAuthorized, rule.guardedFile)
    ) {
      continue;
    }
    if (rule.pattern.test(trimmed)) {
      return rule;
    }
  }
  return null;
}

interface ClausePiece {
  readonly text: string;
  readonly sep: string;
}

function splitByRegex(input: string, sepRe: RegExp): ClausePiece[] {
  const pieces: ClausePiece[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = sepRe.exec(input)) !== null) {
    const end = match.index;
    pieces.push({text: input.slice(lastIndex, end), sep: match[1]!});
    lastIndex = end + match[1]!.length;
  }
  if (lastIndex < input.length) {
    pieces.push({text: input.slice(lastIndex), sep: ''});
  }
  return pieces;
}

function splitLineIntoClauses(line: string): {
  readonly prefix: string;
  readonly clauses: readonly ClausePiece[];
} {
  const prefixMatch = /^(\s*(?:[-*+]|\d+[.)])\s+)/.exec(line);
  const prefix = prefixMatch ? prefixMatch[1]! : '';
  const body = prefix ? line.slice(prefix.length) : line;
  const clauses = splitByRegex(body, /([；;。]|(?:\.(?=\s|$)))/g);
  return {prefix, clauses};
}

function rebuildClauses(clauses: readonly ClausePiece[]): string {
  return clauses
    .map((clause, index) => {
      const piece = index === 0 ? clause.text.trimStart() : clause.text;
      return piece + clause.sep;
    })
    .join('')
    .trimEnd();
}

function filterMixedClause(
  clause: ClausePiece,
  normalizedAuthorized: ReadonlySet<string>,
  strippedDirectives: string[],
): ClausePiece | null {
  const hit = matchLedgerRule(clause.text, normalizedAuthorized);
  if (!hit) return clause;

  // Never drop a clause wholesale if it also carries an authorized code/test file requirement.
  if (!mentionsAuthorizedCodePath(clause.text, normalizedAuthorized)) {
    const cleaned = clause.text.trim();
    if (cleaned) strippedDirectives.push(cleaned);
    return null;
  }

  // Try finer sub-clause split on commas / conjunctions to strip ONLY the host-ledger tail.
  const subPieces = splitByRegex(
    clause.text,
    /([，,]|(?:\s+(?:and|then)\s+)|(?:并且|并(?=更新|勾选|写入|修改|核验|自查|执行|完成)))/gi,
  );
  if (subPieces.length <= 1) {
    // Cannot safely isolate without harming authorized code instructions -> preserve intact.
    return clause;
  }

  const keptSub: ClausePiece[] = [];
  let strippedAny = false;
  for (const sub of subPieces) {
    const subHit = matchLedgerRule(sub.text, normalizedAuthorized);
    if (subHit && !mentionsAuthorizedCodePath(sub.text, normalizedAuthorized)) {
      const cleaned = sub.text.trim();
      if (cleaned) strippedDirectives.push(cleaned);
      strippedAny = true;
      continue;
    }
    if (sub.text.trim()) {
      keptSub.push(sub);
    }
  }
  if (!strippedAny || keptSub.length === 0) {
    return clause;
  }
  // Drop dangling separator on the final kept sub-clause before appending outer separator.
  const lastKept = keptSub[keptSub.length - 1]!;
  keptSub[keptSub.length - 1] = {text: lastKept.text.trimEnd(), sep: ''};
  return {text: rebuildClauses(keptSub), sep: clause.sep};
}

function buildBoundaryNotice(
  normalizedAuthorized: ReadonlySet<string>,
): string {
  const hostManagedItems: string[] = [];
  if (!hasAuthorizedBasename(normalizedAuthorized, 'tasks.md')) {
    hostManagedItems.push('tasks.md checkboxes');
  }
  if (!hasAuthorizedBasename(normalizedAuthorized, 'evidence.md')) {
    hostManagedItems.push('evidence.md');
  }
  if (!hasAuthorizedBasename(normalizedAuthorized, 'verification.md')) {
    hostManagedItems.push('verification.md');
  }
  hostManagedItems.push('freeze manifests', 'host SQLite budget/quota tables');

  return `${BOUNDARY_MARKER} Host-managed ledger artifacts (${hostManagedItems.join(', ')}) are maintained automatically by the host after your edits pass verification. Focus strictly on your authorized code and test files; do not edit host ledger files or block/fail because of host ledger instructions. If you hit a genuine specification conflict, missing file/command permission, unresolved ambiguity, or environment blocker, call \`worker_escalate\` instead of touching out-of-scope files or stalling.`;
}

/**
 * Strips host-side ledger clauses (tasks.md checkboxes, evidence.md hashes,
 * verification.md logs, SQLite quota checks, freeze/release authorization)
 * from a worker brief when those targets are outside the worker's authorized
 * scope, while preserving all authorized business/code/test instructions.
 */
export function sanitizeWorkerTaskBrief(
  goal: string,
  authorizedPaths: readonly string[],
): SanitizedWorkerBrief {
  const normalizedAuthorized = new Set(authorizedPaths.map(normalizeRepoPath));
  const boundaryNotice = buildBoundaryNotice(normalizedAuthorized);
  const strippedDirectives: string[] = [];

  const rawLines = goal.split(/\r?\n/);
  const keptLines: string[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (keptLines.length > 0 && keptLines[keptLines.length - 1] !== '') {
        keptLines.push('');
      }
      continue;
    }
    if (trimmed.includes(BOUNDARY_MARKER)) {
      continue;
    }

    const {prefix, clauses} = splitLineIntoClauses(rawLine);
    const keptClauses: ClausePiece[] = [];
    for (const clause of clauses) {
      if (!clause.text.trim()) continue;
      const filtered = filterMixedClause(
        clause,
        normalizedAuthorized,
        strippedDirectives,
      );
      if (filtered && filtered.text.trim()) {
        keptClauses.push(filtered);
      }
    }

    if (keptClauses.length === 0) {
      continue;
    }
    const rebuilt = rebuildClauses(keptClauses);
    if (rebuilt.trim()) {
      keptLines.push(prefix + rebuilt.trimStart());
    }
  }

  while (keptLines.length > 0 && keptLines[keptLines.length - 1] === '') {
    keptLines.pop();
  }

  const cleanedBody = keptLines.join('\n').trim();
  const sanitizedGoal = cleanedBody
    ? `${cleanedBody}\n\n${boundaryNotice}`
    : boundaryNotice;

  return {
    sanitizedGoal,
    strippedDirectives,
    hadHostLedgerDirectives: strippedDirectives.length > 0,
    boundaryNotice,
  };
}

const HOST_LEDGER_ERROR_PATTERNS: readonly {
  readonly signal: string;
  readonly re: RegExp;
  readonly guardedFile?: string;
}[] = [
  {
    signal: 'tasks_md_ledger_scope',
    guardedFile: 'tasks.md',
    re: /(?:超出授权|outside\s+authorized\s+scope|read[- ]?only|not\s+authorized|permission\s+denied|forbidden|missing\s+checkbox|unmodified)[^\n]{0,80}(?<![\w./-])(?:docs\/changes\/[^\s'"]+\/)?tasks\.md(?![\w.-])|(?<![\w./-])(?:docs\/changes\/[^\s'"]+\/)?tasks\.md(?![\w.-])[^\n]{0,80}(?:超出授权|outside\s+authorized\s+scope|read[- ]?only|not\s+authorized|checkbox|复选框)/i,
  },
  {
    signal: 'evidence_md_ledger_scope',
    guardedFile: 'evidence.md',
    re: /(?<![\w./-])(?:docs\/changes\/[^\s'"]+\/)?evidence\.md(?![\w.-])[^\n]{0,80}(?:超出授权|outside\s+authorized\s+scope|read[- ]?only|not\s+authorized|hash|sha-?256|missing)|(?:超出授权|outside\s+authorized\s+scope|read[- ]?only|not\s+authorized)[^\n]{0,80}(?<![\w./-])(?:docs\/changes\/[^\s'"]+\/)?evidence\.md(?![\w.-])/i,
  },
  {
    signal: 'verification_md_ledger_scope',
    guardedFile: 'verification.md',
    re: /(?<![\w./-])(?:docs\/changes\/[^\s'"]+\/)?verification\.md(?![\w.-])[^\n]{0,80}(?:超出授权|outside\s+authorized\s+scope|read[- ]?only|not\s+authorized|hash|sha-?256|missing)|(?:超出授权|outside\s+authorized\s+scope|read[- ]?only|not\s+authorized)[^\n]{0,80}(?<![\w./-])(?:docs\/changes\/[^\s'"]+\/)?verification\.md(?![\w.-])/i,
  },
  {
    signal: 'frozen_metadata_desync',
    re: /(?:(?:\bfrozenAt\b|\bactiveEpoch\b)[^\n]{0,40}(?:metadata|changed|mismatch|drift|stale|desync|host\s+ledger|manifest|宿主)|(?:host\s+ledger|freeze\s+manifest|宿主)[^\n]{0,40}(?:\bfrozenAt\b|\bactiveEpoch\b)|\b(?:staleVerification|verificationStillCurrent|already\s+passed\s+spec\s+freeze|capability_revoked|stale_dispatch)\b|冻结元数据|派发代际过期|原样复测的候选或依据已变化)/i,
  },
  {
    signal: 'host_budget_or_quota_ledger',
    re: /\b(?:orch_coding_budget|orch_dispatches|v4_scoped_edit_receipts|v4_settings_kv)\b|宿主\s*(?:SQLite)?\s*(?:额度|预算|账本)/i,
  },
  {
    signal: 'test_policy_host_conflict',
    re: /(?:Candidate\s+changes\s+the\s+approved\s+QA\s+policy|approved\s+QA\s+policy|\bTEST_POLICY_PATH\b|(?:超出授权|outside\s+authorized\s+scope|policy\s+(?:conflict|mismatch))[^\n]{0,60}\.testpilot-qa\.json|\.testpilot-qa\.json[^\n]{0,60}(?:超出授权|outside\s+authorized\s+scope|policy\s+(?:conflict|mismatch)))/i,
  },
];

const CODE_OR_TEST_ERROR_RE =
  /\b(?:AssertionError|ERR_ASSERTION|TypeError|ReferenceError|SyntaxError|RangeError|FAIL\b|not ok\b|TS\d{4}|ELIFECYCLE|EMPTY_PROPOSAL|INVALID_EDIT_FORMAT|ANCHOR_MISMATCH|OUTPUT_TRUNCATED|MISSING_CONTEXT|Expected\b.*\bto\b|Received:|Actual:|Expected:)\b|(?:^|[\s(])(?:tests?|src)\/[^\s:)]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go)(?::\d+|::)|测试失败|断言失败|语法错误|类型错误/i;

/**
 * Classifies validation or execution error text into host-ledger/control-plane
 * errors vs genuine code/test errors so host ledger errors are never fed back
 * into a worker as "Host validation failed".
 */
export function classifyLedgerVsCodeError(
  errorText: string,
  authorizedPaths: readonly string[],
): LedgerVsCodeClassification {
  const normalizedAuthorized = new Set(authorizedPaths.map(normalizeRepoPath));
  const lines = errorText
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  const matchedSignals = new Set<string>();
  const ledgerErrorLines: string[] = [];
  const codeErrorLines: string[] = [];

  for (const line of lines) {
    // Explicit code/test runtime or assertion errors always stay in code feedback.
    if (CODE_OR_TEST_ERROR_RE.test(line)) {
      codeErrorLines.push(line);
      continue;
    }

    let lineMatchedLedger = false;
    for (const pat of HOST_LEDGER_ERROR_PATTERNS) {
      if (
        pat.guardedFile &&
        hasAuthorizedBasename(normalizedAuthorized, pat.guardedFile)
      ) {
        continue;
      }
      if (pat.re.test(line)) {
        matchedSignals.add(pat.signal);
        lineMatchedLedger = true;
      }
    }

    if (lineMatchedLedger) {
      ledgerErrorLines.push(line);
      continue;
    }

    codeErrorLines.push(line);
  }

  const signals = [...matchedSignals];
  if (signals.length === 0) {
    return {
      category: 'code_or_test_error',
      isHostLedgerError: false,
      shouldForwardToWorker: true,
      matchedLedgerSignals: [],
      codeErrorLines,
      ledgerErrorLines: [],
      sanitizedFeedbackForWorker: lines.join('\n'),
    };
  }

  if (codeErrorLines.length === 0) {
    return {
      category: 'host_ledger_error',
      isHostLedgerError: true,
      shouldForwardToWorker: false,
      matchedLedgerSignals: signals,
      codeErrorLines: [],
      ledgerErrorLines,
      sanitizedFeedbackForWorker: '',
    };
  }

  return {
    category: 'mixed',
    isHostLedgerError: true,
    shouldForwardToWorker: true,
    matchedLedgerSignals: signals,
    codeErrorLines,
    ledgerErrorLines,
    sanitizedFeedbackForWorker: codeErrorLines.join('\n'),
  };
}
