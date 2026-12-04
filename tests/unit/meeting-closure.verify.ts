import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import type {DiscoveredLocalCli} from '../../src/main/providers/local-cli-discovery.ts';
import {WorkspaceSuiteEngine} from '../../src/main/orchestration/workspace-suite-engine.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  MeetingDetailPayload,
  MeetingDistillResult,
  MeetingParticipant,
  MeetingRecord,
} from '../../src/shared/workspace-suite-types.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';

function latch(): {promise: Promise<void>; resolve: () => void} {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return {promise, resolve};
}

test('meeting API preserves authored turns and output links across retries and runtime restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'harnessless-meeting-api-'));
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const request = async <T>(
    path: string,
    status: number,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ): Promise<T> => {
    const response = await fetch(
      `${runtime.httpServer.apiBaseUrl}/api/v4${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    const payload = await response.json();
    assert.equal(response.status, status, JSON.stringify(payload));
    return payload as T;
  };
  try {
    await runtime.start();
    const {meeting} = await request<{meeting: MeetingRecord}>(
      '/meetings',
      201,
      {
        title: 'Persistent review',
        status: 'scheduled',
        scheduledStart: '2027-01-11T14:00:00.000Z',
        scheduledEnd: '2027-01-11T15:00:00.000Z',
        agenda: [{id: 'a', title: 'Verify cutoff controls', done: false}],
      },
    );
    const path = `/meetings/${meeting.id}`;
    await request(
      path,
      400,
      {scheduledEnd: '2027-01-10T15:00:00.000Z'},
      'PATCH',
    );
    await request(
      path,
      200,
      {scheduledEnd: '2027-01-11T16:00:00.000Z'},
      'PATCH',
    );
    await request(`${path}/turns`, 201, {
      speakerName: 'Lin',
      content: 'I propose a cutoff switch.',
    });
    const peer = await request<MeetingDetailPayload>(path, 200);
    assert.equal(peer.turns[0]?.speakerName, 'Lin');
    assert.equal(peer.turns[0]?.kind, 'human');
    assert.equal(peer.meeting.scheduledEnd, '2027-01-11T16:00:00.000Z');
    await request(`${path}/turns`, 400, {
      kind: 'agent',
      content: 'Invented output',
    });
    await request(`${path}/run-round`, 503, {});
    const failed = await request<MeetingDetailPayload>(path, 200);
    assert.equal(failed.round?.status, 'failed');
    assert.deepEqual(failed.turns, peer.turns);

    const generated = await Promise.all(
      Array.from({length: 4}, () =>
        request<MeetingDistillResult>(`${path}/distill`, 200, {}),
      ),
    );
    const first = generated[0]!;
    assert.match(first.adrNote.contentMarkdown, /Proposed/);
    assert.doesNotMatch(first.adrNote.contentMarkdown, /Accepted/);
    assert.equal(first.tasks.length, 1);
    for (const duplicate of generated) assert.deepEqual(duplicate, first);

    await request(
      `/notes/${first.note.id}`,
      200,
      {title: 'Edited minutes', contentMarkdown: 'Human edits preserved'},
      'PATCH',
    );
    await request(
      `/notes/${first.adrNote.id}`,
      200,
      {kind: 'manual', title: 'Edited proposal'},
      'PATCH',
    );
    await request(
      `/tasks/${first.tasks[0]!.id}`,
      200,
      {status: 'done'},
      'PATCH',
    );
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    const reopened = await request<MeetingDetailPayload>(path, 200);
    assert.equal(reopened.outputs?.note?.id, first.note.id);
    assert.equal(
      reopened.outputs?.note?.contentMarkdown,
      'Human edits preserved',
    );
    assert.equal(reopened.outputs?.adrNote?.id, first.adrNote.id);
    assert.equal(reopened.outputs?.adrNote?.title, 'Edited proposal');
    assert.equal(reopened.outputs?.tasks[0]?.id, first.tasks[0]?.id);
    assert.equal(reopened.outputs?.tasks[0]?.status, 'done');
    assert.equal(reopened.outputs?.note?.meetingId, meeting.id);
    assert.equal(reopened.outputs?.tasks[0]?.linkedEntityId, meeting.id);
    const retry = await request<MeetingDistillResult>(
      `${path}/distill`,
      200,
      {},
    );
    assert.deepEqual(reopened.outputs, {
      note: retry.note,
      adrNote: retry.adrNote,
      tasks: retry.tasks,
    });

    const decisionMeeting = await request<{meeting: MeetingRecord}>(
      '/meetings',
      201,
      {title: 'Explicit decision'},
    );
    const decisionPath = `/meetings/${decisionMeeting.meeting.id}`;
    await request(`${decisionPath}/turns`, 201, {
      kind: 'decision',
      speakerName: 'Lin',
      content: 'Approve the cutoff switch.',
    });
    const decision = await request<MeetingDistillResult>(
      `${decisionPath}/distill`,
      200,
      {},
    );
    assert.match(
      decision.adrNote.contentMarkdown,
      /Accepted \(explicitly recorded by a human\)/,
    );
    assert.match(decision.adrNote.contentMarkdown, /Approve the cutoff switch/);
    assert.deepEqual(decision.tasks, []);
  } finally {
    await runtime.stop();
    rmSync(dataDir, {recursive: true, force: true});
  }
});

test('meeting model fixture shows the actual speaker and atomically retries a failed round', async () => {
  const store = new ForgeStore(':memory:');
  const cli: DiscoveredLocalCli = {
    id: 'pi',
    label: 'Pi fixture',
    command: 'pi',
    available: true,
    authReady: true,
    resolvedPath: null,
    directNodeEntry: null,
    version: null,
    defaultModel: 'fixture-model',
    fastModel: 'fixture-model',
    models: [],
    supportsInteractivePty: false,
    supportsHeadlessPrint: true,
    authNote: '',
  };
  const participants: MeetingParticipant[] = ['Architecture', 'Testing'].map(
    role => ({
      id: role,
      displayName: 'Desired Codex',
      role,
      vendorBrand: 'codex',
      cliId: 'codex',
      modelLabel: 'desired-model',
    }),
  );
  const firstInvocation = latch();
  const releaseInvocation = latch();
  let invocations = 0;
  let failSecond = true;
  const engine = new WorkspaceSuiteEngine(store, tmpdir(), {
    discover: async () => [cli],
    invoke: async request => {
      const attempt = ++invocations;
      assert.equal(request.enableTools, false);
      if (attempt === 1) {
        firstInvocation.resolve();
        await releaseInvocation.promise;
      }
      const failed = failSecond && attempt === 2;
      return {
        ok: !failed,
        cliId: 'pi',
        model: 'actual-fixture-version',
        text: failed ? '' : `Fixture output ${attempt}`,
        stderr: '',
        durationMs: 1,
        exitCode: failed ? 1 : 0,
        timedOut: false,
      };
    },
  });
  try {
    const meeting = store.suite.createMeeting({
      title: 'Fixture round',
      kind: 'architecture_review',
      participants,
    });
    const running = engine.runMeetingRound(meeting.id);
    await firstInvocation.promise;
    assert.deepEqual(engine.getMeetingDetail(meeting.id)?.round, {
      status: 'running',
      speaker: 'Architecture · Pi fixture',
    });
    await assert.rejects(engine.runMeetingRound(meeting.id), {
      code: 'CONFLICT',
    });
    assert.throws(() => engine.distillMeetingOutputs(meeting.id), {
      code: 'CONFLICT',
    });
    releaseInvocation.resolve();
    await assert.rejects(running, {code: 'ADAPTER_UNAVAILABLE'});
    assert.deepEqual(engine.getMeetingDetail(meeting.id)?.turns, []);
    failSecond = false;
    const retried = await engine.runMeetingRound(meeting.id);
    assert.deepEqual(
      retried.newTurns.map(turn => turn.content),
      ['Fixture output 3', 'Fixture output 4'],
    );
    assert.ok(
      retried.newTurns.every(
        turn =>
          turn.speakerName === 'Pi fixture' &&
          turn.modelLabel === 'pi · actual-fixture-version' &&
          turn.liveCliUsed,
      ),
    );
    assert.equal(engine.getMeetingDetail(meeting.id)?.round, undefined);
  } finally {
    releaseInvocation.resolve();
    store.close();
  }
});
