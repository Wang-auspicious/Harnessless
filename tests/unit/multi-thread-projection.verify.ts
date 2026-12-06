import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, delimiter, dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {createChiefThreadHandlers} from '../../src/main/bots/chief-thread-tools.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  BENCHMARK_MODEL_LOCK_VALUE,
  BENCHMARK_PI_MODEL,
  readBenchmarkModelEvidence,
} from '../../src/main/providers/benchmark-model-lock.ts';
import type {LocalCliInvokeRequest} from '../../src/main/providers/local-cli-discovery.ts';
import type {DashboardMetricsSnapshot} from '../../src/shared/workspace-suite-types.ts';
import type {
  MasterSession,
  V4SessionDetail,
  CollabPostRecord,
} from '../../src/shared/v4-types.ts';

const exec = promisify(execFile);
const git = async (folder: string, args: string[]) =>
  (
    await exec('git', ['-C', folder, ...args], {windowsHide: true})
  ).stdout.trim();
const defaults = ['结算', '报表', '审批'];
type Config = {repositories: {name: string; path: string}[]; goal: string};
const fixtureGoal =
  '请为结算、报表、审批各建一条只读研发线程，同时让三个工作者检查工程状态，并汇总结果。';

function fixturePi(root: string) {
  const bin = join(root, 'app', 'npm'),
    dist = join(
      bin,
      'node_modules',
      '@mariozechner',
      'pi-coding-agent',
      'dist',
    );
  mkdirSync(dist, {recursive: true});
  const code = `const fs=require('node:fs'),path=require('node:path');
 const args=process.argv.slice(2);
 if(!args.includes('rpc') && !args.includes('-p')){console.log('fixture');process.exit(0);}
 if(!['--no-tools','--no-context-files','--no-extensions'].every(f=>args.includes(f)))process.exit(3);
 function respond(request,rpc){
 const dir=process.env.HARNESSLESS_PROJECTION_BARRIER;const start=Date.now();
 fs.writeFileSync(path.join(dir,String(process.pid)+'.start'),JSON.stringify({pid:process.pid,start}));
 const timer=setInterval(()=>{
 if(Date.now()-start>35000){clearInterval(timer);process.exit(7);}
 if(fs.readdirSync(dir).filter(x=>x.endsWith('.start')).length<3 || Date.now()-start<500)return;
 clearInterval(timer);fs.writeFileSync(path.join(dir,String(process.pid)+'.end'),String(Date.now()));
 const text='本机只读工作者完成检查，输入字节 '+Buffer.byteLength(request);
 console.log(JSON.stringify({type:'message_end',message:{id:'fixture-'+process.pid,role:'assistant',provider:'opencode-go',model:'deepseek-v4.1-flash',stopReason:'stop',usage:{input:28,output:12,cacheRead:0,cacheWrite:0,totalTokens:40},content:[{type:'text',text}]}}));
 if(rpc)console.log(JSON.stringify({type:'agent_settled'}));
 },40);
 }
 if(args.includes('rpc')){
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const cmd=JSON.parse(line);
 console.log(JSON.stringify({type:'response',id:cmd.id,command:cmd.type,success:true,data:{sessionId:'proc-'+process.pid,contextUsage:{tokens:40,contextWindow:20000}}}));
 if(cmd.type==='prompt')respond(cmd.message,true);
 });
 }else respond(fs.readFileSync(0,'utf8'),false);`;
  writeFileSync(join(dist, 'cli.js'), code);
  writeFileSync(
    join(bin, 'pi.cmd'),
    '"node" "%~dp0node_modules\\@mariozechner\\pi-coding-agent\\dist\\cli.js" %*\r\n',
  );
  writeFileSync(join(bin, 'pi'), '#!/usr/bin/env node\n' + code, {mode: 0o700});
  process.env.APPDATA = join(root, 'app');
  process.env.LOCALAPPDATA = join(root, 'app');
  process.env.PATH = bin + delimiter + process.env.PATH;
  const barrier = join(root, 'barrier');
  mkdirSync(barrier);
  process.env.HARNESSLESS_PROJECTION_BARRIER = barrier;
}

test(
  'one human source runs three independent workers with overlapping intervals and consistent product projections',
  {timeout: 900000},
  async t => {
    const root = mkdtempSync(join(tmpdir(), 'multi-project-projection-'));
    const envKeys = [
      'APPDATA',
      'LOCALAPPDATA',
      'PATH',
      'HARNESSLESS_PROJECTION_BARRIER',
      'HARNESSLESS_BENCHMARK_MODEL_LOCK',
    ] as const;
    const orig = envKeys.map(k => process.env[k]);
    const specFile = process.env.HARNESSLESS_PROJECTION_SPEC;
    const live = process.env.HARNESSLESS_PROJECTION_LIVE === '1';
    const spec: Config | undefined = specFile
      ? JSON.parse(readFileSync(resolve(specFile), 'utf8'))
      : undefined;
    assert.ok(
      !live || spec,
      'Live verification requires an explicit three-repository specification.',
    );
    if (spec) assert.ok(spec.repositories.length === 3 && spec.goal.trim());
    const input = spec?.goal ?? fixtureGoal;
    if (!live) fixturePi(root);
    process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = BENCHMARK_MODEL_LOCK_VALUE;
    const runtime = new ForgeRuntime({
      dataDir: join(root, 'data'),
      seedDemoOnEmpty: false,
    });
    let completed = false;
    const apiCalls: string[] = [];
    async function api<T>(path: string, body: object): Promise<T> {
      apiCalls.push(path);
      const response = await fetch(
        runtime.httpServer.apiBaseUrl + '/api/v4/' + path,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      const value = await response.json();
      assert.ok(response.ok, JSON.stringify(value));
      return value as T;
    }
    try {
      await runtime.start();
      const sessions: MasterSession[] = [];
      const baseline = new Map<
        string,
        {folder: string; source: string; sha: string}
      >();
      for (const [i, name] of (
        spec?.repositories.map(r => r.name) ?? defaults
      ).entries()) {
        const path = join(
          root,
          'repos',
          String(i),
          spec ? basename(resolve(spec.repositories[i]!.path)) : name,
        );
        mkdirSync(dirname(path), {recursive: true});
        if (spec)
          await exec(
            'git',
            [
              'clone',
              '--no-local',
              '--',
              resolve(spec.repositories[i]!.path),
              path,
            ],
            {windowsHide: true},
          );
        else {
          mkdirSync(path);
          writeFileSync(join(path, 'state.txt'), name);
        }
        const {session} = await api<V4SessionDetail>('onboard-folder', {
          folderPath: path,
          title: name,
          language: 'zh-CN',
        });
        runtime.master.registerChiefBenchmarkSession(session.id);
        sessions.push(session);
        const original = spec ? resolve(spec.repositories[i]!.path) : path;
        const sha = await git(path, ['rev-parse', 'HEAD']);
        assert.equal(sha, await git(original, ['rev-parse', 'HEAD']));
        baseline.set(session.repoId, {folder: path, source: original, sha});
      }
      const inbox = runtime.master.openBotInbox('zh-CN').session;
      const clockStart = new Date().toISOString();
      if (!live)
        t.mock.method(
          runtime.master.sessionRunner,
          'runCli',
          async (req: LocalCliInvokeRequest) => {
            const bridgeUrl = req.extraEnv?.HARNESSLESS_BRIDGE_URL;
            const bridgeToken = req.extraEnv?.HARNESSLESS_BRIDGE_TOKEN;
            assert.ok(bridgeUrl && bridgeToken);
            const callBridge = async (
              tool: string,
              args: Record<string, unknown>,
            ) => {
              const res = await fetch(`${bridgeUrl}/tool-call`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'X-Harnessless-Bridge-Token': bridgeToken,
                },
                body: JSON.stringify({tool, args}),
              });
              const data = (await res.json()) as {
                ok: boolean;
                result?: unknown;
                error?: string;
              };
              assert.equal(data.ok, true, data.error ?? 'bridge call failed');
              return data.result;
            };
            const repos = (await callBridge(
              'workspace_list_projects',
              {},
            )) as Array<{repoId: string; name: string}>;
            const spawned: Array<{id: string}> = [];
            for (const repo of repos.slice(0, 3)) {
              spawned.push(
                (await callBridge('thread_spawn', {
                  repoId: repo.repoId,
                  title: repo.name + ' · 独立复核',
                  goal: '只读检查工作区状态',
                  mode: 'single_worker',
                  targetFiles: [],
                })) as {id: string},
              );
            }
            await Promise.all(
              spawned.map(th =>
                callBridge('thread_steer', {
                  threadId: th.id,
                  action: 'continue',
                  instruction: '只读核查当前工作区并返回结果',
                }),
              ),
            );
            return {
              ok: true,
              cliId: req.cliId,
              model: req.model ?? 'mock',
              text: '三个独立工作者均已返回。',
              stderr: '',
              durationMs: 1,
              exitCode: 0,
              timedOut: false,
            };
          },
        );
      const sent = await api<{post: CollabPostRecord; detail: V4SessionDetail}>(
        'sessions/' + inbox.id + '/collab/posts',
        {requestId: randomUUID(), content: input, language: 'zh-CN'},
      );
      const db = runtime.store.db;
      const chiefRows = db
        .prepare(
          'SELECT * FROM chief_threads WHERE source_post_id=? ORDER BY repo_id',
        )
        .all(sent.post.id);
      assert.equal(
        chiefRows.length,
        3,
        JSON.stringify(sent.detail.posts?.at(-1)),
      );
      const dashboard: DashboardMetricsSnapshot =
        await runtime.master.suiteEngine.computeDashboardMetrics();
      const projected = dashboard.engineeringThreads!.filter(
        row => row.sourcePostId === sent.post.id,
      );
      assert.equal(projected.length, 3);
      const intervals = projected.map(row => {
        const events = db
          .prepare(
            'SELECT kind,created_at,data_json FROM chief_thread_events WHERE thread_id=? ORDER BY id',
          )
          .all(row.threadId);
        const start = events.find(e => e.kind === 'worker-start'),
          end = events.find(e => e.kind === 'worker-end');
        assert.ok(
          start && end,
          JSON.stringify({
            events: events.map(e => e.kind),
            reply: sent.detail.posts?.at(-1),
          }),
        );
        const begin = JSON.parse(String(start.data_json)),
          done = JSON.parse(String(end.data_json));
        assert.equal(begin.workerId, done.workerId);
        assert.equal(begin.readOnly, true);
        assert.equal(done.readOnly, true);
        assert.equal(done.artifact ?? null, null);
        assert.equal(done.model, BENCHMARK_PI_MODEL);
        assert.ok(done.usage && done.usage.totalTokens > 0);
        const source = db
          .prepare(
            'SELECT source_post_id FROM v4_swarm_dispatch_sources WHERE thread_id=?',
          )
          .get(done.workerId);
        assert.equal(source?.source_post_id, sent.post.id);
        const task = runtime.store.suite.getTask(row.taskId),
          note = runtime.store.suite.listNotes().find(n => n.id === row.adrId),
          board = runtime.store.suite.getWhiteboard(row.whiteboardId);
        assert.ok(task && note && board);
        assert.equal(task.sessionId, row.sessionId);
        assert.equal(task?.linkedEntityId, row.threadId);
        assert.equal(
          task?.repoLabel,
          basename(sessions.find(s => s.repoId === row.repoId)!.workspacePath),
        );
        assert.ok(note?.contentMarkdown.includes(sent.post.id));
        assert.ok(note?.contentMarkdown.includes(done.workerId));
        assert.ok(board?.embeddedEntities.some(e => e.entityId === row.taskId));
        assert.ok(board?.embeddedEntities.some(e => e.entityId === row.adrId));
        assert.ok(
          runtime.store.suite
            .listInbox()
            .some(
              item =>
                item.entityId === row.taskId &&
                item.sourceLabel === row.threadId,
            ),
        );
        const twin = runtime.master.superagent.getTwinGraph(
          row.sessionId,
          'zh-CN',
          row.threadId,
        );
        const cp = board?.embeddedEntities.find(
          e => e.entityType === 'twin_checkpoint',
        );
        assert.ok(
          cp &&
            twin.nodes.some(
              n => n.id === cp.entityId || n.code === cp.entityId,
            ),
          JSON.stringify(cp),
        );
        return {
          repoId: row.repoId,
          sourcePostId: sent.post.id,
          threadId: row.threadId,
          workerId: done.workerId,
          startedAt: String(start.created_at),
          finishedAt: String(end.created_at),
          model: done.model,
          usage: done.usage,
          taskId: row.taskId,
          adrId: row.adrId,
          boardId: row.whiteboardId,
          checkpoint: cp.entityId,
          joins: {
            dashboard:
              row.sourcePostId === sent.post.id &&
              chiefRows.some(t => t.id === row.threadId),
            tasks: task.linkedEntityId === row.threadId,
            twin: twin.nodes.some(
              n => n.id === cp.entityId || n.code === cp.entityId,
            ),
            adr:
              note.contentMarkdown.includes(sent.post.id) &&
              note.contentMarkdown.includes(done.workerId),
            inbox: runtime.store.suite
              .listInbox()
              .some(
                i =>
                  i.sourceLabel === row.threadId && i.entityId === row.taskId,
              ),
            whiteboard: [row.taskId, row.adrId, cp.entityId].every(id =>
              board.embeddedEntities.some(e => e.entityId === id),
            ),
          },
        };
      });
      const joins = intervals.flatMap(row => Object.values(row.joins));
      const manualPosts = apiCalls.filter(
        path =>
          path !== 'onboard-folder' &&
          path !== 'sessions/' + inbox.id + '/collab/posts',
      );
      assert.equal(joins.filter(Boolean).length, 18);
      assert.equal(manualPosts.length, 0);
      const cloneChecks = [];
      for (const row of projected) {
        const {source, folder, sha} = baseline.get(row.repoId)!;
        const engine = chiefRows.find(r => r.id === row.threadId)!;
        const worktree = String(engine.worktree_path);
        const final = await git(worktree, ['rev-parse', 'HEAD']);
        assert.equal(final, sha);
        assert.equal(await git(worktree, ['status', '--porcelain']), '');
        assert.equal(await git(source, ['rev-parse', 'HEAD']), sha);
        const clone = join(root, 'independent-' + row.repoId);
        await git(root, [
          'clone',
          '--no-local',
          '--no-checkout',
          '--',
          folder,
          clone,
        ]);
        await git(clone, ['checkout', '--detach', sha]);
        const freshCloneHead = await git(clone, ['rev-parse', 'HEAD']);
        assert.equal(freshCloneHead, sha);
        cloneChecks.push({
          repoId: row.repoId,
          originalPath: spec ? source : null,
          originalHead: sha,
          workerHead: final,
          freshCloneHead,
        });
      }
      const overlapMs =
        Math.min(...intervals.map(w => Date.parse(w.finishedAt))) -
        Math.max(...intervals.map(w => Date.parse(w.startedAt)));
      assert.ok(overlapMs > 0, JSON.stringify(intervals));
      const barrier = join(root, 'barrier');
      const processes = live
        ? []
        : readdirSync(barrier)
            .filter(f => f.endsWith('.start'))
            .map(f => {
              const {pid, start} = JSON.parse(
                readFileSync(join(barrier, f), 'utf8'),
              ) as {pid: number; start: number};
              return {
                pid,
                start,
                end: Number(readFileSync(join(barrier, pid + '.end'), 'utf8')),
              };
            });
      const processOverlapMs = live
        ? null
        : Math.min(...processes.map(p => p.end)) -
          Math.max(...processes.map(p => p.start));
      if (!live) {
        assert.equal(new Set(processes.map(p => p.pid)).size, 3);
        assert.ok(processOverlapMs! > 0);
      }

      assert.equal(new Set(intervals.map(r => r.repoId)).size, 3);
      assert.equal(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM v4_collab_posts WHERE session_id=? AND author_kind='human'",
          )
          .get(inbox.id)?.n,
        1,
      );
      const before = JSON.stringify([
        runtime.store.suite.listTasks(),
        runtime.store.suite.listNotes(),
        runtime.store.suite.listInbox(),
        runtime.store.suite.listWhiteboards(),
      ]);
      for (const row of [...projected].reverse())
        runtime.master.suiteProjector.syncThread(row.threadId);
      runtime.master.suiteProjector.replayAll();
      assert.equal(
        JSON.stringify([
          runtime.store.suite.listTasks(),
          runtime.store.suite.listNotes(),
          runtime.store.suite.listInbox(),
          runtime.store.suite.listWhiteboards(),
        ]),
        before,
      );
      if (process.env.HARNESSLESS_PROJECTION_EVIDENCE) {
        const output = resolve(process.env.HARNESSLESS_PROJECTION_EVIDENCE);
        mkdirSync(output, {recursive: true});
        writeFileSync(
          join(
            output,
            live ? '三工程真实并发投影.json' : '三工程子进程并发投影.json',
          ),
          JSON.stringify(
            {
              sourcePostId: sent.post.id,
              sourceText: input,
              scope: '只读并发与投影复验',
              writeCandidatesDelivered: 0,
              cloneChecks,
              transport: live ? 'official-pi' : 'local fixture CLI subprocess',
              clockStart,
              intervals,
              overlapMs,
              processes,
              processOverlapMs,
              threadCount: 3,
              viewsChecked: [
                'dashboard',
                'tasks',
                'twin',
                'adr',
                'inbox',
                'whiteboard',
              ],
              synchronizedViews: joins.filter(Boolean).length,
              expectedViews: joins.length,
              H_sync: joins.filter(Boolean).length / joins.length,
              H_touch: manualPosts.length,
              requestedRoutes: apiCalls,
              modelEvidence: readBenchmarkModelEvidence(),
            },
            null,
            2,
          ) + '\n',
        );
      }
      completed = true;
    } catch (error) {
      if (live) {
        const output = resolve(
          process.env.HARNESSLESS_PROJECTION_EVIDENCE || root,
        );
        mkdirSync(output, {recursive: true});
        writeFileSync(
          join(output, '只读投影失败现场.json'),
          JSON.stringify(
            {retainedRunDirectory: root, input, error: String(error)},
            null,
            2,
          ),
        );
        console.error('已保留独立 Git 克隆、工作树及数据库：', root);
      }
      throw error;
    } finally {
      await runtime.stop();
      for (const [i, key] of envKeys.entries()) {
        if (orig[i] === undefined) delete process.env[key];
        else process.env[key] = orig[i];
      }
      if (completed || !live)
        await rm(root, {
          recursive: true,
          force: true,
          maxRetries: 12,
          retryDelay: 200,
        });
    }
  },
);
test('replaying WBS events follows the current plan after reassign, delete, completion and forced decomposition', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wbs-projection-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const repo = join(root, 'Ledger');
    mkdirSync(repo);
    writeFileSync(join(repo, 'totals.ts'), 'export const totals = 1;');
    const {session} = await runtime.master.onboardFolder({
      folderPath: repo,
      title: '审批核对',
    });
    const meeting = runtime.store.suite.createMeeting({
      sessionId: session.id,
      title: '核对月结口径',
      kind: 'architecture_review',
      participants: [],
      agenda: [{id: 'issue-1', title: '同步月末验收', done: false}],
    });
    runtime.store.suite.appendMeetingTurn({
      meetingId: meeting.id,
      speakerId: 'human',
      speakerName: '负责人',
      speakerRole: 'owner',
      vendorBrand: 'human',
      modelLabel: '',
      kind: 'decision',
      content: '采用核准后的月末规则。',
    });
    const closure = runtime.master.suiteEngine.distillMeetingOutputs(
      meeting.id,
    );
    const meetingBoard = runtime.store.suite
      .listWhiteboards()
      .find(b => b.embeddedEntities.some(e => e.entityId === meeting.id));
    assert.ok(meetingBoard);
    assert.ok(
      meetingBoard.embeddedEntities.some(
        e => e.entityType === 'adr' && e.entityId === closure.adrNote.id,
      ),
    );
    assert.ok(
      meetingBoard.embeddedEntities.some(
        e => e.entityId === closure.tasks[0]?.id,
      ),
    );
    assert.ok(
      runtime.store.suite
        .listInbox()
        .some(i => i.entityId === meeting.id && i.sessionId === session.id),
    );
    const decisions = () =>
      runtime.store.suite
        .listMemories()
        .filter(
          m =>
            m.sessionId === session.id &&
            m.summary === '采用核准后的月末规则。',
        );
    assert.equal(decisions().length, 1);
    runtime.master.suiteProjector.replayAll();
    assert.equal(decisions().length, 1);
    const {plan} = await runtime.master.decomposeSessionTasks(session.id);
    const visible = () =>
      runtime.store.suite
        .listTasks()
        .filter(
          t => t.sessionId === session.id && t.linkedEntityType === 'plan',
        );
    assert.equal(visible().length, plan.tasks.length);
    const prior = new Map(
      visible().map(card => [card.linkedEntityId, card.id]),
    );
    const added = runtime.master.mutateSessionTasks(session.id, {
      op: 'add_task',
      title: '月末核对',
      description: '核对 totals.ts',
      role: 'coder',
      assignedKernel: 'codex',
      fileScope: ['totals.ts'],
      dependsOn: [],
      acceptanceChecks: [],
    });
    const node = added.tasks.find(t => t.title === '月末核对')!;
    const getNode = () => visible().find(t => t.linkedEntityId === node.id);
    assert.ok(getNode());
    const id = getNode()!.id;
    const reassign = runtime.master.mutateSessionTasks(session.id, {
      op: 'reassign_kernel',
      taskId: node.id,
      assignedKernel: 'gemini-cli',
    });
    assert.equal(getNode()?.id, id);
    assert.equal(getNode()?.assigneeVendor, 'gemini');
    // Persist a completed WBS result, then replay an older SSE notification: the projection must read authoritative state.
    const completed = runtime.store.v4.saveTaskPlan({
      ...reassign,
      tasks: reassign.tasks.map(t =>
        t.id === node.id ? {...t, status: 'completed'} : t,
      ),
    });
    runtime.master.suiteProjector.observe({
      type: 'v4.plan.updated',
      sessionId: session.id,
      plan: added,
    });
    assert.equal(getNode()?.status, 'done');
    assert.equal(getNode()?.dispatchStatus, 'idle');
    runtime.master.mutateSessionTasks(session.id, {
      op: 'remove_task',
      taskId: node.id,
    });
    runtime.master.suiteProjector.observe({
      type: 'v4.plan.updated',
      sessionId: session.id,
      plan: completed,
    });
    assert.equal(getNode(), undefined);
    assert.equal(runtime.store.suite.getTask(id)?.id, id);
    const manual = runtime.master.suiteEngine.createTask({
      sessionId: session.id,
      title: '人工保留的独立任务',
    });
    const {plan: replacement} = await runtime.master.decomposeSessionTasks(
      session.id,
      {force: true},
    );
    assert.notEqual(replacement.id, plan.id);
    runtime.master.suiteProjector.observe({
      type: 'v4.plan.updated',
      sessionId: session.id,
      plan,
    });
    assert.equal(visible().length, replacement.tasks.length);
    assert.ok(visible().every(card => ![...prior.values()].includes(card.id)));
    assert.ok(
      runtime.store.suite.listTasks().some(card => card.id === manual.id),
    );
    const snapshot = JSON.stringify(visible());
    runtime.master.suiteProjector.replayAll();
    assert.equal(JSON.stringify(visible()), snapshot);
  } finally {
    await runtime.stop();
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
});

test('real gate, failed checkpoint and rewind update existing projections while preserving annotations', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-projection-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const path = join(root, 'repo');
    mkdirSync(path);
    writeFileSync(join(path, 'check.mjs'), 'process.exit(0);');
    writeFileSync(
      join(path, 'package.json'),
      JSON.stringify({scripts: {test: 'node check.mjs'}}),
    );
    const {session} = await runtime.master.onboardFolder({folderPath: path});
    const user = await runtime.master.collab.postToChannel(session.id, {
      channelId: runtime.master.collab.getPrimaryChannelId(session.id),
      content: '请创建本仓验证线程。',
      allowCli: false,
    });
    const actions = createChiefThreadHandlers({
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourceSessionId: session.id,
        sourcePostId: user.post.id,
        channelId: user.post.channelId,
        language: 'zh-CN',
        readOnly: false,
        authorizedRepoIds: [session.repoId],
      },
    });
    const thread = await actions.thread_spawn({
      repoId: session.repoId,
      title: '门禁回退',
      goal: '在隔离工作树核对仓库门禁',
      mode: 'single_worker',
      targetFiles: [],
    });
    const view = runtime.master.suiteProjector
      .dashboardThreads()
      .find(t => t.threadId === thread.id)!;
    const suite = runtime.store.suite;
    const note = () => suite.listNotes().find(n => n.id === view.adrId)!;
    suite.updateNote(view.adrId, {
      contentMarkdown: note().contentMarkdown + '\n人工解释须保留。',
    });
    const gate = await actions.verify_run_gates({
      threadId: thread.id,
      gateSuite: 'fast',
    });
    assert.equal(gate.passed, true, gate.stderr);
    const recorded = () =>
      suite
        .listMemories()
        .filter(
          m => m.sessionId === session.id && m.summary.includes(gate.commitSha),
        );
    assert.equal(recorded().length, 1);
    await actions.twin_update_checkpoint({
      threadId: thread.id,
      nodeId: 'review',
      action: 'fail',
      digest: '工程师发现尚未满足验收条件',
    });
    const warning = () =>
      suite
        .listInbox()
        .find(i => i.entityId === view.taskId && i.category === 'ci_tests');
    assert.equal(warning()?.resolved, false);
    assert.equal(suite.getTask(view.taskId)?.status, 'blocked');
    const failedNode = suite
      .getWhiteboard(view.whiteboardId)
      ?.embeddedEntities.find(e => e.entityType === 'twin_checkpoint');
    assert.ok(
      failedNode &&
        runtime.master.superagent
          .getTwinGraph(session.id, 'zh-CN', thread.id)
          .nodes.some(
            n => n.id === failedNode.entityId && n.status === 'failed',
          ),
    );
    await actions.thread_steer({
      threadId: thread.id,
      action: 'rollback',
      checkpointId: 'base',
      instruction: '恢复仓库已记录的基线',
    });
    runtime.master.suiteProjector.replayAll();
    assert.equal(warning()?.resolved, true);
    assert.equal(recorded().length, 1);
    assert.ok(recorded()[0]?.summary.startsWith('已回退'));
    assert.ok(note().contentMarkdown.includes('人工解释须保留。'));
    assert.equal(
      suite
        .getWhiteboard(view.whiteboardId)
        ?.embeddedEntities.find(e => e.entityType === 'twin_checkpoint')
        ?.entityId,
      'base',
    );
  } finally {
    await runtime.stop();
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
});
