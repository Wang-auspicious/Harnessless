import {sha256Text} from '../src/main/core/canonical-json.ts';
import {BENCHMARK_PI_MODEL} from '../src/main/providers/benchmark-model-lock.ts';

// Check provenance, content, and tool ledger state for each observed model call.
export function verifyChiefReceipts(
  db,
  posted,
  currentCalls,
  previousModelRow,
) {
  const source = posted.post;
  const turn = db
    .prepare(
      'SELECT * FROM session_turns WHERE source_post_id=? AND session_id=? AND channel_id=?',
    )
    .get(source.id, source.sessionId, source.channelId);
  const check = ok => {
    if (!ok)
      throw new Error(
        '总管源帖、工具回执、最终回复与锁定模型调用未能逐项对应。',
      );
  };
  check(turn?.state === 'completed' && source.authorKind === 'human');
  const entries = db
    .prepare(
      `SELECT kind,status,payload_json FROM session_journal_entries
       WHERE session_id=? AND channel_id=? AND turn_id=?
       AND (attempt_id=? OR (attempt_id=0 AND kind='user_message')) AND superseded_by_attempt_id IS NULL ORDER BY seq`,
    )
    .all(source.sessionId, source.channelId, turn.turn_id, turn.attempt_id)
    .map(e => ({...e, payload: JSON.parse(e.payload_json)}));
  const user = entries.find(e => e.kind === 'user_message');
  check(
    user?.payload.postId === source.id &&
      user.payload.content === source.content,
  );
  const completion = entries.find(e => e.kind === 'turn_completed');
  check(completion?.status === 'completed');
  const reply = posted.detail.posts?.find(
    p =>
      p.id === completion.payload.postId &&
      p.sessionId === source.sessionId &&
      p.channelId === source.channelId &&
      p.authorKind === 'agent' &&
      p.authorId === 'agent-coordinator',
  );
  const answer = entries.findLast(
    e =>
      e.kind === 'assistant_text' &&
      e.status === 'completed' &&
      !e.payload.intermediate,
  );
  check(
    reply &&
      answer?.payload.text === reply.content &&
      turn.model_label === reply.modelLabel &&
      reply.modelLabel === 'pi · ' + BENCHMARK_PI_MODEL,
  );
  const rows = db
    .prepare(
      'SELECT rowid AS seq, receipt_json FROM session_model_receipts WHERE turn_id=? ORDER BY rowid',
    )
    .all(source.id);
  const calls = rows.map(row => JSON.parse(row.receipt_json));
  const fresh = rows
    .filter(row => row.seq > previousModelRow)
    .map(row => JSON.parse(row.receipt_json));
  check(
    fresh.length === currentCalls.length &&
      fresh.every(
        (call, index) =>
          JSON.stringify(call) === JSON.stringify(currentCalls[index]),
      ),
  );
  check(new Set(calls.map(call => call.receiptId)).size === calls.length);
  const decisionCalls = calls.filter(
    call => call.chiefSource?.phase === 'decision',
  );
  check(
    decisionCalls.length > 0 &&
      decisionCalls.every((call, i) => call.chiefSource.step === i + 1) &&
      decisionCalls.at(-1).outputHash === sha256Text(reply.content) &&
      calls.every(
        call =>
          call.route === 'local-cli' &&
          call.outcome === 'ok' &&
          call.requestedModel === BENCHMARK_PI_MODEL &&
          call.actualModels.length === 1 &&
          call.actualModels[0] === BENCHMARK_PI_MODEL &&
          call.chiefSource?.sessionId === source.sessionId &&
          call.chiefSource?.postId === source.id,
      ),
  );
  const tools = entries.filter(e => e.kind === 'tool_call');
  const publicTraces = (reply.attachments ?? [])
    .filter(a => a.kind === 'tool_trace' && a.traceMode === 'compact')
    .flatMap(a => a.traceSteps ?? []);
  const seen = new Set();
  const receipts = [];
  for (const tool of tools) {
    const {tool: name, callId} = tool.payload;
    check(
      name &&
        callId &&
        !seen.has(callId) &&
        ['completed', 'failed'].includes(tool.status),
    );
    seen.add(callId);
    const state = tool.status === 'completed' ? 'done' : 'failed';
    check(
      publicTraces.some(
        trace =>
          trace.label === name && trace.id === callId && trace.status === state,
      ),
    );
    receipts.push({action: 'tool', callId, tool: name, state});
  }
  check(
    publicTraces.length === seen.size &&
      publicTraces.every(trace => seen.has(trace.id)),
  );
  for (const call of calls) {
    check(/^[0-9a-f]{64}$/.test(call.outputHash));
    if (call.chiefSource.phase === 'tool')
      check(seen.has(call.chiefSource.callId));
  }
  receipts.push({
    action: 'final',
    modelOutputHash: decisionCalls.at(-1).outputHash,
  });
  return {
    reply,
    receipts,
    expectedCalls: fresh.length,
    durableCalls: calls.length,
  };
}
