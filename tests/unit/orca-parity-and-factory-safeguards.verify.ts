import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {BotGroupRuntime} from '../../src/main/bots/bot-group-runtime.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {GitWorktreeManager} from '../../src/main/git/git-worktree.ts';
import {
  buildStructuredWorkerReceipt,
  OrchestrationStore,
} from '../../src/main/orchestration/store.ts';
import {
  evaluateProjectWip,
  evaluateVerificationEvidenceForCompletion,
} from '../../src/main/orchestration/wip-governor.ts';
import {
  healConsistencyGate,
  parseDocFrontmatter,
  runConsistencyGate,
} from '../../src/main/spec-workflow/doc-consistency-gate.ts';
import {SpecWorkflowService} from '../../src/main/spec-workflow/spec-workflow-service.ts';
import {
  runTargetedP0P1Audit,
  runWriteIsolatedLiveVerification,
  verifyWriteIsolation,
} from '../../src/main/verification/live-verification-runner.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';

function makeTempDir(prefix: string): string {
  const dir = join(
    tmpdir(),
    `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
  );
  mkdirSync(dir, {recursive: true});
  return dir;
}

test('Track A: GitWorktreeManager persists base lineage, safely removes linked worktrees, refuses protected folders, and probes non-Git folders read-only', async () => {
  const root = makeTempDir('hl-track-a');
  const repoPath = join(root, 'repo');
  const worktreesRoot = join(root, 'worktrees');
  const nonGitDir = join(root, 'plain-folder');
  const rogueDir = join(root, 'rogue-folder');
  mkdirSync(repoPath, {recursive: true});
  mkdirSync(nonGitDir, {recursive: true});
  mkdirSync(rogueDir, {recursive: true});
  writeFileSync(join(nonGitDir, 'notes.txt'), 'hello', 'utf8');
  writeFileSync(join(rogueDir, 'important.txt'), 'keep me', 'utf8');

  const runner = new SandboxProcessRunner();
  const manager = new GitWorktreeManager(runner);

  try {
    // A4: Non-Git folder read-only probe must NOT run git init
    const nonGitProbe = await manager.probeDirectoryReadOnly(nonGitDir);
    assert.equal(nonGitProbe.isGitRepo, false);
    assert.equal(existsSync(join(nonGitDir, '.git')), false);

    // A1: Provision worktree with persisted branch.<branch>.base
    await manager.ensureGitRepoInitialized(repoPath, 'main');
    const handle = await manager.provisionWorktree({
      repoPath,
      worktreesRoot,
      repoId: 'pulse',
      changeCode: 'chg-wt-1',
      changeId: 'wt-1',
      baseRef: 'main',
    });
    assert.equal(existsSync(handle.worktreePath), true);

    const baseCfg = execFileSync(
      'git',
      ['config', '--local', '--get', `branch.${handle.branchName}.base`],
      {cwd: handle.worktreePath, encoding: 'utf8'},
    ).trim();
    assert.equal(baseCfg, 'main');

    const registered = await manager.listRegisteredWorktrees(repoPath);
    assert.ok(registered.length >= 2);

    // A3: Refuse protected repo root and unregistered non-empty folder
    await assert.rejects(
      () =>
        manager.removeWorktreeSafe({
          repoPath,
          worktreePath: repoPath,
        }),
      /Refusing to remove protected/i,
    );
    await assert.rejects(
      () =>
        manager.removeWorktreeSafe({
          repoPath,
          worktreePath: rogueDir,
        }),
      /Refusing to remove unregistered non-empty folder/i,
    );
    assert.equal(existsSync(join(rogueDir, 'important.txt')), true);

    // A3: Clean safe removal of linked worktree + branch
    const removed = await manager.removeWorktreeSafe({
      repoPath,
      worktreePath: handle.worktreePath,
      branchName: handle.branchName,
      deleteBranch: true,
      force: true,
    });
    assert.equal(removed.removed, true);
    assert.equal(removed.branchDeleted, true);
    assert.equal(removed.pruned, true);
    assert.ok(removed.markerIdentity);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('Track B & C: OrchestrationStore enforces dynamic parent fallback, fast reactive wakeup, taken_by, idempotent wakes, Home-Chat handover, 3-layer receipts, and WIP/Decision safeguards', () => {
  const db = new DatabaseSync(':memory:');
  const woken: Array<{type: string; toHandle: string; latencyMs: number}> = [];
  const store = new OrchestrationStore(db, {
    onMailArrived: msg => {
      woken.push({
        type: msg.type,
        toHandle: msg.toHandle,
        latencyMs: Math.max(0, Date.now() - Date.parse(msg.createdAt)),
      });
    },
  });

  try {
    const run = store.createRun({
      objective: 'Implement pulse-mini-service stats and rate limiter',
      sessionId: 'sess-pulse',
      coordinatorBotId: 'chief-supervisor',
      coordinatorHandle: 'room:temp-group',
    });

    const parentTask = store.createTask({
      runId: run.id,
      title: 'Parent wave',
      spec: 'Coordinate rate-limit slice',
    });
    const childTask = store.createTask({
      runId: run.id,
      parentTaskId: parentTask.id,
      title: 'Child worker',
      spec: 'Implement sliding window limiter',
    });

    const parentDisp = store.dispatchTask({
      runId: run.id,
      taskId: parentTask.id,
      providerKey: 'codex',
      assigneeHandle: 'worker:parent',
      immediateStart: true,
    });
    const childDisp = store.dispatchTask({
      runId: run.id,
      taskId: childTask.id,
      creatorDispatchId: parentDisp.dispatch.id,
      providerKey: 'pi',
      assigneeHandle: 'worker:child',
      immediateStart: true,
    });

    // B2: While parent dispatch is active, report routes to dispatch:<parent>
    assert.equal(
      store.resolveReportMailbox(run.id, childDisp.dispatch.id),
      `dispatch:${parentDisp.dispatch.id}`,
    );

    // B3: status message must NOT wake anyone (quiet discipline)
    store.sendMessage({
      runId: run.id,
      fromHandle: 'worker:child',
      type: 'status',
      subject: 'Progress tick',
      body: 'Indexing files',
      payload: {dispatchId: childDisp.dispatch.id},
    });
    assert.equal(woken.length, 0);

    // B4: Sub-thread asks a question with contextSummary + recommendedDefault -> wakes immediately (<500ms)
    const q = store.askQuestion({
      runId: run.id,
      dispatchId: childDisp.dispatch.id,
      askerHandle: 'worker:child',
      question: 'Should rate limit return Retry-After in seconds?',
      options: ['Seconds (RFC 6585)', 'Milliseconds'],
      contextSummary: 'Middleware for /api/stats in pulse-mini-service',
      recommendedDefault: 'Seconds (RFC 6585)',
    });
    assert.equal(woken.length, 1);
    assert.equal(woken[0]!.type, 'question');
    assert.ok(woken[0]!.latencyMs < 500);

    // B4 + B5: Claim delivery stamps taken_by atomically
    const delivery = store.claimDelivery({
      runId: run.id,
      takerKey: 'bot:chief-supervisor',
    });
    assert.ok(delivery);
    assert.equal(
      store.getQuestion(q.messageId)?.takenBy,
      'bot:chief-supervisor',
    );

    // B5: Idempotent mail wake claims
    const w1 = store.claimMailWake({
      targetKey: `run:${run.id}`,
      runId: run.id,
    });
    const w2 = store.claimMailWake({
      targetKey: `run:${run.id}`,
      runId: run.id,
    });
    assert.equal(w1.claimed, true);
    assert.equal(w2.claimed, false);
    assert.equal(store.settleMailWake(`run:${run.id}`, w1.wakeId), true);

    // C2: Self-contained Decision Packet detects stale SLA
    const packets = store.listDecisionPackets({
      runId: run.id,
      staleAfterMs: 1000,
      nowMs: Date.now() + 5000,
    });
    assert.equal(packets.length, 1);
    assert.equal(packets[0]!.stale, true);
    assert.equal(packets[0]!.recommendedDefault, 'Seconds (RFC 6585)');

    // B4: Reply answers question and wakes asker
    const answered = store.answerQuestion({
      messageId: q.messageId,
      responderHandle: 'bot:chief-supervisor',
      answerBody: 'Use Seconds (RFC 6585).',
    });
    assert.equal(answered.status, 'answered');
    assert.equal(woken.length, 2);
    assert.equal(woken[1]!.toHandle, 'worker:child');

    // B5: Home-Chat Handover transfers active runs, bumps generation, fences stale delivery
    const handover = store.handOverCoordinatorRuns({
      fromHandle: 'room:temp-group',
      toHandle: 'home:chief-supervisor',
    });
    assert.deepEqual(handover.transferredRunIds, [run.id]);
    assert.equal(handover.fencedDeliveries, 1);
    assert.equal(store.getRun(run.id)?.consumerGeneration, 2);

    // B2: Settle parent dispatch -> child's report dynamically falls back to Home Chat handle
    store.sendMessage({
      runId: run.id,
      fromHandle: 'worker:parent',
      type: 'worker_done',
      subject: 'Parent done',
      body: 'Parent completed',
      payload: {
        taskId: parentTask.id,
        dispatchId: parentDisp.dispatch.id,
        outcome: 'succeeded',
      },
      dispatchCapability: parentDisp.dispatchCapability,
    });
    assert.equal(
      store.resolveReportMailbox(run.id, childDisp.dispatch.id),
      'home:chief-supervisor',
    );

    // B6: 3-layer sub-agent receipt preserves 1,200-char natural summary inline & spills >1,500 chars
    const natural = 'A'.repeat(1200);
    const rNatural = buildStructuredWorkerReceipt({
      status: 'succeeded',
      taskId: childTask.id,
      dispatchId: childDisp.dispatch.id,
      filesTouched: ['src/rate-limit.mjs'],
      commitSha: 'abc12345',
      verifiedCommands: ['npm test'],
      body: natural,
    });
    assert.equal(rNatural.summary.length, 1200);
    assert.equal(rNatural.spilloverPath, null);

    const longLog = 'B'.repeat(2400);
    const rSpill = buildStructuredWorkerReceipt({
      status: 'succeeded',
      taskId: childTask.id,
      dispatchId: childDisp.dispatch.id,
      body: longLog,
    });
    assert.equal(
      rSpill.spilloverPath,
      `artifacts/${childDisp.dispatch.id}.log`,
    );
    assert.equal(rSpill.totalChars, 2400);

    // B1: History search locates run and messages for resume
    const hits = store.searchOrchestrationHistory({
      query: 'rate limiter',
      sessionId: 'sess-pulse',
    });
    assert.ok(hits.some(h => h.kind === 'run' && h.runId === run.id));

    // C1 & C3: WIP cap & Zero Built-but-Held completion gate
    const wipBlocked = evaluateProjectWip({
      projectKey: 'pulse',
      items: [
        {
          id: '1',
          projectKey: 'pulse',
          title: 'A',
          status: 'running',
          updatedAt: '',
        },
        {
          id: '2',
          projectKey: 'pulse',
          title: 'B',
          status: 'drafting',
          updatedAt: '',
        },
        {
          id: '3',
          projectKey: 'pulse',
          title: 'C',
          status: 'blocked',
          updatedAt: '',
        },
      ],
      maxActiveWip: 3,
    });
    assert.equal(wipBlocked.canAdmit, false);
    assert.equal(wipBlocked.pressure, 'at_cap');

    const unverifiedGate = evaluateVerificationEvidenceForCompletion({
      ok: true,
      probeCount: 0,
      allProbesExitedZero: false,
      writeIsolationPassed: true,
    });
    assert.equal(unverifiedGate.allowed, false);
  } finally {
    db.close();
  }
});

test('Track D & E: HAMA-Loop Brownfield onboarding, single persistent BotGroup, self-healing consistency, write-isolation guard, live testbed HTML report, and Spec Compaction', async () => {
  const root = makeTempDir('hl-track-de');
  const ws = join(root, 'pulse-mini-service');
  const dataDir = join(root, 'data');
  const reportDir = join(root, 'reports');
  mkdirSync(join(ws, 'docs'), {recursive: true});
  mkdirSync(join(ws, 'src'), {recursive: true});
  mkdirSync(dataDir, {recursive: true});

  // Existing user CONSTRAINTS.md must NOT be clobbered by Brownfield onboarding
  writeFileSync(
    join(ws, 'docs', 'CONSTRAINTS.md'),
    '# Custom User Constraints\n- Never drop existing user constraints.\n',
    'utf8',
  );
  writeFileSync(
    join(ws, 'package.json'),
    JSON.stringify({name: 'pulse-mini-service', version: '1.0.0'}),
    'utf8',
  );
  writeFileSync(
    join(ws, 'src', 'server.mjs'),
    'export function health() { return { ok: true }; }\n',
    'utf8',
  );
  execFileSync('git', ['init', '-b', 'main'], {cwd: ws});
  execFileSync('git', ['config', 'user.name', 'tester'], {cwd: ws});
  execFileSync('git', ['config', 'user.email', 'tester@local'], {cwd: ws});
  execFileSync('git', ['add', '-A'], {cwd: ws});
  execFileSync('git', ['commit', '-m', 'chore: initial brownfield'], {cwd: ws});
  const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: ws,
    encoding: 'utf8',
  }).trim();

  const db = new DatabaseSync(':memory:');
  const botWorkspaces = new BotWorkspaceStore(join(dataDir, 'bots'));
  const botGroups = new BotGroupRuntime({
    db,
    botWorkspaces,
    gateway: {} as never,
    invokeMember: async input => ({
      text: 'APPROVE',
      modelLabel: `pi · ${input.bot.model || 'workbuddy/hy4flash'}`,
    }),
  });
  const service = new SpecWorkflowService({db, botWorkspaces, botGroups});

  try {
    // D1 & D2: Multi-requirement EARS generation + Brownfield onboarding
    const wf1 = await service.startWorkflow({
      workspacePath: ws,
      changeId: 'chg-stats-limiter',
      modules: ['stats', 'rate-limit'],
      rawRequest:
        '1. Expose /api/stats returning JSON uptime and request counter\n2. Add per-IP sliding-window rate limiter returning HTTP 429',
      runtimeEnvSetup: 'node --version',
    });
    assert.ok(wf1.requirements.length >= 2);
    assert.ok(
      readFileSync(join(ws, 'docs', 'CONSTRAINTS.md'), 'utf8').includes(
        'Never drop existing user constraints',
      ),
    );
    assert.equal(existsSync(join(ws, 'docs', 'CONTEXT.md')), true);
    assert.equal(
      existsSync(join(ws, 'docs/changes/chg-stats-limiter/design.md')),
      true,
    );
    const prdParsed = parseDocFrontmatter(
      readFileSync(join(ws, 'docs/changes/chg-stats-limiter/prd.md'), 'utf8'),
    );
    assert.equal(prdParsed.frontmatter?.owner, 'pm-analyst');

    // D3: Single persistent requirement BotGroup reused across 2 workflows
    const wf2 = await service.startWorkflow({
      workspacePath: ws,
      changeId: 'chg-health-headers',
      rawRequest: 'Add X-Service-Version header on /health endpoint',
      runtimeEnvSetup: 'node --version',
    });
    await service.runBotGroupReview(wf1.id, {
      botIds: ['independent-critic', 'architect-lead'],
    });
    await service.runBotGroupReview(wf2.id, {
      botIds: ['independent-critic', 'architect-lead'],
    });
    const groups = botGroups.listGroups();
    assert.equal(groups.length, 1);

    // D5: Self-healing consistency gate repairs stale depends_on automatically
    const changeDir = join(ws, 'docs/changes/chg-stats-limiter');
    const prdPath = join(changeDir, 'prd.md');
    writeFileSync(
      prdPath,
      readFileSync(prdPath, 'utf8').replace('version: 1.0.0', 'version: 1.1.0'),
      'utf8',
    );
    const beforeHeal = runConsistencyGate(changeDir);
    assert.equal(beforeHeal.ok, false);
    assert.equal(beforeHeal.pausedScope?.globalStop, false);
    const healed = healConsistencyGate(changeDir);
    assert.equal(healed.healed, true);
    assert.equal(healed.report.ok, true);
    assert.ok(healed.repairsApplied.length >= 1);

    // E1: Write-isolation detects tampered test.md and blocks
    execFileSync('git', ['add', '-A'], {cwd: ws});
    execFileSync('git', ['commit', '-m', 'docs: freeze change'], {cwd: ws});
    const frozenBase = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ws,
      encoding: 'utf8',
    }).trim();

    const testMdPath = join(changeDir, 'test.md');
    const originalTestMd = readFileSync(testMdPath, 'utf8');
    writeFileSync(testMdPath, `${originalTestMd}\n<!-- tampered -->\n`, 'utf8');
    const isoFail = verifyWriteIsolation({workDir: ws, baseRef: frozenBase});
    assert.equal(isoFail.ok, false);
    assert.equal(isoFail.code, 'WRITE_ISOLATION_VIOLATION');
    writeFileSync(testMdPath, originalTestMd, 'utf8');

    // E2: Targeted P0/P1 audit flags secret & passes clean code + HTML report generation
    const badAudit = runTargetedP0P1Audit({
      changedFiles: ['src/secret.mjs'],
      diffText: '+const apiKey = "sk-1234567890abcdefghijklmno";\n',
    });
    assert.equal(
      badAudit.findings.some(f => f.severity === 'P0'),
      true,
    );

    // Write concrete OpenSpec test.md probe that executes real Node verification
    writeFileSync(
      testMdPath,
      `---
id: chg-stats-limiter-test
project: pulse-mini-service
type: test
status: frozen
version: 1.0.0
owner: qa-visual-verifier
depends_on:
  - spec@1.0.0
updated_at: ${new Date().toISOString()}
---

# Real-Environment Acceptance Plan

## Setup
\`\`\`bash
node --version
\`\`\`

## Probes
- REQ-01 & REQ-02 probe:
\`\`\`bash
node -e "import('./src/server.mjs').then(m => { if (!m.health().ok) process.exit(1); console.log('HEALTH_OK'); })"
\`\`\`
`,
      'utf8',
    );
    execFileSync('git', ['add', '-A'], {cwd: ws});
    execFileSync('git', ['commit', '-m', 'docs: add executable probe'], {
      cwd: ws,
    });
    const probeBase = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ws,
      encoding: 'utf8',
    }).trim();

    writeFileSync(
      join(ws, 'src', 'stats.mjs'),
      'export function getStats() { return { uptime: 1, requests: 1 }; }\n',
      'utf8',
    );
    execFileSync('git', ['add', 'src/stats.mjs'], {cwd: ws});
    execFileSync('git', ['commit', '-m', 'feat: add stats module'], {cwd: ws});

    const live = await runWriteIsolatedLiveVerification({
      changeDir,
      workDir: ws,
      baseRef: probeBase,
      reportDir,
    });
    assert.equal(live.ok, true);
    assert.equal(live.writeIsolation.ok, true);
    assert.equal(live.completionGate.allowed, true);
    assert.ok(live.htmlReportPath && existsSync(live.htmlReportPath));
    assert.ok(
      readFileSync(live.htmlReportPath!, 'utf8').includes('PASS · VERIFIED'),
    );

    // E3: Spec Compaction into docs/specs/ + CONTEXT.md
    const compacted = service.compactChangeIntoCanonicalSpecs(wf1.id);
    assert.equal(compacted.contextUpdated, true);
    assert.equal(compacted.canonicalFiles.length, 2);
    assert.equal(existsSync(join(ws, 'docs/specs/stats.md')), true);
    assert.ok(
      readFileSync(join(ws, 'docs/CONTEXT.md'), 'utf8').includes(
        'Compacted `chg-stats-limiter`',
      ),
    );
    assert.ok(baseSha.length >= 40);
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});
