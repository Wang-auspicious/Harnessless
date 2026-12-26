import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import {TEST_POLICY_PATH} from '../verification/testing/qa-lead.ts';
import type {
  WorkerEscalationKind,
  WorkerEscalationOption,
  WorkerEscalationRequest,
} from './types.ts';
import {DEFAULT_QUESTION_STALE_MS} from './wip-governor.ts';

export const WORKER_PERMISSION_ESCALATION_COMMAND_ID =
  'worker.escalation.permission';

export type WorkerEscalationRoute =
  'coordinator' | 'host_approval_card' | 'host_decision_card';

export interface SubmitWorkerEscalationResult {
  readonly questionId: string;
  readonly route: WorkerEscalationRoute;
  readonly linkedCardId: string | null;
  readonly linkedPacketId: string | null;
  readonly linkedDecisionId: string | null;
  readonly linkedApprovalId: string | null;
  readonly coordinatorMayAllow: boolean;
  readonly redactedSecretsCount: number;
  readonly redactionCrossedNewline: boolean;
  readonly suspendTurn: true;
}

export interface ResolveEscalationInput {
  readonly questionId?: string;
  readonly decisionId?: string;
  readonly approvalId?: string;
  readonly chosenOption: string;
  readonly answerText: string;
  readonly resolvedBy: 'coordinator' | 'human';
  readonly actorId?: string;
}

export interface ResolveEscalationResult {
  readonly questionId: string;
  readonly runId: string;
  readonly dispatchId: string;
  readonly resumedThreadId: string | null;
  readonly providerSessionId: string | null;
  readonly resumeInstruction: string | null;
  readonly alreadyResolved: boolean;
  readonly linkedPacketId: string | null;
  readonly linkedDecisionId: string | null;
  readonly linkedApprovalId: string | null;
}

export interface EscalationResolutionResumeEvent {
  readonly questionId: string;
  readonly runId: string;
  readonly dispatchId: string;
  readonly threadId: string | null;
  readonly providerSessionId: string | null;
  readonly kind: WorkerEscalationKind;
  readonly chosenOption: string;
  readonly answerText: string;
  readonly resolvedBy: 'coordinator' | 'human';
  readonly resumeInstruction: string;
}

export interface PendingWorkerEscalationSummary {
  readonly questionId: string;
  readonly runId: string;
  readonly dispatchId: string;
  readonly threadId: string | null;
  readonly kind: WorkerEscalationKind;
  readonly title: string;
  readonly linkedPacketId: string | null;
  readonly linkedDecisionId: string | null;
  readonly linkedApprovalId: string | null;
  readonly createdAt: string;
}

export interface EscalationBridgeServiceOptions {
  readonly afterCommit?: (cb: () => void) => void;
  readonly onEscalationSubmitted?: (event: {
    readonly questionId: string;
    readonly runId: string;
    readonly dispatchId: string;
    readonly threadId: string;
    readonly kind: WorkerEscalationKind;
    readonly route: WorkerEscalationRoute;
    readonly linkedCardId: string | null;
    readonly linkedPacketId: string | null;
    readonly linkedDecisionId: string | null;
    readonly linkedApprovalId: string | null;
    readonly coordinatorMayAllow: boolean;
  }) => void;
  readonly onEscalationResolved?: (
    event: EscalationResolutionResumeEvent,
  ) => void;
}

export interface MaskedTextResult {
  readonly masked: string;
  readonly redactedCount: number;
  readonly crossedNewline: boolean;
}

interface StoredEscalationPayload {
  readonly threadId?: string;
  readonly title?: string;
  readonly detail?: string;
  readonly inspectedFiles?: readonly string[];
  readonly conflictingReqIds?: readonly string[];
  readonly requestedScope?: readonly string[];
  readonly requestedCommand?: string;
  readonly options?: readonly WorkerEscalationOption[];
  readonly recommendedOption?: string;
  readonly safeDefaultAction?: string;
  readonly coordinatorMayAllow?: boolean;
  readonly redactionCrossedNewline?: boolean;
  readonly redactedSecretsCount?: number;
}

const VALID_ESCALATION_KINDS = new Set<WorkerEscalationKind>([
  'question',
  'permission',
  'spec_conflict',
  'env_blocker',
]);

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function capabilityMatches(
  storedHash: string | null,
  providedCapability: string | undefined,
): boolean {
  if (!storedHash || !providedCapability?.trim()) return false;
  const computed = Buffer.from(sha256Hex(providedCapability), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return timingSafeEqual(computed, expected);
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    )
    .get(tableName);
  return Boolean(row);
}

function parseJsonObject<T>(raw: unknown): T | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as T)
      : null;
  } catch {
    return null;
  }
}

function normalizeScopePath(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function stripWindowsTrailingDotsAndSpaces(normalizedPath: string): string {
  return normalizedPath
    .split('/')
    .map(segment => segment.replace(/[. ]+$/g, ''))
    .join('/');
}

const HOST_AUTH_DIR_RE =
  /(?:^|\/)(?:\.harnessless|\.codex|\.claude|\.pi|\.ssh|\.env|\.git\/hooks)(?:\/|$)/i;

const HOST_AUTH_FILE_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.npmrc|\.netrc|\.pypirc|auth\.json|credentials(?:\.[^/]+)?|secrets?(?:\.[^/]+)?|user_config\.json|host[-_]?auth[^/]*|oauth[^/]*\.json|\.git\/config|[^/]+\.(?:sqlite|sqlite3|db)(?:-(?:wal|shm|journal))?)$/i;

const FROZEN_LEDGER_OR_TEST_SPEC_PATH_RE =
  /(?:^|\/)docs\/changes\/[^/]+\/(?:test|evidence|verification)\.md$/i;

const TEST_FILE_PATH_RE =
  /(?:^|\/)(?:__tests__|tests?|spec|verify)\/|(?:\.(?:test|spec|verify)\.[a-z0-9]+$)/i;

const ASSERTION_TAMPERING_INTENT_RE =
  /(?:篡改|放宽|弱化|跳过|禁用|删除|移除|绕过)[^\n]{0,24}(?:冻结|验收|断言|测试|QA\s*策略|test\s*policy)|(?:tamper|weaken|relax|skip|disable|delete|remove|bypass)[^\n]{0,30}(?:frozen|acceptance|assertion|test\s*policy|qa\s*policy|\.testpilot-qa\.json)|\.(?:skip|only)\s*\(|\b(?:xit|xdescribe|xtest|updateSnapshots)\b|--(?:test-)?update-snapshots\b|(?:jest|vitest|playwright|pytest|mocha|ava|node|npm|npx|pnpm|yarn)\b[^\n]*\s-u(?:\s|$)/i;

const HOST_AUTH_COMMAND_RE =
  /(?:\.testpilot-qa\.json|\bauth\.json\b|\bcredentials(?:\.[^/\s"']+)?\b|user_config\.json|\.(?:harnessless|codex|claude|pi|ssh)(?:\/|\s|["'`;]|$)|(?:^|[\s"'`=;])\.env(?:\.[A-Za-z0-9_-]+|\/|\s|["'`;]|$)|(?:^|[\s"'`/])\.npmrc\b|[^/\s"']+\.(?:sqlite|sqlite3|db)(?:-(?:wal|shm|journal))?(?:\s|["'`;]|$)|\.git\/(?:config|hooks)|git\s+config\b|\bcore\.hooksPath\b|--no-verify\b|HARNESSLESS_BRIDGE_TOKEN|HARNESSLESS_DISPATCH_CAPABILITY)/i;

const FROZEN_SPEC_WRITE_COMMAND_RE =
  /(?:(?:>|>>|\btee\b|\bsed\s+-i\b|\brm\b|\bmv\b|\bcp\b|Set-Content|Out-File|Add-Content|Remove-Item|writeFileSync|unlink|truncate)[^\n]{0,160}docs\/changes\/[^/\s"']+\/(?:test|evidence|verification)\.md|docs\/changes\/[^/\s"']+\/(?:test|evidence|verification)\.md[^\n]{0,80}(?:>|>>|\btee\b|Set-Content|Out-File|Add-Content|writeFileSync))/i;

/**
 * Enforces hard security red lines on `kind === 'permission'` worker
 * escalations before any persistence occurs.
 */
export function validatePermissionEscalationRedLines(
  req: WorkerEscalationRequest,
): void {
  if (req.kind !== 'permission') return;

  const scopes = (req.requestedScope ?? [])
    .map(item => item.trim())
    .filter(Boolean);
  const command = (req.requestedCommand ?? '').trim();
  const normalizedCommand = command.replace(/\\/g, '/');
  const narrative = `${req.title}\n${req.detail}`;

  for (const rawPath of scopes) {
    const normalized = normalizeScopePath(rawPath);

    if (
      normalized.includes('\0') ||
      normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized) ||
      normalized.startsWith('~') ||
      normalized.split('/').includes('..')
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        `Permission escalation rejected by hard red line (path_traversal): "${rawPath}" escapes workspace boundaries.`,
        403,
        {redLine: 'path_traversal', target: rawPath},
      );
    }

    const lower = stripWindowsTrailingDotsAndSpaces(normalized).toLowerCase();

    if (
      lower === TEST_POLICY_PATH.toLowerCase() ||
      lower.endsWith(`/${TEST_POLICY_PATH.toLowerCase()}`)
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        `Permission escalation rejected by hard red line (protected_test_policy): workers may never modify ${TEST_POLICY_PATH}.`,
        403,
        {redLine: 'protected_test_policy', target: rawPath},
      );
    }

    if (HOST_AUTH_DIR_RE.test(lower) || HOST_AUTH_FILE_RE.test(lower)) {
      throw new ForgeError(
        'POLICY_DENIED',
        `Permission escalation rejected by hard red line (host_auth_config): workers may never access or modify host authentication/runtime configuration "${rawPath}".`,
        403,
        {redLine: 'host_auth_config', target: rawPath},
      );
    }

    if (FROZEN_LEDGER_OR_TEST_SPEC_PATH_RE.test(lower)) {
      throw new ForgeError(
        'POLICY_DENIED',
        `Permission escalation rejected by hard red line (frozen_acceptance_contract): workers may not modify frozen verification/test contract "${rawPath}".`,
        403,
        {redLine: 'frozen_acceptance_contract', target: rawPath},
      );
    }

    if (
      TEST_FILE_PATH_RE.test(lower) &&
      ASSERTION_TAMPERING_INTENT_RE.test(narrative)
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        `Permission escalation rejected by hard red line (frozen_assertion_tampering): cannot grant permission to weaken, skip, or tamper with frozen assertions in "${rawPath}".`,
        403,
        {redLine: 'frozen_assertion_tampering', target: rawPath},
      );
    }
  }

  if (normalizedCommand) {
    if (
      normalizedCommand
        .toLowerCase()
        .includes(TEST_POLICY_PATH.toLowerCase()) ||
      HOST_AUTH_COMMAND_RE.test(normalizedCommand)
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'Permission escalation rejected by hard red line (protected_command_target): requested command targets protected QA policy, host authentication, or verification bypass flags.',
        403,
        {redLine: 'protected_command_target'},
      );
    }
    if (
      FROZEN_SPEC_WRITE_COMMAND_RE.test(normalizedCommand) ||
      ASSERTION_TAMPERING_INTENT_RE.test(normalizedCommand)
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'Permission escalation rejected by hard red line (frozen_assertion_tampering): requested command attempts to bypass or mutate frozen test assertions.',
        403,
        {redLine: 'frozen_assertion_tampering'},
      );
    }
  }

  if (
    narrative.toLowerCase().includes(TEST_POLICY_PATH.toLowerCase()) &&
    /(?:修改|编辑|更新|删除|覆盖|放宽|绕过|edit|modify|update|delete|overwrite|relax|bypass)/i.test(
      narrative,
    )
  ) {
    throw new ForgeError(
      'POLICY_DENIED',
      `Permission escalation rejected by hard red line (protected_test_policy): cannot request modification of ${TEST_POLICY_PATH}.`,
      403,
      {redLine: 'protected_test_policy'},
    );
  }

  if (ASSERTION_TAMPERING_INTENT_RE.test(narrative)) {
    throw new ForgeError(
      'POLICY_DENIED',
      'Permission escalation rejected by hard red line (frozen_assertion_tampering): workers may not request permission to tamper with or weaken frozen acceptance assertions.',
      403,
      {redLine: 'frozen_assertion_tampering'},
    );
  }
}

interface TextSpan {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

function findCapabilitySpans(
  text: string,
  capability: string,
): {readonly spans: TextSpan[]; readonly crossedNewline: boolean} {
  const spans: TextSpan[] = [];
  let crossedNewline = false;
  const trimmedCap = capability.trim();
  if (trimmedCap.length < 6) return {spans, crossedNewline};

  // 1) Direct literal occurrences (also catches capabilities that themselves contain \n).
  let idx = 0;
  while (idx < text.length) {
    const found = text.indexOf(trimmedCap, idx);
    if (found === -1) break;
    const end = found + trimmedCap.length;
    if (/[\r\n]/.test(text.slice(found, end))) {
      crossedNewline = true;
    }
    spans.push({start: found, end, replacement: '[REDACTED_CAPABILITY]'});
    idx = end;
  }

  // 2) Line-continuation or newline-split occurrences of the capability token.
  // Strip optional backslash + newline + indentation while mapping back to original indices.
  const compactCap = trimmedCap.replace(/\\?\r?\n[ \t]*/g, '');
  if (compactCap.length >= 8 && /[\r\n]/.test(text)) {
    const compactChars: string[] = [];
    const origIndexMap: number[] = [];
    let i = 0;
    while (i < text.length) {
      const ch = text[i]!;
      if (
        ch === '\\' &&
        (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))
      ) {
        i += text[i + 1] === '\r' ? 3 : 2;
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
        continue;
      }
      compactChars.push(ch);
      origIndexMap.push(i);
      i += 1;
    }
    const compactText = compactChars.join('');
    let searchFrom = 0;
    while (searchFrom < compactText.length) {
      const hit = compactText.indexOf(compactCap, searchFrom);
      if (hit === -1) break;
      const origStart = origIndexMap[hit]!;
      const origEnd = origIndexMap[hit + compactCap.length - 1]! + 1;
      const slice = text.slice(origStart, origEnd);
      if (/[\r\n]/.test(slice)) {
        crossedNewline = true;
        spans.push({
          start: origStart,
          end: origEnd,
          replacement: '[REDACTED_CAPABILITY]',
        });
      }
      searchFrom = hit + compactCap.length;
    }
  }

  return {spans, crossedNewline};
}

const SECRET_REGEXES: readonly {
  readonly re: RegExp;
  readonly replace: (match: string, ...groups: string[]) => string;
}[] = [
  {
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED_PRIVATE_KEY]',
  },
  {
    re: /\bBearer(?:[ \t]+|[ \t]*\\?\r?\n[ \t]*)(["']?)([A-Za-z0-9._~+/=-]+(?:\\?\r?\n[ \t]*[A-Za-z0-9._~+/=-]+)*)\1/gi,
    replace: (match, quote, tokenPart) => {
      const cleanLen = (tokenPart ?? '').replace(/\\?\r?\n[ \t]*/g, '').length;
      if (cleanLen < 8) return match;
      const q = quote ?? '';
      return `Bearer ${q}[REDACTED_TOKEN]${q}`;
    },
  },
  {
    re: /(["']?)\b(x-harnessless-bridge-token|harnessless_bridge_token|harnessless_dispatch_capability|dispatch[_-]?capability|api[_-]?key|access[_-]?token|auth[_-]?token)\b\1\s*([:=])\s*(?:\\?\r?\n[ \t]*)?(["']?)(?:Bearer\s+)?([A-Za-z0-9._~+/=-]{8,}(?:\\?\r?\n[ \t]*[A-Za-z0-9._~+/=-]{4,})*)\4/gi,
    replace: (_m, keyQuote, key, sep, valQuote) =>
      `${keyQuote}${key}${keyQuote}${sep} ${valQuote}[REDACTED_TOKEN]${valQuote}`,
  },
  {
    re: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,})\b/g,
    replace: () => '[REDACTED_TOKEN]',
  },
];

function applyNonOverlappingSpans(
  text: string,
  spans: readonly TextSpan[],
): {readonly text: string; readonly count: number} {
  if (spans.length === 0) return {text, count: 0};
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  let out = '';
  let cursor = 0;
  let count = 0;
  for (const span of sorted) {
    if (span.start < cursor) continue;
    out += text.slice(cursor, span.start) + span.replacement;
    cursor = span.end;
    count += 1;
  }
  out += text.slice(cursor);
  return {text: out, count};
}

/**
 * Masks `dispatchCapability` and bearer/API secret tokens from escalation text
 * before persisting or rendering in UI cards. Tracks whether any redaction span
 * crossed a newline boundary so coordinator auto-approval can be forced off.
 */
export function maskEscalationText(
  text: string,
  dispatchCapability?: string,
): MaskedTextResult {
  if (!text) {
    return {masked: text, redactedCount: 0, crossedNewline: false};
  }

  let current = text;
  let redactedCount = 0;
  let crossedNewline = false;

  if (dispatchCapability) {
    const capResult = findCapabilitySpans(current, dispatchCapability);
    if (capResult.crossedNewline) crossedNewline = true;
    const applied = applyNonOverlappingSpans(current, capResult.spans);
    current = applied.text;
    redactedCount += applied.count;
  }

  for (const rule of SECRET_REGEXES) {
    rule.re.lastIndex = 0;
    current = current.replace(rule.re, (...args) => {
      const match = String(args[0]);
      const groups = args
        .slice(1, -2)
        .map(g => (typeof g === 'string' ? g : ''));
      const replaced = rule.replace(match, ...groups);
      if (replaced !== match) {
        redactedCount += 1;
        if (/[\r\n]/.test(match)) {
          crossedNewline = true;
        }
      }
      return replaced;
    });
  }

  return {masked: current, redactedCount, crossedNewline};
}

function maskUnknownValue(
  value: unknown,
  dispatchCapability: string,
  stats: {count: number; crossedNewline: boolean},
): unknown {
  if (typeof value === 'string') {
    const res = maskEscalationText(value, dispatchCapability);
    stats.count += res.redactedCount;
    if (res.crossedNewline) stats.crossedNewline = true;
    return res.masked;
  }
  if (Array.isArray(value)) {
    return value.map(item => maskUnknownValue(item, dispatchCapability, stats));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = maskUnknownValue(v, dispatchCapability, stats);
    }
    return out;
  }
  return value;
}

function buildResumeInstruction(input: {
  readonly questionId: string;
  readonly kind: WorkerEscalationKind;
  readonly chosenOption: string;
  readonly answerText: string;
  readonly resolvedBy: 'coordinator' | 'human';
}): string {
  const header = `[Host Resolution for ${input.questionId}] (${input.kind}) Resolved by ${input.resolvedBy} with "${input.chosenOption}". `;
  const compactAnswer = input.answerText.replace(/\s+/g, ' ').trim();
  const maxBody = Math.max(40, 480 - header.length);
  const body =
    compactAnswer.length > maxBody
      ? `${compactAnswer.slice(0, maxBody - 3)}...`
      : compactAnswer;
  return `${header}${body}`.trim();
}

export class EscalationBridgeService {
  private readonly db: DatabaseSync;
  private readonly options: EscalationBridgeServiceOptions;
  private savepointSeq = 0;

  constructor(db: DatabaseSync, options: EscalationBridgeServiceOptions = {}) {
    this.db = db;
    this.options = options;
    this.ensureDecisionPacketTable();
  }

  private ensureDecisionPacketTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS foundation_decision_packets (
        id TEXT PRIMARY KEY,
        project_path TEXT NOT NULL,
        title TEXT NOT NULL,
        background TEXT NOT NULL,
        scope TEXT NOT NULL,
        recommended_option TEXT NOT NULL,
        alternatives_json TEXT NOT NULL,
        safe_default_action TEXT NOT NULL,
        sla_expires_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        chosen_option TEXT,
        resolved_by TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_foundation_decision_packets_project
        ON foundation_decision_packets (project_path, status, sla_expires_at);
    `);
  }

  private withImmediateTxn<T>(fn: () => T): T {
    if (this.db.isTransaction) {
      const sp = `sp_esc_${++this.savepointSeq}`;
      this.db.exec(`SAVEPOINT ${sp}`);
      try {
        const result = fn();
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (error) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          this.db.exec(`RELEASE SAVEPOINT ${sp}`);
        } catch {
          // Ignore nested savepoint cleanup failure.
        }
        throw error;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure.
      }
      throw error;
    }
  }

  private scheduleAfterCommit(cb: () => void): void {
    if (this.options.afterCommit) {
      this.options.afterCommit(cb);
    } else {
      cb();
    }
  }

  private resolveThreadContext(
    threadId: string,
    dispatchId: string,
    expectedSessionId?: string | null,
    enforceStrictBinding = false,
  ): {
    readonly threadId: string | null;
    readonly sessionId: string | null;
    readonly botId: string | null;
    readonly worktreePath: string | null;
    readonly sourcePostId: string | null;
    readonly providerSessionId: string | null;
  } {
    let foundThreadId: string | null = threadId || null;
    let sessionId: string | null = null;
    let botId: string | null = null;
    let worktreePath: string | null = null;
    let sourcePostId: string | null = null;
    let providerSessionId: string | null = null;

    if (tableExists(this.db, 'chief_threads')) {
      const byIdRow = threadId
        ? (this.db
            .prepare(
              'SELECT id, session_id, bot_id, dispatch_id, worktree_path, source_post_id, provider_session_id FROM chief_threads WHERE id = ? LIMIT 1',
            )
            .get(threadId) as Record<string, unknown> | undefined)
        : undefined;
      const byDispatchRow = this.db
        .prepare(
          'SELECT id, session_id, bot_id, dispatch_id, worktree_path, source_post_id, provider_session_id FROM chief_threads WHERE dispatch_id = ? ORDER BY updated_at DESC LIMIT 1',
        )
        .get(dispatchId) as Record<string, unknown> | undefined;

      if (enforceStrictBinding) {
        if (byIdRow) {
          const rowDispatchId =
            typeof byIdRow.dispatch_id === 'string' ? byIdRow.dispatch_id : '';
          if (rowDispatchId !== dispatchId) {
            throw new ForgeError(
              'POLICY_DENIED',
              `Thread "${threadId}" is not bound to dispatch "${dispatchId}".`,
              403,
            );
          }
          if (
            expectedSessionId &&
            String(byIdRow.session_id ?? '') !== expectedSessionId
          ) {
            throw new ForgeError(
              'POLICY_DENIED',
              `Thread "${threadId}" belongs to a different session than run session "${expectedSessionId}".`,
              403,
            );
          }
        } else if (
          byDispatchRow &&
          threadId &&
          String(byDispatchRow.id) !== threadId
        ) {
          throw new ForgeError(
            'POLICY_DENIED',
            `Dispatch "${dispatchId}" is bound to thread "${String(byDispatchRow.id)}", not "${threadId}".`,
            403,
          );
        }
      }

      const row = byIdRow ?? byDispatchRow;

      if (row && typeof row === 'object') {
        const r = row;
        if (typeof r.id === 'string' && r.id) foundThreadId = r.id;
        if (typeof r.session_id === 'string' && r.session_id)
          sessionId = r.session_id;
        if (typeof r.bot_id === 'string' && r.bot_id) botId = r.bot_id;
        if (typeof r.worktree_path === 'string' && r.worktree_path)
          worktreePath = r.worktree_path;
        if (typeof r.source_post_id === 'string' && r.source_post_id)
          sourcePostId = r.source_post_id;
        if (typeof r.provider_session_id === 'string' && r.provider_session_id)
          providerSessionId = r.provider_session_id;
      }
    }

    if (
      !providerSessionId &&
      foundThreadId &&
      tableExists(this.db, 'orch_provider_threads')
    ) {
      const pRow = this.db
        .prepare(
          'SELECT native_session_id FROM orch_provider_threads WHERE app_thread_id = ? AND native_session_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1',
        )
        .get(foundThreadId) as Record<string, unknown> | undefined;
      if (pRow && typeof pRow.native_session_id === 'string') {
        providerSessionId = pRow.native_session_id;
      }
    }

    return {
      threadId: foundThreadId,
      sessionId,
      botId,
      worktreePath,
      sourcePostId,
      providerSessionId,
    };
  }

  private resolveProjectPath(
    sessionId: string | null,
    worktreePath: string | null,
    dispatchWorktreePath: string | null,
  ): string {
    if (sessionId && tableExists(this.db, 'v4_master_sessions')) {
      const row = this.db
        .prepare(
          'SELECT workspace_path FROM v4_master_sessions WHERE id = ? LIMIT 1',
        )
        .get(sessionId) as Record<string, unknown> | undefined;
      if (row && typeof row.workspace_path === 'string' && row.workspace_path) {
        return row.workspace_path;
      }
    }
    return worktreePath || dispatchWorktreePath || 'workspace';
  }

  submitWorkerEscalation(
    req: WorkerEscalationRequest,
  ): SubmitWorkerEscalationResult {
    if (!VALID_ESCALATION_KINDS.has(req.kind)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Unsupported escalation kind: ${String(req.kind)}`,
        400,
      );
    }
    if (
      !req.runId?.trim() ||
      !req.dispatchId?.trim() ||
      !req.threadId?.trim()
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Worker escalation requires runId, dispatchId, and threadId.',
        400,
      );
    }
    if (!req.dispatchCapability?.trim()) {
      throw new ForgeError(
        'POLICY_DENIED',
        'An active dispatchCapability is required for worker escalation.',
        403,
      );
    }
    if (!req.title?.trim() || !req.detail?.trim()) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Worker escalation requires non-empty title and detail.',
        400,
      );
    }

    // Hard red-line validation executes before any DB write or secret masking.
    validatePermissionEscalationRedLines(req);

    // Mask dispatchCapability and any bearer/API secrets across every field.
    const secretStats = {count: 0, crossedNewline: false};
    const mask = (value: string): string => {
      const res = maskEscalationText(value, req.dispatchCapability);
      secretStats.count += res.redactedCount;
      if (res.crossedNewline) secretStats.crossedNewline = true;
      return res.masked;
    };

    const sanitizedTitle = mask(req.title.trim());
    const sanitizedDetail = mask(req.detail.trim());
    const sanitizedInspectedFiles = (req.inspectedFiles ?? [])
      .map(item => mask(item.trim()))
      .filter(Boolean);
    const sanitizedConflictingReqIds = (req.conflictingReqIds ?? [])
      .map(item => mask(item.trim()))
      .filter(Boolean);
    const sanitizedRequestedScope = (req.requestedScope ?? [])
      .map(item => mask(item.trim()))
      .filter(Boolean);
    const sanitizedRequestedCommand = req.requestedCommand?.trim()
      ? mask(req.requestedCommand.trim())
      : undefined;
    const sanitizedSafeDefaultAction = req.safeDefaultAction?.trim()
      ? mask(req.safeDefaultAction.trim())
      : undefined;
    const sanitizedRecommendedOption = req.recommendedOption?.trim()
      ? mask(req.recommendedOption.trim())
      : undefined;
    const sanitizedOptions: WorkerEscalationOption[] = (req.options ?? []).map(
      option => ({
        id: mask(option.id.trim()),
        label: mask(option.label.trim()),
        tradeoff: mask(option.tradeoff.trim()),
        ...(option.specPatch !== undefined
          ? {
              specPatch: maskUnknownValue(
                option.specPatch,
                req.dispatchCapability,
                secretStats,
              ),
            }
          : {}),
      }),
    );

    // Multiline secret redaction ALWAYS forces human-only approval.
    // Spec conflicts (one-way-door decisions) are also human-only.
    const coordinatorMayAllow =
      req.kind !== 'spec_conflict' && !secretStats.crossedNewline;

    const committed = this.withImmediateTxn(() => {
      const runRow = this.db
        .prepare(
          'SELECT id, session_id, coordinator_handle, consumer_generation FROM orch_runs WHERE id = ? LIMIT 1',
        )
        .get(req.runId) as Record<string, unknown> | undefined;
      if (!runRow) {
        throw new ForgeError(
          'NOT_FOUND',
          `Unknown orchestration run "${req.runId}".`,
          404,
        );
      }

      const dispatchRow = this.db
        .prepare(
          'SELECT id, run_id, task_id, assignee_handle, worktree_path, capability_hash, capability_revoked_at, status FROM orch_dispatches WHERE id = ? LIMIT 1',
        )
        .get(req.dispatchId) as Record<string, unknown> | undefined;
      if (!dispatchRow || String(dispatchRow.run_id) !== req.runId) {
        throw new ForgeError(
          'NOT_FOUND',
          `Unknown dispatch "${req.dispatchId}" for run "${req.runId}".`,
          404,
        );
      }
      const dispatchStatus = String(dispatchRow.status);
      if (
        dispatchRow.capability_revoked_at ||
        dispatchStatus === 'completed' ||
        dispatchStatus === 'failed' ||
        dispatchStatus === 'circuit_broken'
      ) {
        throw new ForgeError(
          'POLICY_DENIED',
          `Dispatch "${req.dispatchId}" is no longer active for escalation.`,
          403,
        );
      }
      const storedCapabilityHash =
        typeof dispatchRow.capability_hash === 'string'
          ? dispatchRow.capability_hash
          : null;
      if (!capabilityMatches(storedCapabilityHash, req.dispatchCapability)) {
        throw new ForgeError(
          'POLICY_DENIED',
          'Dispatch capability verification failed.',
          403,
        );
      }

      const runSessionId =
        typeof runRow.session_id === 'string' && runRow.session_id
          ? runRow.session_id
          : null;
      const threadCtx = this.resolveThreadContext(
        req.threadId,
        req.dispatchId,
        runSessionId,
        true,
      );

      // Deduplicate / guard concurrent pending escalations for the same dispatch.
      const existingPending = this.db
        .prepare(
          `SELECT message_id, escalation_kind, linked_packet_id, linked_decision_id, linked_approval_id, payload_json
           FROM orch_questions
           WHERE dispatch_id = ? AND status = 'pending'
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(req.dispatchId) as Record<string, unknown> | undefined;
      if (existingPending) {
        const existingPayload = parseJsonObject<StoredEscalationPayload>(
          existingPending.payload_json,
        );
        const existingKind = String(
          existingPending.escalation_kind ?? 'question',
        ) as WorkerEscalationKind;
        const existingTitle = existingPayload?.title?.trim() ?? '';
        if (existingKind === req.kind && existingTitle === sanitizedTitle) {
          const existingPacketId =
            typeof existingPending.linked_packet_id === 'string'
              ? existingPending.linked_packet_id
              : null;
          const existingDecisionId =
            typeof existingPending.linked_decision_id === 'string'
              ? existingPending.linked_decision_id
              : null;
          const existingApprovalId =
            typeof existingPending.linked_approval_id === 'string'
              ? existingPending.linked_approval_id
              : null;
          const existingRoute: WorkerEscalationRoute =
            existingKind === 'permission'
              ? 'host_approval_card'
              : existingKind === 'spec_conflict'
                ? 'host_decision_card'
                : 'coordinator';
          return {
            deduplicated: true,
            receipt: {
              questionId: String(existingPending.message_id),
              route: existingRoute,
              linkedCardId:
                existingApprovalId ?? existingDecisionId ?? existingPacketId,
              linkedPacketId: existingPacketId,
              linkedDecisionId: existingDecisionId,
              linkedApprovalId: existingApprovalId,
              coordinatorMayAllow:
                existingPayload?.coordinatorMayAllow ?? coordinatorMayAllow,
              redactedSecretsCount:
                existingPayload?.redactedSecretsCount ?? secretStats.count,
              redactionCrossedNewline:
                existingPayload?.redactionCrossedNewline ??
                secretStats.crossedNewline,
              suspendTurn: true as const,
            },
          };
        }
        throw new ForgeError(
          'CONFLICT',
          `Dispatch "${req.dispatchId}" already has a pending escalation (${String(existingPending.message_id)}) awaiting resolution.`,
          409,
        );
      }

      const sessionId = threadCtx.sessionId ?? runSessionId;
      const projectPath = this.resolveProjectPath(
        sessionId,
        threadCtx.worktreePath,
        typeof dispatchRow.worktree_path === 'string'
          ? dispatchRow.worktree_path
          : null,
      );

      const questionId = makeId('msg');
      const ts = nowIso();
      const askerHandle = String(dispatchRow.assignee_handle);
      const coordinatorHandle = String(runRow.coordinator_handle);

      let route: WorkerEscalationRoute = 'coordinator';
      let linkedCardId: string | null = null;
      let linkedPacketId: string | null = null;
      let linkedDecisionId: string | null = null;
      let linkedApprovalId: string | null = null;

      let messageType: 'question' | 'escalation' | 'decision_gate' = 'question';
      let messagePriority: 'high' | 'urgent' =
        req.kind === 'env_blocker' ? 'urgent' : 'high';
      let recommendedDefault: string | null =
        sanitizedRecommendedOption ?? null;
      let questionOptionLabels: string[] = sanitizedOptions.map(
        o => `${o.id}: ${o.label}`,
      );

      if (req.kind === 'permission') {
        route = 'host_approval_card';
        messageType = 'escalation';
        messagePriority = 'high';

        const hasApprovalsTable = tableExists(this.db, 'v4_command_approvals');
        if (hasApprovalsTable) {
          if (!sessionId) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              'Permission escalation requires a bound sessionId for v4_command_approvals.',
              400,
            );
          }
          linkedApprovalId = `appr-${randomUUID().slice(0, 10)}`;
          linkedCardId = linkedApprovalId;
          const approvalArgs: Record<string, unknown> = {
            questionId,
            runId: req.runId,
            dispatchId: req.dispatchId,
            threadId: req.threadId,
            ...(sanitizedRequestedScope.length
              ? {requestedScope: sanitizedRequestedScope}
              : {}),
            ...(sanitizedRequestedCommand
              ? {requestedCommand: sanitizedRequestedCommand}
              : {}),
            detail: sanitizedDetail,
            coordinatorMayAllow,
            redactionCrossedNewline: secretStats.crossedNewline,
          };
          const payloadHash = sha256Canonical({
            commandId: WORKER_PERMISSION_ESCALATION_COMMAND_ID,
            args: approvalArgs,
            expectedRevision: 1,
          });
          const summaryParts = [
            `[Worker Permission] ${sanitizedTitle}`,
            sanitizedRequestedScope.length
              ? `Scope: ${sanitizedRequestedScope.join(', ')}`
              : '',
            sanitizedRequestedCommand
              ? `Command: ${sanitizedRequestedCommand}`
              : '',
            sanitizedDetail,
          ].filter(Boolean);
          const summary = summaryParts.join(' · ').slice(0, 1200);
          const riskTier = coordinatorMayAllow
            ? 'R2_MILESTONE_CONFIRM'
            : 'R3_EXTERNAL_OR_DESTRUCTIVE';

          const approvalActorId =
            threadCtx.botId ?? askerHandle.replace(/^bot:/i, '');
          this.db
            .prepare(
              `INSERT INTO v4_command_approvals
                (approval_id, session_id, command_id, actor_id, thread_id, post_id,
                 target_lock_key, expected_revision, payload_hash, input_json, summary,
                 risk_tier, status, created_at, source_post_id, request_key, expires_at,
                 worker_scope, worker_dispatch_id)
               VALUES (?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL, 1, ?)`,
            )
            .run(
              linkedApprovalId,
              sessionId,
              WORKER_PERMISSION_ESCALATION_COMMAND_ID,
              approvalActorId,
              req.threadId,
              `worker:permission:${req.dispatchId}:${questionId}`,
              payloadHash,
              JSON.stringify(approvalArgs),
              summary,
              riskTier,
              ts,
              threadCtx.sourcePostId,
              `worker-escalation:${req.dispatchId}:${questionId}`,
              req.dispatchId,
            );
        }
      } else if (req.kind === 'spec_conflict') {
        route = 'host_decision_card';
        messageType = 'decision_gate';
        messagePriority = 'urgent';

        const effectiveOptions: WorkerEscalationOption[] =
          sanitizedOptions.length >= 2
            ? sanitizedOptions
            : sanitizedOptions.length === 1
              ? [
                  sanitizedOptions[0]!,
                  {
                    id: 'keep_frozen_spec',
                    label: 'Keep frozen specification unchanged',
                    tradeoff:
                      'Preserve the existing frozen requirement and halt conflicting implementation.',
                  },
                ]
              : [
                  {
                    id: 'amend_spec_to_observed_fact',
                    label: 'Amend specification to match observed fact',
                    tradeoff:
                      'Unblocks implementation with a targeted specification amendment.',
                  },
                  {
                    id: 'keep_frozen_spec',
                    label: 'Keep frozen specification unchanged',
                    tradeoff:
                      'Requires alternative data or external resolution before proceeding.',
                  },
                ];

        const effectiveRecommended =
          recommendedDefault &&
          effectiveOptions.some(o => o.id === recommendedDefault)
            ? recommendedDefault
            : effectiveOptions[0]!.id;
        recommendedDefault = effectiveRecommended;
        questionOptionLabels = effectiveOptions.map(o => `${o.id}: ${o.label}`);

        const effectiveSafeDefault =
          sanitizedSafeDefaultAction ||
          'Keep worker turn suspended until human resolves the specification conflict.';

        linkedPacketId = `DEC-${randomUUID().slice(0, 8)}`;
        const slaExpiresAt = new Date(
          Date.now() + DEFAULT_QUESTION_STALE_MS,
        ).toISOString();
        const packetScope = sanitizedConflictingReqIds.length
          ? sanitizedConflictingReqIds.join(', ')
          : sanitizedInspectedFiles.join(', ') || 'spec_conflict';

        this.db
          .prepare(
            `INSERT INTO foundation_decision_packets (
              id, project_path, title, background, scope, recommended_option,
              alternatives_json, safe_default_action, sla_expires_at, status,
              chosen_option, resolved_by, created_at, resolved_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, NULL)`,
          )
          .run(
            linkedPacketId,
            projectPath,
            sanitizedTitle,
            sanitizedDetail,
            packetScope,
            effectiveRecommended,
            JSON.stringify(
              effectiveOptions.map(o => ({
                id: o.id,
                label: o.label,
                tradeoff: o.tradeoff,
              })),
            ),
            effectiveSafeDefault,
            slaExpiresAt,
            ts,
          );

        if (tableExists(this.db, 'v4_decision_items')) {
          if (!sessionId) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              'Spec conflict escalation requires a bound sessionId for v4_decision_items.',
              400,
            );
          }
          linkedDecisionId = `dec-${randomUUID().slice(0, 8)}`;
          linkedCardId = linkedDecisionId;
          const questionText = `${sanitizedTitle}\n${sanitizedDetail}`.slice(
            0,
            4000,
          );
          this.db
            .prepare(
              `INSERT INTO v4_decision_items
                (id, session_id, packet_id, question, options_json, recommended_option_id,
                 reversibility, status, doc_anchor, source_post_id, choice_key, revision,
                 created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 'one_way_door', 'open', ?, NULL, NULL, 1, ?, ?)`,
            )
            .run(
              linkedDecisionId,
              sessionId,
              linkedPacketId,
              questionText,
              JSON.stringify(
                effectiveOptions.map(o => ({
                  id: o.id,
                  label: o.label,
                  tradeoff: o.tradeoff,
                })),
              ),
              effectiveRecommended,
              sanitizedConflictingReqIds.length
                ? sanitizedConflictingReqIds.join(', ')
                : null,
              ts,
              ts,
            );
        } else {
          linkedCardId = linkedPacketId;
        }
      }

      const storedPayload: StoredEscalationPayload = {
        threadId: req.threadId,
        title: sanitizedTitle,
        detail: sanitizedDetail,
        ...(sanitizedInspectedFiles.length
          ? {inspectedFiles: sanitizedInspectedFiles}
          : {}),
        ...(sanitizedConflictingReqIds.length
          ? {conflictingReqIds: sanitizedConflictingReqIds}
          : {}),
        ...(sanitizedRequestedScope.length
          ? {requestedScope: sanitizedRequestedScope}
          : {}),
        ...(sanitizedRequestedCommand
          ? {requestedCommand: sanitizedRequestedCommand}
          : {}),
        ...(sanitizedOptions.length ? {options: sanitizedOptions} : {}),
        ...(recommendedDefault ? {recommendedOption: recommendedDefault} : {}),
        ...(sanitizedSafeDefaultAction
          ? {safeDefaultAction: sanitizedSafeDefaultAction}
          : {}),
        coordinatorMayAllow,
        redactionCrossedNewline: secretStats.crossedNewline,
        redactedSecretsCount: secretStats.count,
      };

      this.db
        .prepare(
          `INSERT INTO orch_messages
            (id, run_id, from_handle, to_handle, type, priority, subject, body, thread_id, payload_json, read, delivered_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
        )
        .run(
          questionId,
          req.runId,
          askerHandle,
          coordinatorHandle,
          messageType,
          messagePriority,
          `[${req.kind}] ${sanitizedTitle}`,
          sanitizedDetail,
          req.threadId,
          JSON.stringify({
            dispatchId: req.dispatchId,
            taskId: String(dispatchRow.task_id),
            escalationKind: req.kind,
            route,
            linkedPacketId,
            linkedDecisionId,
            linkedApprovalId,
            coordinatorMayAllow,
            redactionCrossedNewline: secretStats.crossedNewline,
          }),
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO orch_questions
            (message_id, run_id, dispatch_id, asker_handle, question, options_json, status,
             taken_by, context_summary, recommended_default,
             escalation_kind, payload_json, linked_packet_id, linked_decision_id, linked_approval_id,
             answer_message_id, answer_body, answered_by_generation, created_at, answered_at, closed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, NULL)`,
        )
        .run(
          questionId,
          req.runId,
          req.dispatchId,
          askerHandle,
          `${sanitizedTitle}\n${sanitizedDetail}`,
          JSON.stringify(questionOptionLabels),
          sanitizedDetail.slice(0, 600),
          recommendedDefault,
          req.kind,
          JSON.stringify(storedPayload),
          linkedPacketId,
          linkedDecisionId,
          linkedApprovalId,
          ts,
        );

      return {
        deduplicated: false,
        receipt: {
          questionId,
          route,
          linkedCardId,
          linkedPacketId,
          linkedDecisionId,
          linkedApprovalId,
          coordinatorMayAllow,
          redactedSecretsCount: secretStats.count,
          redactionCrossedNewline: secretStats.crossedNewline,
          suspendTurn: true as const,
        },
      };
    });

    if (!committed.deduplicated) {
      const receipt = committed.receipt;
      this.scheduleAfterCommit(() => {
        this.options.onEscalationSubmitted?.({
          questionId: receipt.questionId,
          runId: req.runId,
          dispatchId: req.dispatchId,
          threadId: req.threadId,
          kind: req.kind,
          route: receipt.route,
          linkedCardId: receipt.linkedCardId,
          linkedPacketId: receipt.linkedPacketId,
          linkedDecisionId: receipt.linkedDecisionId,
          linkedApprovalId: receipt.linkedApprovalId,
          coordinatorMayAllow: receipt.coordinatorMayAllow,
        });
      });
    }

    return committed.receipt;
  }

  private lookupQuestionRow(lookup: {
    readonly questionId?: string;
    readonly decisionId?: string;
    readonly approvalId?: string;
  }): Record<string, unknown> | null {
    if (!tableExists(this.db, 'orch_questions')) return null;

    if (lookup.questionId?.trim()) {
      const row = this.db
        .prepare('SELECT * FROM orch_questions WHERE message_id = ? LIMIT 1')
        .get(lookup.questionId.trim()) as Record<string, unknown> | undefined;
      if (row) return row;
    }
    if (lookup.decisionId?.trim()) {
      const row = this.db
        .prepare(
          'SELECT * FROM orch_questions WHERE linked_decision_id = ? LIMIT 1',
        )
        .get(lookup.decisionId.trim()) as Record<string, unknown> | undefined;
      if (row) return row;
    }
    if (lookup.approvalId?.trim()) {
      const row = this.db
        .prepare(
          'SELECT * FROM orch_questions WHERE linked_approval_id = ? LIMIT 1',
        )
        .get(lookup.approvalId.trim()) as Record<string, unknown> | undefined;
      if (row) return row;
    }
    return null;
  }

  findLinkedEscalation(lookup: {
    readonly questionId?: string;
    readonly decisionId?: string;
    readonly approvalId?: string;
  }): {
    readonly questionId: string;
    readonly runId: string;
    readonly dispatchId: string;
    readonly status: string;
    readonly kind: WorkerEscalationKind;
    readonly coordinatorMayAllow: boolean;
    readonly linkedPacketId: string | null;
    readonly linkedDecisionId: string | null;
    readonly linkedApprovalId: string | null;
  } | null {
    const row = this.lookupQuestionRow(lookup);
    if (!row) return null;
    const payload = parseJsonObject<StoredEscalationPayload>(row.payload_json);
    const kind = (
      VALID_ESCALATION_KINDS.has(
        String(row.escalation_kind) as WorkerEscalationKind,
      )
        ? String(row.escalation_kind)
        : 'question'
    ) as WorkerEscalationKind;
    const coordinatorMayAllow =
      payload?.coordinatorMayAllow !== undefined
        ? Boolean(payload.coordinatorMayAllow)
        : kind !== 'spec_conflict';
    return {
      questionId: String(row.message_id),
      runId: String(row.run_id),
      dispatchId: String(row.dispatch_id),
      status: String(row.status),
      kind,
      coordinatorMayAllow,
      linkedPacketId:
        typeof row.linked_packet_id === 'string' ? row.linked_packet_id : null,
      linkedDecisionId:
        typeof row.linked_decision_id === 'string'
          ? row.linked_decision_id
          : null,
      linkedApprovalId:
        typeof row.linked_approval_id === 'string'
          ? row.linked_approval_id
          : null,
    };
  }

  closeEscalationSilently(input: {
    readonly questionId?: string;
    readonly decisionId?: string;
    readonly approvalId?: string;
    readonly reason: string;
    readonly approvalStatus?: 'expired' | 'stale';
  }): boolean {
    if (
      !input.questionId?.trim() &&
      !input.decisionId?.trim() &&
      !input.approvalId?.trim()
    ) {
      return false;
    }

    return this.withImmediateTxn(() => {
      const row = this.lookupQuestionRow({
        questionId: input.questionId,
        decisionId: input.decisionId,
        approvalId: input.approvalId,
      });
      if (!row || String(row.status) !== 'pending') {
        return false;
      }

      const questionId = String(row.message_id);
      const linkedPacketId =
        typeof row.linked_packet_id === 'string' && row.linked_packet_id
          ? row.linked_packet_id
          : null;
      const linkedDecisionId =
        typeof row.linked_decision_id === 'string' && row.linked_decision_id
          ? row.linked_decision_id
          : null;
      const linkedApprovalId =
        typeof row.linked_approval_id === 'string' && row.linked_approval_id
          ? row.linked_approval_id
          : null;
      const ts = nowIso();
      const closeReason = input.reason.trim() || 'Escalation closed';

      const updated = this.db
        .prepare(
          `UPDATE orch_questions
           SET status = 'closed',
               answer_body = COALESCE(answer_body, ?),
               closed_at = ?
           WHERE message_id = ? AND status = 'pending'`,
        )
        .run(closeReason, ts, questionId);

      if (Number(updated.changes ?? 0) === 0) {
        return false;
      }

      if (
        linkedPacketId &&
        tableExists(this.db, 'foundation_decision_packets')
      ) {
        this.db
          .prepare(
            `UPDATE foundation_decision_packets
             SET status = 'stale',
                 resolved_at = COALESCE(resolved_at, ?)
             WHERE id = ? AND status = 'open'`,
          )
          .run(ts, linkedPacketId);
      }

      if (linkedDecisionId && tableExists(this.db, 'v4_decision_items')) {
        this.db
          .prepare(
            `UPDATE v4_decision_items
             SET status = 'deferred',
                 rationale = COALESCE(rationale, ?),
                 revision = revision + 1,
                 updated_at = ?
             WHERE id = ? AND status = 'open'`,
          )
          .run(closeReason, ts, linkedDecisionId);
      }

      if (linkedApprovalId && tableExists(this.db, 'v4_command_approvals')) {
        const nextApprovalStatus = input.approvalStatus ?? 'stale';
        this.db
          .prepare(
            `UPDATE v4_command_approvals
             SET status = ?,
                 decision_note = COALESCE(decision_note, ?),
                 decided_at = COALESCE(decided_at, ?),
                 response_kind = COALESCE(response_kind, ?)
             WHERE approval_id = ? AND status = 'pending'`,
          )
          .run(
            nextApprovalStatus,
            closeReason,
            ts,
            nextApprovalStatus === 'expired' ? 'auto' : 'worker-ended',
            linkedApprovalId,
          );
      }

      return true;
    });
  }

  resolveEscalationIfLinked(
    input: ResolveEscalationInput,
  ): ResolveEscalationResult | null {
    const existing = this.lookupQuestionRow({
      questionId: input.questionId,
      decisionId: input.decisionId,
      approvalId: input.approvalId,
    });
    if (!existing) return null;
    return this.resolveEscalation({
      ...input,
      questionId: String(existing.message_id),
    });
  }

  resolveEscalation(input: ResolveEscalationInput): ResolveEscalationResult {
    if (
      !input.questionId?.trim() &&
      !input.decisionId?.trim() &&
      !input.approvalId?.trim()
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'resolveEscalation requires questionId, decisionId, or approvalId.',
        400,
      );
    }

    const txnOut = this.withImmediateTxn(() => {
      const row = this.lookupQuestionRow({
        questionId: input.questionId,
        decisionId: input.decisionId,
        approvalId: input.approvalId,
      });
      if (!row) {
        throw new ForgeError(
          'NOT_FOUND',
          'Linked worker escalation question was not found.',
          404,
        );
      }

      const questionId = String(row.message_id);
      const runId = String(row.run_id);
      const dispatchId = String(row.dispatch_id);
      const askerHandle = String(row.asker_handle);
      const kind = (
        VALID_ESCALATION_KINDS.has(
          String(row.escalation_kind) as WorkerEscalationKind,
        )
          ? String(row.escalation_kind)
          : 'question'
      ) as WorkerEscalationKind;
      const linkedPacketId =
        typeof row.linked_packet_id === 'string' && row.linked_packet_id
          ? row.linked_packet_id
          : null;
      const linkedDecisionId =
        typeof row.linked_decision_id === 'string' && row.linked_decision_id
          ? row.linked_decision_id
          : null;
      const linkedApprovalId =
        typeof row.linked_approval_id === 'string' && row.linked_approval_id
          ? row.linked_approval_id
          : null;
      const payload = parseJsonObject<StoredEscalationPayload>(
        row.payload_json,
      );
      const storedThreadId =
        typeof payload?.threadId === 'string' ? payload.threadId : '';
      const threadCtx = this.resolveThreadContext(storedThreadId, dispatchId);

      // Idempotent duplicate check: already resolved -> zero duplicate side effects or wakeups.
      if (String(row.status) !== 'pending') {
        return {
          result: {
            questionId,
            runId,
            dispatchId,
            resumedThreadId: null,
            providerSessionId: threadCtx.providerSessionId,
            resumeInstruction: null,
            alreadyResolved: true,
            linkedPacketId,
            linkedDecisionId,
            linkedApprovalId,
          } satisfies ResolveEscalationResult,
          resumeEvent: null,
        };
      }

      // Enforce human-only guard when coordinatorMayAllow is false.
      const coordinatorMayAllow =
        payload?.coordinatorMayAllow !== undefined
          ? Boolean(payload.coordinatorMayAllow)
          : kind !== 'spec_conflict';
      if (input.resolvedBy === 'coordinator' && !coordinatorMayAllow) {
        throw new ForgeError(
          'POLICY_DENIED',
          `Escalation "${questionId}" requires human resolution (coordinator auto-approval is disabled).`,
          403,
        );
      }

      const ts = nowIso();
      const chosenOption = input.chosenOption.trim() || 'resolved';
      const answerText = input.answerText.trim() || chosenOption;
      const decidedBy = input.actorId?.trim() || input.resolvedBy;
      const resumeInstruction = buildResumeInstruction({
        questionId,
        kind,
        chosenOption,
        answerText,
        resolvedBy: input.resolvedBy,
      });

      const runRow = this.db
        .prepare(
          'SELECT consumer_generation FROM orch_runs WHERE id = ? LIMIT 1',
        )
        .get(runId) as Record<string, unknown> | undefined;
      const consumerGeneration =
        typeof runRow?.consumer_generation === 'number'
          ? runRow.consumer_generation
          : 1;

      const answerMessageId = makeId('msg');
      this.db
        .prepare(
          `INSERT INTO orch_messages
            (id, run_id, from_handle, to_handle, type, priority, subject, body, thread_id, payload_json, read, delivered_at, created_at)
           VALUES (?, ?, ?, ?, 'status', 'high', ?, ?, ?, ?, 0, NULL, ?)`,
        )
        .run(
          answerMessageId,
          runId,
          decidedBy,
          askerHandle,
          `Resolution for ${questionId}`,
          resumeInstruction,
          threadCtx.threadId ?? questionId,
          JSON.stringify({
            inReplyTo: questionId,
            dispatchId,
            chosenOption,
            resolvedBy: input.resolvedBy,
            linkedPacketId,
            linkedDecisionId,
            linkedApprovalId,
            providerSessionId: threadCtx.providerSessionId,
          }),
          ts,
        );

      const updateRes = this.db
        .prepare(
          `UPDATE orch_questions
           SET status = 'answered',
               taken_by = COALESCE(taken_by, ?),
               answer_message_id = ?,
               answer_body = ?,
               answered_by_generation = ?,
               answered_at = ?
           WHERE message_id = ? AND status = 'pending'`,
        )
        .run(
          `${input.resolvedBy}:${decidedBy}`,
          answerMessageId,
          resumeInstruction,
          consumerGeneration,
          ts,
          questionId,
        );

      if (Number(updateRes.changes ?? 0) === 0) {
        return {
          result: {
            questionId,
            runId,
            dispatchId,
            resumedThreadId: null,
            providerSessionId: threadCtx.providerSessionId,
            resumeInstruction: null,
            alreadyResolved: true,
            linkedPacketId,
            linkedDecisionId,
            linkedApprovalId,
          } satisfies ResolveEscalationResult,
          resumeEvent: null,
        };
      }

      if (
        linkedPacketId &&
        tableExists(this.db, 'foundation_decision_packets')
      ) {
        this.db
          .prepare(
            `UPDATE foundation_decision_packets
             SET status = 'resolved',
                 chosen_option = ?,
                 resolved_by = ?,
                 resolved_at = ?
             WHERE id = ? AND status <> 'resolved'`,
          )
          .run(chosenOption, decidedBy, ts, linkedPacketId);
      }

      if (linkedDecisionId && tableExists(this.db, 'v4_decision_items')) {
        const decisionStatus =
          chosenOption.toLowerCase() === 'deferred' ? 'deferred' : 'decided';
        this.db
          .prepare(
            `UPDATE v4_decision_items
             SET status = ?,
                 chosen_option_id = ?,
                 rationale = COALESCE(rationale, ?),
                 decided_by = ?,
                 revision = revision + 1,
                 updated_at = ?
             WHERE id = ? AND status = 'open'`,
          )
          .run(
            decisionStatus,
            decisionStatus === 'decided' ? chosenOption : null,
            answerText,
            decidedBy,
            ts,
            linkedDecisionId,
          );

        if (tableExists(this.db, 'v4_inbox_items')) {
          this.db
            .prepare(
              `UPDATE v4_inbox_items
               SET read = 1, resolved = 1, resolution_note = ?
               WHERE entity_type = 'decision' AND entity_id = ? AND resolved = 0`,
            )
            .run(answerText.slice(0, 200), linkedDecisionId);
        }
      }

      if (linkedApprovalId && tableExists(this.db, 'v4_command_approvals')) {
        const normalizedChoice = chosenOption.toLowerCase();
        const approvalStatus =
          normalizedChoice === 'rejected' ||
          normalizedChoice === 'reject' ||
          normalizedChoice === 'denied' ||
          normalizedChoice === 'deny'
            ? 'rejected'
            : normalizedChoice === 'expired'
              ? 'expired'
              : normalizedChoice === 'stale'
                ? 'stale'
                : 'approved';
        const responseKind =
          input.resolvedBy === 'human' ? 'person' : 'coordinator';
        this.db
          .prepare(
            `UPDATE v4_command_approvals
             SET status = ?,
                 decided_by = ?,
                 decision_note = COALESCE(decision_note, ?),
                 decided_at = ?,
                 response_kind = COALESCE(response_kind, ?)
             WHERE approval_id = ? AND status = 'pending'`,
          )
          .run(
            approvalStatus,
            decidedBy,
            answerText,
            ts,
            responseKind,
            linkedApprovalId,
          );
      }

      const resumeEvent: EscalationResolutionResumeEvent = {
        questionId,
        runId,
        dispatchId,
        threadId: threadCtx.threadId,
        providerSessionId: threadCtx.providerSessionId,
        kind,
        chosenOption,
        answerText,
        resolvedBy: input.resolvedBy,
        resumeInstruction,
      };

      return {
        result: {
          questionId,
          runId,
          dispatchId,
          resumedThreadId: threadCtx.threadId,
          providerSessionId: threadCtx.providerSessionId,
          resumeInstruction,
          alreadyResolved: false,
          linkedPacketId,
          linkedDecisionId,
          linkedApprovalId,
        } satisfies ResolveEscalationResult,
        resumeEvent,
      };
    });

    if (txnOut.resumeEvent) {
      const event = txnOut.resumeEvent;
      this.scheduleAfterCommit(() => {
        this.options.onEscalationResolved?.(event);
      });
    }
    return txnOut.result;
  }

  findPendingEscalationForDispatch(
    dispatchId: string,
  ): PendingWorkerEscalationSummary | null {
    if (!dispatchId.trim() || !tableExists(this.db, 'orch_questions')) {
      return null;
    }
    const row = this.db
      .prepare(
        `SELECT message_id, run_id, dispatch_id, escalation_kind, question,
                linked_packet_id, linked_decision_id, linked_approval_id,
                payload_json, created_at
         FROM orch_questions
         WHERE dispatch_id = ? AND status = 'pending'
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(dispatchId.trim()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapPendingRow(row);
  }

  findPendingEscalationForThread(
    threadId: string,
  ): PendingWorkerEscalationSummary | null {
    if (!threadId.trim() || !tableExists(this.db, 'orch_questions')) {
      return null;
    }
    const row = this.db
      .prepare(
        `SELECT message_id, run_id, dispatch_id, escalation_kind, question,
                linked_packet_id, linked_decision_id, linked_approval_id,
                payload_json, created_at
         FROM orch_questions
         WHERE status = 'pending'
           AND json_extract(payload_json, '$.threadId') = ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(threadId.trim()) as Record<string, unknown> | undefined;
    if (row) return this.mapPendingRow(row);

    if (tableExists(this.db, 'chief_threads')) {
      const tRow = this.db
        .prepare('SELECT dispatch_id FROM chief_threads WHERE id = ? LIMIT 1')
        .get(threadId.trim()) as Record<string, unknown> | undefined;
      if (tRow && typeof tRow.dispatch_id === 'string' && tRow.dispatch_id) {
        return this.findPendingEscalationForDispatch(tRow.dispatch_id);
      }
    }
    return null;
  }

  private mapPendingRow(
    row: Record<string, unknown>,
  ): PendingWorkerEscalationSummary {
    const payload = parseJsonObject<StoredEscalationPayload>(row.payload_json);
    const kind = (
      VALID_ESCALATION_KINDS.has(
        String(row.escalation_kind) as WorkerEscalationKind,
      )
        ? String(row.escalation_kind)
        : 'question'
    ) as WorkerEscalationKind;
    const rawQuestion = String(row.question ?? '');
    const title =
      payload?.title?.trim() ||
      rawQuestion.split(/\r?\n/)[0]?.trim() ||
      'Worker escalation pending';
    return {
      questionId: String(row.message_id),
      runId: String(row.run_id),
      dispatchId: String(row.dispatch_id),
      threadId: typeof payload?.threadId === 'string' ? payload.threadId : null,
      kind,
      title,
      linkedPacketId:
        typeof row.linked_packet_id === 'string' ? row.linked_packet_id : null,
      linkedDecisionId:
        typeof row.linked_decision_id === 'string'
          ? row.linked_decision_id
          : null,
      linkedApprovalId:
        typeof row.linked_approval_id === 'string'
          ? row.linked_approval_id
          : null,
      createdAt: String(row.created_at),
    };
  }
}
