import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {LocalCliInvokeRequest} from '../../src/main/providers/local-cli-discovery.ts';
import type {ChiefProgress} from '../../src/main/bots/chief-turn-journal.ts';
import type {
  CollabPostRecord,
  MasterSession,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

const instruction =
  '列出结算、报表、审批三个工程。对每个工程分别探测 state.txt，建只读研发线程，创建一项复核待办，并写一条对应的架构记录。全部完成后汇报。';

function nextAction(request: LocalCliInvokeRequest) {
  const prompt = JSON.parse(request.userPrompt) as {
    latestInstruction: string;
    observations: ChiefProgress['observations'];
  };
  assert.equal(prompt.latestInstruction, instruction);
  const obs = prompt.observations;
  assert.ok(obs.every(step => step.ok));
  if (!obs.length)
    return JSON.stringify({tool: 'workspace_list_projects', args: {}});
  if (obs.length === 13)
    return JSON.stringify({
      final: '三个工程的探测、研发线程、复核任务和架构记录均已有回执。',
    });
  const i = Math.floor((obs.length - 1) / 4);
  const action = (obs.length - 1) % 4;
  const repoId = obs[0]!.references![i]!.repoId;
  const threadId = obs.filter(o => o.tool === 'thread_spawn')[i]
    ?.references?.[0]?.id;
  const args =
    action === 0
      ? {repoId, focusQuery: 'state.txt'}
      : action === 1
        ? {
            repoId,
            title: '复核' + i,
            goal: '核对 state.txt',
            mode: 'single_worker',
            targetFiles: [],
          }
        : action === 2
          ? {
              threadId,
              title: '复核' + i,
              description: '检查状态字段',
              status: 'open',
              priority: 'medium',
              assigneeBotId: 'core-builder',
              fileScope: [],
            }
          : {
              threadId,
              title: '架构记录' + i,
              kind: 'adr',
              markdown: '各仓独立复核。',
            };
  return JSON.stringify({
    tool: [
      'workspace_probe_repo',
      'thread_spawn',
      'task_upsert',
      'note_or_adr_write',
    ][action],
    args,
    authorization: instruction,
  });
}

for (const restart of [false, true])
  test(
    'three registered repos complete one 14-decision request ' +
      (restart
        ? 'across interruption after committed tool'
        : 'across the 12-step boundary'),
    async t => {
      const root = mkdtempSync(join(tmpdir(), 'chief-three-progress-'));
      const dataDir = join(root, 'data');
      let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
      let modelTurns = 0;
      const model = async (request: LocalCliInvokeRequest) => {
        modelTurns++;
        return nextAction(request);
      };
      async function api<T>(path: string, body?: object): Promise<T> {
        const res = await fetch(
          runtime.httpServer.apiBaseUrl + '/api/v4/' + path,
          {
            method: body ? 'POST' : 'GET',
            headers: {
              Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
              'Content-Type': 'application/json',
            },
            body: body && JSON.stringify(body),
          },
        );
        const data = await res.json();
        assert.ok(res.ok, JSON.stringify(data));
        return data as T;
      }
      try {
        await runtime.start();
        const repos: MasterSession[] = [];
        for (const title of ['结算', '报表', '审批']) {
          const path = join(root, title);
          mkdirSync(path);
          writeFileSync(join(path, 'state.txt'), 'original');
          repos.push(
            (
              await api<V4SessionDetail>('onboard-folder', {
                folderPath: path,
                title,
              })
            ).session,
          );
        }
        const {session} = await api<V4SessionDetail>('bot/inbox', {
          language: 'zh-CN',
        });
        t.mock.method(runtime.master.chiefSupervisor, 'askModel', model);
        if (restart) {
          const abort = new AbortController();
          const original = runtime.master.chiefSupervisor.respond.bind(
            runtime.master.chiefSupervisor,
          );
          t.mock.method(
            runtime.master.chiefSupervisor,
            'respond',
            (turn: Parameters<typeof original>[0]) =>
              original({...turn, signal: abort.signal}),
          );
          const execute = runtime.master.chiefTools.execute.bind(
            runtime.master.chiefTools,
          );
          t.mock.method(
            runtime.master.chiefTools,
            'execute',
            async (...args: Parameters<typeof execute>) => {
              const value = await execute(...args);
              if (modelTurns === 12)
                abort.abort(Error('测试中断：工具已提交，尚未记录回执。'));
              return value;
            },
          );
        }
        const path = 'sessions/' + session.id + '/collab/';
        const input = {
          requestId: randomUUID(),
          content: instruction,
          composerRun: {mode: 'live', cliId: 'codex', model: 'gpt-6.2-sol'},
          language: 'zh-CN',
        };
        const initial = await api<{
          post: CollabPostRecord;
          detail: V4SessionDetail;
        }>(path + 'posts', input);
        const postId = initial.post.id;
        const read = () =>
          JSON.parse(
            String(
              runtime.store.db
                .prepare(
                  'SELECT progress_json FROM v4_chief_turn_progress WHERE post_id=?',
                )
                .get(postId)?.progress_json,
            ),
          ) as ChiefProgress;
        if (restart) {
          assert.equal(modelTurns, 12);
          assert.ok(read().pending);
          assert.equal(read().observations.length, 11);
          assert.equal(
            runtime.store.db
              .prepare(
                "SELECT COUNT(*) n FROM v4_chief_tool_calls WHERE post_id=? AND state='done'",
              )
              .get(postId)?.n,
            12,
          );
          await runtime.stop();
          runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
          await runtime.start();
          t.mock.method(runtime.master.chiefSupervisor, 'askModel', model);
          const drained = await api<{processed: number}>(
            path + 'unread/drain',
            {language: 'zh-CN'},
          );
          assert.equal(drained.processed, 1);
        }
        const state = read();
        assert.equal(state.steps, 14);
        assert.equal(modelTurns, 14);
        assert.deepEqual(state.boundaries, [
          {throughStep: 12, completedTools: 12},
        ]);
        assert.equal(state.pending, null);
        assert.ok(state.answer?.content.includes('均已有回执'));
        const tools = runtime.store.db
          .prepare(
            'SELECT name,state,id FROM v4_chief_tool_calls WHERE post_id=? ORDER BY rowid',
          )
          .all(postId);
        assert.equal(tools.length, 13);
        assert.ok(tools.every(t => t.state === 'done'));
        assert.equal(new Set(tools.map(tool => tool.id)).size, 13);
        const threads = runtime.store.db
          .prepare('SELECT repo_id FROM chief_threads WHERE source_post_id=?')
          .all(postId);
        assert.deepEqual(
          threads.map(t => t.repo_id).sort(),
          repos.map(repo => repo.repoId).sort(),
        );
        assert.equal(
          runtime.store.suite
            .listTasks()
            .filter(task => task.linkedEntityType !== 'thread').length,
          3,
        );
        assert.equal(
          runtime.store.suite
            .listNotes()
            .filter(note => note.title.startsWith('架构记录')).length,
          3,
        );
        assert.ok(
          repos.every(
            s =>
              readFileSync(join(s.workspacePath, 'state.txt'), 'utf8') ===
              'original',
          ),
        );
        const delivered =
          runtime.master.chiefSupervisor.journal.replyId(postId);
        const detail = await api<V4SessionDetail>('sessions/' + session.id);
        assert.equal(
          detail.posts?.filter(
            p => p.id === delivered && p.content === state.answer?.content,
          ).length,
          1,
        );
        await api(path + 'posts', input);
        assert.equal(modelTurns, 14);
        if (process.env.HARNESSLESS_CHIEF_PROGRESS_EVIDENCE) {
          const dir = process.env.HARNESSLESS_CHIEF_PROGRESS_EVIDENCE;
          mkdirSync(dir, {recursive: true});
          writeFileSync(
            join(dir, restart ? '三工程中断续跑.json' : '三工程分段续跑.json'),
            JSON.stringify(
              {
                sourcePostId: postId,
                replyId: delivered,
                model: 'deterministic fixture',
                modelTurns,
                segments: state.boundaries,
                toolReceipts: tools,
                threads: threads.length,
                tasks: 3,
                adrs: 3,
                restarted: restart,
                originalFilesUnchanged: true,
              },
              null,
              2,
            ) + '\n',
          );
        }
      } finally {
        await runtime.stop();
        await rm(root, {
          recursive: true,
          force: true,
          maxRetries: 16,
          retryDelay: 200,
        });
      }
    },
  );
