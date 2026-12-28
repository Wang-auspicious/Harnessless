import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import type {RequirementSpecWorkflow} from '../../src/shared/spec-workflow.ts';
import {buildUiMockPrototype} from '../../src/main/spec-workflow/ui-mock-prototype.ts';
import {
  frozenProjectRecord,
  matchesFrozenProject,
} from '../../src/main/verification/testing/frozen-project-records.ts';
import {TaskGitCandidate} from '../../src/main/git/task-git-candidate.ts';
import {bootstrapIgnore} from '../../src/main/git/bootstrap-templates.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {runParallelCodebaseGrounding} from '../../src/main/spec-workflow/codebase-grounding.ts';
import {
  healConsistencyGate,
  parseDocFrontmatter,
  repairDiagnostics,
  runConsistencyGate,
} from '../../src/main/spec-workflow/doc-consistency-gate.ts';
import {
  assertSafeWorkspaceDocPath,
  createStarterBoardContent,
  initProjectBaselineDocs,
  listProjectDocs,
  readProjectDoc,
  writeProjectDoc,
} from '../../src/main/spec-workflow/project-docs-workspace.ts';

test('a published bootstrap accepts the original untracked brief only with the exact initial differences', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-brief-'));
  try {
    const git = new TaskGitCandidate(new SandboxProcessRunner());
    const run = (...args: string[]) => git.git(root, args);
    await run('init', '-b', 'harnessless/bootstrap');
    const ignore = join(root, '.gitignore');
    const brief = join(root, 'README.md');
    writeFileSync(ignore, bootstrapIgnore);
    await run('add', '--', '.gitignore');
    await run(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'initial',
    );
    const origin = (await run('rev-parse', 'HEAD')).trim();
    await rm(ignore);
    writeFileSync(brief, 'original brief\n');
    const grounding = await runParallelCodebaseGrounding(root);
    const workflow = {
      workspacePath: root,
      grounding,
      status: 'handed_off',
      humanConfirmed: true,
      integrity: {ok: true},
      userInput: {digest: 'frozen'},
      freezeManifest: {
        sourceDigest: 'frozen',
        files: [],
        frozenAt: new Date().toISOString(),
      },
    } as unknown as RequirementSpecWorkflow;
    writeFileSync(join(root, 'index.js'), 'export default 42;\n');
    const publication = {
      complete: true,
      files: {
        'index.js':
          'a44b832f74de68ff8c9af937829abd2298fa89faec27c3792e633904c2587e2c',
      },
    };
    const accepted = async () =>
      matchesFrozenProject(
        git,
        workflow,
        origin,
        await run('status', '--porcelain=v1', '--untracked-files=all'),
        [],
        [],
        origin,
        publication,
      );
    assert.equal(await accepted(), true);
    writeFileSync(brief, 'modified brief\n');
    assert.equal(await accepted(), false);
    writeFileSync(brief, 'original brief\n');
    writeFileSync(ignore, bootstrapIgnore);
    assert.equal(await accepted(), false);
    await rm(brief);
    assert.equal(await accepted(), false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('preview leaves the candidate untouched and only exact legacy output matches the frozen PRD', async () => {
  const root = mkdtempSync(join(tmpdir(), 'frozen-preview-'));
  try {
    const changeId = 'chg-preview';
    const dir = 'docs/changes/' + changeId;
    const relPath = dir + '/prd.md';
    const prd = '## REQ-01: Display results';
    mkdirSync(join(root, dir), {recursive: true});
    writeFileSync(join(root, relPath), prd);
    const workflow = {
      workspacePath: root,
      changeId,
      integrity: {ok: true},
      userInput: {digest: 'frozen'},
      freezeManifest: {
        sourceDigest: 'frozen',
        files: [
          {relPath, sha256: createHash('sha256').update(prd).digest('hex')},
        ],
      },
    } as unknown as RequirementSpecWorkflow;
    const preview = buildUiMockPrototype(root, changeId, 'normal', {
      previewOnly: true,
    });
    const file = join(root, preview.prototypeRelPath);
    assert.equal(existsSync(file), false);
    const accepted = () =>
      frozenProjectRecord(workflow, '?? ' + preview.prototypeRelPath);
    buildUiMockPrototype(root, changeId);
    assert.equal(accepted(), true);
    writeFileSync(file, preview.html + ' ');
    assert.equal(accepted(), false);
    writeFileSync(file, preview.html);
    writeFileSync(join(root, relPath), prd + ' ');
    assert.equal(accepted(), false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('a new published package does not rewrite the baseline command inventory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'frozen-context-'));
  try {
    initProjectBaselineDocs(root);
    const path = 'docs/CONTEXT.md';
    const original = readProjectDoc(root, path).content;
    const workflow = {
      workspacePath: root,
      integrity: {ok: true},
      grounding: {probes: {structure: {configFiles: [], topDirs: []}}},
      userInput: {digest: 'frozen'},
      freezeManifest: {
        sourceDigest: 'frozen',
        frozenAt: new Date().toISOString(),
      },
    } as unknown as RequirementSpecWorkflow;
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({scripts: {start: 'node server.js'}}),
    );
    const accepted = () =>
      frozenProjectRecord(workflow, '?? ' + path, false, ['package.json']);
    assert.equal(accepted(), true);
    assert.equal(frozenProjectRecord(workflow, '?? ' + path), false);
    writeProjectDoc(root, path, original + 'extra\n');
    assert.equal(accepted(), false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('a frozen decision record survives UTC rollover but not an edited date or body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'frozen-adr-'));
  try {
    initProjectBaselineDocs(root);
    const path = 'docs/DECISIONS.md';
    const original = readProjectDoc(root, path).content;
    const prior = original
      .replace(/updated_at: .+/, 'updated_at: 2024-02-29T23:59:59.999Z')
      .replace(/\| \d{4}-\d\d-\d\d \|/, '| 2024-02-29 |');
    const workflow = {
      workspacePath: root,
      integrity: {ok: true},
      userInput: {digest: 'frozen'},
      freezeManifest: {
        sourceDigest: 'frozen',
        frozenAt: '2024-03-01T00:00:00.000Z',
      },
    } as RequirementSpecWorkflow;
    const accepted = (text: string) => {
      writeProjectDoc(root, path, text);
      return frozenProjectRecord(workflow, '?? ' + path);
    };
    assert.equal(accepted(prior), true);
    assert.equal(
      accepted(prior.replace('| 2024-02-29 |', '| 2024-03-01 |')),
      false,
    );
    assert.equal(accepted(prior + 'extra\n'), false);
    assert.equal(accepted(prior.replaceAll('2024-02-29', '2024-03-01')), false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('document IDs resolve within the package and its baseline, with ambiguity and stale versions enforced', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-doc-ids-'));
  try {
    initProjectBaselineDocs(root);
    const change = 'docs/changes/clock';
    const dir = join(root, change);
    const plan =
      '---\nid: clock-test\ntype: test\nversion: 1.0.0\ndepends_on: [clock-proposal@1.0.0, baseline-constraints]\n---\n';
    const proposal =
      '---\nid: clock-proposal\ntype: proposal\nversion: 1.0.1\n---\n';
    writeProjectDoc(root, change + '/proposal.md', proposal);
    writeProjectDoc(
      root,
      change + '/test.md',
      plan + '启动隔离 Edge，断网打开入口。运行 node --test 后检查计时。',
    );
    assert.deepEqual(
      runConsistencyGate(dir).issues.map(i => i.code),
      ['STALE_DEPENDENCY'],
    );
    assert.equal(healConsistencyGate(dir).report.ok, true);
    assert.match(
      readProjectDoc(root, change + '/test.md').content,
      /clock-proposal@1\.0\.1/,
    );
    writeProjectDoc(root, change + '/copy.md', proposal);
    assert.deepEqual(
      runConsistencyGate(dir).issues.map(i => i.code),
      ['MISSING_DEPENDENCY'],
    );
    writeProjectDoc(
      root,
      change + '/test.md',
      plan.replace('clock-proposal@1.0.0', 'missing-id') +
        '仅代码审查，检查启动隔离 Edge 的命令。',
    );
    assert.deepEqual(
      runConsistencyGate(dir).issues.map(i => i.code),
      ['MISSING_DEPENDENCY', 'WEAK_TEST_ENV'],
    );
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('package paths resolve locally and only dependency pins change on repair', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-doc-paths-'));
  try {
    const change = 'docs/changes/clock';
    const dir = join(root, change);
    const proposal =
      '---\nid: clock-proposal\ntype: proposal\nversion: 1.0.2\n---\n';
    writeProjectDoc(root, change + '/proposal.md', proposal);
    const header = (version: string) =>
      [
        '---',
        'id: clock-plan',
        'type: prd',
        'version: 1.0.0',
        'description: proposal@1.0.0',
        'depends_on: # input',
        "  - './docs\\changes\\clock\\proposal.md@" +
          version +
          "' # proposal@1.0.0",
        '  - docs/changes/other/proposal.md@1.0.0',
        'updated_at: stamp',
        '---',
        'proposal@1.0.0',
      ].join('\r\n');
    writeProjectDoc(root, change + '/prd.md', header('1.0.0'));
    writeProjectDoc(
      root,
      change + '/review.md',
      '---\nid: review\nversion: 1.0.0\ndepends_on: [docs/changes/clock/proposal.md@1.0.2, "proposal@1.0.0"]\n---\n',
    );
    assert.deepEqual(
      runConsistencyGate(dir).issues.map(i => [i.file, i.code]),
      [
        ['prd.md', 'STALE_DEPENDENCY'],
        ['prd.md', 'MISSING_DEPENDENCY'],
        ['review.md', 'STALE_DEPENDENCY'],
      ],
    );
    const {report, repairsApplied} = healConsistencyGate(dir);
    assert.equal(repairsApplied.length, 2);
    assert.deepEqual(
      report.issues.map(i => i.code),
      ['MISSING_DEPENDENCY'],
    );
    assert.match(report.issues[0]!.message, /other\/proposal\.md/);
    assert.equal(
      readProjectDoc(root, change + '/prd.md').content.replace(
        /^updated_at: .*$/m,
        'updated_at: stamp',
      ),
      header('1.0.2'),
    );
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('ConsistencyGate enforces version lineage, REQ traceability, real-env tests, and blocks STALE downstream docs', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'forge-docs-gate-'));
  try {
    const chg = 'docs/changes/chg-auth';
    writeProjectDoc(
      ws,
      `${chg}/proposal.md`,
      '---\nid: chg-auth\nproject: Demo\ntype: proposal\nstatus: approved\nversion: 1.0.0\nupdated_at: 2026-12-02T10:00:00Z\n---\n# Proposal\nAdd token refresh.\n',
    );
    writeProjectDoc(
      ws,
      `${chg}/prd.md`,
      '---\nid: chg-auth-prd\nproject: Demo\ntype: prd\nstatus: approved\nversion: 1.0.0\ndepends_on:\n  - proposal@1.0.0\nupdated_at: 2026-12-02T10:00:00Z\n---\n# PRD\nUsers refresh sessions seamlessly.\n',
    );
    writeProjectDoc(
      ws,
      `${chg}/spec.md`,
      '---\nid: chg-auth-spec\nproject: Demo\ntype: spec\nstatus: approved\nversion: 1.0.0\ndepends_on:\n  - prd@1.0.0\nupdated_at: 2026-12-02T10:00:00Z\n---\n# Spec (Delta)\n- **REQ-01** POST /auth/refresh rotates refresh token.\n',
    );
    writeProjectDoc(
      ws,
      `${chg}/tasks.md`,
      '---\nid: chg-auth-tasks\nproject: Demo\ntype: tasks\nstatus: approved\nversion: 1.0.0\ndepends_on:\n  - spec@1.0.0\nupdated_at: 2026-12-02T10:00:00Z\n---\n<!-- stage: S1 | name: Implement -->\n- [ ] **T1** Implement /auth/refresh rotation <!-- id:T1 deps:- owner:codex req:REQ-01 cp:cp-1 -->\n',
    );
    writeProjectDoc(
      ws,
      `${chg}/test.md`,
      '---\nid: chg-auth-test\nproject: Demo\ntype: test\nstatus: approved\nversion: 1.0.0\ndepends_on:\n  - spec@1.0.0\nupdated_at: 2026-12-02T10:00:00Z\n---\n# Real-Environment Acceptance\n## Environment\nStart local API server on sandbox SQLite DB.\n## Verification Cases\n- **REQ-01**: Run `curl -X POST http://127.0.0.1:4100/auth/refresh` and assert HTTP 200 and rotated token in DB.\n',
    );

    const passReport = runConsistencyGate(join(ws, chg));
    assert.equal(passReport.ok, true, JSON.stringify(passReport.issues));
    assert.equal(passReport.canDispatch, true);
    assert.deepEqual(passReport.traceability.reqIds, ['REQ-01']);

    const specPath = `${chg}/spec.md`;
    const spec = readProjectDoc(ws, specPath).content;
    const heading = [
      '## REQ-ID 追踪',
      '注册 REQ-ID 只作索引。',
      '## REQ-ID 追踪索引',
      '| REQ-ID | Clause |',
      '| --- | --- |',
      '| REQ-01 | Refresh |',
    ].join('\n');
    writeProjectDoc(ws, specPath, spec + '\n' + heading);
    assert.deepEqual(runConsistencyGate(join(ws, chg)).traceability.reqIds, [
      'REQ-01',
    ]);
    writeProjectDoc(
      ws,
      specPath,
      spec + '\n' + heading + '\n| REQ-ID | Identify |',
    );
    const declared = runConsistencyGate(join(ws, chg));
    assert.deepEqual(declared.traceability.reqIds, ['REQ-01', 'REQ-ID']);
    assert.equal(declared.canDispatch, false);
    writeProjectDoc(
      ws,
      specPath,
      spec + '\n保留原 REQ-ID 和前次修复。\n- **REQ-0** Additional case.\n',
    );
    const uncovered = runConsistencyGate(join(ws, chg));
    assert.deepEqual(uncovered.traceability.reqIds, ['REQ-0', 'REQ-01']);
    assert.equal(uncovered.canDispatch, false);
    assert.ok(uncovered.issues.some(i => i.code === 'UNTRACED_REQUIREMENT'));
    const gaps = Array.from(
      {length: 17},
      (_, i) => 'REQ-02-E' + (i + 1),
    ).sort();
    writeProjectDoc(ws, specPath, spec + gaps.join('\n'));
    const report = runConsistencyGate(join(ws, chg));
    assert.deepEqual(
      repairDiagnostics(report).map(({file, code, reqIds}) => [
        file,
        code,
        reqIds,
      ]),
      [
        ['tasks.md', 'UNTRACED_REQUIREMENT', gaps],
        ['test.md', 'UNTESTED_REQUIREMENT', gaps],
      ],
    );
    writeProjectDoc(ws, specPath, spec);

    // Now simulate a requirement change bumping prd.md to 1.1.0 without syncing spec.md!
    writeProjectDoc(
      ws,
      `${chg}/prd.md`,
      '---\nid: chg-auth-prd\nproject: Demo\ntype: prd\nstatus: approved\nversion: 1.1.0\ndepends_on:\n  - proposal@1.0.0\nupdated_at: 2026-12-02T11:00:00Z\n---\n# PRD\nUpdated token TTL to 15m.\n',
    );
    const staleReport = runConsistencyGate(join(ws, chg));
    assert.equal(staleReport.ok, false);
    assert.equal(staleReport.canDispatch, false);
    assert.deepEqual(staleReport.staleFiles, ['spec.md']);
    assert.ok(staleReport.issues.some(i => i.code === 'STALE_DEPENDENCY'));

    // Also verify unified Project Docs tree picks up baseline, changes, boards, and blocks path traversal
    const createdBaseline = initProjectBaselineDocs(ws, 'docs');
    assert.equal(createdBaseline.length, 4);
    writeProjectDoc(
      ws,
      'docs/boards/architecture.board',
      createStarterBoardContent('Auth Flow'),
    );
    const tree = listProjectDocs(ws);
    assert.equal(tree.baselineMissing.length, 0);
    assert.equal(tree.overallConsistency.ok, false);
    assert.equal(tree.overallConsistency.staleCount, 1);
    assert.ok(tree.docs.some(d => d.isBoard && d.group === 'boards'));
    assert.ok(tree.docs.some(d => d.path.endsWith('spec.md') && d.isStale));

    const parsed = parseDocFrontmatter(
      readProjectDoc(ws, 'docs/CONSTRAINTS.md').content,
    );
    assert.equal(parsed.frontmatter?.type, 'constraints');
    assert.equal('scope' in (parsed.frontmatter?.rawFields ?? {}), false);

    assert.throws(() => assertSafeWorkspaceDocPath(ws, '../../etc/passwd.md'));
    assert.throws(() => assertSafeWorkspaceDocPath(ws, 'docs/evil.exe'));
  } finally {
    await rm(ws, {recursive: true, force: true});
  }
});
