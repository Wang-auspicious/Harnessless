import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {MasterAgentEngine} from '../../src/main/bots/master-agent.ts';
import {GitWorktreeManager} from '../../src/main/git/git-worktree.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import type {MasterExecutionMode} from '../../src/shared/v4-types.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';

test('WBS and delivery require real scoped changes and publish the exact reviewed Git candidate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-v4-task-delivery-'));
  const repo = join(root, 'repo');
  const worktreesRoot = join(root, 'worktrees');
  const store = new ForgeStore(':memory:');
  const runner = new SandboxProcessRunner();
  const git = (path: string, ...args: string[]) =>
    execFileSync('git', args, {cwd: path, encoding: 'utf8'}).trim();
  const liveCalls: string[] = [];
  const master = new MasterAgentEngine({
    store,
    worktrees: new GitWorktreeManager(runner),
    worktreesRoot,
    dataDir: root,
    runner,
    adapters: {
      async invoke() {
        throw new Error('Fixture must not invoke a model adapter');
      },
      async probeAdapter() {
        throw new Error('Fixture must not probe a model adapter');
      },
      async probeAllAdapters() {
        throw new Error('Fixture must not probe model adapters');
      },
      getSlotLoad() {
        throw new Error('Fixture does not use adapter slots');
      },
    },
    publish() {},
    async invokeTaskCli(request) {
      assert.ok(request.cwd);
      const title =
        request.userPrompt.split('\n')[0]?.slice('Task: '.length) ?? '';
      liveCalls.push(title);
      const fail = title === 'partial';
      if (!['no diff', 'workspace verification'].includes(title)) {
        writeFileSync(
          join(request.cwd, 'feature.mjs'),
          title === 'bad verification' ? 'bad\n' : `${title}\n`,
        );
      }
      if (title === 'out of scope')
        writeFileSync(join(request.cwd, 'unapproved.txt'), 'unapproved\n');
      if (title === 'workspace verification') {
        assert.equal(
          readFileSync(join(request.cwd, 'feature.mjs'), 'utf8'),
          'feature session one\n',
        );
        writeFileSync(join(request.cwd, 'done.mjs'), 'workspace verified\n');
      }
      return {
        ok: !fail,
        cliId: request.cliId,
        model: 'local-fixture',
        text: 'Completed',
        stderr: fail ? 'fixture exited after partial edit' : '',
        durationMs: 1,
        exitCode: fail ? 2 : 0,
        timedOut: false,
      };
    },
  });
  try {
    mkdirSync(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'core.autocrlf', 'false');
    for (const file of ['tracked.txt', 'staged.txt'])
      writeFileSync(join(repo, file), 'baseline\n');
    writeFileSync(
      join(repo, 'verify.mjs'),
      [
        "import {readFileSync} from 'node:fs';",
        "const feature = readFileSync('feature.mjs', 'utf8');",
        "if (feature.startsWith('bad')) throw Error('fixture command rejected candidate');",
        "if (feature.includes('session one') && !readFileSync('done.mjs', 'utf8').includes('verified')) throw Error('incomplete candidate');",
      ].join('\n'),
    );
    git(repo, 'add', '.');
    git(
      repo,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@local',
      'commit',
      '-m',
      'test base',
    );
    const base = git(repo, 'rev-parse', 'HEAD');
    const hub = store.createHub({
      name: 'fixture',
      rootPath: repo,
      description: '',
      permissionTier: 'supervised',
    });
    const registered = store.registerRepository({
      hubId: hub.id,
      name: 'fixture',
      tier: 'service',
      localPath: repo,
      defaultBranch: 'main',
      verifyCommand: 'node verify.mjs',
      contractSummary: '',
      boundedContext: 'fixture',
    });
    const newSession = (
      title: string,
      mode: MasterExecutionMode,
      secondTask = false,
      repoId = registered.id,
    ) => {
      const session = store.v4.createSession({
        title,
        mode: 'solo',
        executionMode: mode,
        workspacePath: repo,
        hubId: hub.id,
        repoId,
      });
      const id = `plan-${session.id}`;
      const task = {
        id: 'feature',
        title,
        planId: id,
        description: '',
        role: 'coder',
        assignedKernel: 'codex',
        dependsOn: [],
        fileScope: ['feature.mjs'],
        acceptanceChecks: [],
        status: 'ready',
        waveIndex: 0,
        worktreeBranch: null,
        worktreePath: null,
        checkpointId: null,
        outputSummary: '',
        diffStats: {added: 0, removed: 0, filesChanged: 0},
      } satisfies Parameters<typeof store.v4.saveTaskPlan>[0]['tasks'][number];
      store.v4.saveTaskPlan({
        id,
        sessionId: session.id,
        specRevision: master.getSessionDetail(session.id).specIR.revision,
        status: 'approved',
        tasks: secondTask
          ? [
              task,
              {
                ...task,
                id: 'verify',
                title: 'workspace verification',
                role: 'tester',
                waveIndex: 1,
                dependsOn: [task.id],
                fileScope: ['feature.mjs', 'done.mjs'],
              },
            ]
          : [task],
      });
      store.v4.updateSession(session.id, {activePlanId: id});
      return session.id;
    };
    const approve = async (session: string) => {
      const {review} = await master.runShipReview(session);
      master.submitShipVerdict(session, review.id, {verdict: 'passed'});
      return review;
    };
    const unconfigured = store.registerRepository({
      ...registered,
      id: 'repo-unconfigured',
      name: '新工程',
      verifyCommand: 'git status --short',
    });
    const firstRun = newSession(
      'unconfigured checkout',
      'live',
      false,
      unconfigured.id,
    );
    const callsBefore = liveCalls.length;
    await assert.rejects(master.executeTaskPlan(firstRun), /验证与交付/);
    assert.equal(liveCalls.length, callsBefore);
    assert.equal(
      master.getSessionDetail(firstRun).activePlan?.status,
      'approved',
    );
    for (const [title, mode, reason] of [
      ['no diff', 'auto', /no Git changes/],
      ['partial', 'live', /partial edit/],
      ['out of scope', 'auto', /outside its scope/],
      ['bad verification', 'auto', /fixture command rejected candidate/],
    ] as const) {
      const session = newSession(title, mode);
      const {plan} = await master.executeTaskPlan(session);
      assert.equal(plan.status, 'failed');
      assert.match(plan.tasks[0]?.error ?? '', reason);
      assert.equal(plan.verifiedCandidate, undefined);
      await assert.rejects(
        master.runShipReview(session),
        /no verified candidate/,
      );
      await assert.rejects(
        master.deliverSession(session),
        /no verified candidate/,
      );
      if (title === 'bad verification') {
        const calls = liveCalls.length;
        assert.equal(
          (await master.executeTaskPlan(session, {resumeOnly: true})).plan
            .status,
          'failed',
        );
        assert.equal(liveCalls.length, calls);
      }
    }

    const demo = newSession('demo case', 'local');
    const demoPlan = (await master.executeTaskPlan(demo)).plan;
    assert.equal(demoPlan.verifiedCandidate?.kind, 'demo');
    assert.ok(!liveCalls.includes('demo case'));

    const one = newSession('feature session one', 'auto', true);
    const two = newSession('feature session two', 'live');
    const [oneResult, twoResult] = await Promise.all([
      master.executeTaskPlan(one),
      master.executeTaskPlan(two),
    ]);
    assert.equal(
      oneResult.plan.verifiedCandidate?.kind,
      'live',
      JSON.stringify(
        oneResult.plan.tasks.map(task => task.error ?? task.status),
      ),
    );
    assert.equal(
      twoResult.plan.verifiedCandidate?.verifyCommand,
      'node verify.mjs',
    );
    const historic = newSession('旧版候选', 'auto', false, unconfigured.id);
    const historicPlan = master.getSessionDetail(historic).activePlan!;
    store.v4.saveTaskPlan({
      ...historicPlan,
      status: 'completed',
      tasks: twoResult.plan.tasks.map(task => ({
        ...task,
        planId: historicPlan.id,
      })),
      verifiedCandidate: {
        ...twoResult.plan.verifiedCandidate!,
        verifyCommand: 'git   status --short',
      },
    });
    await assert.rejects(master.runShipReview(historic), /验证与交付/);
    await assert.rejects(master.deliverSession(historic), /验证与交付/);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), base);
    await Promise.all([approve(one), approve(two)]);

    writeFileSync(join(repo, 'tracked.txt'), 'unstaged user edit\n');
    writeFileSync(join(repo, 'staged.txt'), 'staged user edit\n');
    git(repo, 'add', 'staged.txt');
    writeFileSync(join(repo, 'feature.mjs'), 'untracked user file\n');
    const index = join(repo, '.git', 'index');
    const userFiles = ['tracked.txt', 'staged.txt', 'feature.mjs'];
    const initialFiles = userFiles.map(file => readFileSync(join(repo, file)));
    const initialIndex = readFileSync(index);
    const [publishedOne, publishedTwo] = await Promise.all([
      master.deliverSession(one),
      master.deliverSession(two),
    ]);
    assert.notEqual(publishedOne.deliveryBranch, publishedTwo.deliveryBranch);
    assert.equal(
      git(repo, 'rev-parse', publishedOne.deliveryBranch),
      publishedOne.deliveredCommitSha,
    );
    assert.equal(
      git(publishedOne.hostedApp.workspacePath, 'rev-parse', 'HEAD'),
      publishedOne.deliveredCommitSha,
    );
    assert.equal(
      readFileSync(
        join(publishedOne.hostedApp.workspacePath, 'done.mjs'),
        'utf8',
      ),
      'workspace verified\n',
    );
    assert.equal(
      readFileSync(
        join(publishedTwo.hostedApp.workspacePath, 'feature.mjs'),
        'utf8',
      ),
      'feature session two\n',
    );
    await assert.rejects(master.mergeDeliveredSession(one), /clean checkout/);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), base);
    assert.deepEqual(readFileSync(index), initialIndex);
    assert.deepEqual(
      userFiles.map(file => readFileSync(join(repo, file))),
      initialFiles,
    );
    assert.equal(
      (await master.deliverSession(one)).hostedApp.id,
      publishedOne.hostedApp.id,
    );

    // Clear only fixture-created changes, then exercise explicit merge and changed-base refusal.
    rmSync(join(repo, 'feature.mjs'));
    git(
      repo,
      'restore',
      '--source=HEAD',
      '--staged',
      '--worktree',
      'tracked.txt',
      'staged.txt',
    );
    git(repo, 'update-index', '--assume-unchanged', 'tracked.txt');
    writeFileSync(join(repo, 'tracked.txt'), 'hidden user edit\n');
    await assert.rejects(master.mergeDeliveredSession(one), /clean checkout/);
    assert.equal(
      readFileSync(join(repo, 'tracked.txt'), 'utf8'),
      'hidden user edit\n',
    );
    git(repo, 'update-index', '--no-assume-unchanged', 'tracked.txt');
    git(repo, 'restore', 'tracked.txt');
    assert.equal(
      (await master.mergeDeliveredSession(one)).mergedCommitSha,
      publishedOne.deliveredCommitSha,
    );
    assert.equal(
      git(repo, 'rev-parse', 'HEAD'),
      publishedOne.deliveredCommitSha,
    );
    assert.equal(
      readFileSync(join(repo, 'feature.mjs'), 'utf8'),
      'feature session one\n',
    );
    assert.equal(git(repo, 'status', '--porcelain'), '');
    await assert.rejects(master.mergeDeliveredSession(two), /original branch/);
    master.mutateSessionTasks(one, {
      op: 'reassign_kernel',
      taskId: 'feature',
      assignedKernel: 'claude-code',
    });
    await assert.rejects(master.deliverSession(one), /no verified candidate/);
    assert.ok(
      existsSync(join(publishedTwo.hostedApp.workspacePath, 'feature.mjs')),
    );
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});
