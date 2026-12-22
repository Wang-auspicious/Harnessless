import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getProbeRuns,
  probeScope,
  runAcceptanceProbes,
  subscribeProbeRuns,
} from '../../src/renderer/src/store/acceptance-probe-runs.ts';

test('a batch retains its lock across remounts and publishes only to its original scope', async () => {
  const digest = {
    workspacePath: 'project',
    changeId: 'alpha',
    headSha: 'abc123',
    runnableProbes: [],
  };
  const scope = probeScope('a', digest);
  const context = {
    sessionId: 'a',
    scope,
    selection: 'alpha',
    tab: 'text',
  } as const;
  let resume!: () => void;
  const first = new Promise<void>(resolve => {
    resume = resolve;
  });
  const calls: string[] = [];
  const batch = runAcceptanceProbes(context, ['test', 'build'], async id => {
    calls.push(id);
    if (id === 'test') {
      await first;
      throw new Error('test failed');
    }
    return {id, title: id, kind: 'cli_api', status: 'passed', exitCode: 0};
  });
  const current = () => getProbeRuns().find(run => run.scope === scope);
  assert.equal(current()?.runningProbeId, 'test');
  const transitions: Array<string | null> = [];
  const unsubscribe = subscribeProbeRuns(() => {
    transitions.push(current()!.runningProbeId);
  });
  try {
    const duplicate = runAcceptanceProbes(context, ['test'], async id => {
      calls.push(id);
      throw new Error('duplicate');
    });
    resume();
    await Promise.all([batch, duplicate]);
  } finally {
    unsubscribe();
  }
  assert.deepEqual(calls, ['test', 'build']);
  assert.deepEqual(transitions, ['build', null]);
  assert.equal(current()?.results.test?.outputExcerpt, 'test failed');
  assert.equal(current()?.results.build?.exitCode, 0);
  assert.notEqual(scope, probeScope('b', digest));
  assert.notEqual(scope, probeScope('a', {...digest, changeId: 'beta'}));
  assert.notEqual(scope, probeScope('a', {...digest, headSha: 'def456'}));
});
