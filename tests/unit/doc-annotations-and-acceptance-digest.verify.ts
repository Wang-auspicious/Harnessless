import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {
  checkDocAnnotationGate,
  createDocAnnotation,
  resolveDocAnnotation,
  voteOnDocAnnotation,
} from '../../src/main/spec-workflow/doc-review-annotations.ts';
import {
  BUILTIN_BOT_PERSONAS,
  PLAYBOOK_DIR_NAME,
  SHARED_PLAYBOOKS,
} from '../../src/main/bots/bot-playbooks-and-personas.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {buildAcceptanceDigest} from '../../src/main/verification/change-digest-builder.ts';

test('doc review annotation gate blocks resolution without consensus and unblocks once settled', () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-doc-ann-'));
  try {
    mkdirSync(join(ws, 'docs', 'changes', 'chg-demo'), {recursive: true});
    const ann = createDocAnnotation(ws, {
      filePath: 'docs/changes/chg-demo/prd.md',
      lineStart: 12,
      lineEnd: 18,
      severity: 'blocking',
      raisedById: 'independent-critic',
      raisedByName: '独立审校 Bot',
      claim: 'REQ-02 缺少空列表边界条件定义',
      proposedFix: '补充 N=0 时返回空数组与提示文案的 GIVEN/WHEN/THEN',
      requiredRoles: ['pm', 'architect', 'critic'],
    });

    const beforeGate = checkDocAnnotationGate(ws);
    assert.equal(beforeGate.ok, false);
    assert.equal(beforeGate.openBlockingCount, 1);

    // Non-human cannot close before all required roles vote
    assert.throws(
      () =>
        resolveDocAnnotation(ws, ann.id, {
          status: 'resolved',
          resolvedBy: 'pm-analyst',
          actorRole: 'pm',
          resolutionNote: '单方关闭应被拦截',
        }),
      /以下角色尚未表态决议/,
    );

    voteOnDocAnnotation(ws, ann.id, {
      actorId: 'pm-analyst',
      actorName: 'PM 需求 Bot',
      role: 'pm',
      stance: 'agree',
      note: '已补齐 N=0 场景',
    });
    voteOnDocAnnotation(ws, ann.id, {
      actorId: 'architect-lead',
      actorName: '架构与规格 Bot',
      role: 'architect',
      stance: 'agree',
      note: '数据结构兼容',
    });
    voteOnDocAnnotation(ws, ann.id, {
      actorId: 'independent-critic',
      actorName: '独立审校 Bot',
      role: 'critic',
      stance: 'agree',
      note: '复核已消除反例',
    });

    const settled = resolveDocAnnotation(ws, ann.id, {
      status: 'resolved',
      resolvedBy: 'chief-supervisor',
      actorRole: 'chief',
      resolutionNote: '全员三方达成共识并已落盘修订',
    });
    assert.equal(settled.status, 'resolved');
    assert.equal(checkDocAnnotationGate(ws).ok, true);
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});

test('pointer-indexed built-in personas reference shared playbooks without dumping full manuals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-playbooks-'));
  try {
    const store = new BotWorkspaceStore(dir);
    try {
      assert.equal(
        store.list().length,
        Object.keys(BUILTIN_BOT_PERSONAS).length,
        '_playbooks directory must not break BotWorkspaceStore.list()',
      );
      for (const [name, text] of Object.entries(SHARED_PLAYBOOKS))
        assert.equal(
          readFileSync(join(store.root, PLAYBOOK_DIR_NAME, name), 'utf8'),
          text.trim() + '\n',
        );
    } finally {
      store.close();
    }
    for (const persona of Object.values(BUILTIN_BOT_PERSONAS)) {
      assert.ok(
        persona.agents.includes('../_playbooks/'),
        `${persona.id} missing pointer index`,
      );
      assert.ok(
        persona.soul.split('\n').length <= 35,
        `${persona.id} SOUL.md bloated`,
      );
      assert.ok(
        persona.agents.split('\n').length <= 50,
        `${persona.id} AGENTS.md bloated`,
      );
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('acceptance digest generates natural-language file index and gate status on non-git workspaces', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'harnessless-digest-'));
  const ws = join(parent, 'project');
  try {
    execFileSync('git', ['init', '--quiet', parent], {windowsHide: true});
    mkdirSync(join(ws, 'docs', 'changes', 'chg-sample'), {recursive: true});
    writeFileSync(
      join(ws, 'docs', 'changes', 'chg-sample', 'prd.md'),
      '# PRD\n\n- REQ-01\n',
      'utf8',
    );
    writeFileSync(
      join(ws, 'docs', 'changes', 'chg-sample', 'evidence.md'),
      '| PROBE-01 | 主 Bot 实机响应 | PASS |\n',
      'utf8',
    );
    const digest = await buildAcceptanceDigest(ws);
    assert.equal(digest.branch, 'non-git');
    assert.equal(digest.totalFiles, 2);
    assert.equal(digest.annotationGate.ok, true);
    assert.equal(digest.liveProbes.length, 1);
    assert.equal(digest.liveProbes[0]?.status, 'passed');
    assert.ok(digest.markdownTemplate.includes('变更摘要账单'));
  } finally {
    rmSync(parent, {recursive: true, force: true});
  }
});

test('acceptance evidence is scoped, complete and cannot promote a build to review or CI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acceptance-'));
  try {
    const dir = join(root, 'docs', 'changes', 'current');
    mkdirSync(dir, {recursive: true});
    mkdirSync(join(root, 'docs', 'changes', 'old'));
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        scripts: {
          build: 'tsc',
          typecheck: 'tsc --noEmit',
          verify: 'node verify.js',
          test: 'node --test',
        },
      }),
    );
    writeFileSync(
      join(dir, 'evidence.md'),
      [
        'not approved (0 blocking)',
        '12/4 tests',
        ...Array.from(
          {length: 12},
          (_, i) => '| TC-' + i + ' | build | PASS |',
        ),
        '| TC-12 | Browser | FAIL |',
        '| TC-1 | build | FAIL |',
      ].join('\n'),
    );
    assert.equal((await buildAcceptanceDigest(root)).changeId, null);
    const digest = await buildAcceptanceDigest(root, 'current');
    const row = (id: string) => digest.overviewChecks.find(r => r.id === id)!;
    assert.equal(digest.liveProbes.length, 13);
    assert.equal(digest.liveProbes[0]?.kind, 'cli_api');
    assert.equal(row('browser').status, 'failed');
    assert.equal(row('browser').probeId, undefined);
    assert.equal(row('unit').status, 'failed');
    assert.equal(row('independent_review').status, 'pending');
    assert.equal(row('build').probeId, 'script-build');
    assert.equal(row('ci_pipeline').probeId, undefined);
    assert.deepEqual(digest.autoTestSummary, {passed: 0, total: 0});
    assert.deepEqual(digest.objectiveSummary, {passed: 0, total: 7});
    assert.ok(digest.openBlockers.some(b => b.author === 'TC-12'));
    assert.ok(digest.openBlockers.some(b => b.author === 'TC-1'));
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
