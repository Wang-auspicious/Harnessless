import {projectPermission} from '../../src/main/session/project-operation-permission.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  DEFAULT_MAX_SCOPED_FILES,
  EMPTY_REPO_SCAFFOLD_MAX_FILES,
  canInitializeVerification,
  diagnoseFileScopeError,
  isBootstrapEmptyRepoFiles,
  validFileScope,
} from '../../src/main/bots/scoped-bot-edit.ts';
import {
  checkRequirementStageGate,
  isNewRequirementOrGreenfieldRequest,
  limitsExecution,
  permitsLocalHandoff,
  requestedFrozenTask,
  requestsReadyImplementation,
} from '../../src/main/bots/chief-stage-routing.ts';
import {
  createChiefThreadHandlers,
  getChiefThread,
} from '../../src/main/bots/chief-thread-tools.ts';
import {createChiefTools} from '../../src/main/bots/chief-tools.ts';

test('named execution accepts one explicit task and rejects questions, conditions and wider scope', () => {
  assert.equal(
    requestedFrozenTask('继续执行 1.2.1，保留当前冻结命令和前两项回执'),
    '1.2.1',
  );
  assert.equal(requestedFrozenTask('Please execute task T42.'), 'T42');
  for (const message of [
    '继续执行 1.2.1 吗？',
    '如果可以就继续执行 1.2.1',
    '继续执行 1.2.1，保留原命令，等我确认',
    '只看状态，不要执行 1.2.1',
    '执行任务 1.2.1 至 1.2.3',
    'Execute task T42 after approval.',
  ])
    assert.equal(requestedFrozenTask(message), undefined, message);
});

test('automatic dispatch requires an explicit request for all ready local work', () => {
  assert.equal(limitsExecution('只发布 prd.md，保留原提案。'), true);
  assert.equal(limitsExecution('核对写入结果后停下。'), true);
  assert.equal(limitsExecution('继续推进，遇到校验失败就派修并复验。'), false);
  assert.equal(
    permitsLocalHandoff('从零开始开发支持“暂停”按钮的计时器。'),
    true,
  );
  assert.equal(
    permitsLocalHandoff('完成实际开发，普通事项不用等我确认。'),
    true,
  );
  assert.equal(permitsLocalHandoff('提供暂停按钮，交接前等我确认。'), false);
  for (const instruction of [
    '这次只要求评审。',
    '只测试暂停按钮。',
    '先暂停按钮开发。',
    '请取消当前任务。',
    '先别开始开发。',
    '等我批准。',
  ])
    assert.equal(permitsLocalHandoff(instruction), false, instruction);
  assert.equal(
    requestsReadyImplementation(
      '把当前项目里所有已就绪的本地实现任务并行派出去。',
    ),
    true,
  );
  assert.equal(
    requestsReadyImplementation(
      'Run all ready implementation tasks in this project.',
    ),
    true,
  );
  for (const request of [
    '哪些任务可以并行实现？',
    '列出当前项目所有已就绪的实现任务，不要派工。',
    '只派任务 1.1.1，其他就绪任务先别做。',
    '继续验收本项目所有已完成的实现。',
    'Do not run all ready implementation tasks in this project.',
    'Can you run all ready implementation tasks in this project?',
    'Run all ready implementation tasks in this project except billing.',
  ])
    assert.equal(requestsReadyImplementation(request), false, request);
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

test('onboardFolder bootstraps committed HEAD for both plain empty folders and unborn-HEAD git repos, and applies 0->1 scaffold fileScope without relaxing existing repos', async () => {
  const root = mkdtempSync(join(tmpdir(), 'empty-repo-scaffold-'));
  const plainEmpty = join(root, 'parent-repo', 'plain-empty');
  const unbornGit = join(root, 'unborn-git');
  const existingRepo = join(root, 'existing-repo');
  mkdirSync(plainEmpty, {recursive: true});
  git(join(root, 'parent-repo'), 'init');
  mkdirSync(unbornGit);
  mkdirSync(existingRepo);
  git(unbornGit, 'init');
  git(existingRepo, 'init', '-b', 'main');
  mkdirSync(join(existingRepo, 'src'));
  writeFileSync(join(existingRepo, 'src', 'index.ts'), 'export const v = 1;\n');
  git(existingRepo, 'add', '.');
  git(
    existingRepo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@local',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--no-verify',
    '-m',
    'init',
  );

  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });

  try {
    await runtime.start();
    const plainDetail = await runtime.master.onboardFolder({
      folderPath: plainEmpty,
      title: 'Plain Empty App',
    });
    const unbornDetail = await runtime.master.onboardFolder({
      folderPath: unbornGit,
      title: 'Unborn Git App',
    });
    const existingDetail = await runtime.master.onboardFolder({
      folderPath: existingRepo,
      title: 'Existing App',
    });

    assert.equal(plainDetail.session.workspacePath, plainEmpty);
    assert.equal(
      git(join(root, 'parent-repo'), 'status', '--porcelain'),
      '?? plain-empty/',
    );
    const plainHead = git(plainEmpty, 'rev-parse', '--verify', 'HEAD');
    const unbornHead = git(unbornGit, 'rev-parse', '--verify', 'HEAD');
    assert.match(plainHead, /^[0-9a-f]{40,64}$/i);
    assert.match(unbornHead, /^[0-9a-f]{40,64}$/i);
    for (const path of [plainEmpty, unbornGit]) {
      assert.equal(
        git(path, 'branch', '--show-current'),
        'harnessless/bootstrap',
      );
      assert.equal(git(path, 'branch', '--list', 'main'), '');
    }
    assert.equal(git(plainEmpty, 'status', '--porcelain'), '');
    assert.equal(git(unbornGit, 'status', '--porcelain'), '');

    const userPost = await runtime.master.collab.postToChannel(
      unbornDetail.session.id,
      {
        content: '检查空仓库与脚手架范围。',
        channelId: runtime.master.collab.getPrimaryChannelId(
          unbornDetail.session.id,
        ),
        allowCli: false,
      },
    );
    const tools = createChiefTools({
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
    });
    const unbornProbe = (await tools.execute(
      'workspace_probe_repo',
      {repoId: unbornDetail.session.repoId, focusQuery: 'README'},
      {
        sourceSessionId: unbornDetail.session.id,
        sourcePostId: userPost.post.id,
        channelId: userPost.post.channelId,
        language: 'zh-CN',
        readOnly: true,
        authorizedRepoIds: [unbornDetail.session.repoId],
      },
    )) as {isBootstrapEmptyRepo: boolean; scaffoldWriteMaxFiles?: number};
    assert.equal(unbornProbe.isBootstrapEmptyRepo, true);
    assert.equal(
      unbornProbe.scaffoldWriteMaxFiles,
      EMPTY_REPO_SCAFFOLD_MAX_FILES,
    );

    const existingPost = await runtime.master.collab.postToChannel(
      existingDetail.session.id,
      {
        content: '检查既有仓库范围限制。',
        channelId: runtime.master.collab.getPrimaryChannelId(
          existingDetail.session.id,
        ),
        allowCli: false,
      },
    );
    const existingProbe = (await tools.execute(
      'workspace_probe_repo',
      {repoId: existingDetail.session.repoId, focusQuery: 'src'},
      {
        sourceSessionId: existingDetail.session.id,
        sourcePostId: existingPost.post.id,
        channelId: existingPost.post.channelId,
        language: 'zh-CN',
        readOnly: true,
        authorizedRepoIds: [existingDetail.session.repoId],
      },
    )) as {isBootstrapEmptyRepo: boolean};
    assert.equal(existingProbe.isBootstrapEmptyRepo, false);

    // Bootstrap empty repo allows up to 12 explicit new files; existing repo stays capped at 4.
    const sixScaffoldFiles = [
      'package.json',
      'index.html',
      'src/server.mjs',
      'src/app.js',
      'src/style.css',
      'tests/smoke.test.mjs',
    ];
    assert.equal(isBootstrapEmptyRepoFiles(['.gitignore', 'README.md']), true);
    const materials = ['.gitignore', 'raw/年谱.doc', 'images/画作.jpg'];
    const unset = {
      verifyCommand: 'git status --short',
      verifyCommandRevision: 0,
    };
    assert.equal(isBootstrapEmptyRepoFiles(materials), false);
    assert.equal(
      canInitializeVerification(materials, unset, sixScaffoldFiles),
      true,
    );
    assert.equal(
      canInitializeVerification(materials, unset, ['raw/年谱.doc']),
      false,
    );
    assert.equal(
      canInitializeVerification([...materials, 'src/main.js'], unset),
      false,
    );
    assert.equal(
      canInitializeVerification(materials, {
        ...unset,
        verifyCommandRevision: 1,
      }),
      false,
    );
    assert.equal(
      canInitializeVerification(materials, {verifyCommand: 'npm test'}),
      false,
    );
    assert.equal(
      isBootstrapEmptyRepoFiles(['.gitignore', 'README.md', 'src/index.ts']),
      false,
    );
    assert.equal(
      validFileScope(sixScaffoldFiles, EMPTY_REPO_SCAFFOLD_MAX_FILES),
      true,
    );
    assert.equal(
      validFileScope(sixScaffoldFiles, DEFAULT_MAX_SCOPED_FILES),
      false,
    );
    assert.equal(
      diagnoseFileScopeError(sixScaffoldFiles, {
        maxFiles: EMPTY_REPO_SCAFFOLD_MAX_FILES,
        isBootstrapRepo: true,
      }),
      null,
    );
    assert.match(
      diagnoseFileScopeError([], {
        maxFiles: EMPTY_REPO_SCAFFOLD_MAX_FILES,
        isBootstrapRepo: true,
      }) ?? '',
      /1–12/,
    );
    assert.match(
      diagnoseFileScopeError(sixScaffoldFiles, {
        maxFiles: DEFAULT_MAX_SCOPED_FILES,
        isBootstrapRepo: false,
      }) ?? '',
      /上限 4 个/,
    );

    // On an existing repo, thread_fanout_subagents still blocks >4 files and empty write scopes.
    const existingHandlers = createChiefThreadHandlers({
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourceSessionId: existingDetail.session.id,
        sourcePostId: existingPost.post.id,
        channelId: existingPost.post.channelId,
        language: 'zh-CN',
        readOnly: false,
        authorizedRepoIds: [existingDetail.session.repoId],
      },
    });
    const existingThread = await existingHandlers.thread_spawn({
      repoId: existingDetail.session.repoId,
      title: 'Existing repo scope guard',
      goal: 'Verify 4-file cap remains strict on existing repos',
      mode: 'multi_agent',
    });
    await assert.rejects(
      existingHandlers.thread_fanout_subagents({
        threadId: existingThread.id,
        subtasks: [
          {
            role: 'builder',
            botId: 'core-builder',
            title: 'Too many files on existing repo',
            goal: 'Write 6 files',
            fileScope: sixScaffoldFiles,
            readOnly: false,
          },
        ],
      }),
      /上限 4 个/,
    );
    await runtime.master.chiefHeartbeat.trigger();
    const denied = getChiefThread(runtime.store, existingThread.id);
    assert.equal(denied?.status, 'failed');
    assert.match(denied.error ?? '', /上限 4 个/);
    assert.equal(
      runtime.store.db
        .prepare(
          "SELECT 1 FROM chief_thread_events WHERE thread_id=? AND kind='worker-start'",
        )
        .get(existingThread.id),
      undefined,
    );
    // On an empty unborn-HEAD repo, thread_spawn works cleanly with committed HEAD and empty fileScope returns actionable guidance.
    const unbornHandlers = createChiefThreadHandlers({
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourceSessionId: unbornDetail.session.id,
        sourcePostId: userPost.post.id,
        channelId: userPost.post.channelId,
        language: 'zh-CN',
        readOnly: false,
        authorizedRepoIds: [unbornDetail.session.repoId],
      },
    });
    const unbornThread = await unbornHandlers.thread_spawn({
      repoId: unbornDetail.session.repoId,
      title: '0->1 scaffold thread',
      goal: 'Scaffold initial project',
      mode: 'multi_agent',
    });
    assert.equal(unbornThread.baseCommit, unbornHead);
    await assert.rejects(
      unbornHandlers.thread_fanout_subagents({
        threadId: unbornThread.id,
        subtasks: [
          {
            role: 'builder',
            botId: 'core-builder',
            title: 'Missing fileScope',
            goal: 'Scaffold without paths',
            fileScope: [],
            readOnly: false,
          },
        ],
      }),
      /0→1 空仓脚手架单批支持 1–12 个相对路径/,
    );
    assert.ok(plainDetail.session.repoId);
  } finally {
    await runtime.stop();
    await rm(root, {recursive: true, force: true});
  }
});

test('ChiefSupervisor stage gate blocks jumping straight to core-builder on new 0->1 requests and redirects to pm-analyst first', async () => {
  // Unit invariants on routing classifier & stage gate
  assert.equal(
    isNewRequirementOrGreenfieldRequest('帮我从 0 到 1 做一个个人任务看板网站'),
    true,
  );
  assert.equal(
    isNewRequirementOrGreenfieldRequest('请新增一个 PDF 书签导出功能'),
    true,
  );
  assert.equal(
    isNewRequirementOrGreenfieldRequest(
      '跳过需求分析，直接写代码改 index.html',
    ),
    false,
  );
  assert.equal(
    isNewRequirementOrGreenfieldRequest('修复 src/balance.ts 的金额精度 bug'),
    false,
  );
  assert.equal(
    checkRequirementStageGate({
      instruction: '帮我从 0 到 1 做一个番茄钟网站',
      tool: 'thread_spawn',
      args: {botId: 'core-builder', title: '直接写代码', goal: '写页面'},
      enabledBotIds: ['chief-supervisor', 'pm-analyst', 'core-builder'],
      hasFrozenSpec: false,
      hasSpecAlignmentEvidence: false,
      language: 'zh-CN',
    }) !== null,
    true,
  );
  assert.equal(
    checkRequirementStageGate({
      instruction: '帮我从 0 到 1 做一个番茄钟网站',
      tool: 'thread_spawn',
      args: {botId: 'core-builder', title: '按冻结规格实现', goal: '写页面'},
      enabledBotIds: ['chief-supervisor', 'pm-analyst', 'core-builder'],
      hasFrozenSpec: true,
      hasSpecAlignmentEvidence: false,
      language: 'zh-CN',
    }),
    null,
  );

  // End-to-end ChiefSupervisor turn: premature core-builder is intercepted, then pm-analyst succeeds
  const root = mkdtempSync(join(tmpdir(), 'chief-stage-routing-'));
  const repoDir = join(root, 'greenfield-app');
  mkdirSync(repoDir);
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {session} = await runtime.master.onboardFolder({
      folderPath: repoDir,
      title: 'Greenfield App',
    });
    projectPermission(runtime.store, session, 'grant');
    const instruction = '我想要做一个校园点餐系统';
    const {post} = await runtime.master.collab.postToChannel(session.id, {
      content: instruction,
      channelId: runtime.master.collab.getPrimaryChannelId(session.id),
      allowCli: false,
    });

    let sawStageGateRejection = false;
    const reply = await runtime.master.sessionRunner.respond({
      session,
      post,
      language: 'zh-CN',
      binding: {
        kind: 'provider',
        invokeWithTools: async hooks => {
          assert.match(hooks.systemPrompt, /pm-analyst/);
          await assert.rejects(
            () =>
              hooks.executeTool(
                'thread_spawn',
                {
                  repoId: session.repoId,
                  botId: 'core-builder',
                  title: '校园点餐系统首版',
                  goal: '直接写校园点餐前端与后端',
                },
                'call-1',
              ),
            /阶段门禁拦截/,
          );
          sawStageGateRejection = true;

          const spawned = (await hooks.executeTool(
            'thread_spawn',
            {
              repoId: session.repoId,
              botId: 'pm-analyst',
              threadKind: 'bot_task',
              title: '校园点餐系统需求澄清',
              goal: instruction,
              autoStart: false,
            },
            'call-2',
          )) as {threadKind: string; botId: string};
          assert.equal(spawned.threadKind, 'bot_task');
          assert.equal(spawned.botId, 'pm-analyst');
          return {
            modelLabel: 'stub-chief',
            text: '已先安排 PM 需求 Bot 进行需求澄清与规格拆解。',
          };
        },
      },
    });

    assert.equal(sawStageGateRejection, true);
    assert.match(reply.content, /PM 需求 Bot/);
  } finally {
    await runtime.stop();
    await rm(root, {recursive: true, force: true});
  }
});
