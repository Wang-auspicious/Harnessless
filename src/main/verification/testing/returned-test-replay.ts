import type {
  ReplayProposal,
  ReturnTarget,
  ReturnAllowance,
  ReturnFile,
} from '../../../shared/quality-acceptance.ts';
import {sha256Canonical, sha256Text} from '../../core/canonical-json.ts';
import {analyzeTestQualityInDiff} from '../../core/static-gates.ts';
import type {ForgeStore} from '../../persistence/database.ts';

type TestGrant = {
  via: 'trusted-window';
  at: string;
  note: string;
  proposal: ReplayProposal;
};

export function testReturnFile(
  allowance: ReturnAllowance | undefined,
  target: Pick<ReturnTarget, 'code' | 'dispatchId' | 'criterionId'>,
) {
  const matches = allowance?.nodes.filter(
    n => n.code === target.code || n.dispatchId === target.dispatchId,
  );
  if (matches?.length !== 1) return;
  const node = matches[0]!;
  const file = node.restriction;
  if (
    node.code === target.code &&
    node.dispatchId === target.dispatchId &&
    file?.lane === 'acceptance' &&
    file.dispatchId === target.dispatchId &&
    file.criterionId === target.criterionId
  )
    return file;
}

export function grantTestReplay(
  store: ForgeStore,
  proposal: ReplayProposal,
  note?: string,
) {
  const key = 'return-test-replay:' + proposal.test?.evidenceId;
  if (
    !proposal.test ||
    !note?.trim() ||
    note.length > 500 ||
    store.getMeta(key)
  )
    throw Error('测试重放授权无效或已经使用。');
  store.setMeta(key, {
    via: 'trusted-window',
    at: new Date().toISOString(),
    note: note.trim(),
    proposal,
  } satisfies TestGrant);
}

export function testReplayPin() {
  const text = process.env.HARNESSLESS_TEST_REPLAY;
  if (!text || text.length > 750) return;
  try {
    const p = JSON.parse(text);
    if (
      typeof p?.dispatchId === 'string' &&
      Number.isSafeInteger(p.eventId) &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(p.tree) &&
      /^[a-f0-9]{64}$/.test(p.sha256)
    )
      return {
        dispatchId: String(p.dispatchId),
        tree: String(p.tree),
        eventId: Number(p.eventId),
        sha256: String(p.sha256),
      };
  } catch {
    return;
  }
}

export function returnedTestReplay(
  store: ForgeStore,
  session: string,
  workflow: string,
  evidenceId: string,
  target: ReturnTarget,
  scope: ReturnFile,
  base: string,
) {
  const grant = store.getMeta<TestGrant>('return-test-replay:' + evidenceId);
  const savedPin = grant?.proposal;
  const pin = savedPin?.test
    ? {...savedPin.test, dispatchId: savedPin.dispatchId, tree: savedPin.tree}
    : testReplayPin();
  if (
    !pin ||
    scope.lane !== 'acceptance' ||
    scope.dispatchId !== target.dispatchId ||
    scope.criterionId !== target.criterionId
  )
    return;
  const row = store.db
    .prepare(
      `SELECT b.project,b.fingerprint,b.owner,t.scope_json,d.worktree_path,w.data_json response, f.id failure
 FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id AND r.session_id=?
 JOIN orch_coding_budget b ON b.task=d.task_id AND b.dispatch=d.id AND b.workflow=? AND b.card=?
 JOIN chief_threads t ON t.id=? AND t.session_id=r.session_id AND t.repo_id=b.project AND t.orca_task_id=b.task
   AND t.bot_id=b.owner AND t.worktree_path=d.worktree_path
 JOIN chief_thread_events a ON a.thread_id=t.id AND a.kind='node-repair'
   AND json_extract(a.data_json,'$.base')=? AND json_extract(a.data_json,'$.evidence')=? AND json_extract(a.data_json,'$.dispatchId')=d.id
 JOIN chief_thread_events w ON w.id=? AND w.id>a.id AND w.thread_id=t.id AND w.kind='worker-response'
   AND json_extract(w.data_json,'$.dispatchId')=d.id AND json_extract(w.data_json,'$.agent')=b.owner
 JOIN native_attempts n ON n.thread=t.id AND n.session=r.session_id AND n.role=b.owner AND n.ok=1
   AND n.model=n.attested AND n.attested=json_extract(w.data_json,'$.receipt.actualModel')
   AND n.session_hash=json_extract(w.data_json,'$.receipt.sessionHash') AND n.cli=json_extract(w.data_json,'$.receipt.provider')
 JOIN chief_thread_events f ON f.thread_id=t.id AND f.id>w.id AND f.kind='worker-failed'
   AND json_extract(f.data_json,'$.dispatchId')=d.id AND json_extract(f.data_json,'$.workerId')=json_extract(w.data_json,'$.workerId')
   AND json_extract(f.data_json,'$.error') LIKE 'TEST_QUALITY: Happy-path-only test diff %'
 WHERE d.id=? AND d.task_id=? AND d.retry_of_dispatch_id=? AND d.attempt_number=? AND d.status='failed'
 AND d.completed_at IS NOT NULL AND d.capability_revoked_at IS NOT NULL AND d.failure_count=0 AND b.failure='protocol'
 AND b.grant_reason='scoped_return' AND b.grant_detail=? AND b.candidate IS NULL AND b.tree IS NULL`,
    )
    .get(
      session,
      workflow,
      target.taskId,
      target.threadId,
      base,
      evidenceId,
      pin.eventId,
      pin.dispatchId,
      scope.taskId,
      scope.dispatchId,
      scope.attempt,
      evidenceId,
    );
  if (!row) return;
  const {receipt, text, workerId} = JSON.parse(String(row.response));
  const saved = store.v4.getScopedEditReceipt(workerId),
    repo = store.getRepository(String(row.project));
  const file = saved?.edits[0];
  if (
    !repo ||
    !saved ||
    saved.previousThreadId ||
    !receipt?.toolFree ||
    receipt.error ||
    receipt.baseCommit !== base ||
    !receipt.provider ||
    !receipt.actualModel ||
    typeof text !== 'string' ||
    receipt.diagnostics?.finalHash !== sha256Text(text) ||
    !/^[a-f0-9]{64}$/.test(receipt.sessionHash) ||
    saved.threadId !== workerId ||
    saved.repoId !== repo.id ||
    saved.sessionId !== session ||
    saved.repositoryRoot !== row.worktree_path ||
    saved.verifyCommand !== repo.verifyCommand.trim() ||
    saved.verifyCommandRevision !== (repo.verifyCommandRevision ?? 0) ||
    saved.baseCommit !== base ||
    sha256Canonical(saved.authorizedPaths) !==
      sha256Canonical(JSON.parse(String(row.scope_json))) ||
    saved.edits.length !== 1 ||
    file?.path !== scope.file ||
    file.sha256 !== pin.sha256 ||
    file.sha256 !== sha256Text(file.content)
  )
    return;
  let appended;
  try {
    appended = JSON.parse(text);
  } catch {
    return;
  }
  const item = appended?.[0];
  if (
    !Array.isArray(appended) ||
    appended.length !== 1 ||
    item?.path !== file.path ||
    typeof item.append !== 'string' ||
    Object.keys(item).length !== 2 ||
    !item.append.trim() ||
    !file.content
      .replace(/\r\n/g, '\n')
      .endsWith(item.append.replace(/\r\n/g, '\n'))
  )
    return;
  const quality = analyzeTestQualityInDiff(
    [
      '+++ b/' + file.path,
      ...item.append.split(/\r?\n/).map((s: string) => '+' + s),
    ].join('\n'),
  );
  if (
    !quality.passed ||
    !quality.hasNegativePathCheck ||
    quality.testCaseCount < 2
  )
    return;
  const proposal: ReplayProposal = {
    dispatchId: pin.dispatchId,
    workerId,
    tree: pin.tree,
    files: [scope.file],
    test: {
      eventId: pin.eventId,
      evidenceId,
      attempt: scope.attempt + 1,
      base,
      sha256: pin.sha256,
    },
    digest: sha256Canonical([
      session,
      workflow,
      target,
      scope,
      base,
      evidenceId,
      pin.eventId,
      row.failure,
      row.fingerprint,
      receipt,
      saved,
      pin.tree,
    ]),
  };
  const blocked = pin.dispatchId;
  if (!grant) return {blocked, proposal};
  if (
    grant.via !== 'trusted-window' ||
    !grant.note?.trim() ||
    sha256Canonical(grant.proposal) !== sha256Canonical(proposal)
  )
    throw Error('原测试提案、关联失败记录或许可已变化。');
  return {
    blocked,
    proposal,
    attestation: {
      ...proposal,
      blocked,
      cli: String(receipt.provider),
      model: String(receipt.actualModel),
      sessionHash: String(receipt.sessionHash),
    },
  };
}
