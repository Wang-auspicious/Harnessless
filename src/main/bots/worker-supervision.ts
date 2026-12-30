/**
 * Human-Like Bot Supervision Engine.
 *
 * Models how a senior engineer actually supervises multiple AI coding agents
 * (especially while the human operator is AFK):
 * 1. Final-result-first by default, with zero-friction on-demand drill-down
 *    into intermediate tool calls, bash stdout/stderr, patches, and native
 *    session JSONL traces whenever a deliverable looks suspicious.
 * 2. Live worktree diff & scope audit (detecting zero-diff false claims,
 *    out-of-scope edits, and frozen-test tampering).
 * 3. Deterministic Anti-Laziness / Half-Done / Unverified / Thrashing / Stall
 *    turn evaluator that produces evidence-backed follow-up prompts for
 *    bounded autonomous self-correction before escalating to the human.
 * 4. Single-call Project Supervision Pulse combining WIP load, thread health
 *    anomalies, unread mailbox messages, and pending Decision Packets.
 */

import {execFileSync} from 'node:child_process';
import {win32} from 'node:path';
import {parseCommandChain} from '../verification/sandbox/command-chain.ts';
import {existsSync, readFileSync} from 'node:fs';
import type {DatabaseSync} from 'node:sqlite';
import {scopesOverlap} from '../core/glob-scope.ts';
import type {OrchestrationStore} from '../orchestration/store.ts';
import type {ChiefToolContext} from './chief-tool-contract.ts';
import {
  evaluateProjectWip,
  type ActiveWipItem,
  type WipEvaluationReport,
} from '../orchestration/wip-governor.ts';
import type {DecisionPacketRecord} from '../orchestration/types.ts';

export type SupervisionVerdict =
  | 'complete'
  | 'slacking'
  | 'unverified'
  | 'scope_drift'
  | 'thrashing'
  | 'stalled'
  | 'failed';

export interface SupervisionSignal {
  readonly code:
    | 'SLACKING_PLACEHOLDER'
    | 'ZERO_DIFF_CLAIM_MISMATCH'
    | 'UNVERIFIED_COMPLETION'
    | 'FAILED_LAST_CHECK'
    | 'WORKER_FAILED'
    | 'SCOPE_DRIFT'
    | 'FROZEN_TEST_TAMPER'
    | 'REPEATED_TOOL_FAILURE'
    | 'HEARTBEAT_STALL'
    | 'EMPTY_REPLY';
  readonly severity: 'critical' | 'high' | 'medium';
  readonly evidence: string;
  readonly suggestedAction:
    | 'auto_followup'
    | 'inspect_trace'
    | 'rollback_or_reassign'
    | 'escalate_human';
}

export interface IntermediateTraceEntry {
  readonly eventId: number;
  readonly kind: string;
  readonly createdAt: string;
  readonly toolName: string | null;
  readonly status: string | null;
  readonly path: string | null;
  readonly summary: string;
  readonly diffAdd?: number;
  readonly diffDel?: number;
}

export interface ThreadIntermediateTraceResult {
  readonly threadId: string;
  readonly totalEvents: number;
  readonly returnedEvents: number;
  readonly toolCallCount: number;
  readonly failedToolCount: number;
  readonly testCommandsRun: readonly string[];
  readonly hasInteractiveCheck: boolean;
  readonly entries: readonly IntermediateTraceEntry[];
  readonly nativeSessionTail: readonly string[];
}

export interface WorktreeDiffInspection {
  readonly worktreePath: string;
  readonly headSha: string | null;
  readonly baseCommit: string | null;
  readonly hasNewCommits: boolean;
  readonly changedFiles: readonly string[];
  readonly untrackedFiles: readonly string[];
  readonly outOfScopeFiles: readonly string[];
  readonly frozenFilesTouched: readonly string[];
  readonly diffStat: string;
  readonly diffExcerpt: string;
  readonly addedLines: readonly string[];
}

export interface WorkerTurnAudit {
  readonly threadId: string;
  readonly verdict: SupervisionVerdict;
  readonly healthy: boolean;
  readonly signals: readonly SupervisionSignal[];
  readonly changedFilesCount: number;
  readonly outOfScopeFiles: readonly string[];
  readonly testCommandsRunCount: number;
  readonly autoNudgeCount: number;
  readonly maxAutoNudges: number;
  readonly canAutoContinue: boolean;
  readonly autoFollowUpPrompt: string | null;
  readonly escalationSummary: string | null;
}

export interface ProjectSupervisionPulse {
  readonly projectId: string;
  readonly scannedAt: string;
  readonly wip: WipEvaluationReport;
  readonly totalThreads: number;
  readonly runningThreads: number;
  readonly stalledThreads: readonly {
    readonly threadId: string;
    readonly title: string;
    readonly botId: string;
    readonly staleMs: number;
  }[];
  readonly flaggedThreads: readonly {
    readonly threadId: string;
    readonly title: string;
    readonly status: string;
    readonly verdict: SupervisionVerdict;
    readonly topSignal: string;
  }[];
  readonly unreadMailboxCount: number;
  readonly pendingDecisionPackets: readonly DecisionPacketRecord[];
  readonly recommendedNextAction: string;
}

export const DEFAULT_MAX_AUTO_NUDGES = 2;
export const DEFAULT_STALL_THRESHOLD_MS = 8 * 60 * 1000;

const FROZEN_TEST_PATTERNS = [
  /^docs\/changes\/[^/]+\/test\.md$/i,
  /^verify\//i,
];

const SLACKING_REPLY_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly label: string;
}[] = [
  {
    pattern:
      /\b(?:left as an exercise|you can finish|remaining parts? (?:are )?(?:left|omitted)|implement(?:ed)? the (?:basic )?skeleton only|todo:\s*implement|not yet implemented)\b/i,
    label: 'reply admits partial/skeleton implementation',
  },
  {
    pattern:
      /(?:其余部分(?:可|请)?自行补充|剩下(?:的)?交给你|后续再补充实现|暂未实现完整逻辑|跳过(?:了)?测试|先写个占位|仅搭了框架)/,
    label: 'reply defers core implementation or skips tests',
  },
];

const SLACKING_DIFF_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly label: string;
}[] = [
  {
    pattern: /\b(?:TODO|FIXME)\b.*(?:implement|finish|fix|wire|handle|test)/i,
    label: 'added actionable TODO/FIXME placeholder in diff',
  },
  {
    pattern: /throw\s+new\s+Error\(\s*['"`](?:not implemented|todo|stub)/i,
    label: 'added throw Error("not implemented") stub in diff',
  },
  {
    pattern: /\bNotImplementedError\b|pass\s+#\s*todo/i,
    label: 'added NotImplemented stub in diff',
  },
];

const IMPL_CLAIM_PATTERN =
  /(?:\b(?:implemented|updated|modified|added|fixed|refactored|created|wired|completed)\b|(?:已实现|已修改|已修复|已完成|已新增|已重构|已写入))/i;

const VERIFICATION_CLAIM_PATTERN =
  /(?:\b(?:all tests? pass(?:ed)?|tests? pass(?:ed)?|verified|build succeeded|typecheck passed)\b|(?:测试(?:全部)?通过|验收通过|构建通过|已验证通过))/i;

const TEST_FILE_PATTERN =
  /(?:^|\/)(?:__tests__|tests?|specs?|e2e|fixtures)\/|(?:^|[./_-])(?:test|spec|verify)(?:[._-]|$)/i;

const TEST_CMD_PATTERN =
  /(?:\b(?:test|pytest|vitest|jest|mocha|cargo\s+test|go\s+test|tsc|typecheck|lint|build|verify|smoke|probe)\b|--test\b)/i;

const BROWSER_ACTION =
  /(?:^|[._/-])(?:browser|playwright|cdp)[._/-](?:click|navigate|snapshot|take_screenshot|screenshot|fill|press_key|run_code|evaluate|drag|select_option)$/i;

function needsInteractiveCheck(goal: string) {
  return goal
    .split(/[。；，\n.!?;]/)
    .some(
      clause =>
        !/(?:无需|不得|禁止|不用|不要|不必|不允许|do not|don't|without|no need to)/i.test(
          clause,
        ) &&
        /实机(?:验收|验证|复验|实测|测试|点击)|实际(?:点击|点开|操作|截图|打开页面)|实点|(?:浏览器|页面)(?:里|中|上)?(?:点击|操作|实测)|(?:run|perform|capture|click|open|test)\b.{0,48}\b(?:browser|playwright|puppeteer|end-to-end|screenshots?)\b/i.test(
          clause,
        ),
    );
}

const BROWSER_TARGET =
  /(?:^|[:_./\\-])(?:browser|cdp|e2e|screenshot|visual|playwright|puppeteer|selenium)(?:$|[:_./\\-])/i;

function isBrowserCheck(command: string, unwrap = true): boolean {
  if (
    !command ||
    /(?:^|\s)(?:--help|--version|--list|--dry-run)(?:$|\s)/i.test(command)
  )
    return false;
  try {
    return parseCommandChain(command).some(({executable, args}) => {
      const program = win32
        .basename(executable)
        .toLowerCase()
        .replace(/\.(exe|cmd)$/, '');
      if (unwrap && /^(?:pwsh|powershell|bash|sh|cmd)$/.test(program)) {
        const index = args.findIndex(arg => /^(?:-command|-c|\/c)$/i.test(arg));
        return (
          index >= 0 && isBrowserCheck(args.slice(index + 1).join(' '), false)
        );
      }
      if (['npm', 'yarn', 'pnpm', 'bun'].includes(program))
        return args[0] === 'run' && BROWSER_TARGET.test(args[1] ?? '');
      if (
        program === 'npx' ||
        program === 'playwright' ||
        program === 'cypress'
      ) {
        const [tool, action] = program === 'npx' ? args : [program, ...args];
        return (
          (tool === 'playwright' &&
            ['test', 'screenshot'].includes(action ?? '')) ||
          (tool === 'cypress' && action === 'run')
        );
      }
      if (!/^(?:node|python(?:3)?|py|pytest|electron)$/.test(program))
        return false;
      const script = args.find(arg => !arg.startsWith('-'));
      if (script === 'pytest' || program === 'pytest')
        return args.some(arg => BROWSER_TARGET.test(arg));
      return (
        !!script &&
        BROWSER_TARGET.test(script) &&
        /\.(?:[cm]?js|[cm]?ts|py)$/i.test(script)
      );
    });
  } catch {
    return false;
  }
}

function normalizeRel(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function safeParseJson(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed event JSON.
  }
  return {};
}

function runGitSafe(worktreePath: string, args: string[]): string {
  if (!worktreePath || !existsSync(worktreePath)) return '';
  try {
    return execFileSync(
      'git',
      [
        '--no-optional-locks',
        '--no-pager',
        '-c',
        'core.quotepath=false',
        '-C',
        worktreePath,
        ...args,
      ],
      {
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
      },
    );
  } catch {
    return '';
  }
}

export function readThreadIntermediateTrace(
  db: DatabaseSync,
  threadId: string,
  options?: {
    readonly kinds?: readonly string[];
    readonly limit?: number;
    readonly includeNativeTailLines?: number;
    readonly currentTurnOnly?: boolean;
    readonly nativeSessionFile?: string | null;
  },
): ThreadIntermediateTraceResult {
  const limit = Math.max(1, Math.min(options?.limit ?? 40, 120));
  const allowedKinds = options?.kinds?.length
    ? new Set(options.kinds)
    : new Set([
        'tool-call',
        'tool-result',
        'thinking',
        'gate',
        'checkpoint',
        'failed-checkpoint',
        'worker-start',
        'worker-end',
        'worker-failed',
        'supervision-audit',
        'assistant-message',
      ]);

  const rows = db
    .prepare(
      `SELECT id, kind, data_json, created_at
       FROM chief_thread_events
       WHERE thread_id = ?
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(threadId, Math.max(limit * 3, 120)) as Record<string, unknown>[];

  const totalRow = db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM chief_thread_events WHERE thread_id = ?',
    )
    .get(threadId) as {cnt?: number} | undefined;

  if (options?.currentTurnOnly) {
    const start = rows.findIndex(row => row.kind === 'worker-start');
    if (start >= 0) rows.length = start + 1;
  }
  const filtered = rows
    .filter(r => allowedKinds.has(String(r.kind ?? '')))
    .slice(0, limit)
    .reverse();

  let toolCallCount = 0;
  let failedToolCount = 0;
  const testCommandsRun: string[] = [];
  let hasInteractiveCheck = false;

  const entries: IntermediateTraceEntry[] = filtered.map(r => {
    const kind = String(r.kind ?? '');
    const data = safeParseJson(r.data_json);
    const toolName =
      typeof data.toolName === 'string'
        ? data.toolName
        : typeof data.tool === 'string'
          ? data.tool
          : null;
    const status = typeof data.status === 'string' ? data.status : null;
    const path = typeof data.path === 'string' ? data.path : null;

    if (kind === 'tool-call' || kind === 'tool-result') {
      toolCallCount++;
      if (status === 'failed' || status === 'error') {
        failedToolCount++;
      }
    }

    const rawCmd =
      typeof data.command === 'string'
        ? data.command
        : typeof data.toolInput === 'string'
          ? data.toolInput
          : typeof data.summary === 'string'
            ? data.summary
            : typeof data.output === 'string'
              ? data.output
              : typeof data.text === 'string'
                ? data.text
                : JSON.stringify(data);

    const result = kind === 'tool-result' || kind === 'gate';
    const success =
      result &&
      status !== 'failed' &&
      status !== 'error' &&
      data.passed !== false &&
      (data.exitCode === undefined || data.exitCode === 0) &&
      (data.passed === true ||
        status === 'completed' ||
        status === 'done' ||
        status === 'passed');
    const command = typeof data.command === 'string' ? data.command : '';
    const browserCommand = result && isBrowserCheck(command);
    if (result && (browserCommand || BROWSER_ACTION.test(toolName ?? '')))
      hasInteractiveCheck = success;
    if (
      success &&
      (kind === 'gate' || TEST_CMD_PATTERN.test(command) || browserCommand)
    ) {
      const compact = rawCmd.replace(/\s+/g, ' ').trim().slice(0, 180);
      if (compact && !testCommandsRun.includes(compact)) {
        testCommandsRun.push(compact);
      }
    }

    const summary = String(
      data.summary ??
        data.output ??
        data.text ??
        data.error ??
        data.reason ??
        JSON.stringify(data),
    ).slice(0, 500);

    return {
      eventId: Number(r.id ?? 0),
      kind,
      createdAt: String(r.created_at ?? ''),
      toolName,
      status,
      path,
      summary,
      ...(typeof data.diffAdd === 'number' ? {diffAdd: data.diffAdd} : {}),
      ...(typeof data.diffDel === 'number' ? {diffDel: data.diffDel} : {}),
    };
  });

  const nativeSessionTail: string[] = [];
  const tailLines = Math.max(
    0,
    Math.min(options?.includeNativeTailLines ?? 0, 50),
  );
  if (
    tailLines > 0 &&
    options?.nativeSessionFile &&
    existsSync(options.nativeSessionFile)
  ) {
    try {
      const content = readFileSync(options.nativeSessionFile, 'utf8');
      const lines = content.split(/\r?\n/).filter(Boolean);
      for (const line of lines.slice(-tailLines)) {
        nativeSessionTail.push(line.slice(0, 400));
      }
    } catch {
      // Ignore unreadable native session file.
    }
  }

  return {
    threadId,
    totalEvents: Number(totalRow?.cnt ?? rows.length),
    returnedEvents: entries.length,
    toolCallCount,
    failedToolCount,
    testCommandsRun,
    hasInteractiveCheck,
    entries,
    nativeSessionTail,
  };
}

export function inspectThreadWorktreeDiff(input: {
  readonly worktreePath: string;
  readonly baseCommit?: string | null;
  readonly targetFiles?: readonly string[];
  readonly maxDiffChars?: number;
}): WorktreeDiffInspection {
  const maxDiffChars = Math.max(1, Math.min(input.maxDiffChars ?? 8000, 32000));
  const headSha =
    runGitSafe(input.worktreePath, ['rev-parse', 'HEAD']).trim() || null;
  const baseCommit = input.baseCommit?.trim() || null;
  const hasNewCommits = Boolean(
    headSha && baseCommit && headSha !== baseCommit,
  );

  const changedSet = new Set<string>();
  const untrackedFiles: string[] = [];

  const prefix = runGitSafe(input.worktreePath, [
    'rev-parse',
    '--show-prefix',
  ]).replace(/\r?\n$/, '');
  const statusOut = runGitSafe(input.worktreePath, [
    'status',
    '--porcelain=v1',
    '--no-renames',
    '-z',
    '-uall',
    '--',
    '.',
  ]);
  for (const entry of statusOut.split('\0')) {
    const path = entry.slice(3);
    if (!path.startsWith(prefix) || path.length === prefix.length) continue;
    const file = path.slice(prefix.length);
    changedSet.add(file);
    if (entry.startsWith('?? ')) untrackedFiles.push(file);
  }

  if (hasNewCommits && baseCommit) {
    const commitFiles = runGitSafe(input.worktreePath, [
      'diff',
      '--relative',
      '--no-renames',
      '--name-only',
      '-z',
      `${baseCommit}..HEAD`,
      '--',
      '.',
    ]);
    for (const name of commitFiles.split('\0')) if (name) changedSet.add(name);
  }

  const changedFiles = [...changedSet].sort();
  const targetPatterns = (input.targetFiles ?? [])
    .map(normalizeRel)
    .filter(Boolean);

  const outOfScopeFiles =
    targetPatterns.length > 0
      ? changedFiles.filter(
          f =>
            !scopesOverlap([f], targetPatterns) && !targetPatterns.includes(f),
        )
      : [];

  const frozenFilesTouched = changedFiles.filter(f => {
    const isFrozen = FROZEN_TEST_PATTERNS.some(re => re.test(f));
    if (!isFrozen) return false;
    const explicitlyAuthorized =
      targetPatterns.length > 0 &&
      (scopesOverlap([f], targetPatterns) || targetPatterns.includes(f));
    return !explicitlyAuthorized;
  });

  const changes = (format: string) => {
    const args = [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--relative',
      format,
    ];
    const ranges = hasNewCommits && baseCommit ? [[`${baseCommit}..HEAD`]] : [];
    ranges.push(headSha ? ['HEAD'] : []);
    return ranges
      .map(range =>
        runGitSafe(input.worktreePath, [...args, ...range, '--', '.']),
      )
      .filter(Boolean)
      .join('\n');
  };
  const diffStat = changes('--stat').trim() || '(no diff stat)';
  const rawDiff = changes('-U2');

  const addedLines = rawDiff
    .split(/\r?\n/)
    .filter(line => line.startsWith('+') && !line.startsWith('+++'))
    .map(line => line.slice(1));

  return {
    worktreePath: input.worktreePath,
    headSha,
    baseCommit,
    hasNewCommits,
    changedFiles,
    untrackedFiles: untrackedFiles.sort(),
    outOfScopeFiles,
    frozenFilesTouched,
    diffStat,
    diffExcerpt: rawDiff.slice(0, maxDiffChars),
    addedLines,
  };
}

export function evaluateWorkerTurnCompleteness(input: {
  readonly testPilotReplay?: ChiefToolContext['testPilotReplay'];
  readonly threadId: string;
  readonly threadKind: string;
  readonly goal: string;
  readonly replyText: string;
  readonly expectCodeChanges: boolean;
  readonly targetFiles?: readonly string[];
  readonly diff?: WorktreeDiffInspection | null;
  readonly trace?: ThreadIntermediateTraceResult | null;
  readonly autoNudgeCount?: number;
  readonly maxAutoNudges?: number;
  readonly heartbeatAgeMs?: number;
  readonly stallThresholdMs?: number;
  readonly status?: string;
}): WorkerTurnAudit {
  const signals: SupervisionSignal[] = [];
  const reply = input.replyText.trim();
  const autoNudgeCount = Math.max(0, input.autoNudgeCount ?? 0);
  const maxAutoNudges = Math.max(
    0,
    input.maxAutoNudges ?? DEFAULT_MAX_AUTO_NUDGES,
  );
  const stallThresholdMs = input.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS;

  if (
    input.status === 'running' &&
    typeof input.heartbeatAgeMs === 'number' &&
    input.heartbeatAgeMs > stallThresholdMs
  ) {
    signals.push({
      code: 'HEARTBEAT_STALL',
      severity: 'high',
      evidence: `Thread has been silent for ${Math.round(input.heartbeatAgeMs / 1000)}s (threshold ${Math.round(stallThresholdMs / 1000)}s).`,
      suggestedAction: 'inspect_trace',
    });
  }

  if (input.status === 'failed') {
    signals.push({
      code: 'WORKER_FAILED',
      severity: 'high',
      evidence:
        'The latest execution failed. Inspect its error before resuming the task.',
      suggestedAction: 'inspect_trace',
    });
  }
  if (!reply && input.status !== 'running') {
    signals.push({
      code: 'EMPTY_REPLY',
      severity: 'high',
      evidence: 'Worker exited without emitting any final summary or evidence.',
      suggestedAction: 'auto_followup',
    });
  }

  for (const rule of SLACKING_REPLY_PATTERNS) {
    if (rule.pattern.test(reply)) {
      signals.push({
        code: 'SLACKING_PLACEHOLDER',
        severity: 'high',
        evidence: `${rule.label}: "${reply.slice(0, 180)}"`,
        suggestedAction: 'auto_followup',
      });
      break;
    }
  }

  const diff = input.diff ?? null;
  if (diff) {
    if (
      input.expectCodeChanges &&
      input.targetFiles?.some(
        file => !TEST_FILE_PATTERN.test(normalizeRel(file)),
      ) &&
      diff.changedFiles.length > 0 &&
      diff.changedFiles.every(file => TEST_FILE_PATTERN.test(file))
    ) {
      signals.push({
        code: 'UNVERIFIED_COMPLETION',
        severity: 'high',
        evidence:
          'Only tests changed. Reproduce the reported behavior on the real product, inspect the affected source and verify the actual outcome. If no change is needed, supply the reproduction and counterevidence for review.',
        suggestedAction: 'auto_followup',
      });
    }
    if (diff.frozenFilesTouched.length > 0) {
      signals.push({
        code: 'FROZEN_TEST_TAMPER',
        severity: 'critical',
        evidence: `Worker modified frozen verification files: ${diff.frozenFilesTouched.join(', ')}`,
        suggestedAction: 'rollback_or_reassign',
      });
    }
    if (diff.outOfScopeFiles.length > 0) {
      signals.push({
        code: 'SCOPE_DRIFT',
        severity: 'high',
        evidence: `Modified files outside declared fileScope: ${diff.outOfScopeFiles.join(', ')}`,
        suggestedAction: 'auto_followup',
      });
    }
    for (const line of diff.addedLines) {
      const hit = SLACKING_DIFF_PATTERNS.find(r => r.pattern.test(line));
      if (hit) {
        signals.push({
          code: 'SLACKING_PLACEHOLDER',
          severity: 'high',
          evidence: `${hit.label}: "${line.trim().slice(0, 140)}"`,
          suggestedAction: 'auto_followup',
        });
        break;
      }
    }
    if (
      input.expectCodeChanges &&
      diff.changedFiles.length === 0 &&
      !diff.hasNewCommits &&
      IMPL_CLAIM_PATTERN.test(reply)
    ) {
      signals.push({
        code: 'ZERO_DIFF_CLAIM_MISMATCH',
        severity: 'high',
        evidence:
          'Worker claimed implementation changes, but git diff and git status show 0 modified or committed files in the isolated worktree.',
        suggestedAction: 'auto_followup',
      });
    }
  }

  const trace = input.trace ?? null;
  if (trace) {
    if (trace.failedToolCount >= 3) {
      const failedTail = trace.entries
        .filter(
          e =>
            e.kind === 'tool-result' ||
            e.kind === 'gate' ||
            (e.kind === 'tool-call' && e.status !== 'running'),
        )
        .slice(-3);
      if (
        failedTail.length >= 3 &&
        failedTail.every(
          e =>
            (e.status === 'failed' || e.status === 'error') &&
            e.toolName === failedTail[0]?.toolName,
        )
      ) {
        signals.push({
          code: 'REPEATED_TOOL_FAILURE',
          severity: 'high',
          evidence: `Tool "${failedTail[0]?.toolName ?? 'unknown'}" failed three consecutive times.`,
          suggestedAction: 'rollback_or_reassign',
        });
      }
    }

    const lastGateOrTool = [...trace.entries]
      .reverse()
      .find(e => e.kind === 'gate' || e.kind === 'tool-result');
    if (
      lastGateOrTool &&
      (lastGateOrTool.status === 'failed' || lastGateOrTool.status === 'error')
    ) {
      signals.push({
        code: 'FAILED_LAST_CHECK',
        severity: 'high',
        evidence: `Last recorded check (${lastGateOrTool.toolName ?? lastGateOrTool.kind}) failed: ${lastGateOrTool.summary.slice(0, 180)}`,
        suggestedAction: 'auto_followup',
      });
    } else if (
      input.expectCodeChanges &&
      VERIFICATION_CLAIM_PATTERN.test(reply) &&
      trace.testCommandsRun.length === 0
    ) {
      signals.push({
        code: 'UNVERIFIED_COMPLETION',
        severity: 'medium',
        evidence:
          'Worker claimed tests/verification passed, but no test or verification command appears in the thread trace.',
        suggestedAction: 'auto_followup',
      });
    }
  }

  if (
    input.threadKind === 'research' &&
    input.status !== 'running' &&
    needsInteractiveCheck(input.goal) &&
    !trace?.hasInteractiveCheck
  ) {
    signals.push({
      code: 'UNVERIFIED_COMPLETION',
      severity: 'high',
      evidence:
        'No successful browser interaction or browser check was recorded for this turn. Keep the file findings and assign the missing live check to a worker with browser access.',
      suggestedAction: 'inspect_trace',
    });
  }

  let verdict: SupervisionVerdict = 'complete';
  if (
    signals.some(
      s => s.code === 'FROZEN_TEST_TAMPER' || s.code === 'WORKER_FAILED',
    )
  ) {
    verdict = 'failed';
  } else if (signals.some(s => s.code === 'REPEATED_TOOL_FAILURE')) {
    verdict = 'thrashing';
  } else if (signals.some(s => s.code === 'HEARTBEAT_STALL')) {
    verdict = 'stalled';
  } else if (
    signals.some(
      s =>
        s.code === 'SLACKING_PLACEHOLDER' ||
        s.code === 'ZERO_DIFF_CLAIM_MISMATCH' ||
        s.code === 'EMPTY_REPLY',
    )
  ) {
    verdict = 'slacking';
  } else if (signals.some(s => s.code === 'SCOPE_DRIFT')) {
    verdict = 'scope_drift';
  } else if (
    signals.some(
      s => s.code === 'UNVERIFIED_COMPLETION' || s.code === 'FAILED_LAST_CHECK',
    )
  ) {
    verdict = 'unverified';
  }

  const healthy = verdict === 'complete';
  const replay =
    input.testPilotReplay?.threadId === input.threadId &&
    input.threadKind === 'engineering' &&
    input.status === 'failed' &&
    diff?.headSha &&
    diff.headSha === diff.baseCommit &&
    !diff.changedFiles.length &&
    !diff.untrackedFiles.length &&
    !diff.outOfScopeFiles.length &&
    !diff.frozenFilesTouched.length &&
    signals.every(s => s.code === 'WORKER_FAILED' || s.code === 'EMPTY_REPLY');
  const canAutoContinue =
    !!replay ||
    (!healthy &&
      verdict !== 'failed' &&
      verdict !== 'thrashing' &&
      autoNudgeCount < maxAutoNudges);

  let autoFollowUpPrompt: string | null = null;
  if (replay) {
    autoFollowUpPrompt =
      'Use thread_resume on this thread to revalidate the saved candidate without changing the tests. The failed attempt remains unresolved. Inspect the new verification evidence before any repair.';
  } else if (!healthy && verdict !== 'failed') {
    const bulletLines = signals.map(
      (s, i) => `${i + 1}. [${s.code}] ${s.evidence}`,
    );
    autoFollowUpPrompt = [
      `Supervisor completeness check flagged this turn as "${verdict}" (attempt ${autoNudgeCount + 1}/${maxAutoNudges}).`,
      'Address every concrete gap below inside this same worktree before stopping:',
      ...bulletLines,
      'Trace one real input to the delivered output. Report expected vs observed behavior, artifact paths and any unverified risk. Inspect the rendered result at the affected sizes for visible changes. Passing tests alone do not establish correctness.',
    ].join('\n');
  }

  const escalationSummary =
    !healthy && !canAutoContinue
      ? `Thread ${input.threadId} requires supervisor/human decision (${verdict}, autoNudges=${autoNudgeCount}/${maxAutoNudges}): ${signals.map(s => `[${s.code}] ${s.evidence}`).join('; ')}`
      : null;

  return {
    threadId: input.threadId,
    verdict,
    healthy,
    signals,
    changedFilesCount: diff?.changedFiles.length ?? 0,
    outOfScopeFiles: diff?.outOfScopeFiles ?? [],
    testCommandsRunCount: trace?.testCommandsRun.length ?? 0,
    autoNudgeCount,
    maxAutoNudges,
    canAutoContinue,
    autoFollowUpPrompt,
    escalationSummary,
  };
}

export function buildProjectSupervisionPulse(input: {
  readonly projectId: string;
  readonly sessionId: string;
  readonly db: DatabaseSync;
  readonly orchestration: OrchestrationStore;
  readonly threads: readonly {
    readonly id: string;
    readonly title: string;
    readonly botId: string;
    readonly status: string;
    readonly threadKind: string;
    readonly goal: string;
    readonly worktreePath: string;
    readonly baseCommit: string | null;
    readonly targetFiles: readonly string[];
    readonly updatedAt: string;
  }[];
  readonly activeChangeIds?: readonly string[];
  readonly stallThresholdMs?: number;
  readonly nowMs?: number;
}): ProjectSupervisionPulse {
  const nowMs = input.nowMs ?? Date.now();
  const stallThresholdMs = input.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS;
  const activeRunIds = input.orchestration
    .listRuns(input.sessionId)
    .filter(r => !!input.sessionId && r.sessionId === input.sessionId)
    .filter(r => r.status === 'active' || r.status === 'paused')
    .map(r => r.id);

  const pendingDecisionPackets: DecisionPacketRecord[] = [];
  let unreadMailboxCount = 0;
  for (const runId of activeRunIds) {
    pendingDecisionPackets.push(
      ...input.orchestration.listDecisionPackets({runId, nowMs}),
    );
    unreadMailboxCount += input.orchestration.peekInbox({
      runId,
      unreadOnly: true,
    }).length;
  }

  const wipItems: ActiveWipItem[] = [
    ...(input.activeChangeIds ?? []).map(changeId => ({
      id: changeId,
      projectKey: input.projectId,
      title: changeId,
      status: 'running',
      updatedAt: new Date(nowMs).toISOString(),
    })),
    ...input.threads.map(th => ({
      id: th.id,
      projectKey: input.projectId,
      title: th.title,
      status: th.status,
      updatedAt: th.updatedAt,
    })),
  ];

  const wip = evaluateProjectWip({
    projectKey: input.projectId,
    items: wipItems,
    pendingDecisions: pendingDecisionPackets,
  });

  const stalledThreads: {
    readonly threadId: string;
    readonly title: string;
    readonly botId: string;
    readonly staleMs: number;
  }[] = [];

  const flaggedThreads: {
    readonly threadId: string;
    readonly title: string;
    readonly status: string;
    readonly verdict: SupervisionVerdict;
    readonly topSignal: string;
  }[] = [];

  let runningThreads = 0;

  for (const th of input.threads) {
    const updatedMs = Date.parse(th.updatedAt);
    const staleMs = Number.isFinite(updatedMs)
      ? Math.max(0, nowMs - updatedMs)
      : 0;
    if (th.status === 'running') {
      runningThreads++;
      if (staleMs > stallThresholdMs) {
        stalledThreads.push({
          threadId: th.id,
          title: th.title,
          botId: th.botId,
          staleMs,
        });
      }
    }

    const lastAuditRow = input.db
      .prepare(
        `SELECT data_json FROM chief_thread_events audit
         WHERE audit.thread_id = ? AND audit.kind = 'supervision-audit'
         AND NOT EXISTS (SELECT 1 FROM chief_thread_events next
           WHERE next.thread_id=audit.thread_id AND next.kind='worker-start' AND next.id>audit.id)
         ORDER BY audit.id DESC LIMIT 1`,
      )
      .get(th.id) as {data_json?: unknown} | undefined;
    const lastAudit = safeParseJson(lastAuditRow?.data_json);
    const verdict =
      th.status === 'failed'
        ? 'failed'
        : typeof lastAudit.verdict === 'string'
          ? (lastAudit.verdict as SupervisionVerdict)
          : 'complete';

    if (verdict !== 'complete') {
      const firstSig = Array.isArray(lastAudit.signals)
        ? (lastAudit.signals[0] as Record<string, unknown> | undefined)
        : undefined;
      flaggedThreads.push({
        threadId: th.id,
        title: th.title,
        status: th.status,
        verdict,
        topSignal:
          typeof firstSig?.evidence === 'string'
            ? firstSig.evidence
            : `Thread status=${th.status}`,
      });
    }
  }

  let recommendedNextAction =
    'All active threads and WIP load are healthy. Continue normal execution.';
  if (flaggedThreads.length > 0) {
    const first = flaggedThreads[0]!;
    recommendedNextAction = `Inspect and nudge/reassign flagged thread ${first.threadId} (${first.verdict}: ${first.topSignal}).`;
  } else if (stalledThreads.length > 0) {
    const first = stalledThreads[0]!;
    recommendedNextAction = `Inspect stalled thread ${first.threadId} silent for ${Math.round(first.staleMs / 1000)}s using thread_inspect_trace and thread_inspect_diff.`;
  } else if (pendingDecisionPackets.length > 0) {
    recommendedNextAction = `Resolve ${pendingDecisionPackets.length} pending decision packet(s) with thread_reply or escalate to human if architectural.`;
  } else if (wip.pressure === 'congested') {
    recommendedNextAction =
      'WIP is congested: pause spawning new changes and drain or close existing threads first.';
  }

  return {
    projectId: input.projectId,
    scannedAt: new Date(nowMs).toISOString(),
    wip,
    totalThreads: input.threads.length,
    runningThreads,
    stalledThreads,
    flaggedThreads,
    unreadMailboxCount,
    pendingDecisionPackets,
    recommendedNextAction,
  };
}
