import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import type {IncomingMessage, ServerResponse} from 'node:http';
import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import type {
  PostAttachment,
  ThreadUserMeta,
  TurnWrapUpPayload,
} from '../../shared/v4-types.ts';
import type {MasterAgentEngine} from '../bots/master-agent.ts';
import {
  getUnifiedThread,
  listUnifiedThreads,
  publishThreadSnapshot,
} from '../bots/thread-projection.ts';
import {detectWorktreePullRequest} from '../git/thread-pr-tracker.ts';
import {handleHostControlRpc} from '../providers/host-control-plane-bridge.ts';
import type {V4RouteHelpers} from './v4-routes.ts';

function ensureThreadUserMetaTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS v4_thread_user_meta (
      thread_id TEXT PRIMARY KEY,
      pinned INTEGER,
      unread INTEGER,
      completed INTEGER,
      custom_title TEXT,
      section TEXT,
      parent_thread_id TEXT,
      forked_from_thread_id TEXT,
      archived INTEGER,
      keep_awake INTEGER,
      pr_json TEXT,
      updated_at TEXT NOT NULL
    )
  `);
}

export function readThreadUserMetaMap(
  db: DatabaseSync,
): Map<string, ThreadUserMeta & {prJson?: string | null}> {
  ensureThreadUserMetaTable(db);
  const rows = db.prepare('SELECT * FROM v4_thread_user_meta').all() as Record<
    string,
    unknown
  >[];
  const map = new Map<string, ThreadUserMeta & {prJson?: string | null}>();
  for (const row of rows) {
    const id = String(row.thread_id ?? '');
    if (!id) continue;
    map.set(id, {
      ...(row.pinned !== null && row.pinned !== undefined
        ? {pinned: Boolean(row.pinned)}
        : {}),
      ...(row.unread !== null && row.unread !== undefined
        ? {unread: Boolean(row.unread)}
        : {}),
      ...(row.completed !== null && row.completed !== undefined
        ? {completed: Boolean(row.completed)}
        : {}),
      ...(typeof row.custom_title === 'string' && row.custom_title.trim()
        ? {customTitle: row.custom_title.trim()}
        : {}),
      ...(typeof row.section === 'string' && row.section.trim()
        ? {section: row.section.trim()}
        : {}),
      ...(row.parent_thread_id !== null && row.parent_thread_id !== undefined
        ? {parentThreadId: String(row.parent_thread_id) || null}
        : {}),
      ...(typeof row.forked_from_thread_id === 'string' &&
      row.forked_from_thread_id.trim()
        ? {forkedFromThreadId: row.forked_from_thread_id.trim()}
        : {}),
      ...(row.archived !== null && row.archived !== undefined
        ? {archived: Boolean(row.archived)}
        : {}),
      ...(row.keep_awake !== null && row.keep_awake !== undefined
        ? {keepAwake: Boolean(row.keep_awake)}
        : {}),
      prJson: typeof row.pr_json === 'string' ? row.pr_json : null,
    });
  }
  return map;
}

export function upsertThreadUserMeta(
  db: DatabaseSync,
  threadId: string,
  patch: Partial<ThreadUserMeta> & {prJson?: string | null},
): void {
  ensureThreadUserMetaTable(db);
  const existing = db
    .prepare('SELECT * FROM v4_thread_user_meta WHERE thread_id=?')
    .get(threadId) as
    Record<string, string | number | null | undefined> | undefined;
  const now = new Date().toISOString();
  const next = {
    pinned:
      patch.pinned !== undefined
        ? patch.pinned
          ? 1
          : 0
        : (existing?.pinned ?? null),
    unread:
      patch.unread !== undefined
        ? patch.unread
          ? 1
          : 0
        : (existing?.unread ?? null),
    completed:
      patch.completed !== undefined
        ? patch.completed
          ? 1
          : 0
        : (existing?.completed ?? null),
    custom_title:
      patch.customTitle !== undefined
        ? patch.customTitle?.trim() || null
        : (existing?.custom_title ?? null),
    section:
      patch.section !== undefined
        ? patch.section?.trim() || null
        : (existing?.section ?? null),
    parent_thread_id:
      patch.parentThreadId !== undefined
        ? patch.parentThreadId || ''
        : (existing?.parent_thread_id ?? null),
    forked_from_thread_id:
      patch.forkedFromThreadId !== undefined
        ? patch.forkedFromThreadId || null
        : (existing?.forked_from_thread_id ?? null),
    archived:
      patch.archived !== undefined
        ? patch.archived
          ? 1
          : 0
        : (existing?.archived ?? null),
    keep_awake:
      patch.keepAwake !== undefined
        ? patch.keepAwake
          ? 1
          : 0
        : (existing?.keep_awake ?? null),
    pr_json:
      patch.prJson !== undefined ? patch.prJson : (existing?.pr_json ?? null),
  };
  db.prepare(
    `INSERT INTO v4_thread_user_meta(
      thread_id, pinned, unread, completed, custom_title, section,
      parent_thread_id, forked_from_thread_id, archived, keep_awake, pr_json, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(thread_id) DO UPDATE SET
      pinned=excluded.pinned,
      unread=excluded.unread,
      completed=excluded.completed,
      custom_title=excluded.custom_title,
      section=excluded.section,
      parent_thread_id=excluded.parent_thread_id,
      forked_from_thread_id=excluded.forked_from_thread_id,
      archived=excluded.archived,
      keep_awake=excluded.keep_awake,
      pr_json=excluded.pr_json,
      updated_at=excluded.updated_at`,
  ).run(
    threadId,
    next.pinned,
    next.unread,
    next.completed,
    next.custom_title,
    next.section,
    next.parent_thread_id,
    next.forked_from_thread_id,
    next.archived,
    next.keep_awake,
    next.pr_json,
    now,
  );
}

function openExternalTarget(
  target: 'cursor' | 'vscode' | 'explorer' | 'browser',
  pathOrUrl: string,
): void {
  const safeValue = pathOrUrl.trim();
  if (!safeValue) return;
  if (target === 'browser') {
    if (!/^https?:\/\//i.test(safeValue)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid URL for external browser.',
        400,
      );
    }
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', safeValue], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [safeValue], {detached: true, stdio: 'ignore'}).unref();
    } else {
      spawn('xdg-open', [safeValue], {detached: true, stdio: 'ignore'}).unref();
    }
    return;
  }
  if (!existsSync(safeValue)) {
    throw new ForgeError('NOT_FOUND', `Path does not exist: ${safeValue}`, 404);
  }
  if (target === 'explorer') {
    if (process.platform === 'win32') {
      spawn('explorer.exe', [safeValue], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [safeValue], {detached: true, stdio: 'ignore'}).unref();
    } else {
      spawn('xdg-open', [safeValue], {detached: true, stdio: 'ignore'}).unref();
    }
    return;
  }
  const bin = target === 'cursor' ? 'cursor' : 'code';
  spawn(bin, [safeValue], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    shell: process.platform === 'win32',
  }).unref();
}

export async function handleRuntimeMediaAndThreadRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  master: MasterAgentEngine,
  helpers: V4RouteHelpers,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const path = url.pathname;

  // 1. Disk-backed Media Upload & Serving
  if (method === 'POST' && path === '/api/v4/media') {
    const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
    const rawData =
      typeof body.dataUrl === 'string'
        ? body.dataUrl
        : typeof body.data === 'string'
          ? body.data
          : '';
    if (!rawData) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Missing image data payload.',
        400,
      );
    }
    const fileName =
      typeof body.fileName === 'string' ? body.fileName : undefined;
    try {
      const saved = master.mediaStore.saveBase64(rawData, fileName);
      helpers.sendJson(res, 201, {
        id: saved.id,
        url: saved.url,
        mimeType: saved.mimeType,
        fileName: saved.fileName,
        fileSizeBytes: saved.fileSizeBytes,
      });
    } catch (error) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        error instanceof Error ? error.message : 'Invalid image upload.',
        400,
      );
    }
    return true;
  }

  const mediaGetMatch = /^\/api\/v4\/media\/([^/]+)$/.exec(path);
  if (method === 'GET' && mediaGetMatch) {
    const id = decodeURIComponent(mediaGetMatch[1]!);
    const media = master.mediaStore.readMediaBytes(id);
    if (!media) {
      throw new ForgeError('NOT_FOUND', `Media not found: ${id}`, 404);
    }
    res.writeHead(200, {
      'Content-Type': media.mimeType,
      'Content-Length': String(media.bytes.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(media.bytes);
    return true;
  }

  // 2. Thread PR detection & Open PR
  const threadPrMatch = /^\/api\/v4\/threads\/([^/]+)\/pr$/.exec(path);
  if (method === 'GET' && threadPrMatch) {
    const threadId = decodeURIComponent(threadPrMatch[1]!);
    const store = master.getStore();
    const thread = getUnifiedThread(store, master, threadId);
    if (!thread) {
      throw new ForgeError('NOT_FOUND', `Unknown thread: ${threadId}`, 404);
    }
    const forceRefresh = url.searchParams.get('refresh') === '1';
    const pr = await detectWorktreePullRequest(
      thread.worktreePath,
      thread.branch,
      forceRefresh,
    );
    upsertThreadUserMeta(store.db, threadId, {
      prJson: pr ? JSON.stringify(pr) : null,
    });
    helpers.sendJson(res, 200, {pullRequest: pr});
    return true;
  }

  const openPrMatch = /^\/api\/v4\/threads\/([^/]+)\/open-pr$/.exec(path);
  if (method === 'POST' && openPrMatch) {
    const threadId = decodeURIComponent(openPrMatch[1]!);
    const store = master.getStore();
    const thread = getUnifiedThread(store, master, threadId);
    if (!thread) {
      throw new ForgeError('NOT_FOUND', `Unknown thread: ${threadId}`, 404);
    }
    const pr =
      thread.pullRequest ??
      (await detectWorktreePullRequest(
        thread.worktreePath,
        thread.branch,
        true,
      ));
    if (!pr?.url) {
      throw new ForgeError(
        'NOT_FOUND',
        'No pull request associated with this thread.',
        404,
      );
    }
    openExternalTarget('browser', pr.url);
    helpers.sendJson(res, 200, {ok: true, url: pr.url});
    return true;
  }

  // 3. Thread metadata patch (Pin, Unread, Completed, Rename, Nest, Section, Archive, Keep Awake)
  const threadMetaMatch = /^\/api\/v4\/threads\/([^/]+)\/meta$/.exec(path);
  if (method === 'PATCH' && threadMetaMatch) {
    const threadId = decodeURIComponent(threadMetaMatch[1]!);
    const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
    const store = master.getStore();
    const patch: Partial<ThreadUserMeta> = {
      ...(typeof body.pinned === 'boolean' ? {pinned: body.pinned} : {}),
      ...(typeof body.unread === 'boolean' ? {unread: body.unread} : {}),
      ...(typeof body.completed === 'boolean'
        ? {completed: body.completed}
        : {}),
      ...(typeof body.customTitle === 'string'
        ? {customTitle: body.customTitle.slice(0, 180)}
        : {}),
      ...(typeof body.section === 'string'
        ? {section: body.section.slice(0, 80)}
        : {}),
      ...(body.parentThreadId === null ||
      typeof body.parentThreadId === 'string'
        ? {parentThreadId: body.parentThreadId}
        : {}),
      ...(typeof body.archived === 'boolean' ? {archived: body.archived} : {}),
      ...(typeof body.keepAwake === 'boolean'
        ? {keepAwake: body.keepAwake}
        : {}),
    };
    upsertThreadUserMeta(store.db, threadId, patch);
    if (patch.customTitle) {
      try {
        store.db
          .prepare(
            'UPDATE v4_swarm_threads SET title=?, updated_at=? WHERE thread_id=?',
          )
          .run(patch.customTitle, new Date().toISOString(), threadId);
      } catch {
        // Ignore if not a swarm thread.
      }
      try {
        store.db
          .prepare('UPDATE chief_threads SET title=?, updated_at=? WHERE id=?')
          .run(patch.customTitle, new Date().toISOString(), threadId);
      } catch {
        // Ignore if chief_threads table absent.
      }
    }
    publishThreadSnapshot(store, master, threadId);
    helpers.sendJson(res, 200, {
      thread: getUnifiedThread(store, master, threadId),
    });
    return true;
  }

  // 4. Thread Fork & Delete
  const threadForkMatch = /^\/api\/v4\/threads\/([^/]+)\/fork$/.exec(path);
  if (method === 'POST' && threadForkMatch) {
    const threadId = decodeURIComponent(threadForkMatch[1]!);
    const store = master.getStore();
    const source = getUnifiedThread(store, master, threadId);
    if (!source) {
      throw new ForgeError('NOT_FOUND', `Unknown thread: ${threadId}`, 404);
    }
    const newThreadId = `fork-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const forkedTitle = `${source.title} (Fork)`;
    if (source.source === 'swarm') {
      const rootPostId = `post-fork-${randomUUID().slice(0, 8)}`;
      const channelId = master.swarm.getPrimaryChannelId(source.sessionId);
      store.db
        .prepare(
          `INSERT INTO v4_collab_posts(
            id, session_id, channel_id, parent_post_id, author_id, author_name,
            author_kind, author_avatar, author_color, model_label, content,
            mentions_json, attachments_json, reactions_json, thread_status, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          rootPostId,
          source.sessionId,
          channelId,
          null,
          source.botId,
          source.botName,
          'agent',
          source.botId,
          '#5b6270',
          source.modelLabel,
          `Forked from "${source.title}".`,
          '[]',
          JSON.stringify([
            {
              id: `att-sw-${newThreadId}`,
              kind: 'swarm_thread',
              title: forkedTitle,
              subtitle: source.lastSummary,
              swarmThreadId: newThreadId,
              swarmColor: source.colorToken,
              swarmPhase: 'implementation',
              swarmStatus: 'done',
            },
          ]),
          '[]',
          'open',
          now,
          now,
        );
      store.db
        .prepare(
          `INSERT INTO v4_swarm_threads(
            thread_id, session_id, root_post_id, title, phase_id, color_token,
            status, active_agent_id, subagents_json, file_scope_json,
            blackboard_rev, pending_approval_id, human_gate_prompt, summary, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          newThreadId,
          source.sessionId,
          rootPostId,
          forkedTitle,
          'implementation',
          source.colorToken,
          'done',
          source.botId,
          JSON.stringify([source.botId]),
          '[]',
          0,
          null,
          null,
          source.lastSummary,
          now,
          now,
        );
    } else {
      store.db
        .prepare(
          `INSERT INTO chief_threads(
            id, session_id, source_session_id, source_post_id, repo_id, bot_id,
            model_label, title, goal, mode, priority, status, thread_kind,
            branch, worktree_path, parent_thread_id, last_summary, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          newThreadId,
          source.sessionId,
          source.sourceSessionId,
          source.sourcePostId,
          source.repoId,
          source.botId,
          source.modelLabel,
          forkedTitle,
          source.goal,
          source.mode,
          source.priority,
          'ready',
          source.threadKind,
          source.branch,
          source.worktreePath,
          source.threadId,
          source.lastSummary,
          now,
          now,
        );
    }
    upsertThreadUserMeta(store.db, newThreadId, {
      parentThreadId: source.threadId,
      forkedFromThreadId: source.threadId,
    });
    publishThreadSnapshot(store, master, newThreadId);
    helpers.sendJson(res, 201, {
      thread: getUnifiedThread(store, master, newThreadId),
      threads: listUnifiedThreads(store, master, source.sessionId),
    });
    return true;
  }

  const threadDeleteMatch = /^\/api\/v4\/threads\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && threadDeleteMatch) {
    const threadId = decodeURIComponent(threadDeleteMatch[1]!);
    const store = master.getStore();
    upsertThreadUserMeta(store.db, threadId, {archived: true});
    publishThreadSnapshot(store, master, threadId);
    helpers.sendJson(res, 200, {ok: true, threadId});
    return true;
  }

  // 5. Background Tasks API
  const bgListMatch = /^\/api\/v4\/sessions\/([^/]+)\/background-tasks$/.exec(
    path,
  );
  if (method === 'GET' && bgListMatch) {
    const sessionId = decodeURIComponent(bgListMatch[1]!);
    const tasks = master.backgroundTasks.list(sessionId);
    helpers.sendJson(res, 200, {tasks});
    return true;
  }

  const bgStopMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/background-tasks\/([^/]+)\/stop$/.exec(
      path,
    );
  if (method === 'POST' && bgStopMatch) {
    const sessionId = decodeURIComponent(bgStopMatch[1]!);
    const taskId = decodeURIComponent(bgStopMatch[2]!);
    const stopped = master.backgroundTasks.stop(sessionId, taskId);
    if (!stopped) {
      throw new ForgeError(
        'NOT_FOUND',
        `Background task not found: ${taskId}`,
        404,
      );
    }
    helpers.sendJson(res, 200, {task: stopped});
    return true;
  }

  // 6. Same-Turn Wrap-Up Continuation Response
  const wrapUpMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/wrap-up\/([^/]+)\/respond$/.exec(path);
  if (method === 'POST' && wrapUpMatch) {
    const sessionId = decodeURIComponent(wrapUpMatch[1]!);
    const wrapUpId = decodeURIComponent(wrapUpMatch[2]!);
    const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
    const postId = typeof body.postId === 'string' ? body.postId : '';
    const optionId = typeof body.optionId === 'string' ? body.optionId : '';
    const optionLabel =
      typeof body.optionLabel === 'string' ? body.optionLabel : optionId;
    const promptText =
      typeof body.prompt === 'string' && body.prompt.trim()
        ? body.prompt.trim()
        : optionLabel;
    const store = master.getStore();
    const row = postId
      ? (store.db
          .prepare(
            'SELECT id, channel_id, attachments_json FROM v4_collab_posts WHERE id=? AND session_id=?',
          )
          .get(postId, sessionId) as
          | {id: string; channel_id: string; attachments_json: string}
          | undefined)
      : undefined;
    if (!row) {
      throw new ForgeError('NOT_FOUND', 'Wrap-up source post not found.', 404);
    }
    let attachments: PostAttachment[] = [];
    try {
      attachments = JSON.parse(row.attachments_json) as PostAttachment[];
    } catch {
      attachments = [];
    }
    const settledAt = new Date().toISOString();
    const nextAttachments = attachments.map(att => {
      if (att.kind === 'turn_wrap_up' && att.wrapUp?.id === wrapUpId) {
        const nextWrap: TurnWrapUpPayload = {
          ...att.wrapUp,
          selectedOptionId: optionId,
          selectedLabel: optionLabel,
          settledAt,
        };
        return {...att, wrapUp: nextWrap};
      }
      return att;
    });
    store.db
      .prepare(
        'UPDATE v4_collab_posts SET attachments_json=?, updated_at=? WHERE id=?',
      )
      .run(JSON.stringify(nextAttachments), settledAt, row.id);
    const updatedPost = master.collab
      .listPosts(sessionId)
      .find(p => p.id === row.id);
    if (updatedPost) {
      master.publish({
        type: 'v4.collab.post',
        sessionId,
        post: updatedPost,
      });
    }
    let continuationResult: unknown = null;
    if (body.sendContinuation !== false && promptText) {
      continuationResult = await master.collab.postToChannel(sessionId, {
        channelId: row.channel_id,
        content: promptText,
        allowCli: body.allowCli !== false,
      });
    }
    helpers.sendJson(res, 200, {
      ok: true,
      post: updatedPost,
      continuation: continuationResult,
    });
    return true;
  }

  // 7. Host Control-Plane MCP JSON-RPC Endpoint
  if (method === 'POST' && path === '/api/v4/mcp/host-control') {
    const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
    const sessionId =
      typeof url.searchParams.get('sessionId') === 'string'
        ? (url.searchParams.get('sessionId') ?? '')
        : '';
    const response = await handleHostControlRpc(body, {
      onListBackgroundTasks: async args => {
        const sid =
          typeof args.sessionId === 'string' && args.sessionId
            ? args.sessionId
            : sessionId;
        return {tasks: sid ? master.backgroundTasks.list(sid) : []};
      },
      onTurnWrapUp: async args => {
        const sid =
          typeof args.sessionId === 'string' && args.sessionId
            ? args.sessionId
            : sessionId;
        const wrapId = `wrap-${randomUUID().slice(0, 8)}`;
        const options = Array.isArray(args.options)
          ? (args.options as Record<string, unknown>[]).map((opt, idx) => ({
              id: typeof opt.id === 'string' ? opt.id : `opt-${idx + 1}`,
              label:
                typeof opt.label === 'string' ? opt.label : `Option ${idx + 1}`,
              prompt: typeof opt.prompt === 'string' ? opt.prompt : undefined,
              style: (idx === 0 ? 'primary' : 'secondary') as
                'primary' | 'secondary',
            }))
          : [
              {
                id: 'continue',
                label: 'Yes, continue',
                prompt: 'Yes, continue',
                style: 'primary' as const,
              },
              {
                id: 'stop',
                label: 'Stop here',
                prompt: 'Stop here for now',
                style: 'secondary' as const,
              },
            ];
        const wrapUp: TurnWrapUpPayload = {
          id: wrapId,
          question:
            typeof args.question === 'string'
              ? args.question
              : 'Continue with the next step?',
          summary: typeof args.summary === 'string' ? args.summary : undefined,
          options,
        };
        if (sid) {
          const channelId = master.swarm.getPrimaryChannelId(sid);
          const now = new Date().toISOString();
          const postId = `post-wrap-${randomUUID().slice(0, 8)}`;
          master
            .getStore()
            .db.prepare(
              `INSERT INTO v4_collab_posts(
                id, session_id, channel_id, parent_post_id, author_id, author_name,
                author_kind, author_avatar, author_color, model_label, content,
                mentions_json, attachments_json, reactions_json, thread_status, created_at, updated_at
              ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              postId,
              sid,
              channelId,
              null,
              'chief-supervisor',
              'Harnessless Bot',
              'agent',
              'chief-supervisor',
              '#141413',
              'Host Control-Plane',
              '',
              '[]',
              JSON.stringify([
                {
                  id: `att-${wrapId}`,
                  kind: 'turn_wrap_up',
                  title: wrapUp.question,
                  subtitle: wrapUp.summary,
                  wrapUp,
                },
              ]),
              '[]',
              'open',
              now,
              now,
            );
          const created = master.collab
            .listPosts(sid)
            .find(p => p.id === postId);
          if (created) {
            master.publish({
              type: 'v4.collab.post',
              sessionId: sid,
              post: created,
            });
          }
        }
        return {status: 'awaiting_user', wrapUpId: wrapId};
      },
      onStartSession: async args => {
        const sid =
          typeof args.sessionId === 'string' && args.sessionId
            ? args.sessionId
            : sessionId;
        if (!sid) {
          return {ok: false, error: 'Missing sessionId for start_session.'};
        }
        const dispatched = await master.swarm.dispatchParallelThreads(sid, [
          {
            title:
              typeof args.title === 'string' ? args.title : 'Child Session',
            goal: typeof args.prompt === 'string' ? args.prompt : '',
            fileScope: Array.isArray(args.fileScope)
              ? args.fileScope.filter((x): x is string => typeof x === 'string')
              : [],
            requiresHumanGate: Boolean(args.requiresApproval),
          },
        ]);
        const first = dispatched[0];
        return {
          ok: true,
          threadId: first?.threadId ?? null,
          status: first?.status ?? 'queued',
        };
      },
    });
    helpers.sendJson(res, 200, response);
    return true;
  }

  // 8. Open workspace/worktree in external IDE or OS Explorer
  if (method === 'POST' && path === '/api/v4/workspace/open-external') {
    const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
    const target = body.target;
    const fsPath = typeof body.path === 'string' ? body.path.trim() : '';
    if (
      target !== 'cursor' &&
      target !== 'vscode' &&
      target !== 'explorer' &&
      target !== 'browser'
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Unsupported open-external target.',
        400,
      );
    }
    openExternalTarget(target, fsPath);
    helpers.sendJson(res, 200, {ok: true});
    return true;
  }

  return false;
}
