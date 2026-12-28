import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {NativeUsageRow} from '../../shared/quality-acceptance.ts';
import {directoryIdentity} from '../persistence/project-identity.ts';
import {sha256Canonical, sha256Text} from '../core/canonical-json.ts';
import type {LocalCliInvokeResult} from './local-cli-discovery.ts';
import {suppliedEngineeringSkill} from '../bots/engineering-brief.ts';

interface Source {
  role: string;
  session: string;
  operation: string;
  workspace?: string;
  thread?: string;
}
interface Meter {
  db: DatabaseSync;
  source: Source;
  project: string;
  running?: string;
}
const scopes = new AsyncLocalStorage<Meter>();
const liveReservations = new Set<string>();

function installation(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS native_attempts(
 id TEXT PRIMARY KEY,project TEXT NOT NULL,session TEXT NOT NULL,operation TEXT NOT NULL,thread TEXT,
 role TEXT NOT NULL,cli TEXT NOT NULL,model TEXT,attested TEXT,session_hash TEXT,
 started INTEGER NOT NULL,duration INTEGER,ok INTEGER,retries INTEGER,tools INTEGER,
 input INTEGER,cache INTEGER,output INTEGER,reasoning INTEGER,responses INTEGER,billing_usd REAL,prompt_audit TEXT);
 CREATE INDEX IF NOT EXISTS native_attempt_project ON native_attempts(project,started);`);
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('native_attempts') WHERE name='prompt_audit'",
      )
      .get()
  )
    db.exec('ALTER TABLE native_attempts ADD COLUMN prompt_audit TEXT');
}

export function recordNativeInput(
  system: string | undefined,
  prompt: string,
  transport?: {pid: number | undefined; toolFree: boolean},
) {
  const meter = scopes.getStore();
  if (!meter?.running) return;
  const parts = {system: system?.trim() ?? '', prompt};
  const skills = Object.entries(parts).flatMap(([part, input]) => {
    const skill = suppliedEngineeringSkill(input);
    return skill
      ? [
          {
            part,
            name: skill.name,
            bytes: Buffer.byteLength(skill.text),
            digest: sha256Text(skill.text),
            truncated: skill.truncated,
          },
        ]
      : [];
  });
  const audit = {
    skills,
    ...transport,
    systemBytes: Buffer.byteLength(parts.system),
    promptBytes: Buffer.byteLength(prompt),
    promptHash: sha256Text(prompt),
  };
  meter.db
    .prepare(
      'UPDATE native_attempts SET prompt_audit=? WHERE id=? AND ok IS NULL',
    )
    .run(JSON.stringify(audit), meter.running);
}

export function projectId(workspace: string) {
  const id = directoryIdentity(workspace);
  if (id) return sha256Canonical([id.root, id.birth, id.directoryId]);
}
export function nativeScope<T>(db: DatabaseSync, source: Source, run: () => T) {
  const inherited = scopes.getStore();
  const project =
    (source.workspace && projectId(source.workspace)) ||
    (inherited?.db === db && inherited.source.session === source.session
      ? inherited.project
      : sha256Text('session/' + source.session));
  return scopes.run({db, source, project}, run);
}
function ceiling(name: string, fallback: number) {
  const value = process.env[name];
  if (!value) return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0)
    throw Error('Invalid resource setting ' + name);
  return n;
}
export function resourceLimit() {
  return {
    attempts: ceiling('HARNESSLESS_PROJECT_MODEL_ATTEMPTS', 512),
    tokens: ceiling('HARNESSLESS_PROJECT_MODEL_TOKENS', 0),
  };
}

export async function nativeAttempt(
  cli: string,
  model: string | undefined,
  run: () => Promise<LocalCliInvokeResult>,
): Promise<LocalCliInvokeResult> {
  const current = scopes.getStore();
  if (!current || current.running) return run();
  const {db, source, project} = current;
  installation(db);
  const {attempts, tokens} = resourceLimit();
  const id = randomUUID();
  const start = Date.now();
  const reserved = db
    .prepare(
      `INSERT INTO native_attempts (id,project,session,operation,thread,role,cli,model,started)
 SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM native_attempts WHERE project=?)<?
 AND (?=0 OR (NOT EXISTS(SELECT 1 FROM native_attempts WHERE project=? AND (input IS NULL OR output IS NULL)
 AND (ok IS NOT NULL OR id NOT IN (SELECT value FROM json_each(?)))) AND
 (SELECT coalesce(sum(input+output),0) FROM native_attempts WHERE project=?)<?))`,
    )
    .run(
      id,
      project,
      source.session,
      source.operation,
      source.thread ?? null,
      source.role,
      cli,
      model ?? null,
      start,
      project,
      attempts,
      tokens,
      project,
      tokens ? JSON.stringify([...liveReservations]) : '[]',
      project,
      tokens,
    );
  if (!reserved.changes)
    throw Error(
      'PROJECT_MODEL_LIMIT: 项目原生调用预算耗尽或用量无法核验，保留已生成的候选和回执。',
    );
  let r: LocalCliInvokeResult | undefined;
  liveReservations.add(id);
  try {
    return (r = await scopes.run({...current, running: id}, run));
  } finally {
    liveReservations.delete(id);
    const pi = r?.usage;
    const values = r?.measured;
    const piInput =
      pi && pi.input !== null && pi.cacheRead !== null && pi.cacheWrite !== null
        ? pi.input + pi.cacheRead + pi.cacheWrite
        : null;
    db.prepare(
      'UPDATE native_attempts SET duration=?,ok=?,attested=?,session_hash=?,retries=?,tools=?,input=?,cache=?,output=?,reasoning=?,responses=? WHERE id=? AND ok IS NULL',
    ).run(
      Date.now() - start,
      Number(!!r?.ok),
      r?.attestedModel ?? null,
      r?.isolatedSessionHash ||
        (r?.providerSessionId ? sha256Text(r.providerSessionId) : null),
      values?.retries ?? null,
      r?.toolTraces?.length ?? null,
      values?.inputTokens ?? piInput,
      values?.cacheReadTokens ?? pi?.cacheRead ?? null,
      values?.outputTokens ?? pi?.output ?? null,
      values?.reasoningTokens ?? null,
      values?.responses ?? null,
      id,
    );
  }
}
export function nativeUsage(
  db: DatabaseSync,
  workspace: string,
): NativeUsageRow[] {
  const project = projectId(workspace);
  if (
    !project ||
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='native_attempts'")
      .get()
  )
    return [];
  return db
    .prepare(
      `SELECT role,cli,coalesce(attested,model) model, count(attested) attested, count(*) attempts,count(*)-count(ok) unsettled,
 count(CASE WHEN ok=0 THEN 1 END) failed,sum(duration) milliseconds, sum(responses) observedResponses,sum(retries) providerRetries,
 count(input) withInput, count(output) withOutput,count(cache) withCache, sum(input) inputTokens,sum(cache) cachedTokens,sum(output) outputTokens,
 count(reasoning) withReasoning, sum(reasoning) reasoningTokens,
 CASE WHEN count(billing_usd)=count(*) THEN sum(billing_usd) END costUSD FROM native_attempts WHERE project=? GROUP BY role,cli,coalesce(attested,model) ORDER BY min(started)`,
    )
    .all(project) as unknown as NativeUsageRow[];
}

type Counters = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  reasoningTokens?: number;
};
export class CodexUsage {
  private previous?: Counters;
  private fresh = true;
  private frames = 0;
  private last?: Counters;

  begin(resumed: boolean) {
    if (this.fresh && !resumed)
      this.previous = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
      };
    this.fresh = false;
    this.last = undefined;
    this.frames = 0;
  }
  observe(current: Counters) {
    const prior = this.last ?? this.previous;
    if (
      current.outputTokens !== undefined &&
      current.inputTokens !== undefined &&
      (!prior ||
        current.inputTokens !== (prior.inputTokens ?? -1) ||
        current.outputTokens !== (prior.outputTokens ?? -1))
    )
      this.frames++;
    this.last = current;
  }
  finish() {
    const before = this.previous,
      after = this.last;
    const delta = (key: keyof Counters) => {
      const a = before?.[key],
        b = after?.[key];
      return a !== undefined &&
        b !== undefined &&
        Number.isSafeInteger(b) &&
        b >= a
        ? b - a
        : undefined;
    };
    this.previous = after;
    return {
      responses: this.frames || undefined,
      inputTokens: delta('inputTokens'),
      outputTokens: delta('outputTokens'),
      cacheReadTokens: delta('cacheReadTokens'),
      reasoningTokens: delta('reasoningTokens'),
    };
  }
  invalidate() {
    this.fresh = false;
    this.previous = undefined;
  }
}
