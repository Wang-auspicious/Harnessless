import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {
  botGroupMemberSessionId,
  botHomeRoomId,
  isBotHomeRoom,
  type BotGroup,
  type BotGroupLatest,
  type BotGroupMember,
  type BotGroupMessage,
  type BotGroupOperationStatus,
  type BotGroupReplyMode,
  type BotGroupThread,
  type BotGroupTurn,
} from '../../shared/bot-group.ts';
import {ForgeError} from '../../shared/errors.ts';
import {sameWorkspacePath} from '../persistence/workspace-path.ts';

interface StoredGroupRecord {
  readonly projectPath?: string;
  readonly members: readonly BotGroupMember[];
  readonly formerSessionIds?: readonly string[];
  readonly threads?: readonly BotGroupThread[];
  readonly latest?: BotGroupLatest | null;
}

export interface PendingGroupDelivery {
  readonly operationId: string;
  readonly groupId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly rootSequence: number;
  readonly contextText: string;
  readonly retryCount?: number;
}

export interface AppendMessageInput {
  readonly id?: string;
  readonly groupId: string;
  readonly threadId?: string;
  readonly author: BotGroupMessage['author'];
  readonly text: string;
  readonly rootRequestId?: string;
  readonly rootSequence?: number;
  readonly handoffDepth?: number;
  readonly requester?: {readonly id: string; readonly name: string};
  readonly mentioned?: boolean;
  readonly fromItems?: boolean;
  readonly turns: readonly BotGroupTurn[];
  readonly pendingContexts: ReadonlyMap<string, string>;
}

const initializedDbs = new WeakSet<DatabaseSync>();

function nowIso(): string {
  return new Date().toISOString();
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function previewText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 140);
}

export class BotGroupStore {
  readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
    if (!initializedDbs.has(db)) {
      this.initSchema();
      initializedDbs.add(db);
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bot_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        reply_mode TEXT NOT NULL DEFAULT 'mentions_only',
        revision INTEGER NOT NULL DEFAULT 1,
        sidebar_order INTEGER NOT NULL DEFAULT 0,
        record_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bot_group_messages (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        group_id TEXT NOT NULL,
        thread_id TEXT NOT NULL DEFAULT '',
        root_request_id TEXT NOT NULL DEFAULT '',
        root_sequence INTEGER NOT NULL DEFAULT 0,
        record_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_group_messages_room
        ON bot_group_messages (group_id, thread_id, sequence);

      CREATE INDEX IF NOT EXISTS idx_bot_group_messages_root
        ON bot_group_messages (group_id, root_request_id);

      CREATE TABLE IF NOT EXISTS bot_group_operations (
        operation_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        status TEXT NOT NULL,
        context_text TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_group_operations_group
        ON bot_group_operations (group_id, status);

      CREATE TABLE IF NOT EXISTS bot_group_pending (
        operation_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        thread_id TEXT NOT NULL DEFAULT '',
        bot_id TEXT NOT NULL,
        root_sequence INTEGER NOT NULL DEFAULT 0,
        context_text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const columns = this.db
      .prepare('PRAGMA table_info(bot_group_operations)')
      .all();
    if (!columns.some(c => c.name === 'context_text')) {
      this.db.exec(
        'ALTER TABLE bot_group_operations ADD COLUMN context_text TEXT',
      );
      this.db.exec(
        "UPDATE bot_group_operations SET context_text = (SELECT context_text FROM bot_group_pending p WHERE p.operation_id=bot_group_operations.operation_id) WHERE status = 'queued'",
      );
    }
    if (!columns.some(c => c.name === 'retry_count')) {
      this.db.exec(
        'ALTER TABLE bot_group_operations ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0',
      );
    }
  }

  transaction<T>(fn: () => T): T {
    const sp = `bg_tx_${this.txDepth}`;
    const outer = this.txDepth === 0 && !this.db.isTransaction;
    this.db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this.txDepth += 1;
    try {
      const result = fn();
      this.db.exec(outer ? 'COMMIT' : `RELEASE ${sp}`);
      return result;
    } catch (error) {
      this.db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw error;
    } finally {
      this.txDepth -= 1;
    }
  }

  private hydrateGroup(row: Record<string, unknown>): BotGroup {
    const rec = parseJson<StoredGroupRecord>(row.record_json, {members: []});
    return {
      id: String(row.id),
      name: String(row.name),
      replyMode:
        row.reply_mode === 'all'
          ? 'all'
          : ('mentions_only' as BotGroupReplyMode),
      revision: Number(row.revision ?? 1),
      sidebarOrder: Number(row.sidebar_order ?? 0),
      projectPath: typeof rec.projectPath === 'string' ? rec.projectPath : '',
      members: Array.isArray(rec.members) ? rec.members : [],
      formerSessionIds: Array.isArray(rec.formerSessionIds)
        ? rec.formerSessionIds
        : [],
      threads: Array.isArray(rec.threads) ? rec.threads : [],
      latest: rec.latest ?? null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private hydrateMessage(row: Record<string, unknown>): BotGroupMessage {
    const rec = parseJson<Partial<BotGroupMessage>>(row.record_json, {});
    const id = String(row.id);
    const sequence = Number(row.sequence);
    return {
      id,
      groupId: String(row.group_id),
      threadId: String(row.thread_id ?? ''),
      sequence,
      author: rec.author ?? {kind: 'system', name: 'System'},
      text: typeof rec.text === 'string' ? rec.text : '',
      createdAt: String(row.created_at),
      rootRequestId: String(row.root_request_id || id),
      rootSequence: Number(row.root_sequence || sequence),
      handoffDepth: Number(rec.handoffDepth ?? 0),
      requester: rec.requester,
      mentioned: rec.mentioned,
      fromItems: rec.fromItems,
      turns: Array.isArray(rec.turns) ? rec.turns : [],
    };
  }

  listGroups(): BotGroup[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM bot_groups WHERE id NOT GLOB 'home-*' ORDER BY sidebar_order ASC, updated_at DESC",
      )
      .all() as Record<string, unknown>[];
    return rows.map(r => this.hydrateGroup(r));
  }

  getGroup(groupId: string): BotGroup | null {
    const row = this.db
      .prepare('SELECT * FROM bot_groups WHERE id=?')
      .get(groupId) as Record<string, unknown> | undefined;
    return row ? this.hydrateGroup(row) : null;
  }

  requireGroup(groupId: string): BotGroup {
    const group = this.getGroup(groupId);
    if (!group) {
      throw new ForgeError('NOT_FOUND', `BotGroup not found: ${groupId}`, 404);
    }
    return group;
  }

  createGroup(input: {
    readonly name: string;
    readonly memberBotIds: readonly string[];
    readonly replyMode?: BotGroupReplyMode;
    readonly projectPath?: string;
  }): BotGroup {
    const name = input.name.trim();
    if (!name) {
      throw new ForgeError('VALIDATION_ERROR', 'Group name is required', 400);
    }
    const uniqueBotIds = Array.from(
      new Set(input.memberBotIds.map(id => id.trim()).filter(Boolean)),
    );
    if (uniqueBotIds.length < 2) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'BotGroup requires at least 2 distinct member bots',
        400,
      );
    }
    return this.insertRoom(
      `grp-${randomUUID().slice(0, 10)}`,
      name,
      uniqueBotIds,
      input.replyMode ?? 'mentions_only',
      input.projectPath ?? '',
    );
  }

  openHome(
    botId: string,
    name: string,
    homePath: string,
    projectPath?: string,
  ): BotGroup {
    const scopedProject = (projectPath ?? '').trim();
    const id = botHomeRoomId(botId, scopedProject || undefined);
    return this.transaction(() => {
      const existing = this.getGroup(id);
      if (!existing)
        return this.insertRoom(
          id,
          name,
          [botId],
          'all',
          scopedProject || homePath,
        );
      if (
        scopedProject &&
        !sameWorkspacePath(existing.projectPath, scopedProject)
      )
        throw new ForgeError(
          'CONFLICT',
          'The saved bot chat belongs to a different project.',
          409,
        );
      return existing;
    });
  }

  listHomeRoomsForBot(botId: string): readonly BotGroup[] {
    const globalId = botHomeRoomId(botId);
    const rows = this.db
      .prepare(
        'SELECT * FROM bot_groups WHERE id = ? OR id LIKE ? ORDER BY updated_at DESC',
      )
      .all(globalId, `${globalId}--proj-%`) as Record<string, unknown>[];
    return rows.map(row => this.hydrateGroup(row));
  }

  private insertRoom(
    id: string,
    name: string,
    botIds: readonly string[],
    replyMode: BotGroupReplyMode,
    projectPath: string,
  ): BotGroup {
    const now = nowIso();
    const members: BotGroupMember[] = botIds.map(botId => ({
      botId,
      sessionId: isBotHomeRoom(id)
        ? `bot-home-session-${id.slice('home-'.length)}`
        : botGroupMemberSessionId(id, botId),
      joinedAt: now,
      stoppedThroughSequence: 0,
    }));
    const maxOrder = Number(
      (
        this.db
          .prepare(
            'SELECT COALESCE(MAX(sidebar_order), -1) AS m FROM bot_groups',
          )
          .get() as {m?: number} | undefined
      )?.m ?? -1,
    );
    const record: StoredGroupRecord = {
      projectPath: projectPath.trim(),
      members,
      formerSessionIds: [],
      threads: [],
      latest: null,
    };
    this.db
      .prepare(
        `INSERT INTO bot_groups (id, name, reply_mode, revision, sidebar_order, record_json, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(id, name, replyMode, maxOrder + 1, JSON.stringify(record), now, now);
    return this.requireGroup(id);
  }

  updateGroup(
    groupId: string,
    patch: {
      readonly revision?: number;
      readonly name?: string;
      readonly replyMode?: BotGroupReplyMode;
      readonly projectPath?: string;
      readonly memberBotIds?: readonly string[];
      readonly sidebarOrder?: number;
    },
  ): BotGroup {
    if (
      isBotHomeRoom(groupId) &&
      (patch.memberBotIds !== undefined ||
        patch.name !== undefined ||
        patch.replyMode !== undefined)
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'A bot home has a fixed owner.',
        400,
      );
    return this.transaction(() => {
      const current = this.requireGroup(groupId);
      if (patch.revision !== undefined && patch.revision !== current.revision) {
        throw new ForgeError(
          'CONFLICT',
          'BotGroup revision mismatch; reload and retry.',
          409,
        );
      }
      const nextName =
        patch.name !== undefined ? patch.name.trim() : current.name;
      if (!nextName) {
        throw new ForgeError('VALIDATION_ERROR', 'Group name is required', 400);
      }
      const nextReplyMode = patch.replyMode ?? current.replyMode;
      const nextProjectPath =
        patch.projectPath !== undefined
          ? patch.projectPath.trim()
          : current.projectPath;
      // A native session may already be forked before the first group message.
      if (
        !sameWorkspacePath(nextProjectPath, current.projectPath) &&
        (isBotHomeRoom(groupId) ||
          this.maxSequence(groupId) > 0 ||
          current.members.some(
            m => m.providerSessionId || m.sessionFile || m.nativeSessions,
          ))
      ) {
        throw new ForgeError(
          'CONFLICT',
          'This chat already has a project context. Open a new chat for a different project.',
          409,
        );
      }
      const nextOrder =
        patch.sidebarOrder !== undefined
          ? patch.sidebarOrder
          : current.sidebarOrder;

      let nextMembers = [...current.members];
      const former = new Set(current.formerSessionIds);
      if (patch.memberBotIds !== undefined) {
        const wanted = Array.from(
          new Set(patch.memberBotIds.map(id => id.trim()).filter(Boolean)),
        );
        if (wanted.length < 2) {
          throw new ForgeError(
            'VALIDATION_ERROR',
            'BotGroup requires at least 2 distinct member bots',
            400,
          );
        }
        const existingByBot = new Map(current.members.map(m => [m.botId, m]));
        for (const old of current.members) {
          if (!wanted.includes(old.botId)) {
            former.add(old.sessionId);
          }
        }
        const now = nowIso();
        nextMembers = wanted.map(botId => {
          const prev = existingByBot.get(botId);
          if (prev) return prev;
          const baseSession = botGroupMemberSessionId(groupId, botId);
          const sessionId = former.has(baseSession)
            ? `${baseSession}-r${randomUUID().slice(0, 6)}`
            : baseSession;
          return {
            botId,
            sessionId,
            joinedAt: now,
            stoppedThroughSequence: 0,
          };
        });
      }

      const now = nowIso();
      const record: StoredGroupRecord = {
        projectPath: nextProjectPath,
        members: nextMembers,
        formerSessionIds: Array.from(former),
        threads: current.threads,
        latest: current.latest,
      };
      this.db
        .prepare(
          `UPDATE bot_groups
           SET name=?, reply_mode=?, revision=?, sidebar_order=?, record_json=?, updated_at=?
           WHERE id=?`,
        )
        .run(
          nextName,
          nextReplyMode,
          current.revision + 1,
          nextOrder,
          JSON.stringify(record),
          now,
          groupId,
        );
      return this.requireGroup(groupId);
    });
  }

  updateMemberSession(
    groupId: string,
    botId: string,
    sessionId: string,
    patch: {
      readonly cli?: BotGroupMember['nativeCli'];
      readonly previousCli?: BotGroupMember['nativeCli'];
      readonly providerSessionId?: string;
      readonly sessionFile?: string;
    },
  ): BotGroup | null {
    return this.transaction(() => {
      const current = this.getGroup(groupId);
      if (!current) return null;
      let changed = false;
      const nextMembers = current.members.map(member => {
        if (member.botId !== botId || member.sessionId !== sessionId) {
          return member;
        }
        const previousCli = member.nativeCli ?? patch.previousCli;
        const sameCli = !patch.cli || patch.cli === previousCli;
        const nextProvider =
          patch.providerSessionId ??
          (sameCli ? member.providerSessionId : undefined);
        const nextFile = patch.sessionFile ?? member.sessionFile;
        if (
          (!patch.cli || patch.cli === member.nativeCli) &&
          nextProvider === member.providerSessionId &&
          nextFile === member.sessionFile
        ) {
          return member;
        }
        changed = true;
        return {
          ...member,
          ...(patch.cli
            ? {
                nativeCli: patch.cli,
                nativeSessions: {
                  ...member.nativeSessions,
                  ...(previousCli
                    ? {
                        [previousCli]: {
                          providerSessionId: member.providerSessionId,
                          sessionFile: member.sessionFile,
                        },
                      }
                    : {}),
                  [patch.cli]: {
                    providerSessionId: nextProvider,
                    sessionFile: nextFile,
                  },
                },
              }
            : {}),
          providerSessionId: nextProvider,
          ...(nextFile ? {sessionFile: nextFile} : {}),
        };
      });
      if (!changed) return current;
      const record: StoredGroupRecord = {
        projectPath: current.projectPath,
        members: nextMembers,
        formerSessionIds: current.formerSessionIds,
        threads: current.threads,
        latest: current.latest,
      };
      this.db
        .prepare('UPDATE bot_groups SET record_json=?, updated_at=? WHERE id=?')
        .run(JSON.stringify(record), nowIso(), groupId);
      return this.getGroup(groupId);
    });
  }

  deleteGroup(groupId: string): void {
    this.transaction(() => {
      this.requireGroup(groupId);
      this.db
        .prepare('DELETE FROM bot_group_pending WHERE group_id=?')
        .run(groupId);
      this.db
        .prepare('DELETE FROM bot_group_operations WHERE group_id=?')
        .run(groupId);
      this.db
        .prepare('DELETE FROM bot_group_messages WHERE group_id=?')
        .run(groupId);
      this.db.prepare('DELETE FROM bot_groups WHERE id=?').run(groupId);
    });
  }

  listMessages(
    groupId: string,
    threadId = '',
    options?: {readonly limit?: number; readonly beforeSequence?: number},
  ): BotGroupMessage[] {
    const limit = Math.max(1, Math.min(options?.limit ?? 200, 500));
    const before = options?.beforeSequence;
    const rows = (
      before !== undefined
        ? this.db
            .prepare(
              `SELECT * FROM bot_group_messages
               WHERE group_id=? AND thread_id=? AND sequence < ?
               ORDER BY sequence DESC LIMIT ?`,
            )
            .all(groupId, threadId, before, limit)
        : this.db
            .prepare(
              `SELECT * FROM bot_group_messages
               WHERE group_id=? AND thread_id=?
               ORDER BY sequence DESC LIMIT ?`,
            )
            .all(groupId, threadId, limit)
    ) as Record<string, unknown>[];
    return rows.reverse().map(r => this.hydrateMessage(r));
  }

  getMessage(messageId: string): BotGroupMessage | null {
    const row = this.db
      .prepare('SELECT * FROM bot_group_messages WHERE id=?')
      .get(messageId) as Record<string, unknown> | undefined;
    return row ? this.hydrateMessage(row) : null;
  }

  matchesReviewContext(message: BotGroupMessage, context: string): boolean {
    const rows = this.db
      .prepare(
        'SELECT operation_id, bot_id, context_text FROM bot_group_operations WHERE group_id=? AND message_id=?',
      )
      .all(message.groupId, message.id);
    return (
      rows.length === message.turns.length &&
      message.turns.every(turn =>
        rows.some(
          row =>
            row.operation_id === turn.operationId &&
            row.bot_id === turn.botId &&
            row.context_text === context,
        ),
      )
    );
  }

  maxSequence(groupId: string): number {
    const row = this.db
      .prepare(
        'SELECT COALESCE(MAX(sequence), 0) AS seq FROM bot_group_messages WHERE group_id=?',
      )
      .get(groupId) as {seq?: number} | undefined;
    return Number(row?.seq ?? 0);
  }

  activeOperationCounts(groupId: string): {running: number; queued: number} {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE status='running') AS running,
                COUNT(*) FILTER (WHERE status='queued') AS queued
         FROM bot_group_operations
         WHERE group_id=? AND status IN ('queued','running')`,
      )
      .get(groupId)!;
    return {running: Number(row.running), queued: Number(row.queued)};
  }

  countActiveOperations(groupId: string): number {
    const {running, queued} = this.activeOperationCounts(groupId);
    return running + queued;
  }

  findDuplicateMessage(
    id: string | undefined,
    groupId: string,
    threadId: string,
    text: string,
  ): BotGroupMessage | null {
    if (!id?.trim()) {
      return null;
    }
    const existing = this.getMessage(id.trim());
    if (
      existing &&
      (existing.groupId !== groupId ||
        existing.threadId !== threadId ||
        existing.text !== text)
    ) {
      throw new ForgeError(
        'CONFLICT',
        'Message ID is already used for a different message.',
        409,
      );
    }
    return existing;
  }

  countRootHandoffs(groupId: string, rootRequestId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM bot_group_messages WHERE group_id=? AND root_request_id=? AND json_extract(record_json,'$.handoffDepth')>0 AND json_extract(record_json,'$.author.kind')='bot'",
      )
      .get(groupId, rootRequestId);
    return Number(row?.count ?? 0);
  }

  ownerTurnIndex(message: BotGroupMessage): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM bot_group_messages WHERE group_id=? AND thread_id=? AND sequence<? AND json_extract(record_json, '$.author.kind')='owner'",
      )
      .get(message.groupId, message.threadId, message.sequence);
    return Number(row?.count ?? 0);
  }

  appendMessageWithPending(input: AppendMessageInput): {
    readonly message: BotGroupMessage;
    readonly deduplicated: boolean;
    readonly pending: readonly PendingGroupDelivery[];
  } {
    return this.transaction(() => {
      const group = this.requireGroup(input.groupId);
      const id = (input.id ?? '').trim() || `gmsg-${randomUUID().slice(0, 12)}`;
      const existing = this.findDuplicateMessage(
        id,
        input.groupId,
        input.threadId ?? '',
        input.text,
      );
      if (existing) {
        return {message: existing, deduplicated: true, pending: []};
      }
      const threadId = input.threadId ?? '';
      const now = nowIso();
      const recordBody = {
        author: input.author,
        text: input.text,
        handoffDepth: input.handoffDepth ?? 0,
        requester: input.requester,
        mentioned: input.mentioned,
        fromItems: input.fromItems,
        turns: input.turns,
      };
      const inserted = this.db
        .prepare(
          `INSERT INTO bot_group_messages
           (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.groupId,
          threadId,
          input.rootRequestId || id,
          input.rootSequence ?? 0,
          JSON.stringify(recordBody),
          now,
        );
      const sequence = Number(inserted.lastInsertRowid);
      const rootSequence = input.rootSequence || sequence;
      if (!input.rootSequence) {
        this.db
          .prepare('UPDATE bot_group_messages SET root_sequence=? WHERE id=?')
          .run(rootSequence, id);
      }

      const pending = this.insertOperations(
        {id, groupId: input.groupId, threadId, rootSequence},
        input.turns,
        input.pendingContexts,
        now,
      );

      if (input.text.trim()) {
        this.updateGroupLatest(group, {
          sequence,
          authorName: input.author.name,
          authorKind: input.author.kind,
          preview: previewText(input.text),
          createdAt: now,
        });
      }

      const saved = this.getMessage(id)!;
      return {message: saved, deduplicated: false, pending};
    });
  }

  queueUnsteeredMessage(
    message: BotGroupMessage,
    turns: readonly BotGroupTurn[],
    pendingContexts: ReadonlyMap<string, string>,
  ) {
    return this.transaction(() => {
      const updated = this.db
        .prepare(
          "UPDATE bot_group_messages SET record_json=json_set(record_json,'$.turns',json(?)) WHERE id=? AND sequence=? AND json_array_length(record_json,'$.turns')=0",
        )
        .run(JSON.stringify(turns), message.id, message.sequence);
      if (!updated.changes) {
        throw new ForgeError(
          'CONFLICT',
          'Message changed while steering.',
          409,
        );
      }
      const pending = this.insertOperations(
        message,
        turns,
        pendingContexts,
        nowIso(),
      );
      return {message: {...message, turns}, pending, deduplicated: false};
    });
  }

  private insertOperations(
    {
      id,
      groupId,
      threadId,
      rootSequence,
    }: Pick<BotGroupMessage, 'id' | 'groupId' | 'threadId' | 'rootSequence'>,
    turns: readonly BotGroupTurn[],
    pendingContexts: ReadonlyMap<string, string>,
    now: string,
  ) {
    const pending: PendingGroupDelivery[] = [];
    for (const turn of turns) {
      const ctx = pendingContexts.get(turn.operationId);
      this.db
        .prepare(
          `INSERT INTO bot_group_operations
             (operation_id, group_id, message_id, bot_id, status, updated_at, context_text)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          turn.operationId,
          groupId,
          id,
          turn.botId,
          turn.status,
          now,
          ctx ?? null,
        );
      if (ctx !== undefined && turn.status === 'queued') {
        this.db
          .prepare(
            `INSERT INTO bot_group_pending
               (operation_id, group_id, message_id, thread_id, bot_id, root_sequence, context_text, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            turn.operationId,
            groupId,
            id,
            threadId,
            turn.botId,
            rootSequence,
            ctx,
            now,
          );
        pending.push({
          operationId: turn.operationId,
          groupId: groupId,
          messageId: id,
          threadId,
          botId: turn.botId,
          rootSequence,
          contextText: ctx,
        });
      }
    }

    return pending;
  }

  private updateGroupLatest(group: BotGroup, latest: BotGroupLatest): void {
    const record: StoredGroupRecord = {
      projectPath: group.projectPath,
      members: group.members,
      formerSessionIds: group.formerSessionIds,
      threads: group.threads,
      latest,
    };
    this.db
      .prepare('UPDATE bot_groups SET record_json=?, updated_at=? WHERE id=?')
      .run(JSON.stringify(record), latest.createdAt, group.id);
  }

  cancelOperationsForBots(
    groupId: string | null,
    botIds: readonly string[],
  ): {readonly stoppedOperationIds: readonly string[]} {
    const cleanIds = Array.from(
      new Set(botIds.map(id => id.trim()).filter(Boolean)),
    );
    if (cleanIds.length === 0) return {stoppedOperationIds: []};
    return this.transaction(() => {
      const now = nowIso();
      const stoppedIds: string[] = [];
      for (const botId of cleanIds) {
        const rows = groupId
          ? (this.db
              .prepare(
                `SELECT operation_id, message_id FROM bot_group_operations
                 WHERE group_id=? AND bot_id=? AND status IN ('queued', 'running')`,
              )
              .all(groupId, botId) as Array<{
              operation_id: string;
              message_id: string;
            }>)
          : (this.db
              .prepare(
                `SELECT operation_id, message_id FROM bot_group_operations
                 WHERE bot_id=? AND status IN ('queued', 'running')`,
              )
              .all(botId) as Array<{
              operation_id: string;
              message_id: string;
            }>);
        for (const row of rows) {
          stoppedIds.push(row.operation_id);
          this.db
            .prepare(
              'UPDATE bot_group_operations SET status=?, updated_at=? WHERE operation_id=?',
            )
            .run('stopped', now, row.operation_id);
          this.db
            .prepare('DELETE FROM bot_group_pending WHERE operation_id=?')
            .run(row.operation_id);
          this.patchTurnInMessage(row.message_id, row.operation_id, {
            status: 'stopped',
            completedAt: now,
          });
        }
        if (groupId) {
          this.db
            .prepare(
              'DELETE FROM bot_group_pending WHERE group_id=? AND bot_id=?',
            )
            .run(groupId, botId);
        } else {
          this.db
            .prepare('DELETE FROM bot_group_pending WHERE bot_id=?')
            .run(botId);
        }
      }
      return {stoppedOperationIds: stoppedIds};
    });
  }

  markOperationRunning(operationId: string, retryCount?: number): boolean {
    return this.transaction(() => {
      const row = this.db
        .prepare(
          'SELECT group_id, message_id, status, retry_count FROM bot_group_operations WHERE operation_id=?',
        )
        .get(operationId) as
        | {
            group_id: string;
            message_id: string;
            status: string;
            retry_count: number;
          }
        | undefined;
      if (
        !row ||
        row.status !== 'queued' ||
        (retryCount !== undefined && row.retry_count !== retryCount)
      ) {
        return false;
      }
      const now = nowIso();
      this.db
        .prepare('DELETE FROM bot_group_pending WHERE operation_id=?')
        .run(operationId);
      this.db
        .prepare(
          'UPDATE bot_group_operations SET status=?, updated_at=? WHERE operation_id=?',
        )
        .run('running', now, operationId);
      this.patchTurnInMessage(row.message_id, operationId, {
        status: 'running',
        startedAt: now,
      });
      return true;
    });
  }

  updateTurn(
    messageId: string,
    operationId: string,
    patch: Partial<BotGroupTurn>,
  ): BotGroupMessage | null {
    return this.transaction(() => {
      const now = nowIso();
      if (patch.status) {
        this.db
          .prepare(
            'UPDATE bot_group_operations SET status=?, updated_at=? WHERE operation_id=?',
          )
          .run(patch.status, now, operationId);
        if (patch.status !== 'queued') {
          this.db
            .prepare('DELETE FROM bot_group_pending WHERE operation_id=?')
            .run(operationId);
        }
      }
      const updated = this.patchTurnInMessage(messageId, operationId, patch);
      if (updated && patch.reply && !patch.quiet) {
        const turn = updated.turns.find(t => t.operationId === operationId);
        const group = this.getGroup(updated.groupId);
        if (turn && group) {
          this.updateGroupLatest(group, {
            sequence: updated.sequence,
            authorName: turn.botName,
            authorKind: 'bot',
            preview: previewText(patch.reply),
            createdAt: patch.completedAt ?? now,
          });
        }
      }
      return updated;
    });
  }

  private patchTurnInMessage(
    messageId: string,
    operationId: string,
    patch: Partial<BotGroupTurn>,
  ): BotGroupMessage | null {
    const msg = this.getMessage(messageId);
    if (!msg) return null;
    const nextTurns = msg.turns.map(t =>
      t.operationId === operationId ? {...t, ...patch} : t,
    );
    const recordBody = {
      author: msg.author,
      text: msg.text,
      handoffDepth: msg.handoffDepth,
      requester: msg.requester,
      mentioned: msg.mentioned,
      fromItems: msg.fromItems,
      turns: nextTurns,
    };
    this.db
      .prepare('UPDATE bot_group_messages SET record_json=? WHERE id=?')
      .run(JSON.stringify(recordBody), messageId);
    return this.getMessage(messageId);
  }

  commitHandoffs(input: {
    readonly sourceMessageId: string;
    readonly sourceOperationId: string;
    readonly targetBotIds: readonly string[];
    readonly followUps: readonly AppendMessageInput[];
  }): readonly PendingGroupDelivery[] {
    return this.transaction(() => {
      this.patchTurnInMessage(input.sourceMessageId, input.sourceOperationId, {
        handedOff: [...input.targetBotIds],
      });
      const allPending: PendingGroupDelivery[] = [];
      for (const next of input.followUps) {
        const res = this.appendMessageWithPending(next);
        allPending.push(...res.pending);
      }
      return allPending;
    });
  }

  stopGroup(groupId: string): {
    readonly stoppedThroughSequence: number;
    readonly stoppedOperationIds: readonly string[];
  } {
    return this.transaction(() => {
      const group = this.requireGroup(groupId);
      const maxSeq = this.maxSequence(groupId);
      const now = nowIso();
      const nextMembers = group.members.map(m => ({
        ...m,
        stoppedThroughSequence: Math.max(m.stoppedThroughSequence, maxSeq),
      }));
      const record: StoredGroupRecord = {
        projectPath: group.projectPath,
        members: nextMembers,
        formerSessionIds: group.formerSessionIds,
        threads: group.threads,
        latest: group.latest,
      };
      this.db
        .prepare('UPDATE bot_groups SET record_json=?, updated_at=? WHERE id=?')
        .run(JSON.stringify(record), now, groupId);

      const activeOps = this.db
        .prepare(
          `SELECT operation_id, message_id FROM bot_group_operations
           WHERE group_id=? AND status IN ('queued', 'running')`,
        )
        .all(groupId) as {operation_id: string; message_id: string}[];
      this.db
        .prepare('DELETE FROM bot_group_pending WHERE group_id=?')
        .run(groupId);
      for (const op of activeOps) {
        this.db
          .prepare(
            'UPDATE bot_group_operations SET status=?, updated_at=? WHERE operation_id=?',
          )
          .run('stopped' as BotGroupOperationStatus, now, op.operation_id);
        this.patchTurnInMessage(op.message_id, op.operation_id, {
          status: 'stopped',
          completedAt: now,
        });
      }
      return {
        stoppedThroughSequence: maxSeq,
        stoppedOperationIds: activeOps.map(op => op.operation_id),
      };
    });
  }

  recoverOnStartup(): {
    readonly interruptedOperationIds: readonly string[];
    readonly droppedOperationIds: readonly string[];
    readonly interruptedCount: number;
    readonly droppedStoppedCount: number;
    readonly pending: readonly PendingGroupDelivery[];
  } {
    return this.transaction(() => {
      const now = nowIso();
      const runningOps = this.db
        .prepare(
          "SELECT operation_id, message_id FROM bot_group_operations WHERE status='running'",
        )
        .all() as {operation_id: string; message_id: string}[];
      for (const op of runningOps) {
        this.db
          .prepare(
            'UPDATE bot_group_operations SET status=?, updated_at=? WHERE operation_id=?',
          )
          .run('interrupted' as BotGroupOperationStatus, now, op.operation_id);
        this.patchTurnInMessage(op.message_id, op.operation_id, {
          status: 'interrupted',
          error: 'Interrupted by daemon restart.',
          completedAt: now,
        });
      }

      const pendingRows = this.db
        .prepare(
          'SELECT p.*, o.retry_count FROM bot_group_pending p JOIN bot_group_operations o ON o.operation_id=p.operation_id ORDER BY p.created_at ASC',
        )
        .all() as Record<string, unknown>[];
      const droppedOperationIds: string[] = [];
      const pending: PendingGroupDelivery[] = [];
      for (const row of pendingRows) {
        const groupId = String(row.group_id);
        const botId = String(row.bot_id);
        const operationId = String(row.operation_id);
        const messageId = String(row.message_id);
        const rootSequence = Number(row.root_sequence ?? 0);
        const group = this.getGroup(groupId);
        const member = group?.members.find(m => m.botId === botId);
        if (
          !group ||
          !member ||
          (!row.retry_count && member.stoppedThroughSequence >= rootSequence)
        ) {
          droppedOperationIds.push(operationId);
          this.db
            .prepare('DELETE FROM bot_group_pending WHERE operation_id=?')
            .run(operationId);
          this.db
            .prepare(
              'UPDATE bot_group_operations SET status=?, updated_at=? WHERE operation_id=?',
            )
            .run('stopped' as BotGroupOperationStatus, now, operationId);
          this.patchTurnInMessage(messageId, operationId, {
            status: 'stopped',
            completedAt: now,
          });
          continue;
        }
        pending.push({
          operationId,
          groupId,
          messageId,
          threadId: String(row.thread_id ?? ''),
          botId,
          rootSequence,
          contextText: String(row.context_text ?? ''),
          retryCount: Number(row.retry_count),
        });
      }
      return {
        interruptedCount: runningOps.length,
        interruptedOperationIds: runningOps.map(r => r.operation_id),
        droppedOperationIds,
        droppedStoppedCount: droppedOperationIds.length,
        pending,
      };
    });
  }

  retryTarget(groupId: string, id: string): PendingGroupDelivery | null {
    const row = this.db
      .prepare(
        'SELECT * FROM bot_group_operations WHERE group_id=? AND (operation_id=? OR message_id=?) ORDER BY updated_at DESC LIMIT 1',
      )
      .get(groupId, id, id);
    if (!row) {
      return null;
    }
    const message = this.getMessage(String(row.message_id));
    if (!message) {
      return null;
    }
    if (row.status === 'completed') {
      throw new ForgeError(
        'CONFLICT',
        'Cannot retry an already completed turn.',
        409,
      );
    }
    return {
      operationId: String(row.operation_id),
      messageId: message.id,
      groupId,
      botId: String(row.bot_id),
      threadId: message.threadId,
      rootSequence: message.rootSequence,
      contextText: String(row.context_text ?? message.text),
      retryCount: Number(row.retry_count) + 1,
    };
  }

  requeueOperationForRetry(
    groupId: string,
    turnIdOrOperationId: string,
    options?: {
      readonly composerRun?: BotGroupTurn['composerRun'];
    },
  ): {
    readonly delivery: PendingGroupDelivery;
    readonly message: BotGroupMessage;
  } | null {
    return this.transaction(() => {
      const group = this.getGroup(groupId);
      if (!group) return null;
      const delivery = this.retryTarget(groupId, turnIdOrOperationId);
      if (!delivery) {
        return null;
      }
      const message = this.getMessage(delivery.messageId)!;
      const existingTurn = message.turns.find(
        t => t.operationId === delivery.operationId,
      );
      if (!existingTurn) {
        return null;
      }
      const previous = existingTurn.composerRun;
      const override = options?.composerRun;
      const switched = override?.cliId && override.cliId !== previous?.cliId;
      const nextComposerRun = override
        ? {
            ...(switched
              ? {permissionMode: previous?.permissionMode, mode: previous?.mode}
              : previous),
            ...override,
          }
        : previous;
      const now = nowIso();
      this.db
        .prepare(
          'UPDATE bot_group_operations SET status=?, updated_at=?, retry_count=retry_count+1 WHERE operation_id=?',
        )
        .run('queued', now, delivery.operationId);
      const updatedMessage =
        this.patchTurnInMessage(delivery.messageId, delivery.operationId, {
          status: 'queued',
          error: undefined,
          queuedAt: now,
          startedAt: undefined,
          completedAt: undefined,
          reply: null,
          quiet: undefined,
          handedOff: undefined,
          mailed: undefined,
          thinking: undefined,
          toolTraces: undefined,
          durationMs: undefined,
          transcriptPath: undefined,
          providerSessionId: undefined,
          actualModelLabel: undefined,
          ...(override?.cliId || override?.model
            ? {modelApprovalBaseline: undefined}
            : {}),
          composerRun: nextComposerRun,
          modelLabel:
            nextComposerRun?.model ||
            nextComposerRun?.cliId ||
            existingTurn.modelLabel,
        }) ?? message;
      this.db
        .prepare(
          `INSERT OR REPLACE INTO bot_group_pending (
             operation_id, group_id, message_id, thread_id, bot_id,
             root_sequence, context_text, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          delivery.operationId,
          delivery.groupId,
          delivery.messageId,
          delivery.threadId,
          delivery.botId,
          delivery.rootSequence,
          delivery.contextText,
          now,
        );
      return {delivery, message: updatedMessage};
    });
  }

  rewindFromMessage(
    groupId: string,
    messageId: string,
  ): {
    readonly removedCount: number;
    readonly removedText: string;
    readonly stoppedOperationIds: readonly string[];
    readonly removedMessageIds: readonly string[];
  } {
    return this.transaction(() => {
      const target = this.getMessage(messageId);
      if (!target || target.groupId !== groupId) {
        throw new ForgeError('NOT_FOUND', 'Group message not found', 404);
      }
      const affectedRows = this.db
        .prepare(
          'SELECT id FROM bot_group_messages WHERE group_id=? AND thread_id=? AND sequence>=?',
        )
        .all(groupId, target.threadId, target.sequence) as {id: string}[];
      const affectedIds = affectedRows.map(r => String(r.id));
      const stoppedOperationIds: string[] = [];
      for (const msgId of affectedIds) {
        const ops = this.db
          .prepare(
            'SELECT operation_id FROM bot_group_operations WHERE message_id=?',
          )
          .all(msgId) as {operation_id: string}[];
        for (const op of ops) {
          stoppedOperationIds.push(String(op.operation_id));
        }
        this.db
          .prepare('DELETE FROM bot_group_pending WHERE message_id=?')
          .run(msgId);
        this.db
          .prepare('DELETE FROM bot_group_operations WHERE message_id=?')
          .run(msgId);
      }
      this.db
        .prepare(
          'DELETE FROM bot_group_messages WHERE group_id=? AND thread_id=? AND sequence>=?',
        )
        .run(groupId, target.threadId, target.sequence);

      const group = this.getGroup(groupId);
      if (group) {
        const latestRow = this.db
          .prepare(
            'SELECT * FROM bot_group_messages WHERE group_id=? ORDER BY sequence DESC LIMIT 1',
          )
          .get(groupId) as Record<string, unknown> | undefined;
        const latestMsg = latestRow ? this.hydrateMessage(latestRow) : null;
        const nextLatest = latestMsg
          ? {
              sequence: latestMsg.sequence,
              authorName: latestMsg.author.name,
              authorKind: latestMsg.author.kind,
              preview: previewText(latestMsg.text),
              createdAt: latestMsg.createdAt,
            }
          : null;
        const now = nowIso();
        const recordBody = {
          members: group.members,
          threads: group.threads,
          formerSessionIds: group.formerSessionIds,
          projectPath: group.projectPath,
          latest: nextLatest,
        };
        this.db
          .prepare(
            'UPDATE bot_groups SET record_json=?, updated_at=? WHERE id=?',
          )
          .run(JSON.stringify(recordBody), now, groupId);
      }
      return {
        removedCount: affectedIds.length,
        removedText: target.text,
        stoppedOperationIds,
        removedMessageIds: affectedIds,
      };
    });
  }
}
