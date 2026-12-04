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
  const row = db
    .prepare(
      'SELECT session_id,channel_id,reply_id,progress_json FROM v4_chief_turn_progress WHERE post_id=?',
    )
    .get(source.id);
  const check = ok => {
    if (!ok)
      throw new Error(
        '总管源帖、工具回执、最终回复与锁定模型调用未能逐项对应。',
      );
  };
  check(
    row &&
      row.session_id === source.sessionId &&
      row.channel_id === source.channelId &&
      source.authorKind === 'human',
  );
  const progress = JSON.parse(row.progress_json);
  check(progress.sourceHash === sha256Text(source.content));
  const reply = posted.detail.posts?.find(
    post =>
      post.id === row.reply_id &&
      post.sessionId === row.session_id &&
      post.channelId === row.channel_id &&
      post.authorId === 'agent-coordinator' &&
      post.authorKind === 'agent',
  );
  check(
    reply &&
      progress.answer?.content === reply.content &&
      progress.answer.modelLabel === reply.modelLabel &&
      reply.modelLabel === 'pi · ' + BENCHMARK_PI_MODEL,
  );
  check(
    !progress.pending &&
      !progress.pendingBatch?.length &&
      !progress.stopped &&
      progress.decisions.length === progress.steps &&
      progress.decisions.length > 0,
  );
  const rows = db
    .prepare(
      'SELECT rowid AS seq, receipt_json FROM v4_chief_model_receipts WHERE post_id=? ORDER BY rowid',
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
    decisionCalls.length === progress.decisions.length &&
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
  const toolRows = db
    .prepare(
      'SELECT id,name,argument_hash,state FROM v4_chief_tool_calls WHERE post_id=?',
    )
    .all(source.id);
  const seen = new Set();
  const receipts = [];
  for (const [i, decision] of progress.decisions.entries()) {
    const modelCall = decisionCalls[i];
    check(
      modelCall.chiefSource.step === decision.step &&
        decision.step === i + 1 &&
        modelCall.outputHash === decision.outputHash &&
        /^[0-9a-f]{64}$/.test(decision.outputHash),
    );
    check(
      (decision.action === 'final') === (i === progress.decisions.length - 1),
    );
    if (decision.action === 'final')
      check(modelCall.finalTextHash === sha256Text(reply.content));
    if (decision.action === 'tool')
      check(
        modelCall.toolName === decision.tool &&
          modelCall.argumentsHash === decision.argumentHash,
      );
    if (decision.action === 'parallel') {
      check(modelCall.batchHash === decision.argumentHash);
      if (decision.members) {
        check(
          decision.members.length >= 2 &&
            decision.members.length <= 4 &&
            decision.members.length === modelCall.batchMembers?.length &&
            decision.members.every(
              (m, i) =>
                modelCall.batchMembers[i]?.tool === m.tool &&
                modelCall.batchMembers[i]?.argumentHash === m.argumentHash,
            ),
        );
      }
    }
    const operations =
      decision.action === 'parallel' ? (decision.members ?? []) : [decision];
    for (const action of operations) {
      const observation = progress.observations.find(
        o => o.callId === action.callId && o.ok,
      );
      const tool = action.callId
        ? toolRows.find(
            r =>
              r.id ===
              sha256Text(
                [source.sessionId, source.id, action.callId].join('/'),
              ),
          )
        : null;
      if (tool && !seen.has(tool.id)) {
        check(
          tool.name === action.tool &&
            tool.argument_hash === action.argumentHash &&
            (tool.state === 'done') === Boolean(observation),
        );
        seen.add(tool.id);
      }
      receipts.push({
        step: decision.step,
        action: decision.action,
        modelOutputHash: decision.outputHash,
        ...(tool
          ? {callId: action.callId, tool: tool.name, state: tool.state}
          : {}),
      });
    }
  }
  check(
    seen.size === toolRows.length &&
      progress.observations.filter(o => o.ok).length ===
        toolRows.filter(r => r.state === 'done').length,
  );
  const childCalls = calls.filter(call => call.chiefSource?.phase === 'tool');
  check(
    childCalls.every(
      call =>
        receipts.some(
          r =>
            r.step === call.chiefSource.step &&
            r.callId === call.chiefSource.callId &&
            r.state === 'done',
        ) && /^[0-9a-f]{64}$/.test(call.outputHash),
    ),
  );
  return {
    reply,
    receipts,
    expectedCalls: fresh.length,
    durableCalls: calls.length,
  };
}
