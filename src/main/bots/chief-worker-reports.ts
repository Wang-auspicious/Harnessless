import {closeSync, lstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import {resolveIsolatedCodexHome} from '../codex/codex-home-isolation.ts';
import {
  COMPACT_BATCH_MAX_CHARS,
  COMPACT_LEGACY_BODY_EXCERPT_CHARS,
  countCodePoints,
  parseCompactDispatchReceipt,
  projectCompactBatchForCoordinator,
  sliceCodePoints,
  synthesizeLegacyCompactReceipt,
  truncateUnicodeSafe,
} from '../orchestration/compact-receipt-projector.ts';
import type {CompactDispatchReceipt} from '../orchestration/types.ts';

// Keep the combined handoff bounded to compact coordinator budget. SQLite length/substr count Unicode code points.
const handoffChars = COMPACT_BATCH_MAX_CHARS;
const pageChars = 2_000;
const MAX_TRANSCRIPT_READ_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_READ_CHUNK_BYTES = 64 * 1024;
const ALLOWED_TRANSCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.jsonl',
  '.log',
  '.txt',
]);
const SENSITIVE_TRANSCRIPT_NAME_RE = /auth|credential|secret/i;
const settled = `SELECT d.id AS dispatchId, d.task_id AS taskId, d.status, d.created_at,
  d.assignee_handle AS assignee, d.compact_receipt_json AS compactReceiptJson,
  d.last_failure AS lastFailure, t.title, t.result_json AS resultJson,
  (SELECT th.id FROM chief_threads th WHERE th.dispatch_id=d.id LIMIT 1) AS threadId,
  CASE WHEN d.status='failed' AND json_valid(d.last_failure)
    AND NOT EXISTS (SELECT 1 FROM orch_dispatches newer WHERE newer.task_id=d.task_id AND newer.rowid>d.rowid)
    THEN substr(coalesce(json_extract(d.last_failure,'$.supervisionAudit.escalationSummary'),
                        json_extract(d.last_failure,'$.supervisionAudit.autoFollowUpPrompt')),1,300) END AS followUp,
  CASE WHEN d.status='failed' AND json_valid(d.last_failure)
    AND NOT EXISTS (SELECT 1 FROM orch_dispatches newer WHERE newer.task_id=d.task_id AND newer.rowid>d.rowid)
    THEN json_extract(d.last_failure,'$.supervisionAudit.canAutoContinue') END AS canAutoContinue,
  CASE WHEN d.status='completed' AND json_valid(t.result_json) THEN coalesce(json_extract(t.result_json,'$.body'), t.result_json, '')
       WHEN d.status='completed' THEN coalesce(t.result_json,'')
       WHEN json_valid(d.last_failure) THEN coalesce(json_extract(d.last_failure,'$.body'), json_extract(d.last_failure,'$.reason'), d.last_failure)
       ELSE coalesce(d.last_failure,'') END AS body
  FROM orch_chief_batches b JOIN orch_dispatches d ON d.run_id=b.run_id
  JOIN orch_tasks t ON t.id=d.task_id WHERE b.post_id=? AND b.phase='resuming'
  AND d.status NOT IN ('pending','dispatched')`;

// A dispatch notice acknowledges the receipts of that attempt, except on interruption.
function consumedDispatches(turn: 'b.post_id' | '?') {
  return `SELECT je.value
    FROM session_journal_entries j,
         json_each(
           CASE
             WHEN json_valid(j.payload_json)
               AND json_type(j.payload_json,'$.report.foldedDispatchIds')='array'
               THEN json_extract(j.payload_json,'$.report.foldedDispatchIds')
             WHEN json_valid(j.payload_json)
               AND json_type(j.payload_json,'$.report.dispatchId')='text'
               THEN json_array(json_extract(j.payload_json,'$.report.dispatchId'))
             ELSE '[]'
           END
         ) je
    WHERE j.turn_id=${turn} AND j.kind='child_result' AND j.status='completed'
      AND j.superseded_by_attempt_id IS NULL AND json_valid(j.payload_json)
      AND je.type='text' AND je.value IS NOT NULL
      AND j.attempt_id IN (
        SELECT attempt_id FROM session_journal_entries WHERE turn_id=${turn}
        AND kind IN ('dispatch_notice','turn_error','turn_interrupted')
        GROUP BY attempt_id HAVING max(kind='dispatch_notice' AND status='completed')=1
          AND max(kind IN ('turn_error','turn_interrupted'))=0
      )`;
}

export const hasNewWorkerReport = `EXISTS (
  SELECT d.id FROM orch_dispatches d WHERE d.run_id=b.run_id
  AND d.status NOT IN ('pending','dispatched')
  EXCEPT ${consumedDispatches('b.post_id')}
)`;

export function activeChiefAssignments(db: DatabaseSync, sessionId: string) {
  return db
    .prepare(
      `SELECT d.id AS dispatchId, d.assignee_handle AS assignee, t.id AS taskId, substr(t.spec,1,600) AS goal
       FROM orch_runs r JOIN orch_dispatches d ON d.run_id=r.id
       JOIN orch_tasks t ON t.id=d.task_id JOIN orch_chief_batches b ON b.run_id=r.id
       WHERE r.session_id=? AND d.status IN ('pending','dispatched') AND b.phase!='finished'
       ORDER BY d.created_at, d.id`,
    )
    .all(sessionId) as Array<{
    dispatchId: string;
    assignee: string;
    taskId: string;
    goal: string;
  }>;
}

export function batchFindings(
  db: DatabaseSync,
  sessionId: string,
  key: string,
  code: string,
) {
  const rows = db
    .prepare(
      `SELECT d.assignee_handle, json_extract(t.result_json,'$.body') AS body
       FROM orch_runs r JOIN orch_tasks t ON t.run_id=r.id
       JOIN orch_dispatches d ON d.task_id=t.id AND d.run_id=r.id
       WHERE r.session_id=? AND instr(t.spec,?)>0 AND d.status='completed'
       AND d.assignee_handle IN ('bot:architect-lead','bot:pm-analyst','bot:independent-critic')
       AND json_valid(t.result_json) ORDER BY d.created_at DESC LIMIT 3`,
    )
    .all(sessionId, '[batch-review ' + key + ']');
  return rows.flatMap(row => {
    const finding = String(row.body ?? '')
      .split('\n')
      .find(l => l.startsWith('BATCH_FIX ' + code + ' | '));
    return finding
      ? [{source: row.assignee_handle, evidence: finding.slice(0, 650)}]
      : [];
  });
}

interface SettledWorkerReportRow {
  readonly dispatchId: string;
  readonly taskId: string;
  readonly status: string;
  readonly created_at: string;
  readonly assignee: string;
  readonly compactReceiptJson: string | null;
  readonly lastFailure: string | null;
  readonly title: string;
  readonly resultJson: string | null;
  readonly threadId: string | null;
  readonly followUp: string | null;
  readonly canAutoContinue: number | null;
  readonly body: string;
  readonly bodyCodePoints: number;
}

function buildCoordinatorReportEntry(
  receipt: CompactDispatchReceipt,
  meta: SettledWorkerReportRow,
  isLegacy: boolean,
): Record<string, unknown> {
  const totalChars = Math.max(
    meta.bodyCodePoints,
    receipt.transcriptRef.totalChars,
  );
  const legacyExcerpt = isLegacy
    ? sliceCodePoints(meta.body, 0, COMPACT_LEGACY_BODY_EXCERPT_CHARS)
    : undefined;
  const legacyExcerptChars = isLegacy
    ? Math.min(meta.bodyCodePoints, COMPACT_LEGACY_BODY_EXCERPT_CHARS)
    : 0;
  const nextOffset = isLegacy
    ? meta.bodyCodePoints > legacyExcerptChars
      ? legacyExcerptChars
      : null
    : meta.bodyCodePoints > 0
      ? 0
      : null;

  const entry: Record<string, unknown> = {
    dispatchId: receipt.dispatchId,
    taskId: receipt.taskId,
    status: meta.status,
    outcome: receipt.outcome,
    assignee: meta.assignee,
    title: truncateUnicodeSafe(meta.title, 64),
    nextAction: receipt.nextAction,
    totalChars,
    nextOffset,
  };
  if (receipt.taskCode) entry.taskCode = receipt.taskCode;
  if (receipt.threadId || meta.threadId) {
    entry.threadId = receipt.threadId ?? meta.threadId;
  }
  if (receipt.commitSha) entry.commitSha = receipt.commitSha;
  if (receipt.changedFilesCount > 0) {
    entry.changedFilesCount = receipt.changedFilesCount;
  }
  if (receipt.outOfScopeCount > 0) {
    entry.outOfScopeCount = receipt.outOfScopeCount;
  }
  if (receipt.diffStat && receipt.diffStat !== '0 files') {
    entry.diffStat = receipt.diffStat;
  }
  if (receipt.verifyCommand) entry.verifyCommand = receipt.verifyCommand;
  if (receipt.verifyExitCode !== null) {
    entry.verifyExitCode = receipt.verifyExitCode;
  }
  if (receipt.diagnosticHead) entry.diagnosticHead = receipt.diagnosticHead;
  if (receipt.remainingBudget) entry.remainingBudget = receipt.remainingBudget;
  if (
    receipt.transcriptRef.sessionFile ||
    receipt.transcriptRef.providerSessionId ||
    receipt.transcriptRef.totalChars > 0
  ) {
    entry.transcriptRef = {
      ...(receipt.transcriptRef.sessionFile
        ? {sessionFile: receipt.transcriptRef.sessionFile}
        : {}),
      ...(receipt.transcriptRef.providerSessionId
        ? {providerSessionId: receipt.transcriptRef.providerSessionId}
        : {}),
      totalChars: receipt.transcriptRef.totalChars,
    };
  }
  if (isLegacy) {
    entry.result = legacyExcerpt ?? '';
  }
  if (meta.followUp) {
    entry.followUp = meta.followUp;
  }
  if (meta.canAutoContinue === 0 || meta.canAutoContinue === 1) {
    entry.canAutoContinue = meta.canAutoContinue;
  }
  return entry;
}

function buildFoldedReportEntry(
  foldedReceipts: readonly CompactDispatchReceipt[],
  maxTaskCodes = foldedReceipts.length,
): Record<string, unknown> {
  const taskCodes = foldedReceipts
    .map(r => r.taskCode)
    .filter((code): code is string => Boolean(code))
    .slice(0, maxTaskCodes);
  // Always keep every folded dispatchId intact so consumedDispatches never drops an ID and loops.
  const foldedDispatchIds = foldedReceipts.map(r => r.dispatchId);
  const changedFilesTotal = foldedReceipts.reduce(
    (sum, r) => sum + r.changedFilesCount,
    0,
  );
  const nextAction = foldedReceipts.some(
    r => r.nextAction === 'advance_group_next_card',
  )
    ? 'advance_group_next_card'
    : 'promote_downstream';
  const codeSample = taskCodes.length
    ? ` (${taskCodes.slice(0, 6).join(', ')}${taskCodes.length > 6 ? ', …' : ''})`
    : '';
  return {
    kind: 'folded_succeeded_summary',
    status: 'completed',
    outcome: 'succeeded',
    count: foldedReceipts.length,
    foldedDispatchIds,
    ...(taskCodes.length ? {taskCodes} : {}),
    changedFilesTotal,
    nextAction,
    summary: `${foldedReceipts.length} succeeded tasks folded${codeSample}; ${changedFilesTotal} changed files total.`,
  };
}

function buildOverflowFailedReportEntry(
  overflowFailed: readonly CompactDispatchReceipt[],
  maxSampleIds = 4,
): Record<string, unknown> {
  const sampleDispatchIds = overflowFailed
    .slice(0, maxSampleIds)
    .map(r => r.dispatchId);
  return {
    kind: 'overflow_failed_summary',
    status: 'failed',
    outcome: 'failed_verifiable',
    overflowFailedCount: overflowFailed.length,
    ...(sampleDispatchIds.length ? {sampleDispatchIds} : {}),
    summary: `${overflowFailed.length} more failed/blocked dispatches deferred; inspect via thread_read_report(dispatchId, 0) or settle current batch.`,
  };
}

function enforceCoordinatorBudget(
  keptEntries: Array<Record<string, unknown>>,
  keptReceipts: CompactDispatchReceipt[],
  foldedReceipts: CompactDispatchReceipt[],
  limit: number,
  overflowFailedInitial: CompactDispatchReceipt[] = [],
): Record<string, unknown>[] {
  const overflowFailed = [...overflowFailedInitial];
  const assemble = (
    entries: Array<Record<string, unknown>>,
    folded: CompactDispatchReceipt[],
    maxCodes?: number,
    overflow: CompactDispatchReceipt[] = overflowFailed,
    maxOverflowSamples = 4,
  ): Record<string, unknown>[] => [
    ...entries,
    ...(overflow.length > 0
      ? [buildOverflowFailedReportEntry(overflow, maxOverflowSamples)]
      : []),
    ...(folded.length > 0 ? [buildFoldedReportEntry(folded, maxCodes)] : []),
  ];

  let output = assemble(keptEntries, foldedReceipts);
  if (JSON.stringify(output, null, 2).length <= limit) return output;

  // Step 1: fold any remaining succeeded entries from the tail before trimming failed cards.
  while (JSON.stringify(output, null, 2).length > limit) {
    let foldIdx = -1;
    for (let i = keptReceipts.length - 1; i >= 0; i -= 1) {
      if (keptReceipts[i]!.outcome === 'succeeded') {
        foldIdx = i;
        break;
      }
    }
    if (foldIdx === -1) break;
    const [removedReceipt] = keptReceipts.splice(foldIdx, 1);
    keptEntries.splice(foldIdx, 1);
    foldedReceipts.unshift(removedReceipt!);
    output = assemble(keptEntries, foldedReceipts);
  }
  if (JSON.stringify(output, null, 2).length <= limit) return output;

  // Step 2: trim secondary display fields while keeping verifyExitCode, diagnosticHead, nextAction intact.
  const trimPasses: Array<(entry: Record<string, unknown>) => void> = [
    entry => {
      delete entry.transcriptRef;
    },
    entry => {
      if (
        typeof entry.followUp === 'string' &&
        typeof entry.diagnosticHead === 'string' &&
        entry.followUp.trim() === entry.diagnosticHead.trim()
      ) {
        delete entry.followUp;
      }
      if (typeof entry.result === 'string' && entry.result.length > 120) {
        entry.result = truncateUnicodeSafe(entry.result, 120);
      }
    },
    entry => {
      delete entry.result;
      if (typeof entry.title === 'string' && entry.title.length > 32) {
        entry.title = truncateUnicodeSafe(entry.title, 32);
      }
      if (typeof entry.diffStat === 'string' && entry.diffStat.length > 24) {
        entry.diffStat = truncateUnicodeSafe(entry.diffStat, 24);
      }
    },
    entry => {
      delete entry.diffStat;
      delete entry.commitSha;
      delete entry.assignee;
      delete entry.totalChars;
      delete entry.nextOffset;
    },
    entry => {
      delete entry.remainingBudget;
      delete entry.verifyCommand;
      delete entry.changedFilesCount;
      delete entry.outOfScopeCount;
      delete entry.title;
      delete entry.taskId;
      delete entry.followUp;
    },
  ];
  for (const pass of trimPasses) {
    for (const entry of keptEntries) {
      pass(entry);
    }
    output = assemble(keptEntries, foldedReceipts);
    if (JSON.stringify(output, null, 2).length <= limit) return output;
  }

  // Step 3: trim display-only taskCodes on folded summary, NEVER cutting foldedDispatchIds below count.
  if (foldedReceipts.length > 0) {
    output = assemble(keptEntries, foldedReceipts, 4);
    if (JSON.stringify(output, null, 2).length <= limit) return output;
    output = assemble(keptEntries, foldedReceipts, 0);
    if (JSON.stringify(output, null, 2).length <= limit) return output;
  }

  // Step 4: evenly tighten diagnosticHead across failed cards while keeping ALL foldedDispatchIds intact.
  let diagCap = 120;
  while (JSON.stringify(output, null, 2).length > limit && diagCap >= 20) {
    for (const entry of keptEntries) {
      if (
        typeof entry.diagnosticHead === 'string' &&
        entry.diagnosticHead.length > diagCap
      ) {
        entry.diagnosticHead = truncateUnicodeSafe(
          entry.diagnosticHead,
          diagCap,
        );
      }
    }
    output = assemble(keptEntries, foldedReceipts, 0);
    diagCap -= 20;
  }
  if (JSON.stringify(output, null, 2).length <= limit) return output;

  // Step 5: if a massive folded succeeded list alone overflows the prompt budget, page it monotonically
  // by keeping the largest prefix whose count === foldedDispatchIds.length strictly fits inside `limit`.
  if (foldedReceipts.length > 0) {
    let lo = 0;
    let hi = foldedReceipts.length;
    let bestOutput: Record<string, unknown>[] | null = null;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const candidate = assemble(keptEntries, foldedReceipts.slice(0, mid), 0);
      if (JSON.stringify(candidate, null, 2).length <= limit) {
        bestOutput = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (bestOutput !== null) return bestOutput;
  }

  // Step 6: extreme multi-failure overflow (e.g. 20/45 failed cards). Defer tail failed cards cleanly
  // with an explicit overflow_failed_summary so total length is strictly <= limit and next turn drains the rest.
  while (keptEntries.length > 0) {
    const poppedEntry = keptEntries.pop();
    const poppedReceipt = keptReceipts.pop();
    if (!poppedEntry || !poppedReceipt) break;
    overflowFailed.unshift(poppedReceipt);
    output = assemble(keptEntries, [], 0, overflowFailed, 4);
    if (JSON.stringify(output, null, 2).length <= limit) return output;
    output = assemble(keptEntries, [], 0, overflowFailed, 0);
    if (JSON.stringify(output, null, 2).length <= limit) return output;
  }

  return assemble([], [], 0, overflowFailed, 0);
}

export function loadChiefWorkerReports(
  db: DatabaseSync,
  postId: string,
  turnId?: string,
) {
  const unseen = turnId
    ? 'AND d.id NOT IN (' + consumedDispatches('?') + ')'
    : '';
  const rows = db
    .prepare(
      `WITH settled AS (${settled} ${unseen})
       SELECT *, length(body) AS bodyCodePoints
       FROM settled
       ORDER BY created_at, dispatchId`,
    )
    .all(
      postId,
      ...(turnId ? [turnId, turnId] : []),
    ) as unknown as SettledWorkerReportRow[];

  if (rows.length === 0) return [];

  const metaByDispatch = new Map<
    string,
    {readonly row: SettledWorkerReportRow; readonly isLegacy: boolean}
  >();
  const receipts: CompactDispatchReceipt[] = [];

  for (const row of rows) {
    const parsed = parseCompactDispatchReceipt(row.compactReceiptJson);
    const isLegacy = parsed === null;
    const receipt =
      parsed ??
      synthesizeLegacyCompactReceipt({
        dispatchId: row.dispatchId,
        taskId: row.taskId,
        title: row.title,
        threadId: row.threadId,
        assigneeHandle: row.assignee,
        status: row.status,
        resultJson: row.resultJson,
        lastFailure: row.lastFailure,
        body: row.body,
        bodyCodePoints: row.bodyCodePoints,
      });
    metaByDispatch.set(row.dispatchId, {row, isLegacy});
    receipts.push(receipt);
  }

  const projected = projectCompactBatchForCoordinator(receipts, handoffChars);
  const keptIds = new Set(projected.items.map(item => item.dispatchId));
  const keptReceipts = [...projected.items];
  const foldedReceipts = receipts.filter(
    r => !keptIds.has(r.dispatchId) && r.outcome === 'succeeded',
  );
  const overflowFailedReceipts = receipts.filter(
    r => !keptIds.has(r.dispatchId) && r.outcome !== 'succeeded',
  );
  const keptEntries = keptReceipts.map(receipt => {
    const meta = metaByDispatch.get(receipt.dispatchId)!;
    return buildCoordinatorReportEntry(receipt, meta.row, meta.isLegacy);
  });

  return enforceCoordinatorBudget(
    keptEntries,
    keptReceipts,
    foldedReceipts,
    handoffChars,
    overflowFailedReceipts,
  );
}

export function searchDeliveredReports(
  db: DatabaseSync,
  sessionId: string,
  channelId: string,
  query: string,
  limit: number,
) {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  // Return only what was delivered to this conversation. Live pagination stays post-bound.
  return db
    .prepare(
      `WITH delivered AS (
    SELECT seq, created_at, json_extract(payload_json,'$.report') AS report
    FROM session_journal_entries
    WHERE session_id=? AND channel_id=? AND kind='child_result'
      AND status='completed' AND superseded_by_attempt_id IS NULL
      AND json_valid(payload_json) AND json_extract(payload_json,'$.kind')='worker_report'
  ), hits AS (
    SELECT seq, created_at, json_extract(report,'$.dispatchId') AS dispatchId,
      json_extract(report,'$.assignee') AS assignee, json_extract(report,'$.title') AS title,
      json_extract(report,'$.result') AS body, json_extract(report,'$.totalChars') AS totalChars
    FROM delivered WHERE json_extract(report,'$.status')='completed'
  )
  SELECT dispatchId,assignee,title,created_at AS deliveredAt,totalChars,
    substr(body, max(1,instr(lower(body),?)-500), ?) AS excerpt
  FROM hits WHERE instr(lower(dispatchId),?) OR instr(lower(title),?) OR instr(lower(body),?)
  ORDER BY seq DESC LIMIT ?`,
    )
    .all(
      sessionId,
      channelId,
      term,
      pageChars,
      term,
      term,
      term,
      Math.min(limit, 4),
    );
}

export interface ReadChiefWorkerReportOptions {
  readonly allowedTranscriptRoots?: readonly string[];
}

function normalizePathForCompare(target: string): string {
  const normalized = resolve(target);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isStrictlyInsideRoot(realFile: string, realRoot: string): boolean {
  const rel = relative(
    normalizePathForCompare(realRoot),
    normalizePathForCompare(realFile),
  );
  return (
    Boolean(rel) &&
    rel !== '..' &&
    !rel.startsWith('..' + '\\') &&
    !rel.startsWith('..' + '/') &&
    !isAbsolute(rel)
  );
}

function resolveAllowedTranscriptRoots(
  extraRoots?: readonly string[],
): string[] {
  const rawRoots = new Set<string>();
  for (const root of extraRoots ?? []) {
    if (root && root.trim()) rawRoots.add(resolve(root.trim()));
  }
  const home = homedir();
  rawRoots.add(join(home, '.harnessless', 'native-sessions'));
  rawRoots.add(join(home, '.harnessless', 'codex-home', 'sessions'));
  rawRoots.add(join(home, '.codex', 'sessions'));
  rawRoots.add(join(home, '.claude', 'projects'));
  rawRoots.add(join(home, '.pi', 'agent', 'sessions'));

  try {
    const isolatedCodex = resolveIsolatedCodexHome();
    rawRoots.add(join(isolatedCodex, 'sessions'));
    rawRoots.add(join(dirname(isolatedCodex), 'native-sessions'));
  } catch {
    // Ignore isolated home lookup errors in minimal environments.
  }

  for (const envVar of [
    process.env['HARNESSLESS_DATA_DIR'],
    process.env['HARNESSLESS_USER_DATA_DIR'],
  ]) {
    if (envVar?.trim()) {
      const base = resolve(envVar.trim());
      rawRoots.add(join(base, 'native-sessions'));
      rawRoots.add(join(base, 'codex-home', 'sessions'));
    }
  }
  if (process.env['CODEX_HOME']?.trim()) {
    rawRoots.add(join(resolve(process.env['CODEX_HOME'].trim()), 'sessions'));
  }

  const resolved: string[] = [];
  for (const candidate of rawRoots) {
    try {
      resolved.push(realpathSync(candidate));
    } catch {
      // Non-existent root cannot contain an existing transcript file.
    }
  }
  return resolved;
}

function readBoundedUtf8File(filePath: string, maxBytes: number): string {
  const fd = openSync(filePath, 'r');
  try {
    const chunks: Buffer[] = [];
    let totalRead = 0;
    const chunkBuf = Buffer.allocUnsafe(
      Math.min(TRANSCRIPT_READ_CHUNK_BYTES, maxBytes),
    );
    while (totalRead < maxBytes) {
      const remaining = maxBytes - totalRead;
      const bytesRead = readSync(
        fd,
        chunkBuf,
        0,
        Math.min(chunkBuf.length, remaining),
        totalRead,
      );
      if (bytesRead <= 0) break;
      chunks.push(Buffer.from(chunkBuf.subarray(0, bytesRead)));
      totalRead += bytesRead;
    }
    return Buffer.concat(chunks, totalRead).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function readSafeTranscriptPage(
  dispatchId: string,
  sessionFile: string | null | undefined,
  offset: number,
  allowedTranscriptRoots?: readonly string[],
): {
  readonly dispatchId: string;
  readonly totalChars: number;
  readonly nextOffset: number | null;
  readonly result: string;
} | null {
  if (
    !sessionFile ||
    !sessionFile.trim() ||
    sessionFile.includes('\0') ||
    !Number.isFinite(offset) ||
    offset < 0
  ) {
    return null;
  }
  const safeOffset = Math.floor(offset);
  const candidatePath = resolve(sessionFile.trim());
  try {
    const stat = lstatSync(candidatePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;

    const realFile = realpathSync(candidatePath);
    const ext = extname(realFile).toLowerCase();
    if (!ALLOWED_TRANSCRIPT_EXTENSIONS.has(ext)) {
      return null;
    }
    if (SENSITIVE_TRANSCRIPT_NAME_RE.test(basename(realFile))) {
      return null;
    }
    const allowedRoots = resolveAllowedTranscriptRoots(allowedTranscriptRoots);
    if (!allowedRoots.some(root => isStrictlyInsideRoot(realFile, root))) {
      return null;
    }

    const text = readBoundedUtf8File(realFile, MAX_TRANSCRIPT_READ_BYTES);
    const totalChars = countCodePoints(text);
    if (safeOffset > totalChars) return null;
    return {
      dispatchId,
      totalChars,
      nextOffset:
        safeOffset + pageChars < totalChars ? safeOffset + pageChars : null,
      result: sliceCodePoints(text, safeOffset, pageChars),
    };
  } catch {
    return null;
  }
}

export function readChiefWorkerReport(
  db: DatabaseSync,
  postId: string,
  dispatchId: string,
  offset: number,
  options?: ReadChiefWorkerReportOptions,
) {
  const page = db
    .prepare(
      `WITH report AS (${settled} AND d.id=?)
    SELECT dispatchId, compactReceiptJson, length(body) AS totalChars,
      CASE WHEN ?+?<length(body) THEN ?+? END AS nextOffset,substr(body,?+1,?) AS result
    FROM report WHERE ?<=length(body)`,
    )
    .get(
      postId,
      dispatchId,
      offset,
      pageChars,
      offset,
      pageChars,
      offset,
      pageChars,
      offset,
    ) as
    | {
        dispatchId: string;
        compactReceiptJson: string | null;
        totalChars: number;
        nextOffset: number | null;
        result: string;
      }
    | undefined;
  if (!page) {
    // Fallback to validated external native transcript pointer when DB body is empty and offset > 0.
    const refRow = db
      .prepare(
        `WITH report AS (${settled} AND d.id=?)
         SELECT dispatchId, compactReceiptJson FROM report`,
      )
      .get(postId, dispatchId) as
      {dispatchId: string; compactReceiptJson: string | null} | undefined;
    const receipt = parseCompactDispatchReceipt(refRow?.compactReceiptJson);
    const safePage = refRow
      ? readSafeTranscriptPage(
          refRow.dispatchId,
          receipt?.transcriptRef.sessionFile,
          offset,
          options?.allowedTranscriptRoots,
        )
      : null;
    if (safePage) return safePage;
    throw new ForgeError(
      'NOT_FOUND',
      '当前来源消息没有这段已结算的回执。恢复原工程线程时请用 thread_inspect_trace 核对已知 threadId，不要反复请求其他消息的回执。',
      404,
    );
  }
  if (page.totalChars === 0 && offset === 0) {
    const receipt = parseCompactDispatchReceipt(page.compactReceiptJson);
    const safePage = readSafeTranscriptPage(
      page.dispatchId,
      receipt?.transcriptRef.sessionFile,
      0,
      options?.allowedTranscriptRoots,
    );
    if (safePage) return safePage;
  }
  return {
    dispatchId: page.dispatchId,
    totalChars: page.totalChars,
    nextOffset: page.nextOffset,
    result: page.result,
  };
}

export interface ChiefWorkerEscalation {
  readonly messageId: string;
  readonly messageType?: string;
  readonly priority?: string;
  readonly dispatchId: string | null;
  readonly threadId: string | null;
  readonly botId: string | null;
  readonly subject: string;
  readonly error: string;
  readonly approvalId?: string;
  readonly questionId?: string;
  readonly escalationKind?: string;
  readonly createdAt: string;
}

export function loadChiefWorkerEscalations(
  db: DatabaseSync,
  runId: string,
): {
  readonly escalations: readonly ChiefWorkerEscalation[];
  readonly inFlightWorkers: number;
} {
  let rows: Record<string, unknown>[];
  try {
    rows = db
      .prepare(
        `SELECT m.id, m.type, m.priority, m.thread_id, m.subject, m.body, m.payload_json, m.created_at,
           q.message_id AS question_id, q.dispatch_id AS question_dispatch_id,
           q.escalation_kind AS question_escalation_kind
         FROM orch_messages m
         LEFT JOIN orch_questions q ON q.message_id = m.id
         WHERE m.run_id=?
           AND m.type IN ('question', 'escalation', 'decision_gate')
           AND m.priority IN ('urgent', 'high', 'normal')
           AND m.delivered_at IS NULL
         ORDER BY CASE m.priority
           WHEN 'urgent' THEN 0
           WHEN 'high' THEN 1
           ELSE 2
         END ASC, m.sequence ASC
         LIMIT 12`,
      )
      .all(runId) as Record<string, unknown>[];
  } catch {
    rows = db
      .prepare(
        `SELECT id, type, priority, thread_id, subject, body, payload_json, created_at
         FROM orch_messages
         WHERE run_id=?
           AND type IN ('question', 'escalation', 'decision_gate')
           AND priority IN ('urgent', 'high', 'normal')
           AND delivered_at IS NULL
         ORDER BY CASE priority
           WHEN 'urgent' THEN 0
           WHEN 'high' THEN 1
           ELSE 2
         END ASC, sequence ASC
         LIMIT 12`,
      )
      .all(runId) as Record<string, unknown>[];
  }

  const escalations: ChiefWorkerEscalation[] = rows.map(row => {
    let payload: Record<string, unknown> = {};
    if (typeof row.payload_json === 'string' && row.payload_json.trim()) {
      try {
        const parsed = JSON.parse(row.payload_json);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        // Ignore malformed JSON payload.
      }
    }
    const dispatchId =
      typeof payload.dispatchId === 'string'
        ? payload.dispatchId
        : typeof row.question_dispatch_id === 'string' &&
            row.question_dispatch_id
          ? row.question_dispatch_id
          : null;
    let approval: Record<string, unknown> | undefined;
    if (typeof payload.approvalId === 'string' && dispatchId) {
      try {
        approval = db
          .prepare(
            `SELECT approval_id FROM v4_command_approvals
             WHERE approval_id=? AND worker_dispatch_id=? AND thread_id=?`,
          )
          .get(payload.approvalId, dispatchId, String(row.thread_id)) as
          Record<string, unknown> | undefined;
      } catch {
        approval = undefined;
      }
    }
    const questionId =
      typeof row.question_id === 'string' && row.question_id
        ? row.question_id
        : undefined;
    const escalationKind =
      typeof row.question_escalation_kind === 'string' &&
      row.question_escalation_kind
        ? row.question_escalation_kind
        : typeof payload.escalationKind === 'string' && payload.escalationKind
          ? payload.escalationKind
          : undefined;
    return {
      messageId: String(row.id),
      ...(typeof row.type === 'string' ? {messageType: row.type} : {}),
      ...(typeof row.priority === 'string' ? {priority: row.priority} : {}),
      approvalId: approval ? String(approval.approval_id) : undefined,
      ...(questionId ? {questionId} : {}),
      ...(escalationKind ? {escalationKind} : {}),
      dispatchId,
      threadId:
        typeof row.thread_id === 'string' && row.thread_id
          ? row.thread_id
          : typeof payload.threadId === 'string'
            ? payload.threadId
            : null,
      botId: typeof payload.botId === 'string' ? payload.botId : null,
      subject: String(row.subject ?? ''),
      error: String(row.body ?? '').slice(0, 800),
      createdAt: String(row.created_at ?? ''),
    };
  });

  const inFlightRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM orch_dispatches
       WHERE run_id=? AND status IN ('pending','dispatched')`,
    )
    .get(runId) as {cnt?: number} | undefined;

  return {
    escalations,
    inFlightWorkers: Number(inFlightRow?.cnt ?? 0),
  };
}

export function markEscalationsDelivered(
  db: DatabaseSync,
  messageIds: readonly string[],
  at = new Date().toISOString(),
): void {
  if (messageIds.length === 0) return;
  const stmt = db.prepare(
    'UPDATE orch_messages SET read=1, delivered_at=COALESCE(delivered_at, ?) WHERE id=?',
  );
  for (const id of messageIds) {
    stmt.run(at, id);
  }
}
