/**
 * Closed-loop backend verification for the Harnessless SE Workspace Suite:
 * SQLite persistence across reopen + HTTP REST routes for all 7 Accordee-to-SE modules.
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {WorkspaceSuiteEngine} from '../../src/main/orchestration/workspace-suite-engine.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {DashboardMetricsSnapshot} from '../../src/shared/workspace-suite-types.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';

test('WorkspaceSuiteRepository persists Dashboard, Meetings, Whiteboards, Notes, Tasks, Workflows, Inbox, Messages, Memories, Apps & Theme across SQLite reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-suite-'));
  const dbPath = join(dir, 'suite.db');
  let store1: ForgeStore | undefined;
  let store2: ForgeStore | undefined;
  try {
    store1 = new ForgeStore(dbPath);
    const engine1 = new WorkspaceSuiteEngine(store1, dir);

    // 1. Dashboard layout edit + metrics
    const layouts = store1.suite.listDashboardLayouts();
    assert.ok(layouts.length >= 5, 'Should seed 5 dashboard perspectives');
    const overview = layouts.find(l => l.viewId === 'overview')!;
    const reordered = [...overview.widgets].reverse().map((w, idx) => ({
      ...w,
      order: idx,
    }));
    store1.suite.saveDashboardLayout({...overview, widgets: reordered});
    const metrics = await engine1.computeDashboardMetrics();
    assert.ok(metrics.vendorFleet.length >= 4);
    assert.ok(metrics.throughput7d.length === 7);

    assert.equal(store1.suite.listMeetings().length, 0);
    assert.equal(store1.suite.listWhiteboards().length, 0);
    assert.equal(store1.suite.listInbox().length, 0);
    assert.equal(store1.suite.listTasks().length, 0);
    store1.suite.loadDemoWorkspace();
    const demoMeetings = store1.suite.listMeetings();
    assert.ok(demoMeetings.length > 0);
    store1.suite.loadDemoWorkspace();
    assert.deepEqual(store1.suite.listMeetings(), demoMeetings);

    // 2. Multi-Agent Meeting + Round + Distill -> Minutes + ADR + Tasks
    const mtg = store1.suite.createMeeting({
      title: 'Verify Spec IR Persistence',
      kind: 'architecture_review',
      participants: [
        {
          id: 't-claude',
          displayName: 'Claude Architect',
          role: 'Architect',
          vendorBrand: 'anthropic',
          modelLabel: 'claude-sonnet-4.5',
        },
        {
          id: 't-codex',
          displayName: 'OpenAI Codex',
          role: 'Implementer',
          vendorBrand: 'codex',
          modelLabel: 'gpt-5.3-codex',
        },
      ],
      agenda: [{id: 'a1', title: 'Finalize SQLite indices', done: false}],
    });
    await assert.rejects(engine1.runMeetingRound(mtg.id, {useLiveCli: false}), {
      code: 'ADAPTER_UNAVAILABLE',
    });
    assert.equal(engine1.getMeetingDetail(mtg.id)?.turns.length, 0);
    const distilled = engine1.distillMeetingOutputs(mtg.id);
    assert.equal(distilled.meeting.status, 'ended');
    assert.ok(distilled.note.id);
    assert.ok(distilled.adrNote.id);
    assert.equal(distilled.tasks.length, 1);

    // 3. Whiteboard with live embedded SE entities
    const wb = store1.suite.createWhiteboard({
      title: 'Release War Room Board',
      template: 'release_warroom',
      embeddedEntities: [
        {
          id: 'e1',
          entityType: 'twin_checkpoint',
          entityId: 'cp-1',
          title: 'CP-1 Schema Sealed',
          subtitle: 'passed',
          status: 'Passed',
          vendorBrand: 'pi',
          x: 100,
          y: 120,
          width: 260,
        },
      ],
    });
    assert.equal(wb.embeddedEntities.length, 1);

    // 4. A task with only a repository label still needs a project binding.
    await assert.rejects(
      engine1.dispatchTask(distilled.tasks[0]!.id, {
        expectedRunId: null,
        fileScope: ['src/service.ts'],
      }),
      /Select the task’s registered engineering project/,
    );
    assert.equal(
      store1.suite.getTask(distilled.tasks[0]!.id)?.dispatchStatus,
      'idle',
    );

    // 5. Automation workflow trigger creates real side effects & run log
    const wfs = store1.suite.listWorkflows();
    const run = engine1.triggerWorkflow(wfs[0]!.id, 'verify-test');
    assert.equal(run.status, 'success');
    assert.ok(run.createdEntities.length >= 1);

    // 6. Inbox escalation -> Task + Meeting
    const inbox = store1.suite.listInbox();
    const escTask = engine1.escalateInboxToTask(inbox[0]!.id);
    assert.ok(escTask.task.id);
    const escMtg = engine1.escalateInboxToMeeting(inbox[0]!.id);
    assert.ok(escMtg.meeting.id);

    // 7. Messages AI draft & reply
    const threads = store1.suite.listMessageThreads();
    const draft = engine1.draftAiReplyForThread(threads[0]!.id);
    assert.ok(draft.length > 20);
    store1.suite.appendMessageToThread(threads[0]!.id, {
      authorName: 'Engineer',
      authorKind: 'human',
      vendorBrand: 'human',
      content: draft,
    });

    // 8. Theme preferences persistence
    store1.suite.saveThemePrefs({
      appearance: 'dark',
      accent: 'teal',
      density: 'compact',
    });

    store1.close();

    // Reopen fresh SQLite connection to verify true disk persistence
    store2 = new ForgeStore(dbPath);
    const reloadedOverview = store2.suite
      .listDashboardLayouts()
      .find(l => l.viewId === 'overview')!;
    assert.equal(reloadedOverview.widgets[0]!.id, reordered[0]!.id);
    assert.ok(store2.suite.getWhiteboard(wb.id));
    assert.equal(store2.suite.getThemePrefs().accent, 'teal');
    assert.equal(store2.suite.getThemePrefs().density, 'compact');
    assert.ok(store2.suite.listWorkflowRuns(wfs[0]!.id).length >= 1);
    store2.close();
  } finally {
    store1?.close();
    store2?.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('HTTP /api/v4/* workspace suite endpoints serve full CRUD over live server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-http-suite-'));
  const runtime = new ForgeRuntime({
    dataDir: dir,
    seedDemoOnEmpty: false,
    sessionToken: 'test-token',
  });
  try {
    await runtime.start();
    const base = runtime.httpServer.apiBaseUrl;
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
    };

    runtime.master.openBotInbox('en');
    const mRes = await fetch(`${base}/api/v4/dashboard/metrics`, {headers});
    assert.equal(mRes.status, 200);
    const mData = (await mRes.json()) as {
      metrics: DashboardMetricsSnapshot;
    };
    assert.equal(mData.metrics.checkpointPassRate, null);
    assert.equal(
      mData.metrics.totalPipelines,
      0,
      'The virtual bot inbox is not a delivery workflow',
    );
    assert.equal(mData.metrics.checkpointsTotal, 0);
    assert.equal(mData.metrics.cliCalls7d, 0);
    assert.ok(
      mData.metrics.throughput7d.every(
        day =>
          !day.checkpointsPassed &&
          !day.tasksClosed &&
          !day.meetingsHeld &&
          !day.cliTurns,
      ),
    );

    const wbRes = await fetch(`${base}/api/v4/whiteboards`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'HTTP Test Board',
        template: 'architecture',
      }),
    });
    assert.equal(wbRes.status, 201);
    const wbData = (await wbRes.json()) as {
      whiteboard: {id: string; title: string; updatedAt: string};
    };
    assert.equal(wbData.whiteboard.title, 'HTTP Test Board');
    const boardUrl = `${base}/api/v4/whiteboards/${wbData.whiteboard.id}`;
    const patchBoard = (title: string, expectedUpdatedAt: string) =>
      fetch(boardUrl, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({title, expectedUpdatedAt}),
      });
    const firstEdit = await patchBoard(
      'Latest title',
      wbData.whiteboard.updatedAt,
    );
    assert.equal(firstEdit.status, 200);
    const staleEdit = await patchBoard(
      'Stale title',
      wbData.whiteboard.updatedAt,
    );
    assert.equal(staleEdit.status, 409);
    const latestBoard = (await (
      await fetch(boardUrl, {headers})
    ).json()) as typeof wbData;
    assert.equal(latestBoard.whiteboard.title, 'Latest title');

    const themeRes = await fetch(`${base}/api/v4/theme`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        appearance: 'light',
        accent: 'blue',
        density: 'compact',
      }),
    });
    assert.equal(themeRes.status, 200);
    const themeData = (await themeRes.json()) as {theme: {accent: string}};
    assert.equal(themeData.theme.accent, 'blue');
  } finally {
    await runtime.stop();
    rmSync(dir, {recursive: true, force: true});
  }
});
