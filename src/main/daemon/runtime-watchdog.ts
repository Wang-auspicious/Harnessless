import {
  hasExecutionReceipt,
  type ReviewReceipt,
  type ExecutionIdentity,
} from '../verification/independent-review.ts';
import {generateKeyPairSync, createPublicKey, sign, verify} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {sha256Canonical, sha256Text} from '../core/canonical-json.ts';
import {detectTestTamperingInDiff} from '../core/failure-guard.ts';
import {isFileInsideScope} from '../core/glob-scope.ts';
import {TEST_POLICY_PATH} from '../verification/testing/qa-lead.ts';
import {
  detectProtectedConfigEdits,
  detectSuppressionDirectivesInDiff,
} from '../core/static-gates.ts';

export function guardCandidatePatch(
  patch: string,
  files: readonly string[],
  scope: readonly string[] | null,
  role = 'engineer',
  allowInitialPackage = false,
) {
  const outside = scope
    ? files.filter(file => !isFileInsideScope(file, scope))
    : [];
  const findings = [
    ...files
      .filter(file => file.toLowerCase() === TEST_POLICY_PATH)
      .map(file => `Candidate changes the approved QA policy: ${file}`),
    ...outside.map(path => 'File outside authorized scope: ' + path),
    ...detectTestTamperingInDiff(patch).findings,
    ...detectProtectedConfigEdits(patch, role).findings,
    ...detectSuppressionDirectivesInDiff(patch).findings,
  ];
  // The repository command can delegate to these scripts. Keep its baseline definition intact.
  const executableScripts =
    /^[-+][^\n]*["'](?:(?:pre|post)?(?:start|test)(?::[^"']+)?|verify(?::[^"']+)?|typecheck|lint|build)["']\s*:/m;
  for (const part of patch.split(/(?=^diff --git )/m)) {
    if (
      /^diff --git a\/(?:.*\/)?package\.json b\//m.test(part) &&
      !(
        allowInitialPackage &&
        /^diff --git a\/package\.json b\/package\.json\r?\nnew file mode 100644/m.test(
          part,
        )
      ) &&
      (executableScripts.test(
        part.replace(/\\u([0-9a-f]{4})/gi, (_, hex) =>
          String.fromCharCode(parseInt(hex, 16)),
        ),
      ) ||
        /^[-+].*["']scripts["']\s*:/m.test(part))
    )
      findings.push(
        'Candidate changes the repository verification command definition.',
      );
  }
  return findings;
}

export const CHECKPOINT_CONTEXT_TARGET = 0.35;
export const CONTEXT_COMPRESSION_WATERMARK = 0.7;
export function needsContextCompression(
  ratio: number | null | undefined,
  checkpoint = false,
) {
  return (
    typeof ratio === 'number' &&
    ratio >
      (checkpoint ? CHECKPOINT_CONTEXT_TARGET : CONTEXT_COMPRESSION_WATERMARK)
  );
}
export function stalledWorker(
  count: number,
  ratio: number | null,
  compactedWithoutProgress: boolean,
) {
  if (count >= 2) return 'repeated_error_fingerprint';
  return ratio !== null && ratio > 0.75 && compactedWithoutProgress
    ? 'compacted_stall'
    : null;
}
/** Inputs are provider identities obtained from transport receipts, never role names. */
export function independentVendors(
  builders: readonly string[],
  reviewers: readonly string[],
) {
  const normalize = (id: string) =>
    /^[a-z][a-z0-9._-]*$/i.test(id) ? id.toLowerCase() : null;
  const owners = builders.map(normalize).filter((v): v is string => !!v);
  const peers = reviewers.map(normalize).filter((v): v is string => !!v);
  return {
    builders: owners,
    reviewers: peers,
    eligible: [...new Set(peers)].sort(),
  };
}

export function vendorFromAttestedModel(model: string | undefined) {
  if (!model) return null;
  const name = model.split('/').at(-1)!.toLowerCase();
  if (/^deepseek[-.]/.test(name)) return 'deepseek';
  if (/^claude-/.test(name)) return 'anthropic';
  if (/^(gpt-|o[134](?:-|$))/.test(name)) return 'openai';
  if (/^gemini-/.test(name)) return 'google';
  return null;
}

export interface CandidateIdentity {
  repoId: string;
  sourceThreadId: string;
  baseCommit: string;
  commitSha: string;
  treeSha: string;
  command: string;
  commandRevision: number;
}
export interface CandidateMeasurement {
  kind: string;
  command: string;
  status: 'passed' | 'failed' | 'missing';
  outputHash: string;
  detail: string;
}
export interface CandidateVerdict {
  sessionId?: string;
  executor?: ExecutionIdentity;
  reviews?: readonly ReviewReceipt[];
  candidate: CandidateIdentity;
  measurements: readonly CandidateMeasurement[];
  builders: readonly string[];
  reviewerVendors: readonly string[];
  blockers: readonly string[];
  certified: boolean;
}
export interface SignedCandidateVerdict {
  payload: CandidateVerdict;
  digest: string;
  signature: string;
  publicKey: string;
}
/** The signing key is held by the host database, outside candidate worktrees. */
export function sealCandidateVerdict(
  db: DatabaseSync,
  payload: CandidateVerdict,
): SignedCandidateVerdict {
  db.exec(
    'CREATE TABLE IF NOT EXISTS runtime_certifier_key(id INTEGER PRIMARY KEY CHECK(id=1),private_key TEXT NOT NULL); CREATE TABLE IF NOT EXISTS runtime_candidate_verdicts(digest TEXT PRIMARY KEY,repo_id TEXT NOT NULL,commit_sha TEXT NOT NULL,verdict_json TEXT NOT NULL)',
  );
  let row = db
    .prepare('SELECT private_key FROM runtime_certifier_key WHERE id=1')
    .get();
  if (!row) {
    const {privateKey} = generateKeyPairSync('ed25519');
    db.prepare('INSERT OR IGNORE INTO runtime_certifier_key VALUES(1,?)').run(
      privateKey.export({type: 'pkcs8', format: 'pem'}).toString(),
    );
    row = db
      .prepare('SELECT private_key FROM runtime_certifier_key WHERE id=1')
      .get()!;
  }
  const secret = String(row.private_key),
    publicKey = createPublicKey(secret)
      .export({type: 'spki', format: 'pem'})
      .toString();
  const digest = sha256Canonical(payload);
  const signature = sign(null, Buffer.from(digest, 'hex'), secret).toString(
    'base64',
  );
  const receipt = {payload, digest, signature, publicKey};
  db.prepare(
    'INSERT OR IGNORE INTO runtime_candidate_verdicts VALUES(?,?,?,?)',
  ).run(
    digest,
    payload.candidate.repoId,
    payload.candidate.commitSha,
    JSON.stringify(receipt),
  );
  return receipt;
}
export function verifyCandidateSignature(
  receipt: SignedCandidateVerdict,
  trustedPublicKey: string,
) {
  try {
    return (
      receipt.publicKey === trustedPublicKey &&
      receipt.digest === sha256Canonical(receipt.payload) &&
      verify(
        null,
        Buffer.from(receipt.digest, 'hex'),
        trustedPublicKey,
        Buffer.from(receipt.signature, 'base64'),
      )
    );
  } catch {
    return false;
  }
}
export function measurement(
  kind: string,
  command: string,
  status: CandidateMeasurement['status'],
  output: string,
): CandidateMeasurement {
  return {
    kind,
    command,
    status,
    outputHash: sha256Text(output),
    detail: output.slice(-800),
  };
}

export function findCertifiedCandidate(
  db: DatabaseSync,
  repoId: string,
  sha: string,
  tree: string,
  command: string,
  revision: number,
) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='runtime_candidate_verdicts'",
      )
      .get()
  )
    return null;
  const key = db
    .prepare('SELECT private_key FROM runtime_certifier_key WHERE id=1')
    .get();
  if (!key) return null;
  const trusted = createPublicKey(String(key.private_key))
    .export({type: 'spki', format: 'pem'})
    .toString();
  for (const row of db
    .prepare(
      'SELECT verdict_json FROM runtime_candidate_verdicts WHERE repo_id=? AND commit_sha=? ORDER BY rowid DESC',
    )
    .all(repoId, sha)) {
    try {
      const proof = JSON.parse(
        String(row.verdict_json),
      ) as SignedCandidateVerdict;
      const p = proof.payload,
        c = p.candidate;
      if (
        verifyCandidateSignature(proof, trusted) &&
        p.certified &&
        !p.blockers.length &&
        c.repoId === repoId &&
        c.commitSha === sha &&
        c.treeSha === tree &&
        c.command === command &&
        c.commandRevision === revision &&
        p.builders.length > 0 &&
        p.sessionId &&
        hasExecutionReceipt(p.executor) &&
        p.executor.workerId === c.sourceThreadId &&
        p.reviews?.length === 2 &&
        p.reviews.some(r => r.role === 'qa') &&
        p.reviews.some(r => r.role === 'critic') &&
        p.reviews[0]?.requestId !== p.reviews[1]?.requestId &&
        new Set(p.reviews.map(r => r.botId)).size === 2 &&
        new Set(p.reviews.map(r => r.sessionHash)).size === 2 &&
        p.reviews[0]?.packetHash === p.reviews[1]?.packetHash &&
        p.reviews.every(
          r =>
            r.botId !== p.executor?.botId &&
            r.sessionHash !== p.executor?.sessionHash &&
            r.binding === sha256Canonical([p.sessionId, c, p.executor]),
        ) &&
        independentVendors(p.builders, p.reviewerVendors).reviewers.length >=
          2 &&
        p.measurements.filter(
          m => m.kind === 'independent-review' && m.status === 'passed',
        ).length >= 2
      )
        return proof;
    } catch {
      // 缺失或不可读取的审校回执不能用于签发候选。
    }
  }
  return null;
}
