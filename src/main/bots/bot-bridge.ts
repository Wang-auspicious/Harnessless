import {
  botHomeRoomId,
  botHomeSessionId,
  type BotGroupLatest,
} from '../../shared/bot-group.ts';
import {BOT_INBOX_SESSION_ID} from '../../shared/bot-chat.ts';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {basename, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {
  closeHardenedDatabase,
  openHardenedDatabase,
} from '../persistence/sqlite-hardening.ts';
import {
  BOT_HANDED_PAIRED_WORKSPACES_MAX,
  type BotActivitySnapshot,
  type BotBridgeThreadSummary,
  type BotChatSummary,
  type BotItem,
  type BotItemAsk,
  type BotItemEvent,
  type BotItemLink,
  type BotItemLinkKind,
  type BotItemPriority,
  type BotItemStatus,
  type BotSoulProposal,
  type BotUpNextSuggestion,
  type BotWorkBinding,
  type HandOverThreadResult,
} from '../../shared/bot-system.ts';
import {botModelLabel, type BotManifest} from '../../shared/bot-workspace.ts';
import {ForgeError} from '../../shared/errors.ts';

export interface BotBridgeStoreHost {
  readonly db: DatabaseSync;
  readonly getRepository?: (
    repoId: string,
  ) => {readonly id: string; readonly name: string} | null;
}

export interface BotBridgeBotLookup {
  get(botId: string): BotManifest;
  readDocument(botId: string, filename: string): string;
  document(
    botId: string,
    filename: string,
  ): {readonly content: string; readonly revision: string};
  pendingSoulProposal?(botId: string): BotSoulProposal | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseJsonArray<T>(raw: unknown, fallback: T[] = []): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const val = JSON.parse(raw);
    return Array.isArray(val) ? (val as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function parseJsonObject<T>(raw: unknown): T | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const val = JSON.parse(raw);
    return val && typeof val === 'object' && !Array.isArray(val)
      ? (val as T)
      : null;
  } catch {
    return null;
  }
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(tableName);
  return Boolean(row);
}

export function buildBotTakeOverKickoff(input: {
  readonly targetBotName: string;
  readonly previousBotName: string | null;
  readonly title: string;
  readonly branch: string;
  readonly worktreePath: string;
  readonly goal: string;
  readonly soulRevision: string;
  readonly itemNumber: number | null;
}): string {
  const parts = [
    `[HANDOVER -> ${input.targetBotName}]`,
    `Thread/Workspace: ${input.title}`,
    input.branch ? `Branch: ${input.branch}` : '',
    input.worktreePath ? `Worktree: ${input.worktreePath}` : '',
    input.previousBotName ? `Previous Owner: ${input.previousBotName}` : '',
    `Active SOUL Revision: ${input.soulRevision.slice(0, 12)}`,
    input.itemNumber ? `Tracked Deliverable: #${input.itemNumber}` : '',
    input.goal.trim() ? `Assigned Goal: ${input.goal.trim()}` : '',
    'Next step: Review current state, inspect diff/logs, update item status, and execute.',
  ];
  return parts.filter(Boolean).join('\n');
}

const initializedDbs = new WeakSet<DatabaseSync>();
const bridgeByHostDb = new WeakMap<DatabaseSync, BotBridgeStore>();

export function resolveBotBridgeForHost(
  hostDb: DatabaseSync | null | undefined,
  fallbackStore: {getBridge(): BotBridgeStore},
): BotBridgeStore {
  if (!hostDb) return fallbackStore.getBridge();
  let instance = bridgeByHostDb.get(hostDb);
  if (!instance) {
    instance = new BotBridgeStore(hostDb);
    bridgeByHostDb.set(hostDb, instance);
  }
  return instance;
}

export class BotBridgeStore {
  readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly dbPath?: string;

  constructor(target: string | DatabaseSync) {
    if (typeof target === 'string') {
      const botsDir = join(target, 'bots');
      mkdirSync(botsDir, {recursive: true});
      const dbPath = join(botsDir, 'bot-bridge.db');
      this.dbPath = dbPath;
      this.db = openHardenedDatabase(dbPath);
      this.ownsDb = true;
    } else {
      this.db = target;
      this.ownsDb = false;
    }
    if (!initializedDbs.has(this.db)) {
      this.initSchema();
      initializedDbs.add(this.db);
    }
  }

  close(): void {
    if (this.ownsDb) {
      closeHardenedDatabase(this.db, {dbPath: this.dbPath});
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bot_items (
        uid TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        number INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        done_means TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'medium',
        snooze_until TEXT,
        ask_json TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL DEFAULT 'user',
        soul_revision TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_bot_items_bot_status
        ON bot_items (bot_id, status, updated_at DESC);

      CREATE TABLE IF NOT EXISTS bot_item_links (
        id TEXT PRIMARY KEY,
        item_uid TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref_id TEXT NOT NULL,
        title TEXT NOT NULL,
        href TEXT NOT NULL DEFAULT '',
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_item_links_item
        ON bot_item_links (item_uid, created_at ASC);

      CREATE TABLE IF NOT EXISTS bot_item_events (
        id TEXT PRIMARY KEY,
        item_uid TEXT NOT NULL,
        actor_kind TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        body TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_item_events_item
        ON bot_item_events (item_uid, created_at ASC);

      CREATE TABLE IF NOT EXISTS bot_work_bindings (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        source TEXT NOT NULL,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        repo_id TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL DEFAULT '',
        branch TEXT NOT NULL DEFAULT '',
        worktree_path TEXT NOT NULL DEFAULT '',
        item_uid TEXT,
        item_number INTEGER,
        soul_revision TEXT NOT NULL DEFAULT '',
        model_label TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'working',
        goal TEXT NOT NULL DEFAULT '',
        current INTEGER NOT NULL DEFAULT 1,
        close_reason TEXT,
        handed_from_bot_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_work_bot_current
        ON bot_work_bindings (bot_id, current, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bot_work_external
        ON bot_work_bindings (source, external_id, current);

      CREATE TABLE IF NOT EXISTS bot_suggestions (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        title TEXT NOT NULL,
        rationale TEXT NOT NULL,
        suggested_goal TEXT NOT NULL,
        kind TEXT NOT NULL,
        item_uid TEXT,
        repo_id TEXT,
        dismissed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bot_chats (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        session_id TEXT NOT NULL,
        thread_id TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        preview TEXT NOT NULL DEFAULT '',
        unread_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
    `);
  }

  private hydrateLinks(itemUid: string): BotItemLink[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM bot_item_links WHERE item_uid=? ORDER BY created_at ASC',
      )
      .all(itemUid) as Record<string, unknown>[];
    return rows.map(r => ({
      id: String(r.id),
      itemUid: String(r.item_uid),
      kind: String(r.kind) as BotItemLinkKind,
      refId: String(r.ref_id),
      title: String(r.title),
      href: r.href ? String(r.href) : undefined,
      metaJson: r.meta_json ? String(r.meta_json) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  private rowToItem(r: Record<string, unknown>): BotItem {
    const uid = String(r.uid);
    return {
      uid,
      botId: String(r.bot_id),
      number: Number(r.number),
      title: String(r.title),
      description: String(r.description ?? ''),
      doneMeans: String(r.done_means ?? ''),
      status: String(r.status) as BotItemStatus,
      priority: String(r.priority ?? 'medium') as BotItemPriority,
      snoozeUntil:
        typeof r.snooze_until === 'string' && r.snooze_until
          ? r.snooze_until
          : null,
      ask: parseJsonObject<BotItemAsk>(r.ask_json),
      tags: parseJsonArray<string>(r.tags_json, []),
      links: this.hydrateLinks(uid),
      createdBy: String(r.created_by ?? 'user'),
      soulRevision: String(r.soul_revision ?? ''),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      closedAt:
        typeof r.closed_at === 'string' && r.closed_at ? r.closed_at : null,
    };
  }

  private rowToBinding(r: Record<string, unknown>): BotWorkBinding {
    return {
      id: String(r.id),
      botId: String(r.bot_id),
      source: String(r.source) as BotWorkBinding['source'],
      externalId: String(r.external_id),
      title: String(r.title),
      repoId: String(r.repo_id ?? ''),
      sessionId: String(r.session_id ?? ''),
      branch: String(r.branch ?? ''),
      worktreePath: String(r.worktree_path ?? ''),
      itemUid: typeof r.item_uid === 'string' && r.item_uid ? r.item_uid : null,
      itemNumber: typeof r.item_number === 'number' ? r.item_number : null,
      soulRevision: String(r.soul_revision ?? ''),
      modelLabel: String(r.model_label ?? ''),
      status: String(r.status ?? 'working'),
      goal: String(r.goal ?? ''),
      current: Number(r.current) === 1,
      closeReason:
        typeof r.close_reason === 'string' && r.close_reason
          ? r.close_reason
          : null,
      handedFromBotId:
        typeof r.handed_from_bot_id === 'string' && r.handed_from_bot_id
          ? r.handed_from_bot_id
          : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private appendEvent(input: {
    readonly itemUid: string;
    readonly actorKind: BotItemEvent['actorKind'];
    readonly actorId: string;
    readonly actorName: string;
    readonly kind: BotItemEvent['kind'];
    readonly body: string;
    readonly meta?: Record<string, unknown>;
  }): BotItemEvent {
    const id = `evt-${randomUUID().slice(0, 12)}`;
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO bot_item_events (id, item_uid, actor_kind, actor_id, actor_name, kind, body, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.itemUid,
        input.actorKind,
        input.actorId,
        input.actorName,
        input.kind,
        input.body,
        JSON.stringify(input.meta ?? {}),
        ts,
      );
    return {
      id,
      itemUid: input.itemUid,
      actorKind: input.actorKind,
      actorId: input.actorId,
      actorName: input.actorName,
      kind: input.kind,
      body: input.body,
      meta: input.meta,
      createdAt: ts,
    };
  }

  listItems(
    botId: string,
    statusFilter?: BotItemStatus | 'active' | 'all',
  ): BotItem[] {
    const rows = this.db
      .prepare('SELECT * FROM bot_items WHERE bot_id=? ORDER BY number DESC')
      .all(botId) as Record<string, unknown>[];
    const items = rows.map(r => this.rowToItem(r));
    if (!statusFilter || statusFilter === 'all') return items;
    if (statusFilter === 'active') {
      return items.filter(i => i.status !== 'done' && i.status !== 'canceled');
    }
    return items.filter(i => i.status === statusFilter);
  }

  getItem(
    botId: string,
    uid: string,
  ): {readonly item: BotItem; readonly events: readonly BotItemEvent[]} {
    const row = this.db
      .prepare('SELECT * FROM bot_items WHERE bot_id=? AND uid=?')
      .get(botId, uid) as Record<string, unknown> | undefined;
    if (!row) {
      throw new ForgeError(
        'NOT_FOUND',
        `Item ${uid} not found for bot ${botId}`,
        404,
      );
    }
    const events = this.listItemEvents(uid);
    return {item: this.rowToItem(row), events};
  }

  listItemEvents(itemUid: string): BotItemEvent[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM bot_item_events WHERE item_uid=? ORDER BY created_at ASC',
      )
      .all(itemUid) as Record<string, unknown>[];
    return rows.map(r => ({
      id: String(r.id),
      itemUid: String(r.item_uid),
      actorKind: String(r.actor_kind) as BotItemEvent['actorKind'],
      actorId: String(r.actor_id),
      actorName: String(r.actor_name),
      kind: String(r.kind) as BotItemEvent['kind'],
      body: String(r.body),
      meta: parseJsonObject<Record<string, unknown>>(r.meta_json) ?? undefined,
      createdAt: String(r.created_at),
    }));
  }

  createItem(input: {
    readonly botId: string;
    readonly title: string;
    readonly description?: string;
    readonly doneMeans?: string;
    readonly status?: BotItemStatus;
    readonly priority?: BotItemPriority;
    readonly ask?: BotItemAsk | null;
    readonly tags?: readonly string[];
    readonly createdBy?: string;
    readonly soulRevision?: string;
  }): BotItem {
    const title = input.title.trim();
    if (!title) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Item title cannot be empty',
        400,
      );
    }
    const uid = `item-${randomUUID().slice(0, 12)}`;
    const maxRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(number), 0) AS max_num FROM bot_items WHERE bot_id=?',
      )
      .get(input.botId) as {max_num?: number} | undefined;
    const number = (maxRow?.max_num ?? 0) + 1;
    const status: BotItemStatus = input.ask
      ? 'needs_you'
      : (input.status ?? 'planned');
    const ts = nowIso();
    const closedAt = status === 'done' || status === 'canceled' ? ts : null;

    this.db
      .prepare(
        `INSERT INTO bot_items (
          uid, bot_id, number, title, description, done_means, status, priority,
          snooze_until, ask_json, tags_json, created_by, soul_revision, created_at, updated_at, closed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        uid,
        input.botId,
        number,
        title,
        input.description?.trim() ?? '',
        input.doneMeans?.trim() ?? '',
        status,
        input.priority ?? 'medium',
        input.ask ? JSON.stringify(input.ask) : null,
        JSON.stringify(input.tags ?? []),
        input.createdBy ?? 'user',
        input.soulRevision ?? '',
        ts,
        ts,
        closedAt,
      );

    this.appendEvent({
      itemUid: uid,
      actorKind: input.createdBy === input.botId ? 'bot' : 'user',
      actorId: input.createdBy ?? 'user',
      actorName: input.createdBy ?? 'User',
      kind: 'created',
      body: input.ask
        ? `Created item #${number}: ${title} — Asking: ${input.ask.question}`
        : `Created item #${number}: ${title}`,
    });

    return this.getItem(input.botId, uid).item;
  }

  setItemStatus(input: {
    readonly botId: string;
    readonly uid: string;
    readonly status: BotItemStatus;
    readonly note?: string;
    readonly ask?: BotItemAsk | null;
    readonly actorId?: string;
    readonly actorName?: string;
    readonly actorKind?: BotItemEvent['actorKind'];
  }): BotItem {
    const existing = this.getItem(input.botId, input.uid).item;
    const ts = nowIso();
    const closedAt =
      input.status === 'done' || input.status === 'canceled' ? ts : null;
    const nextAsk =
      input.ask !== undefined
        ? input.ask
        : input.status !== 'needs_you'
          ? existing.ask
          : existing.ask;

    this.db
      .prepare(
        `UPDATE bot_items
         SET status=?, ask_json=?, updated_at=?, closed_at=?
         WHERE bot_id=? AND uid=?`,
      )
      .run(
        input.status,
        nextAsk ? JSON.stringify(nextAsk) : null,
        ts,
        closedAt,
        input.botId,
        input.uid,
      );

    this.appendEvent({
      itemUid: input.uid,
      actorKind: input.actorKind ?? 'user',
      actorId: input.actorId ?? 'user',
      actorName: input.actorName ?? 'User',
      kind: 'status',
      body: input.note?.trim()
        ? `${existing.status} -> ${input.status}: ${input.note.trim()}`
        : `${existing.status} -> ${input.status}`,
      meta: {from: existing.status, to: input.status},
    });
    return this.getItem(input.botId, input.uid).item;
  }

  commentItem(input: {
    readonly botId: string;
    readonly uid: string;
    readonly body: string;
    readonly actorKind?: BotItemEvent['actorKind'];
    readonly actorId?: string;
    readonly actorName?: string;
  }): {readonly item: BotItem; readonly event: BotItemEvent} {
    this.getItem(input.botId, input.uid);
    const trimmed = input.body.trim();
    if (!trimmed) {
      throw new ForgeError('VALIDATION_ERROR', 'Comment cannot be empty', 400);
    }
    const event = this.appendEvent({
      itemUid: input.uid,
      actorKind: input.actorKind ?? 'user',
      actorId: input.actorId ?? 'user',
      actorName: input.actorName ?? 'User',
      kind: 'commented',
      body: trimmed,
    });
    this.db
      .prepare('UPDATE bot_items SET updated_at=? WHERE bot_id=? AND uid=?')
      .run(nowIso(), input.botId, input.uid);
    return {item: this.getItem(input.botId, input.uid).item, event};
  }

  answerItemQuestion(input: {
    readonly botId: string;
    readonly uid: string;
    readonly answerText: string;
    readonly nextStatus?: BotItemStatus;
    readonly actorName?: string;
  }): BotItem {
    const existing = this.getItem(input.botId, input.uid).item;
    const answer = input.answerText.trim();
    if (!answer) {
      throw new ForgeError('VALIDATION_ERROR', 'Answer cannot be empty', 400);
    }
    const ts = nowIso();
    const updatedAsk: BotItemAsk | null = existing.ask
      ? {
          ...existing.ask,
          answered: true,
          answerText: answer,
          answeredAt: ts,
        }
      : null;
    const nextStatus = input.nextStatus ?? 'working';

    this.db
      .prepare(
        'UPDATE bot_items SET status=?, ask_json=?, snooze_until=NULL, updated_at=?, closed_at=NULL WHERE bot_id=? AND uid=?',
      )
      .run(
        nextStatus,
        updatedAsk ? JSON.stringify(updatedAsk) : null,
        ts,
        input.botId,
        input.uid,
      );

    this.appendEvent({
      itemUid: input.uid,
      actorKind: 'user',
      actorId: 'user',
      actorName: input.actorName ?? 'User',
      kind: 'answered',
      body: answer,
      meta: {question: existing.ask?.question ?? '', nextStatus},
    });
    return this.getItem(input.botId, input.uid).item;
  }

  snoozeItem(input: {
    readonly botId: string;
    readonly uid: string;
    readonly until: string | null;
  }): BotItem {
    this.getItem(input.botId, input.uid);
    const ts = nowIso();
    this.db
      .prepare(
        'UPDATE bot_items SET snooze_until=?, updated_at=? WHERE bot_id=? AND uid=?',
      )
      .run(input.until, ts, input.botId, input.uid);
    this.appendEvent({
      itemUid: input.uid,
      actorKind: 'user',
      actorId: 'user',
      actorName: 'User',
      kind: input.until ? 'snoozed' : 'unsnoozed',
      body: input.until ? `Snoozed until ${input.until}` : 'Cleared snooze',
    });
    return this.getItem(input.botId, input.uid).item;
  }

  linkItem(input: {
    readonly botId: string;
    readonly uid: string;
    readonly kind: BotItemLinkKind;
    readonly refId: string;
    readonly title: string;
    readonly href?: string;
    readonly meta?: Record<string, unknown>;
  }): BotItem {
    this.getItem(input.botId, input.uid);
    const id = `lnk-${randomUUID().slice(0, 12)}`;
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO bot_item_links (id, item_uid, kind, ref_id, title, href, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.uid,
        input.kind,
        input.refId,
        input.title,
        input.href ?? '',
        JSON.stringify(input.meta ?? {}),
        ts,
      );
    this.db
      .prepare('UPDATE bot_items SET updated_at=? WHERE bot_id=? AND uid=?')
      .run(ts, input.botId, input.uid);
    this.appendEvent({
      itemUid: input.uid,
      actorKind: 'system',
      actorId: 'bridge',
      actorName: 'Bridge',
      kind: 'linked',
      body: `Linked ${input.kind}: ${input.title}`,
      meta: {kind: input.kind, refId: input.refId},
    });
    return this.getItem(input.botId, input.uid).item;
  }

  listWorkBindings(botId: string, onlyCurrent = true): BotWorkBinding[] {
    const rows = (
      onlyCurrent
        ? this.db
            .prepare(
              'SELECT * FROM bot_work_bindings WHERE bot_id=? AND current=1 ORDER BY updated_at DESC',
            )
            .all(botId)
        : this.db
            .prepare(
              'SELECT * FROM bot_work_bindings WHERE bot_id=? ORDER BY current DESC, updated_at DESC',
            )
            .all(botId)
    ) as Record<string, unknown>[];
    return rows.map(r => this.rowToBinding(r));
  }

  getOwnerForExternal(
    source: BotWorkBinding['source'],
    externalId: string,
  ): BotWorkBinding | null {
    const row = this.db
      .prepare(
        'SELECT * FROM bot_work_bindings WHERE source=? AND external_id=? AND current=1 ORDER BY updated_at DESC LIMIT 1',
      )
      .get(source, externalId) as Record<string, unknown> | undefined;
    return row ? this.rowToBinding(row) : null;
  }

  async handOverWork(input: {
    readonly bots: BotBridgeBotLookup;
    readonly targetBotId: string;
    readonly source: BotWorkBinding['source'];
    readonly externalId: string;
    readonly title: string;
    readonly repoId?: string;
    readonly sessionId?: string;
    readonly branch?: string;
    readonly worktreePath?: string;
    readonly goal?: string;
    readonly itemUid?: string | null;
    readonly modelLabel?: string;
    readonly hostStore?: BotBridgeStoreHost;
    readonly onNotify?: (kickoffPrompt: string) => Promise<void> | void;
  }): Promise<HandOverThreadResult> {
    const targetBot = input.bots.get(input.targetBotId);
    const activeCountRow = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt FROM bot_work_bindings WHERE bot_id=? AND current=1',
      )
      .get(targetBot.id) as {cnt?: number} | undefined;
    if ((activeCountRow?.cnt ?? 0) >= BOT_HANDED_PAIRED_WORKSPACES_MAX) {
      throw new ForgeError(
        'CONFLICT',
        `Bot ${targetBot.name} already manages ${BOT_HANDED_PAIRED_WORKSPACES_MAX} paired workspaces`,
        409,
      );
    }

    const soulDoc = input.bots.document(targetBot.id, 'SOUL.md');
    const previousBinding = this.getOwnerForExternal(
      input.source,
      input.externalId,
    );
    const previousBotId = previousBinding?.botId ?? null;
    let previousBotName: string | null = null;
    if (previousBotId) {
      try {
        previousBotName = input.bots.get(previousBotId).name;
      } catch {
        previousBotName = previousBotId;
      }
    }

    let previousChiefBotId: string | null = null;
    const hasChiefTable =
      Boolean(input.hostStore) &&
      tableExists(input.hostStore!.db, 'chief_threads');
    if (hasChiefTable && input.source === 'chief_thread') {
      const chiefRow = input
        .hostStore!.db.prepare('SELECT bot_id FROM chief_threads WHERE id=?')
        .get(input.externalId) as {bot_id?: string} | undefined;
      if (chiefRow?.bot_id) {
        previousChiefBotId = String(chiefRow.bot_id);
        previousBotName = previousBotName ?? previousChiefBotId;
      }
    }

    const ts = nowIso();
    let item: BotItem | null = null;
    let createdItemUid: string | null = null;

    if (input.itemUid) {
      item = this.getItem(targetBot.id, input.itemUid).item;
    } else {
      item = this.createItem({
        botId: targetBot.id,
        title: input.title || `Worktree ${input.branch || input.externalId}`,
        description:
          input.goal?.trim() ||
          `Handed work from ${input.source}:${input.externalId}`,
        status: 'working',
        priority: 'medium',
        createdBy: 'user',
        soulRevision: soulDoc.revision,
      });
      createdItemUid = item.uid;
    }

    const bindingId = `work-${randomUUID().slice(0, 12)}`;
    const linkKind: BotItemLinkKind =
      input.source === 'session'
        ? 'session'
        : input.worktreePath
          ? 'worktree'
          : 'thread';

    this.db.exec('BEGIN');
    try {
      if (previousBinding) {
        this.db
          .prepare(
            "UPDATE bot_work_bindings SET current=0, close_reason='handed_over', updated_at=? WHERE id=?",
          )
          .run(ts, previousBinding.id);
      }
      this.db
        .prepare(
          `INSERT INTO bot_work_bindings (
            id, bot_id, source, external_id, title, repo_id, session_id, branch,
            worktree_path, item_uid, item_number, soul_revision, model_label,
            status, goal, current, close_reason, handed_from_bot_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'working', ?, 1, NULL, ?, ?, ?)`,
        )
        .run(
          bindingId,
          targetBot.id,
          input.source,
          input.externalId,
          input.title,
          input.repoId ?? '',
          input.sessionId ?? '',
          input.branch ?? '',
          input.worktreePath ?? '',
          item.uid,
          item.number,
          soulDoc.revision,
          input.modelLabel ?? (targetBot.model || targetBot.primaryCli),
          input.goal?.trim() ?? '',
          previousBotId ?? previousChiefBotId,
          ts,
          ts,
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    if (
      hasChiefTable &&
      input.source === 'chief_thread' &&
      previousChiefBotId !== null
    ) {
      input
        .hostStore!.db.prepare(
          'UPDATE chief_threads SET bot_id=?, provider_session_id=CASE WHEN bot_id=? THEN provider_session_id ELSE NULL END, updated_at=? WHERE id=?',
        )
        .run(targetBot.id, targetBot.id, ts, input.externalId);
    }

    this.linkItem({
      botId: targetBot.id,
      uid: item.uid,
      kind: linkKind,
      refId: input.externalId,
      title: input.title,
      meta: {
        branch: input.branch ?? '',
        worktreePath: input.worktreePath ?? '',
        source: input.source,
      },
    });
    this.appendEvent({
      itemUid: item.uid,
      actorKind: 'user',
      actorId: 'user',
      actorName: 'User',
      kind: 'handed_over',
      body: previousBotName
        ? `Handed from ${previousBotName} to ${targetBot.name}`
        : `Handed to ${targetBot.name}`,
      meta: {
        externalId: input.externalId,
        source: input.source,
        soulRevision: soulDoc.revision,
      },
    });

    const kickoffPrompt = buildBotTakeOverKickoff({
      targetBotName: targetBot.name,
      previousBotName,
      title: input.title,
      branch: input.branch ?? '',
      worktreePath: input.worktreePath ?? '',
      goal: input.goal ?? '',
      soulRevision: soulDoc.revision,
      itemNumber: item.number,
    });

    let notified = false;
    if (input.onNotify) {
      try {
        await input.onNotify(kickoffPrompt);
        notified = true;
      } catch (notifyErr) {
        // Atomic rollback of handover when destination delivery fails
        this.db.exec('BEGIN');
        try {
          this.db
            .prepare('DELETE FROM bot_work_bindings WHERE id=?')
            .run(bindingId);
          if (previousBinding) {
            this.db
              .prepare(
                'UPDATE bot_work_bindings SET current=1, close_reason=NULL, updated_at=? WHERE id=?',
              )
              .run(nowIso(), previousBinding.id);
          }
          if (createdItemUid) {
            this.db
              .prepare('DELETE FROM bot_item_links WHERE item_uid=?')
              .run(createdItemUid);
            this.db
              .prepare('DELETE FROM bot_item_events WHERE item_uid=?')
              .run(createdItemUid);
            this.db
              .prepare('DELETE FROM bot_items WHERE uid=?')
              .run(createdItemUid);
          }
          this.db.exec('COMMIT');
        } catch {
          this.db.exec('ROLLBACK');
        }
        if (
          hasChiefTable &&
          input.source === 'chief_thread' &&
          previousChiefBotId !== null
        ) {
          input
            .hostStore!.db.prepare(
              'UPDATE chief_threads SET bot_id=?, provider_session_id=NULL WHERE id=?',
            )
            .run(previousChiefBotId, input.externalId);
        }
        throw notifyErr;
      }
    }

    const bindingRow = this.db
      .prepare('SELECT * FROM bot_work_bindings WHERE id=?')
      .get(bindingId) as Record<string, unknown>;
    return {
      binding: this.rowToBinding(bindingRow),
      previousBotId: previousBotId ?? previousChiefBotId,
      newBotId: targetBot.id,
      item: this.getItem(targetBot.id, item.uid).item,
      kickoffPrompt,
      notified,
    };
  }

  dispatchThreadFromBot(input: {
    readonly bots: BotBridgeBotLookup;
    readonly botId: string;
    readonly title: string;
    readonly goal: string;
    readonly repoId?: string;
    readonly sessionId?: string;
    readonly itemUid?: string | null;
    readonly threadKind?:
      'bot_task' | 'conversation' | 'research' | 'engineering';
    readonly hostStore?: BotBridgeStoreHost;
  }): {
    readonly threadId: string;
    readonly binding: BotWorkBinding;
    readonly item: BotItem | null;
  } {
    const bot = input.bots.get(input.botId);
    const title = input.title.trim() || `${bot.name} Task`;
    const goal = input.goal.trim();
    if (!goal) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Thread goal cannot be empty',
        400,
      );
    }

    const soulDoc = input.bots.document(bot.id, 'SOUL.md');
    const threadId = `chief-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const ts = nowIso();
    const modelLabel = botModelLabel(bot);

    let sessionId = input.sessionId ?? '';
    if (input.hostStore && tableExists(input.hostStore.db, 'chief_threads')) {
      if (!sessionId && tableExists(input.hostStore.db, 'v4_master_sessions')) {
        const sRow = input.hostStore.db
          .prepare(
            "SELECT id FROM v4_master_sessions WHERE session_kind='workspace' ORDER BY updated_at DESC LIMIT 1",
          )
          .get() as {id?: string} | undefined;
        const anyRow =
          sRow ??
          (input.hostStore.db
            .prepare(
              'SELECT id FROM v4_master_sessions ORDER BY updated_at DESC LIMIT 1',
            )
            .get() as {id?: string} | undefined);
        sessionId = anyRow?.id ?? '';
      }
      if (sessionId) {
        input.hostStore.db
          .prepare(
            `INSERT OR IGNORE INTO chief_threads (
              id, session_id, repo_id, source_session_id, source_post_id, channel_id,
              bot_id, thread_kind, slot, model_label, last_summary, title, goal,
              mode, priority, status, branch, worktree_path, scope_json, updated_at, created_at
            ) VALUES (?, ?, ?, ?, '', '', ?, ?, '', ?, ?, ?, ?, 'single_worker', 'medium', 'ready', '', '', '[]', ?, ?)`,
          )
          .run(
            threadId,
            sessionId,
            input.repoId ?? '',
            sessionId,
            bot.id,
            input.threadKind ?? 'bot_task',
            modelLabel,
            goal.slice(0, 240),
            title,
            goal,
            ts,
            ts,
          );
      }
    }

    let item: BotItem | null = null;
    if (input.itemUid) {
      this.getItem(bot.id, input.itemUid);
      item = this.linkItem({
        botId: bot.id,
        uid: input.itemUid,
        kind: 'thread',
        refId: threadId,
        title,
        meta: {soulRevision: soulDoc.revision, goal},
      });
    } else {
      item = this.createItem({
        botId: bot.id,
        title,
        description: goal,
        status: 'working',
        priority: 'medium',
        createdBy: bot.id,
        soulRevision: soulDoc.revision,
      });
      this.linkItem({
        botId: bot.id,
        uid: item.uid,
        kind: 'thread',
        refId: threadId,
        title,
        meta: {soulRevision: soulDoc.revision},
      });
      item = this.getItem(bot.id, item.uid).item;
    }

    const bindingId = `work-${randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        `INSERT INTO bot_work_bindings (
          id, bot_id, source, external_id, title, repo_id, session_id, branch,
          worktree_path, item_uid, item_number, soul_revision, model_label,
          status, goal, current, close_reason, handed_from_bot_id, created_at, updated_at
        ) VALUES (?, ?, 'chief_thread', ?, ?, ?, ?, '', '', ?, ?, ?, ?, 'running', ?, 1, NULL, NULL, ?, ?)`,
      )
      .run(
        bindingId,
        bot.id,
        threadId,
        title,
        input.repoId ?? '',
        sessionId,
        item.uid,
        item.number,
        soulDoc.revision,
        modelLabel,
        goal,
        ts,
        ts,
      );

    const row = this.db
      .prepare('SELECT * FROM bot_work_bindings WHERE id=?')
      .get(bindingId) as Record<string, unknown>;
    return {
      threadId,
      binding: this.rowToBinding(row),
      item,
    };
  }

  addSuggestion(input: {
    readonly botId: string;
    readonly title: string;
    readonly rationale: string;
    readonly suggestedGoal: string;
    readonly kind?: BotUpNextSuggestion['kind'];
    readonly itemUid?: string | null;
    readonly repoId?: string | null;
  }): BotUpNextSuggestion {
    const id = `sug-${randomUUID().slice(0, 10)}`;
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO bot_suggestions (id, bot_id, title, rationale, suggested_goal, kind, item_uid, repo_id, dismissed, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        id,
        input.botId,
        input.title.trim(),
        input.rationale.trim(),
        input.suggestedGoal.trim(),
        input.kind ?? 'dispatch',
        input.itemUid ?? null,
        input.repoId ?? null,
        ts,
      );
    return {
      id,
      botId: input.botId,
      title: input.title.trim(),
      rationale: input.rationale.trim(),
      suggestedGoal: input.suggestedGoal.trim(),
      kind: input.kind ?? 'dispatch',
      itemUid: input.itemUid ?? null,
      repoId: input.repoId ?? null,
      dismissed: false,
      createdAt: ts,
    };
  }

  dismissSuggestion(botId: string, suggestionId: string): void {
    this.db
      .prepare('UPDATE bot_suggestions SET dismissed=1 WHERE bot_id=? AND id=?')
      .run(botId, suggestionId);
  }

  recordChat(input: {
    readonly botId: string;
    readonly id?: string;
    readonly title: string;
    readonly kind: BotChatSummary['kind'];
    readonly sessionId: string;
    readonly threadId?: string;
    readonly status?: string;
    readonly preview?: string;
    readonly unreadCount?: number;
  }): BotChatSummary {
    const id = input.id ?? `chat-${randomUUID().slice(0, 10)}`;
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO bot_chats (id, bot_id, title, kind, session_id, thread_id, status, preview, unread_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.botId,
        input.title,
        input.kind,
        input.sessionId,
        input.threadId ?? null,
        input.status ?? 'idle',
        input.preview ?? '',
        input.unreadCount ?? 0,
        ts,
      );
    return {
      id,
      title: input.title,
      kind: input.kind,
      sessionId: input.sessionId,
      threadId: input.threadId,
      status: input.status ?? 'idle',
      preview: input.preview ?? '',
      unreadCount: input.unreadCount ?? 0,
      updatedAt: ts,
    };
  }

  listChats(
    botId: string,
    botName: string,
    botCreatedAt: string,
  ): BotChatSummary[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM bot_chats WHERE bot_id=? ORDER BY updated_at DESC',
      )
      .all(botId) as Record<string, unknown>[];
    const items: BotChatSummary[] = rows.map(r => ({
      id: String(r.id),
      title: String(r.title),
      kind: String(r.kind) as BotChatSummary['kind'],
      sessionId: String(r.session_id),
      threadId:
        typeof r.thread_id === 'string' && r.thread_id
          ? r.thread_id
          : undefined,
      status: String(r.status),
      preview: String(r.preview ?? ''),
      unreadCount: Number(r.unread_count ?? 0),
      updatedAt: String(r.updated_at),
    }));
    if (!items.some(c => c.kind === 'home')) {
      const room = tableExists(this.db, 'bot_groups')
        ? this.db
            .prepare(
              'SELECT record_json, created_at FROM bot_groups WHERE id=?',
            )
            .get(botHomeRoomId(botId))
        : undefined;
      const latest = parseJsonObject<{latest?: BotGroupLatest}>(
        room?.record_json,
      )?.latest;
      items.unshift({
        id: botHomeRoomId(botId),
        title: `${botName} Home Chat`,
        kind: 'home',
        sessionId:
          botId === 'chief-supervisor'
            ? BOT_INBOX_SESSION_ID
            : botHomeSessionId(botId),
        status: 'ready',
        preview: latest?.preview ?? '',
        unreadCount: 0,
        updatedAt:
          latest?.createdAt ?? String(room?.created_at ?? botCreatedAt),
      });
    }
    return items;
  }

  buildBotActivitySnapshot(input: {
    readonly bots: BotBridgeBotLookup;
    readonly botId: string;
    readonly hostStore?: BotBridgeStoreHost;
    readonly pendingProposal?: BotSoulProposal | null;
  }): BotActivitySnapshot {
    const bot = input.bots.get(input.botId);
    const soulDoc = input.bots.document(bot.id, 'SOUL.md');
    const identityDoc = input.bots.document(bot.id, 'IDENTITY.md');
    const agentsDoc = input.bots.document(bot.id, 'AGENTS.md');

    const items = this.listItems(bot.id, 'all');
    const bindings = this.listWorkBindings(bot.id, false);
    const currentWorkers = bindings.filter(b => b.current);

    const seenThreadIds = new Set<string>();
    const activeThreads: BotBridgeThreadSummary[] = [];
    const completedThreads: BotBridgeThreadSummary[] = [];

    if (input.hostStore && tableExists(input.hostStore.db, 'chief_threads')) {
      const rows = input.hostStore.db
        .prepare(
          'SELECT * FROM chief_threads WHERE bot_id=? ORDER BY updated_at DESC',
        )
        .all(bot.id) as Record<string, unknown>[];
      for (const r of rows) {
        const tid = String(r.id);
        seenThreadIds.add(tid);
        const bound = currentWorkers.find(w => w.externalId === tid);
        const repoId = String(r.repo_id ?? '');
        const repo = repoId ? input.hostStore.getRepository?.(repoId) : null;
        const st = String(r.status ?? 'ready');
        const summary: BotBridgeThreadSummary = {
          id: tid,
          source: 'chief',
          botId: bot.id,
          sessionId: String(r.session_id ?? ''),
          repoId,
          repoLabel:
            repo?.name ||
            (r.worktree_path ? basename(String(r.worktree_path)) : bot.name),
          title: String(r.title ?? tid),
          goal: String(r.goal ?? ''),
          status: st,
          mode: typeof r.mode === 'string' ? r.mode : null,
          branch: typeof r.branch === 'string' && r.branch ? r.branch : null,
          worktreePath: String(r.worktree_path ?? ''),
          terminalId:
            typeof r.terminal_id === 'string' && r.terminal_id
              ? r.terminal_id
              : null,
          modelLabel: String(r.model_label ?? (bot.model || bot.primaryCli)),
          lastSummary: String(r.last_summary ?? ''),
          itemUid: bound?.itemUid ?? null,
          itemNumber: bound?.itemNumber ?? null,
          soulRevision: bound?.soulRevision || soulDoc.revision,
          activeWorkers: null,
          contextBudgetPct: null,
          updatedAt: String(r.updated_at ?? nowIso()),
        };
        if (st === 'done' || st === 'failed' || st === 'canceled') {
          completedThreads.push(summary);
        } else {
          activeThreads.push(summary);
        }
      }
    }

    for (const w of bindings) {
      if (seenThreadIds.has(w.externalId)) continue;
      const summary: BotBridgeThreadSummary = {
        id: w.externalId,
        source:
          w.source === 'swarm_thread'
            ? 'swarm'
            : w.source === 'session'
              ? 'session'
              : 'work_binding',
        botId: bot.id,
        sessionId: w.sessionId,
        repoId: w.repoId,
        repoLabel: w.worktreePath
          ? basename(w.worktreePath)
          : w.repoId || bot.name,
        title: w.title,
        goal: w.goal,
        status: w.current ? w.status : (w.closeReason ?? 'done'),
        mode: w.source,
        branch: w.branch || null,
        worktreePath: w.worktreePath,
        terminalId: null,
        modelLabel: w.modelLabel,
        lastSummary: w.goal.slice(0, 140),
        itemUid: w.itemUid,
        itemNumber: w.itemNumber,
        soulRevision: w.soulRevision || soulDoc.revision,
        activeWorkers: null,
        contextBudgetPct: null,
        updatedAt: w.updatedAt,
      };
      if (w.current && w.status !== 'done' && w.status !== 'canceled') {
        activeThreads.push(summary);
      } else {
        completedThreads.push(summary);
      }
    }

    const sugRows = this.db
      .prepare(
        'SELECT * FROM bot_suggestions WHERE bot_id=? AND dismissed=0 ORDER BY created_at DESC',
      )
      .all(bot.id) as Record<string, unknown>[];
    const suggestions: BotUpNextSuggestion[] = sugRows.map(r => ({
      id: String(r.id),
      botId: String(r.bot_id),
      title: String(r.title),
      rationale: String(r.rationale),
      suggestedGoal: String(r.suggested_goal),
      kind: String(r.kind) as BotUpNextSuggestion['kind'],
      itemUid: typeof r.item_uid === 'string' && r.item_uid ? r.item_uid : null,
      repoId: typeof r.repo_id === 'string' && r.repo_id ? r.repo_id : null,
      dismissed: Number(r.dismissed) === 1,
      createdAt: String(r.created_at),
    }));

    const needsYouCount = items.filter(i => i.status === 'needs_you').length;
    const inProgressCount = items.filter(
      i => i.status === 'working' || i.status === 'waiting',
    ).length;
    const completedCount = items.filter(i => i.status === 'done').length;

    const chats = this.listChats(bot.id, bot.name, bot.createdAt);
    for (const t of activeThreads.slice(0, 8)) {
      if (!chats.some(c => c.threadId === t.id)) {
        chats.push({
          id: `thread-chat-${t.id}`,
          title: t.title,
          kind: 'worker',
          sessionId: t.sessionId || 'bot-inbox',
          threadId: t.id,
          status: t.status,
          preview: t.lastSummary || t.goal.slice(0, 100),
          unreadCount: 0,
          updatedAt: t.updatedAt,
        });
      }
    }

    const runningActive = activeThreads.some(
      t =>
        t.status === 'running' ||
        t.status === 'starting' ||
        t.status === 'working',
    );
    const runtimeStatus: BotActivitySnapshot['runtimeStatus'] =
      bot.status === 'paused'
        ? 'paused'
        : runningActive || inProgressCount > 0
          ? 'working'
          : needsYouCount > 0
            ? 'waiting'
            : 'idle';

    const statusReason =
      runtimeStatus === 'paused'
        ? 'Paused'
        : runtimeStatus === 'working'
          ? `${activeThreads.length || inProgressCount} active`
          : runtimeStatus === 'waiting'
            ? `${needsYouCount} needs you`
            : 'Ready';

    return {
      botId: bot.id,
      runtimeStatus,
      statusReason,
      nextRunAt: bot.lookAround?.enabled
        ? (bot.lookAround.nextRunAt ?? null)
        : null,
      workers: currentWorkers,
      activeThreads,
      completedThreads,
      chats,
      items,
      needsYouCount,
      inProgressCount,
      completedCount,
      suggestions,
      pendingSoulProposal:
        input.pendingProposal ??
        input.bots.pendingSoulProposal?.(bot.id) ??
        null,
      activeSoulRevision: soulDoc.revision,
      identityRevision: identityDoc.revision,
      agentsRevision: agentsDoc.revision,
    };
  }

  countsByBot(): Map<
    string,
    {
      readonly items: number;
      readonly needsYou: number;
      readonly activeWork: number;
    }
  > {
    const itemRows = this.db
      .prepare(
        `SELECT bot_id,
                COUNT(*) AS total,
                SUM(CASE WHEN status='needs_you' THEN 1 ELSE 0 END) AS needs_you
         FROM bot_items
         WHERE status NOT IN ('done', 'canceled')
         GROUP BY bot_id`,
      )
      .all() as {bot_id: string; total: number; needs_you: number}[];
    const workRows = this.db
      .prepare(
        'SELECT bot_id, COUNT(*) AS active_work FROM bot_work_bindings WHERE current=1 GROUP BY bot_id',
      )
      .all() as {bot_id: string; active_work: number}[];

    const map = new Map<
      string,
      {items: number; needsYou: number; activeWork: number}
    >();
    for (const r of itemRows) {
      map.set(r.bot_id, {
        items: Number(r.total ?? 0),
        needsYou: Number(r.needs_you ?? 0),
        activeWork: 0,
      });
    }
    for (const w of workRows) {
      const prev = map.get(w.bot_id) ?? {items: 0, needsYou: 0, activeWork: 0};
      map.set(w.bot_id, {...prev, activeWork: Number(w.active_work ?? 0)});
    }
    return map;
  }
}
