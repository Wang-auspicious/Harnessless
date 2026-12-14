import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  parseDocFrontmatter,
  runConsistencyGate,
} from '../../src/main/spec-workflow/doc-consistency-gate.ts';
import {writeProjectDoc} from '../../src/main/spec-workflow/project-docs-workspace.ts';
import {ReqLeadOrchestrator} from '../../src/main/spec-workflow/req-lead-orchestrator.ts';
import {
  buildOverviewExecutionFlow,
  buildTaskDrilldownFlow,
  parseTasksMarkdown,
} from '../../src/main/orchestration/spec-task-graph.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

test('ReqLeadOrchestrator runs AutoGen-style Selector meeting with Human pause, stops at spec and keeps later task and acceptance documents independently versioned', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'forge-reqlead-'));
  try {
    const lead = new ReqLeadOrchestrator();
    const paused = lead.startMeeting({
      workspacePath: ws,
      changeId: 'chg-notify-agent',
      rawRequest: 'Add real outbound message delivery to notification agent',
      requirements: [
        {
          reqId: 'REQ-01',
          title: 'Send outbound message over real webhook transport',
          deltaKind: 'ADDED',
          detail: 'POST JSON payload to configured webhook endpoint with retry',
          owner: 'codex',
          verificationCheck:
            'Boot local test receiver HTTP server, invoke agent sendMessage(), assert receiver logged exact payload with HTTP 200.',
        },
        {
          reqId: 'REQ-02',
          title: 'Persist delivery receipt in SQLite',
          deltaKind: 'ADDED',
          detail:
            'Record status code, timestamp, and message hash in delivery_logs',
          owner: 'claude',
          verificationCheck:
            'Query sandbox SQLite delivery_logs table after sendMessage() and assert row exists with status=200.',
        },
      ],
      runtimeEnvSetup:
        'Start local HTTP mock webhook receiver on 127.0.0.1:4310 and sandbox SQLite database.',
      humanDecisionsNeeded: [
        {
          topic: 'Retry policy',
          question:
            'Should failed webhooks retry 3 times with backoff or fail fast?',
        },
      ],
    });

    // Must pause for human decision rather than blindly round-robining!
    assert.equal(paused.status, 'awaiting_human');
    assert.ok(paused.turns.some(t => t.speaker === 'req_lead'));

    const converged = lead.submitHumanDecision(
      paused.id,
      {
        'OQ-H1':
          'Retry 3 times with exponential backoff, then escalate to Inbox.',
      },
      true,
    );
    assert.equal(converged.status, 'converged');
    assert.equal(converged.criticApproved, true);
    assert.equal(converged.humanConfirmed, true);
    assert.equal(converged.consistencyReport?.ok, true);
    assert.equal(converged.consistencyReport?.canDispatch, false);

    // Verify all 5 core change MDs + 4 companion baseline MDs exist!
    for (const rel of [
      'docs/CONSTRAINTS.md',
      'docs/CONTEXT.md',
      'docs/DECISIONS.md',
      'docs/HANDOFF.md',
      'docs/changes/chg-notify-agent/proposal.md',
      'docs/changes/chg-notify-agent/prd.md',
      'docs/changes/chg-notify-agent/spec.md',
    ]) {
      assert.equal(existsSync(join(ws, rel)), true, `Missing ${rel}`);
      const content = readFileSync(join(ws, rel), 'utf8');
      const {frontmatter} = parseDocFrontmatter(content);
      assert.ok(frontmatter, `Missing frontmatter in ${rel}`);
      // Explicitly verify the rejected `scope` field is absent!
      assert.equal(
        'scope' in frontmatter.rawFields,
        false,
        `${rel} must not contain scope field`,
      );
    }

    const base = 'docs/changes/chg-notify-agent/';
    for (const path of ['tasks.md', 'test.md'])
      assert.equal(existsSync(join(ws, base + path)), false);
    const header = (type: string) =>
      [
        '---',
        'id: changes-' + type,
        'project: demo',
        'type: ' + type,
        'status: draft',
        'version: 1.0.0',
        'depends_on:',
        '  - spec@1.0.0',
        'updated_at: 2026-12-01',
        '---',
        '',
      ].join('\n');
    writeProjectDoc(
      ws,
      base + 'tasks.md',
      header('tasks') +
        [
          '- [ ] **T1** Deliver notification',
          '  - [ ] **T1.1** Format payload',
          '  - [ ] **T1.2** Record HTTP response',
          '- [ ] **T2** Recover delivery',
          '  - [ ] **T2.1** Queue missed webhooks',
          '  - [ ] **T2.2** Escalate exhausted retries',
        ].join('\n'),
    );
    writeProjectDoc(
      ws,
      base + 'test.md',
      header('test') + '# Environment\nHTTP receiver and retry log.',
    );

    const tasksRaw = readFileSync(
      join(ws, 'docs/changes/chg-notify-agent/tasks.md'),
      'utf8',
    );
    const {body: tasksBody} = parseDocFrontmatter(tasksRaw);
    const parsedTasks = parseTasksMarkdown(tasksBody);
    assert.equal(parsedTasks.errors.length, 0);
    assert.equal(parsedTasks.tasks.length, 6); // 2 parent tasks + 4 child tasks

    const overviewFlow = buildOverviewExecutionFlow({
      sessionTitle: 'Notification Agent',
      liveThreads: [],
      parsedTasksMd: parsedTasks,
      language: 'en',
    });
    assert.deepEqual(overviewFlow.nodes.map(n => n.id).sort(), [
      'cp:stage-1',
      'md:T1',
      'md:T2',
    ]);
    const drillFlow = buildTaskDrilldownFlow(overviewFlow, 'md:T1', {
      sessionTitle: 'Notification Agent',
      liveThreads: [],
      parsedTasksMd: parsedTasks,
      language: 'en',
    });
    assert.equal(drillFlow.level, 'drilldown');
    assert.equal(drillFlow.nodes.length, 2); // T1.1 & T1.2

    // Simulate a requirement change bumping spec.md to v1.1.0 -> tasks.md & test.md must be flagged STALE!
    const oldSpec = readFileSync(
      join(ws, 'docs/changes/chg-notify-agent/spec.md'),
      'utf8',
    );
    writeProjectDoc(
      ws,
      'docs/changes/chg-notify-agent/spec.md',
      oldSpec.replace('version: 1.0.0', 'version: 1.1.0'),
    );
    const afterChange = runConsistencyGate(
      join(ws, 'docs/changes/chg-notify-agent'),
    );
    assert.equal(afterChange.ok, false);
    assert.equal(afterChange.canDispatch, false);
    assert.deepEqual(afterChange.staleFiles, ['tasks.md', 'test.md']);
  } finally {
    await rm(ws, {recursive: true, force: true});
  }
});

test('Multi-module large request auto-splits into modular specs/<module>.md and exposes live HTTP routes', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'forge-req-http-'));
  const dataDir = join(scratch, 'data');
  const ws = join(scratch, 'repo');
  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const headers = {
      Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
      'Content-Type': 'application/json',
    };
    const startRes = await fetch(
      `${runtime.httpServer.apiBaseUrl}/api/v4/orchestration/req/meetings`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspacePath: ws,
          changeId: 'chg-multi-mod',
          rawRequest: 'Add billing and reporting modules',
          modules: ['billing', 'reporting'],
          requirements: [
            {
              reqId: 'REQ-01',
              title: 'Create invoice record',
              deltaKind: 'ADDED',
              detail: 'Persist invoice in billing DB',
              owner: 'codex',
              verificationCheck: 'POST /invoices returns 201 and DB row exists',
              moduleName: 'billing',
            },
            {
              reqId: 'REQ-02',
              title: 'Export CSV report',
              deltaKind: 'ADDED',
              detail: 'Generate monthly revenue CSV',
              owner: 'claude',
              verificationCheck: 'GET /reports/csv returns valid CSV rows',
              moduleName: 'reporting',
            },
          ],
        }),
      },
    );
    assert.equal(startRes.status, 200);
    const {meeting} = (await startRes.json()) as {
      meeting: {status: string; generatedFiles: string[]};
    };
    assert.equal(meeting.status, 'converged');
    assert.ok(
      meeting.generatedFiles.includes(
        'docs/changes/chg-multi-mod/specs/billing.md',
      ),
    );
    assert.ok(
      meeting.generatedFiles.includes(
        'docs/changes/chg-multi-mod/specs/reporting.md',
      ),
    );

    // Verify Project Docs Vault HTTP tree returns all generated docs + consistency status
    const treeRes = await fetch(
      `${runtime.httpServer.apiBaseUrl}/api/v4/orchestration/docs/tree?workspacePath=${encodeURIComponent(ws)}`,
      {headers},
    );
    assert.equal(treeRes.status, 200);
    const tree = (await treeRes.json()) as {
      docs: Array<{name: string}>;
      overallConsistency: {ok: boolean};
    };
    assert.equal(tree.overallConsistency.ok, true);
    assert.ok(tree.docs.some(d => d.name === 'billing.md'));
    assert.ok(tree.docs.some(d => d.name === 'CONSTRAINTS.md'));
  } finally {
    await runtime.stop();
    await rm(scratch, {recursive: true, force: true});
  }
});
