import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {
  loadChiefWorkerReports,
  readChiefWorkerReport,
} from '../../src/main/bots/chief-worker-reports.ts';

test('the resumed chief receives complete reports or an explicit, source-scoped continuation cursor', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Review'});
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','en')")
      .run('source', run.id);
    const settle = (body: string, retry = false) => {
      const task = orch.createTask({
        runId: run.id,
        title: 'Review',
        spec: 'Review the workspace',
      });
      const start = () =>
        orch.dispatchTask({
          runId: run.id,
          taskId: task.id,
          providerKey: 'pi',
          assigneeHandle: 'worker',
          immediateStart: true,
          enqueueOutbox: false,
        });
      if (retry)
        orch.failDispatch(start().dispatch.id, 'first attempt interrupted');
      const {dispatch, dispatchCapability} = start();
      orch.sendMessage({
        runId: run.id,
        fromHandle: 'worker',
        type: 'worker_done',
        subject: 'Review complete',
        body,
        dispatchCapability,
        payload: {
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: 'succeeded',
        },
      });
      return dispatch.id;
    };
    const normal = '审查结果🪨'.repeat(1200) + '结尾的验收标准';
    settle(normal);
    const first = loadChiefWorkerReports(store.db, 'source')[0]!;
    assert.equal(first.result, normal);
    assert.equal(first.nextOffset, null);
    const large = '完整🪨'.repeat(20000) + '验收结束';
    const id = settle(large, true);
    const failed = loadChiefWorkerReports(store.db, 'source').find(
      row => row.status === 'failed',
    );
    assert.equal(failed?.result, 'first attempt interrupted');
    const initial = loadChiefWorkerReports(store.db, 'source').find(
      row => row.dispatchId === id,
    )!;
    assert.equal(initial.totalChars, [...large].length);
    assert.equal(typeof initial.nextOffset, 'number');
    let text = String(initial.result);
    let cursor = initial.nextOffset;
    while (typeof cursor === 'number') {
      const page = readChiefWorkerReport(store.db, 'source', id, cursor);
      text += String(page.result);
      cursor = page.nextOffset;
    }
    assert.equal(text, large);
    assert.throws(
      () => readChiefWorkerReport(store.db, 'unrelated', id, 0),
      /回执/,
    );
    store.db
      .prepare(
        "UPDATE orch_chief_batches SET phase='finished' WHERE post_id='source'",
      )
      .run();
    assert.throws(
      () => readChiefWorkerReport(store.db, 'source', id, 0),
      /回执/,
    );
  } finally {
    store.close();
  }
});
