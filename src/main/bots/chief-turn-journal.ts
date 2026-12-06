import {createHash} from 'node:crypto';
import type {BenchmarkModelEvidence} from '../providers/benchmark-model-lock.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {
  ConversationPlanItem,
  ConversationActivity,
} from '../../shared/v4-types.ts';

export const chiefTextHash = (text: string) =>
  createHash('sha256').update(text).digest('hex');
export interface ChiefObservation {
  target?: string;
  displayOutput?: string;
  references?: readonly Record<string, string>[];
  tool: string;
  callId?: string;
  ok: boolean;
  result: string;
}
export interface ChiefDecisionReceipt {
  step: number;
  outputHash: string;
  action: 'protocol' | 'tool' | 'parallel' | 'final';
  tool?: string;
  callId?: string;
  argumentHash?: string;
  members?: {tool: string; callId: string; argumentHash: string}[];
}
export interface PendingChiefCall {
  tool: string;
  args: Record<string, unknown>;
  authorization?: string;
  callId: string;
  step: number;
}
export interface ChiefProgress {
  activity?: ConversationActivity[];
  planItems?: readonly ConversationPlanItem[];
  sourceHash: string;
  steps: number;
  boundaries: {throughStep: number; completedTools: number}[];
  elapsed: number;
  errors: number;
  consecutiveErrors: number;
  observations: ChiefObservation[];
  decisions: ChiefDecisionReceipt[];
  pending: PendingChiefCall | null;
  pendingBatch?: PendingChiefCall[];
  answer: {modelLabel: string; content: string; summary?: string} | null;
  stopped: string | null;
}

export class ChiefTurnJournal {
  private readonly store: ForgeStore;
  constructor(store: ForgeStore) {
    this.store = store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS v4_chief_turn_progress (
      post_id TEXT PRIMARY KEY REFERENCES v4_collab_posts(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL, channel_id TEXT NOT NULL,
      progress_json TEXT NOT NULL, reply_id TEXT, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS v4_chief_model_receipts(id TEXT PRIMARY KEY,post_id TEXT NOT NULL REFERENCES v4_collab_posts(id) ON DELETE CASCADE,receipt_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_chief_model_source ON v4_chief_model_receipts(post_id)`);
  }
  attest(receipt: BenchmarkModelEvidence) {
    if (!receipt.chiefSource || !receipt.receiptId)
      throw Error('模型回执缺少源帖。');
    this.store.db
      .prepare(
        'INSERT INTO v4_chief_model_receipts(id,post_id,receipt_json) VALUES (?,?,?)',
      )
      .run(
        receipt.receiptId,
        receipt.chiefSource.postId,
        JSON.stringify(receipt),
      );
  }
  open(
    postId: string,
    sessionId: string,
    channelId: string,
    sourceText: string,
  ): ChiefProgress {
    const source = this.store.db
      .prepare(
        "SELECT content FROM v4_collab_posts WHERE id=? AND session_id=? AND channel_id=? AND author_kind='human'",
      )
      .get(postId, sessionId, channelId);
    if (source?.content !== sourceText)
      throw Error('源帖内容与实际保存的人类消息不匹配。');
    const sourceHash = chiefTextHash(sourceText);
    const row = this.store.db
      .prepare(
        'SELECT progress_json,session_id,channel_id FROM v4_chief_turn_progress WHERE post_id=?',
      )
      .get(postId);
    if (row) {
      if (row.session_id !== sessionId || row.channel_id !== channelId)
        throw Error('总管续跑源帖与当前会话不匹配。');
      const state = {
        boundaries: [],
        sourceHash,
        ...JSON.parse(String(row.progress_json)),
      } as ChiefProgress;
      if (state.sourceHash !== sourceHash)
        throw Error('源帖已变更，不能重放旧授权。');
      return state;
    }
    const state: ChiefProgress = {
      sourceHash,
      steps: 0,
      boundaries: [],
      elapsed: 0,
      errors: 0,
      consecutiveErrors: 0,
      observations: [],
      decisions: [],
      pending: null,
      answer: null,
      stopped: null,
    };
    this.store.db
      .prepare(
        'INSERT INTO v4_chief_turn_progress (post_id,session_id,channel_id,progress_json,updated_at) VALUES (?,?,?,?,?)',
      )
      .run(
        postId,
        sessionId,
        channelId,
        JSON.stringify(state),
        new Date().toISOString(),
      );
    return state;
  }
  save(postId: string, state: ChiefProgress) {
    this.store.db
      .prepare(
        'UPDATE v4_chief_turn_progress SET progress_json=?,updated_at=? WHERE post_id=?',
      )
      .run(JSON.stringify(state), new Date().toISOString(), postId);
  }
  bindReply(postId: string, replyId: string) {
    const row = this.store.db
      .prepare(
        'UPDATE v4_chief_turn_progress SET reply_id=? WHERE post_id=? AND (reply_id IS NULL OR reply_id=?)',
      )
      .run(replyId, postId, replyId);
    if (!row.changes) throw Error('已保存的总管回复与本次投递不一致。');
  }
  replyId(postId: string) {
    return this.store.db
      .prepare('SELECT reply_id FROM v4_chief_turn_progress WHERE post_id=?')
      .get(postId)?.reply_id;
  }
  reopenForRetry(postId: string) {
    const row = this.store.db
      .prepare(
        'SELECT progress_json FROM v4_chief_turn_progress WHERE post_id=?',
      )
      .get(postId) as {progress_json?: string} | undefined;
    if (!row?.progress_json) return;
    try {
      const parsed = JSON.parse(String(row.progress_json)) as Record<
        string,
        unknown
      >;
      parsed.stopped = null;
      parsed.answer = null;
      this.store.db
        .prepare(
          'UPDATE v4_chief_turn_progress SET reply_id=NULL, progress_json=?, updated_at=? WHERE post_id=?',
        )
        .run(JSON.stringify(parsed), new Date().toISOString(), postId);
    } catch {
      this.store.db
        .prepare(
          'UPDATE v4_chief_turn_progress SET reply_id=NULL, updated_at=? WHERE post_id=?',
        )
        .run(new Date().toISOString(), postId);
    }
  }
  latestIncompletePlan(
    sessionId: string,
    channelId: string,
    excludePostId?: string,
  ): readonly ConversationPlanItem[] | undefined {
    const rows = this.store.db
      .prepare(
        `SELECT post_id, progress_json
         FROM v4_chief_turn_progress
         WHERE session_id = ? AND channel_id = ?
         ORDER BY updated_at DESC, rowid DESC
         LIMIT 6`,
      )
      .all(sessionId, channelId) as Array<{
      post_id?: string;
      progress_json?: string;
    }>;
    for (const row of rows) {
      if (excludePostId && row.post_id === excludePostId) continue;
      if (!row.progress_json) continue;
      try {
        const prog = JSON.parse(
          String(row.progress_json),
        ) as Partial<ChiefProgress>;
        if (!Array.isArray(prog.planItems) || prog.planItems.length === 0)
          continue;
        return prog.planItems.some(item => item.status !== 'completed')
          ? prog.planItems
          : undefined;
      } catch {
        // Ignore malformed progress row.
      }
    }
    return undefined;
  }
}
