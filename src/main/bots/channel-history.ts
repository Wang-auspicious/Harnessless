import {randomUUID} from 'node:crypto';
import {
  formatForkSessionId,
  isProjectSessionId,
} from '../../shared/session-id-prefixes.ts';
import {isBotInboxConversation} from '../../shared/bot-chat.ts';
import {ForgeError} from '../../shared/errors.ts';
import type {
  ChannelHistoryMarker,
  PostAttachment,
} from '../../shared/v4-types.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {parseJson} from '../persistence/repo-helpers.ts';

interface HistoryAction {
  sessionId: string;
  channelId: string;
  postId: string;
  action: 'fork' | 'rewind' | 'undo' | 'redo';
  markerId?: string;
  expectedLastPostId?: string;
  requestId?: string;
  language?: 'en' | 'zh-CN';
}

export function listChannelHistoryMarkers(
  store: ForgeStore,
  sessionId: string,
): ChannelHistoryMarker[] {
  return store.db
    .prepare(
      'SELECT m.*, (SELECT p.id FROM v4_visible_channel_posts p WHERE p.session_id=m.session_id AND p.channel_id=m.channel_id AND p.parent_post_id IS NULL ORDER BY p.created_at DESC,p.rowid DESC LIMIT 1) AS last_id FROM v4_rewind_markers m WHERE m.session_id=?',
    )
    .all(sessionId)
    .map(row => ({
      markerId: String(row.marker_id),
      postId: String(row.post_id),
      channelId: String(row.channel_id),
      state: row.state === 'rewound' ? 'rewound' : 'restored',
      expectedLastPostId: row.last_id === null ? null : String(row.last_id),
    }));
}

export function changeChannelHistory(store: ForgeStore, input: HistoryAction) {
  const {sessionId, channelId, postId, action} = input;
  const db = store.db;
  return store.atomic(() => {
    if (action === 'fork' && input.requestId) {
      const receipt = db
        .prepare(
          'SELECT * FROM v4_conversation_forks WHERE source_session_id=? AND request_id=?',
        )
        .get(sessionId, input.requestId);
      if (receipt) {
        if (
          receipt.source_channel_id !== channelId ||
          receipt.source_post_id !== postId
        ) {
          throw new ForgeError(
            'IDEMPOTENCY_CONFLICT',
            'Fork request already used for another message',
            409,
          );
        }
        return {
          sessionId: String(receipt.session_id),
          channelId: String(receipt.channel_id),
          draft: '',
          draftAttachments: [],
        };
      }
    }
    if (action === 'undo' || action === 'redo') {
      const marker = db
        .prepare(
          'SELECT m.state,p.content,p.attachments_json FROM v4_rewind_markers m JOIN v4_collab_posts p ON p.id=m.post_id WHERE m.marker_id=? AND m.session_id=? AND m.channel_id=? AND m.post_id=?',
        )
        .get(input.markerId!, sessionId, channelId, postId);
      if (
        !marker ||
        marker.state !== (action === 'undo' ? 'rewound' : 'restored')
      )
        throw new ForgeError(
          'CONFLICT',
          'This rewind action is no longer available.',
          409,
        );
      if (action === 'undo') {
        db.prepare(
          'DELETE FROM v4_rewound_posts WHERE post_id IN (SELECT post_id FROM v4_rewind_segments WHERE marker_id=?)',
        ).run(input.markerId!);
      } else {
        db.prepare(
          'INSERT INTO v4_rewound_posts (post_id) SELECT post_id FROM v4_rewind_segments WHERE marker_id=?',
        ).run(input.markerId!);
      }
      db.prepare('UPDATE v4_rewind_markers SET state=? WHERE marker_id=?').run(
        action === 'undo' ? 'restored' : 'rewound',
        input.markerId!,
      );
      store.v4.updateSession(sessionId, {});
      return {
        sessionId,
        channelId,
        draft: action === 'undo' ? '' : String(marker.content),
        draftAttachments:
          action === 'redo'
            ? parseJson<PostAttachment[]>(String(marker.attachments_json), [])
            : [],
      };
    }
    const anchor = db
      .prepare(
        'SELECT * FROM v4_visible_channel_posts WHERE session_id=? AND channel_id=? AND id=? AND parent_post_id IS NULL',
      )
      .get(sessionId, channelId, postId);
    if (!anchor)
      throw new ForgeError(
        'NOT_FOUND',
        'Message is no longer in this conversation',
        404,
      );
    const cutoff = [String(anchor.created_at), Number(anchor.rowid)] as const;
    if (action === 'rewind') {
      if (anchor.author_kind !== 'human')
        throw new ForgeError(
          'VALIDATION_ERROR',
          'Choose a user message to rewind',
          400,
        );
      const last = db
        .prepare(
          'SELECT id FROM v4_visible_channel_posts WHERE session_id=? AND channel_id=? AND parent_post_id IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .get(sessionId, channelId);
      if (last?.id !== input.expectedLastPostId)
        throw new ForgeError(
          'CONFLICT',
          'The conversation changed. Review the latest messages and try again.',
          409,
        );
      const processing = db
        .prepare(
          "SELECT 1 FROM v4_collab_unread_queue WHERE session_id=? AND channel_id=? AND status='processing' LIMIT 1",
        )
        .get(sessionId, channelId);
      if (processing)
        throw new ForgeError(
          'CONFLICT',
          'Wait for the current response to finish.',
          409,
        );
      // Keep source rows and their execution / idempotency receipts intact for the delivery archive.
      const markerId = randomUUID();
      db.prepare(
        'DELETE FROM v4_rewind_markers WHERE session_id=? AND channel_id=?',
      ).run(sessionId, channelId);
      db.prepare(
        "INSERT INTO v4_rewind_markers (marker_id,session_id,channel_id,post_id,state) VALUES (?,?,?,?,'rewound')",
      ).run(markerId, sessionId, channelId, postId);
      db.prepare(
        'INSERT INTO v4_rewind_segments (marker_id,post_id) SELECT ?,id FROM v4_visible_channel_posts WHERE session_id=? AND channel_id=? AND (created_at, rowid) >= (?, ?)',
      ).run(markerId, sessionId, channelId, ...cutoff);
      db.prepare(
        'INSERT INTO v4_rewound_posts (post_id) SELECT post_id FROM v4_rewind_segments WHERE marker_id=?',
      ).run(markerId);
      db.prepare(
        'DELETE FROM v4_collab_unread_queue WHERE session_id=? AND channel_id=? AND post_id IN (SELECT post_id FROM v4_rewound_posts) AND post_id NOT IN (SELECT post_id FROM orch_chief_batches)',
      ).run(sessionId, channelId);
      store.v4.updateSession(sessionId, {});
      return {
        sessionId,
        channelId,
        draft: String(anchor.content),
        draftAttachments: parseJson<PostAttachment[]>(
          String(anchor.attachments_json),
          [],
        ),
      };
    }

    return forkConversation(store, input, (forkId, forkChannelId) => {
      // Include the selected user message. For any assistant message
      // in a turn, include all of that turn's output, up to the next user prompt.
      const isUser = anchor.author_kind === 'human';
      const boundary = isUser
        ? anchor
        : db
            .prepare(
              `SELECT created_at,rowid FROM v4_visible_channel_posts
      WHERE session_id=? AND channel_id=? AND parent_post_id IS NULL AND author_kind='human' AND (created_at,rowid) > (?,?)
      ORDER BY created_at,rowid LIMIT 1`,
            )
            .get(sessionId, channelId, ...cutoff);
      const prefix = db
        .prepare(
          `SELECT id,parent_post_id FROM v4_visible_channel_posts WHERE session_id=? AND channel_id=?
      ${boundary ? (isUser ? 'AND (created_at,rowid) <= (?,?)' : 'AND (created_at,rowid) < (?,?)') : ''} ORDER BY created_at,rowid`,
        )
        .all(
          sessionId,
          channelId,
          ...(boundary
            ? [String(boundary.created_at), Number(boundary.rowid)]
            : []),
        );
      const ids = new Map(prefix.map(row => [String(row.id), randomUUID()]));
      const copy =
        db.prepare(`INSERT INTO v4_collab_posts (id,session_id,channel_id,parent_post_id,author_id,author_name,author_kind,author_avatar,author_color,model_label,content,attachments_json,mentions_json,reactions_json,thread_status,resolved_by,created_at,updated_at)
      SELECT ?,?,?,?,author_id,author_name,author_kind,author_avatar,author_color,model_label,content,attachments_json,mentions_json,reactions_json,thread_status,resolved_by,created_at,updated_at FROM v4_collab_posts WHERE id=?`);
      for (const row of prefix) {
        const id = String(row.id);
        const parent =
          row.parent_post_id === null
            ? null
            : ids.get(String(row.parent_post_id));
        if (parent === undefined) continue;
        copy.run(ids.get(id)!, forkId, forkChannelId, parent, id);
      }
    });
  });
}

export function forkConversation(
  store: ForgeStore,
  input: Pick<
    HistoryAction,
    'sessionId' | 'channelId' | 'postId' | 'requestId'
  >,
  copyPrefix: (destination: string, channel: string) => void,
  title?: string,
) {
  const {sessionId, channelId, postId} = input;
  const db = store.db;
  return store.atomic(() => {
    const source = store.v4.getSessionOrThrow(sessionId);
    const channel = db
      .prepare('SELECT * FROM v4_collab_channels WHERE session_id=? AND id=?')
      .get(sessionId, channelId);
    if (!channel)
      throw new ForgeError('NOT_FOUND', 'Channel no longer exists', 404);
    const sourceFolder = source.workspacePath
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop();
    const rawBaseTitle = (title || source.title).replace(
      /(?: \(fork(?: \d+)?\)|（分叉）)$/i,
      '',
    );
    const isRootMasterChat =
      !title &&
      !isProjectSessionId(source.id) &&
      !source.forkParentSessionId &&
      (!rawBaseTitle ||
        rawBaseTitle === source.projectName ||
        rawBaseTitle === sourceFolder ||
        /^(?:新对话|新会话|未命名会话|主聊天|new (?:conversation|session)|master chat|untitled)$/i.test(
          rawBaseTitle,
        ));
    const baseTitle = isRootMasterChat ? '主聊天' : rawBaseTitle;
    const existingForkTitles = new Set(
      db
        .prepare('SELECT title FROM v4_master_sessions')
        .all()
        .map(row => String(row.title)),
    );
    let forkTitle = `${baseTitle} (fork)`;
    if (existingForkTitles.has(forkTitle)) {
      let idx = 2;
      while (existingForkTitles.has(`${baseTitle} (fork ${idx})`)) {
        idx += 1;
      }
      forkTitle = `${baseTitle} (fork ${idx})`;
    }
    const fork = store.v4.createSession({
      id: formatForkSessionId(randomUUID(), isBotInboxConversation(sessionId)),
      title: forkTitle,
      mode: source.mode,
      executionMode: source.executionMode,
      workspacePath: source.workspacePath,
      sessionKind: source.sessionKind,
      repoId: source.repoId,
      hubId: source.hubId,
    });
    const forkChannelId = `ch-${fork.id}-${channel.slug}`;
    db.prepare(
      'INSERT INTO v4_collab_channels (id,session_id,slug,title,description,created_at) SELECT ?,?,slug,title,description,created_at FROM v4_collab_channels WHERE id=?',
    ).run(forkChannelId, fork.id, channelId);
    copyPrefix(fork.id, forkChannelId);
    db.prepare(
      'INSERT INTO v4_conversation_forks (session_id,channel_id,source_session_id,source_channel_id,source_post_id,request_id) VALUES (?,?,?,?,?,?)',
    ).run(
      fork.id,
      forkChannelId,
      sessionId,
      channelId,
      postId,
      input.requestId ?? null,
    );
    return {
      sessionId: fork.id,
      channelId: forkChannelId,
      draft: '',
      draftAttachments: [],
    };
  });
}
