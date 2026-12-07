import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {SignalIntakeService} from '../../src/main/core/signal-intake.ts';
import {
  resolveCustomSpecRoot,
  runBrownfieldOnboarding,
} from '../../src/main/spec-workflow/brownfield-onboarder.ts';
import {SelfContainedDecisionPacketStore} from '../../src/main/orchestration/decision-packet-store.ts';
import {calibrateBotPreference} from '../../src/main/bots/preference-calibration.ts';
import {buildOwnershipLineage} from '../../src/main/orchestration/ownership-lineage.ts';
import {
  evaluateProjectWip,
  evaluateVerificationEvidenceForCompletion,
} from '../../src/main/orchestration/wip-governor.ts';

test('SignalIntakeService normalizes, deduplicates active alerts, and routes interactive vs workstream modes', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const intake = new SignalIntakeService(db);
    const first = intake.ingest({
      source: 'ci_alert',
      projectPath: 'D:\\demo\\app',
      severity: 'high',
      title: 'Nightly build failed on Windows',
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.signal.entryMode, 'workstream');
    assert.equal(first.signal.occurrences, 1);

    const dup = intake.ingest({
      source: 'ci_alert',
      projectPath: 'd:/demo/app',
      severity: 'high',
      title: 'nightly build failed on windows',
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.signal.id, first.signal.id);
    assert.equal(dup.signal.occurrences, 2);

    const chatSig = intake.ingest({
      source: 'human_chat',
      projectPath: 'D:\\demo\\app',
      title: 'Add dark mode toggle',
    });
    assert.equal(chatSig.signal.entryMode, 'interactive');

    const claimed = intake.claim(first.signal.id, 'chief-supervisor');
    assert.equal(claimed.status, 'claimed');
    const resolved = intake.setStatus(first.signal.id, 'resolved', 'Fixed CI');
    assert.equal(resolved.status, 'resolved');
  } finally {
    db.close();
  }
});

test('Brownfield onboarding respects custom specRoot, preserves existing docs, and never runs git init', () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-brownfield-'));
  try {
    writeFileSync(
      join(ws, '.harnessless.json'),
      JSON.stringify({specRoot: 'openspec'}),
      'utf8',
    );
    writeFileSync(
      join(ws, 'package.json'),
      JSON.stringify({scripts: {build: 'tsc', test: 'node --test'}}),
      'utf8',
    );
    mkdirSync(join(ws, 'openspec'), {recursive: true});
    writeFileSync(
      join(ws, 'openspec', 'CONSTRAINTS.md'),
      '# Existing\n',
      'utf8',
    );

    assert.equal(resolveCustomSpecRoot(ws), 'openspec');
    const report = runBrownfieldOnboarding(ws);
    assert.equal(report.isGitRepo, false);
    assert.equal(report.specRootRel, 'openspec');
    assert.ok(
      report.existingFilesPreserved.includes('openspec/CONSTRAINTS.md'),
    );
    assert.ok(report.createdFiles.includes('openspec/CONTEXT.md'));
    assert.ok(report.createdFiles.includes('openspec/DECISIONS.md'));
    assert.equal(
      readFileSync(join(ws, 'openspec', 'CONSTRAINTS.md'), 'utf8'),
      '# Existing\n',
    );
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});

test('Decision packets enforce SLA stale decay, WIP cap blocks overload, and zero-built-but-held blocks unverified completion', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new SelfContainedDecisionPacketStore(db);
    const packet = store.create({
      projectPath: 'D:\\demo\\app',
      title: 'Choose cache storage',
      background: 'Redis vs SQLite WAL for single-node local cache.',
      scope: 'src/cache',
      recommendedOption: 'SQLite WAL',
      alternatives: [
        {id: 'a', label: 'SQLite WAL', tradeoff: 'Zero extra daemon'},
        {id: 'b', label: 'Redis', tradeoff: 'Extra runtime process'},
      ],
      safeDefaultAction: 'Adopt SQLite WAL if unanswered after 24h',
      slaMs: 1_000,
    });
    const swept = store.sweepExpired(
      new Date(Date.now() + 10_000).toISOString(),
    );
    assert.equal(swept, 1);
    assert.equal(store.getOrThrow(packet.id).status, 'stale');

    const wip = evaluateProjectWip({
      projectKey: 'D:\\demo\\app',
      items: [
        {
          id: '1',
          projectKey: 'D:\\demo\\app',
          title: 'A',
          status: 'running',
          updatedAt: '',
        },
        {
          id: '2',
          projectKey: 'D:\\demo\\app',
          title: 'B',
          status: 'running',
          updatedAt: '',
        },
        {
          id: '3',
          projectKey: 'D:\\demo\\app',
          title: 'C',
          status: 'running',
          updatedAt: '',
        },
      ],
    });
    assert.equal(wip.canAdmit, false);
    assert.equal(wip.pressure, 'at_cap');

    const denied = evaluateVerificationEvidenceForCompletion({
      ok: true,
      probeCount: 0,
      allProbesExitedZero: true,
      writeIsolationPassed: true,
    });
    assert.equal(denied.allowed, false);
  } finally {
    db.close();
  }
});

test('Preference calibration writes protected MEMORY.md rule + append-only DECISIONS.md ADR and feeds ownership lineage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-cal-'));
  const db = new DatabaseSync(':memory:');
  try {
    const botDir = join(root, 'bot');
    const wsDir = join(root, 'project');
    mkdirSync(botDir, {recursive: true});
    mkdirSync(wsDir, {recursive: true});

    const cal = calibrateBotPreference({
      botDirectory: botDir,
      botId: 'chief-supervisor',
      mode: 'ab_choice',
      prompt: '表格 vs 散文 PRD',
      chosenLabel: '表格化精简 PRD',
      distilledRule: 'PRD 需求一律表格化精简呈现，禁止冗长散文。',
      projectWorkspacePath: wsDir,
    });

    assert.ok(
      readFileSync(cal.memoryFilePath, 'utf8').includes('表格化精简呈现'),
    );
    assert.ok(
      cal.decisionsFilePath &&
        readFileSync(cal.decisionsFilePath, 'utf8').includes('ADR-CAL-'),
    );

    const signals = new SignalIntakeService(db);
    const decisions = new SelfContainedDecisionPacketStore(db);
    signals.ingest({
      source: 'human_chat',
      projectPath: wsDir,
      title: 'Init feature',
    });
    const lineage = await buildOwnershipLineage({
      workspacePath: wsDir,
      signals,
      decisions,
      evidenceIds: ['EV-001'],
      riskLevel: 'Low',
    });
    assert.equal(lineage.signals.length, 1);
    assert.deepEqual(lineage.evidenceIds, ['EV-001']);
    assert.equal(lineage.riskLevel, 'Low');
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});
