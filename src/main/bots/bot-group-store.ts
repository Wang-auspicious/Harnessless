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

      CREATE TABLE IF NOT EXISTS bot_group_operations (
        operation_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        status TEXT NOT NULL,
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
  }

  transaction<T>(fn: () => T): T {
    const sp = `bg_tx_${this.txDepth}`;
    this.txDepth += 1;
    this.db.exec(this.txDepth === 1 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    try {
      const result = fn();
      this.db.exec(this.txDepth === 1 ? 'COMMIT' : `RELEASE ${sp}`);
      return result;
    } catch (error) {
      this.db.exec(
        this.txDepth === 1 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`,
      );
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
    return this.transaction(
      () =>
        this.getGroup(id) ??
        this.insertRoom(id, name, [botId], 'all', scopedProject || homePath),
    );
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

  maxSequence(groupId: string): number {
    const row = this.db
      .prepare(
        'SELECT COALESCE(MAX(sequence), 0) AS seq FROM bot_group_messages WHERE group_id=?',
      )
      .get(groupId) as {seq?: number} | undefined;
    return Number(row?.seq ?? 0);
  }

  countActiveOperations(groupId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM bot_group_operations
         WHERE group_id=? AND status IN ('queued', 'running')`,
      )
      .get(groupId) as {cnt?: number} | undefined;
    return Number(row?.cnt ?? 0);
  }

  appendMessageWithPending(input: AppendMessageInput): {
    readonly message: BotGroupMessage;
    readonly deduplicated: boolean;
    readonly pending: readonly PendingGroupDelivery[];
  } {
    return this.transaction(() => {
      const group = this.requireGroup(input.groupId);
      const id = (input.id ?? '').trim() || `gmsg-${randomUUID().slice(0, 12)}`;
      const existing = this.getMessage(id);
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

      const pending: PendingGroupDelivery[] = [];
      for (const turn of input.turns) {
        this.db
          .prepare(
            `INSERT INTO bot_group_operations
             (operation_id, group_id, message_id, bot_id, status, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            turn.operationId,
            input.groupId,
            id,
            turn.botId,
            turn.status,
            now,
          );
        const ctx = input.pendingContexts.get(turn.operationId);
        if (ctx !== undefined && turn.status === 'queued') {
          this.db
            .prepare(
              `INSERT INTO bot_group_pending
               (operation_id, group_id, message_id, thread_id, bot_id, root_sequence, context_text, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              turn.operationId,
              input.groupId,
              id,
              threadId,
              turn.botId,
              rootSequence,
              ctx,
              now,
            );
          pending.push({
            operationId: turn.operationId,
            groupId: input.groupId,
            messageId: id,
            threadId,
            botId: turn.botId,
            rootSequence,
            contextText: ctx,
          });
        }
      }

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

  markOperationRunning(operationId: string): boolean {
    return this.transaction(() => {
      const row = this.db
        .prepare(
          'SELECT group_id, message_id, status FROM bot_group_operations WHERE operation_id=?',
        )
        .get(operationId) as
        {group_id: string; message_id: string; status: string} | undefined;
      if (!row || row.status !== 'queued') return false;
      const now = nowIso();
      this.db
        .prepare('DELETE FROM bot_group_pending WHERE operation_id=?')
        .run(operationId);
      this.db
        .prepare(
          'UPDATE bot_group_operations SET status=?, updated_at=? WHERE operation_id=?',
        )
        .run('running', now, operationId);
      this.patchTurnInMessage(row.message_id, operationId, {status: 'running'});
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
        .prepare('SELECT * FROM bot_group_pending ORDER BY created_at ASC')
        .all() as Record<string, unknown>[];
      let droppedStoppedCount = 0;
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
          member.stoppedThroughSequence >= rootSequence
        ) {
          droppedStoppedCount += 1;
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
        });
      }
      return {
        interruptedCount: runningOps.length,
        droppedStoppedCount,
        pending,
      };
    });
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
      const opRow = this.db
        .prepare(
          `SELECT operation_id, message_id, bot_id, status
           FROM bot_group_operations
           WHERE group_id = ? AND (operation_id = ? OR message_id = ?)
           ORDER BY updated_at DESC
           LIMIT 1`,
        )
        .get(groupId, turnIdOrOperationId, turnIdOrOperationId) as
        | {
            operation_id: string;
            message_id: string;
            bot_id: string;
            status: string;
          }
        | undefined;
      if (!opRow) return null;
      const message = this.getMessage(opRow.message_id);
      if (!message) return null;
      const existingTurn = message.turns.find(
        t => t.operationId === opRow.operation_id,
      );
      const nextComposerRun =
        options?.composerRun ?? existingTurn?.composerRun ?? undefined;
      const nextModelLabel =
        nextComposerRun?.model ||
        nextComposerRun?.cliId ||
        existingTurn?.modelLabel;
      const now = nowIso();
      this.db
        .prepare(
          'UPDATE bot_group_operations SET status=?, updated_at=? WHERE operation_id=?',
        )
        .run('queued', now, opRow.operation_id);
      const updatedMessage =
        this.patchTurnInMessage(opRow.message_id, opRow.operation_id, {
          status: 'queued',
          error: undefined,
          completedAt: undefined,
          reply: null,
          actualModelLabel: undefined,
          ...(options?.composerRun ? {modelApprovalBaseline: undefined} : {}),
          ...(nextComposerRun ? {composerRun: nextComposerRun} : {}),
          ...(nextModelLabel ? {modelLabel: nextModelLabel} : {}),
        }) ?? message;
      // Clear member stop marker if it covered this root sequence so retry executes cleanly.
      const memberIdx = group.members.findIndex(m => m.botId === opRow.bot_id);
      if (
        memberIdx >= 0 &&
        group.members[memberIdx]!.stoppedThroughSequence >= message.rootSequence
      ) {
        const nextMembers = group.members.map((m, idx) =>
          idx === memberIdx
            ? {
                ...m,
                stoppedThroughSequence: Math.max(0, message.rootSequence - 1),
              }
            : m,
        );
        this.db
          .prepare(
            'UPDATE bot_groups SET record_json=?, updated_at=? WHERE id=?',
          )
          .run(
            JSON.stringify({
              members: nextMembers,
              threads: group.threads,
              formerSessionIds: group.formerSessionIds,
              projectPath: group.projectPath,
              latest: group.latest,
            }),
            now,
            group.id,
          );
      }
      const delivery: PendingGroupDelivery = {
        operationId: opRow.operation_id,
        groupId,
        threadId: message.threadId,
        messageId: message.id,
        botId: opRow.bot_id,
        rootSequence: message.rootSequence,
        contextText: message.text,
      };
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
