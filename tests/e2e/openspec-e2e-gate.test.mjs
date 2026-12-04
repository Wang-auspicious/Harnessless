import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  checkOpenSpecConsistency,
  listOpenSpecChanges,
  parseHierarchicalTasks,
  scaffoldOpenSpecChange,
} from '../../src/main/core/openspec-manager.ts';
import {selectNextProposalSpeaker} from '../../src/main/spec-workflow/proposal-discussion.ts';
import {runDeployedRuntimeVerification} from '../../src/main/verification/e2e-runtime-verifier.ts';

test('OpenSpec scaffolding enforces 4-doc separation, YAML frontmatter, hierarchical <id> tasks, and pre-flight consistency', () => {
  const root = mkdtempSync(join(tmpdir(), 'openspec-gate-'));
  try {
    const created = scaffoldOpenSpecChange({
      workspaceRoot: root,
      changeId: 'agent-runtime-v1',
      title: 'Agent Runtime Deployment Pipeline',
      problemStatement:
        'Ensure agent workflows deploy and pass runnable end-to-end tasks.',
      env: 'windows-node22-sqlite',
      scopeMode: 'incremental',
      deployCommand: 'node -e "console.log(\'deployed\')"',
      probeCommands: ['node -e "console.log(\'task-ok\')"'],
    });
    assert.equal(
      created.report.ok,
      true,
      JSON.stringify(created.report.issues),
    );
    assert.equal(created.report.documents.length, 4);
    assert.equal(created.report.taskTree.length, 4);
    assert.deepEqual(
      created.report.taskTree.map(t => t.id),
      ['P1:T1:S1', 'P1:T1:S2', 'P2:T1:S1', 'P2:T1:S2'],
    );
    assert.equal(listOpenSpecChanges(root).length, 1);

    // Mutate env in test.md to trigger FRONTMATTER_ENV_DRIFT
    const testPath = join(created.changeDir, 'test.md');
    const drifted = readFileSync(testPath, 'utf8').replace(
      'env: windows-node22-sqlite',
      'env: linux-docker-mismatch',
    );
    writeFileSync(testPath, drifted, 'utf8');
    const failedReport = checkOpenSpecConsistency(created.changeDir);
    assert.equal(failedReport.ok, false);
    assert.ok(
      failedReport.issues.some(i => i.code === 'FRONTMATTER_ENV_DRIFT'),
      JSON.stringify(failedReport.issues),
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('parseHierarchicalTasks supports both <id P1:T1:S1> and P1-01-01 tree formats with dependencies', () => {
  const md = [
    '## Phase 1: Foundation',
    '- [x] <id P1:T1:S1> Init schema [file: src/schema.ts]',
    '- [ ] P1-01-02 Build API route (depends: P1:T1:S1) [file: src/api.ts]',
  ].join('\n');
  const nodes = parseHierarchicalTasks(md, 'tasks.md');
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].id, 'P1:T1:S1');
  assert.equal(nodes[0].done, true);
  assert.equal(nodes[1].id, 'P1-01-02');
  assert.deepEqual(nodes[1].dependsOn, ['P1:T1:S1']);
  assert.equal(nodes[1].fileHint, 'src/api.ts');
});

test('AutoGen2 dynamic proposal selector routes blocking critiques to target role and terminates on consensus', () => {
  const participants = [
    {
      id: 'arch',
      name: 'Claude Architect',
      role: 'architect',
      description: 'Designs architecture and rebuts technical critiques',
      vendorBrand: 'claude-code',
    },
    {
      id: 'verif',
      name: 'Codex Verifier',
      role: 'verifier',
      description: 'Challenges edge cases and acceptance testability',
      vendorBrand: 'codex',
    },
    {
      id: 'ops',
      name: 'DeepSeek Ops',
      role: 'ops_env',
      description: 'Audits deployment environment and runnable tasks',
      vendorBrand: 'deepseek',
    },
  ];

  // Turn 1: Opening proposal goes to architect
  const s1 = selectNextProposalSpeaker({
    topic: 'Multi-Agent Orchestrator',
    mode: 'greenfield',
    participants,
    messages: [],
    maxTurns: 10,
  });
  assert.equal(s1.nextSpeaker?.id, 'arch');
  assert.equal(s1.shouldTerminate, false);

  // Turn 2: After proposal + blocking critique from verifier targeting architect -> routes back to architect
  const s2 = selectNextProposalSpeaker({
    topic: 'Multi-Agent Orchestrator',
    mode: 'greenfield',
    participants,
    messages: [
      {
        id: 'm1',
        speakerId: 'arch',
        speakerName: 'Claude Architect',
        role: 'architect',
        intent: 'proposal',
        content: 'Propose event-sourced thread runtime.',
      },
      {
        id: 'm2',
        speakerId: 'verif',
        speakerName: 'Codex Verifier',
        role: 'verifier',
        intent: 'critique',
        content: 'Missing crash recovery for partial tool receipts.',
        raisesCritique: {
          id: 'C-1',
          severity: 'blocking',
          targetRole: 'architect',
          summary: 'Missing crash recovery for partial tool receipts',
        },
      },
    ],
    maxTurns: 10,
  });
  assert.equal(s2.nextSpeaker?.id, 'arch');
  assert.equal(s2.openBlockingCritiques.length, 1);

  // Converged state terminates cleanly
  const sDone = selectNextProposalSpeaker({
    topic: 'Multi-Agent Orchestrator',
    mode: 'greenfield',
    participants,
    messages: [
      {
        id: 'm1',
        speakerId: 'arch',
        speakerName: 'Claude Architect',
        role: 'architect',
        intent: 'proposal',
        content: 'Proposal v1.',
      },
      {
        id: 'm2',
        speakerId: 'verif',
        speakerName: 'Codex Verifier',
        role: 'verifier',
        intent: 'critique',
        content: 'Need replayable WAL.',
        raisesCritique: {
          id: 'C-1',
          severity: 'blocking',
          targetRole: 'architect',
          summary: 'Need replayable WAL',
        },
      },
      {
        id: 'm3',
        speakerId: 'arch',
        speakerName: 'Claude Architect',
        role: 'architect',
        intent: 'rebuttal',
        content: 'Added idempotent WAL replay.',
        resolvesCritiqueId: 'C-1',
      },
      {
        id: 'm4',
        speakerId: 'verif',
        speakerName: 'Codex Verifier',
        role: 'verifier',
        intent: 'signoff',
        content: 'Approved.',
      },
      {
        id: 'm5',
        speakerId: 'arch',
        speakerName: 'Claude Architect',
        role: 'architect',
        intent: 'signoff',
        content: 'Approved.',
      },
      {
        id: 'm6',
        speakerId: 'ops',
        speakerName: 'DeepSeek Ops',
        role: 'ops_env',
        intent: 'synthesis',
        content: 'Frozen OpenSpec artifacts emitted.',
      },
    ],
    maxTurns: 10,
  });
  assert.equal(sDone.shouldTerminate, true);
  assert.equal(sDone.terminationReason, 'CONSENSUS_CONVERGED');
});

test('Deployed runtime verification runs real deploy + probe commands and emits structured feedback on failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'e2e-runtime-gate-'));
  try {
    const passing = scaffoldOpenSpecChange({
      workspaceRoot: root,
      changeId: 'demo-agent-pass',
      title: 'Runnable Agent Demo',
      problemStatement: 'Deploy and run a real task.',
      env: 'node22-local',
      scopeMode: 'incremental',
      deployCommand: 'node -e "console.log(\'DEPLOY_OK\')"',
      probeCommands: ['node -e "console.log(\'AGENT_TASK_RESULT=42\')"'],
    });
    const passReport = await runDeployedRuntimeVerification({
      changeDir: passing.changeDir,
      workDir: root,
      timeoutMs: 15_000,
    });
    assert.equal(passReport.ok, true, JSON.stringify(passReport));
    assert.equal(passReport.results.length, 2);
    assert.equal(passReport.feedback, null);

    const failing = scaffoldOpenSpecChange({
      workspaceRoot: root,
      changeId: 'demo-agent-fail',
      title: 'Broken Agent Probe',
      problemStatement: 'Verify failure routes back with diagnostics.',
      env: 'node22-local',
      scopeMode: 'incremental',
      deployCommand: 'node -e "console.log(\'DEPLOY_OK\')"',
      probeCommands: [
        'node -e "console.error(\'AGENT_CRASHED\'); process.exit(2)"',
      ],
    });
    const failReport = await runDeployedRuntimeVerification({
      changeDir: failing.changeDir,
      workDir: root,
      timeoutMs: 15_000,
    });
    assert.equal(failReport.ok, false);
    assert.equal(failReport.feedback?.failedPhase, 'probe');
    assert.ok(failReport.feedback?.diagnostics.includes('AGENT_CRASHED'));
    assert.ok((failReport.feedback?.suggestedRetryTaskIds.length ?? 0) > 0);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
