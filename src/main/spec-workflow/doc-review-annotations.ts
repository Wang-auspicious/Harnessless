import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {
  DocAnnotationGateStatus,
  DocAnnotationRole,
  DocAnnotationSeverity,
  DocAnnotationStance,
  DocAnnotationVote,
  DocReviewAnnotation,
} from '../../shared/doc-review-annotations.ts';
import {ForgeError} from '../../shared/errors.ts';

const ANNOTATIONS_REL_PATH = join('docs', '.review-annotations.json');

interface AnnotationStoreFile {
  readonly version: 1;
  readonly updatedAt: string;
  readonly items: readonly DocReviewAnnotation[];
}

function normalizeRelPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim();
}

function storePath(workspacePath: string): string {
  return join(workspacePath, ANNOTATIONS_REL_PATH);
}

function readAll(workspacePath: string): DocReviewAnnotation[] {
  const path = storePath(workspacePath);
  if (!existsSync(path)) return [];
  try {
    const raw = JSON.parse(
      readFileSync(path, 'utf8'),
    ) as Partial<AnnotationStoreFile>;
    if (!Array.isArray(raw.items)) return [];
    return raw.items.filter((item): item is DocReviewAnnotation =>
      Boolean(
        item &&
        typeof item.id === 'string' &&
        typeof item.filePath === 'string',
      ),
    );
  } catch {
    return [];
  }
}

function writeAll(
  workspacePath: string,
  items: readonly DocReviewAnnotation[],
): void {
  const path = storePath(workspacePath);
  mkdirSync(dirname(path), {recursive: true});
  const payload: AnnotationStoreFile = {
    version: 1,
    updatedAt: new Date().toISOString(),
    items,
  };
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

export function missingRolesForAnnotation(
  item: DocReviewAnnotation,
): readonly DocAnnotationRole[] {
  const voted = new Set(item.votes.map(v => v.role));
  return item.requiredRoles.filter(role => !voted.has(role));
}

export function checkDocAnnotationGate(
  workspacePath: string,
  filePrefix?: string,
): DocAnnotationGateStatus {
  const prefix = filePrefix ? normalizeRelPath(filePrefix) : '';
  const items = readAll(workspacePath).filter(item =>
    prefix ? normalizeRelPath(item.filePath).startsWith(prefix) : true,
  );
  const openBlocking = items.filter(
    item => item.status === 'open' && item.severity === 'blocking',
  );
  const openVeto = items.filter(
    item => item.status === 'open' && item.severity === 'veto',
  );
  const openAdvisory = items.filter(
    item => item.status === 'open' && item.severity === 'advisory',
  );
  const missingConsensusRoles: Record<string, readonly DocAnnotationRole[]> =
    {};
  for (const item of [...openVeto, ...openBlocking]) {
    const missing = missingRolesForAnnotation(item);
    if (missing.length > 0) {
      missingConsensusRoles[item.id] = missing;
    }
  }
  const blockers = [...openVeto, ...openBlocking];
  return {
    ok: blockers.length === 0,
    openBlockingCount: openBlocking.length,
    openVetoCount: openVeto.length,
    openAdvisoryCount: openAdvisory.length,
    missingConsensusRoles,
    blockingIds: blockers.map(b => b.id),
  };
}

export function listDocAnnotations(
  workspacePath: string,
  filePath?: string,
): {
  readonly annotations: readonly DocReviewAnnotation[];
  readonly gate: DocAnnotationGateStatus;
} {
  const target = filePath ? normalizeRelPath(filePath) : '';
  const all = readAll(workspacePath);
  const filtered = target
    ? all.filter(item => normalizeRelPath(item.filePath) === target)
    : all;
  return {
    annotations: filtered,
    gate: checkDocAnnotationGate(workspacePath, target || undefined),
  };
}

export function createDocAnnotation(
  workspacePath: string,
  input: {
    readonly id?: string;
    readonly filePath: string;
    readonly lineStart?: number;
    readonly lineEnd?: number;
    readonly sectionHeading?: string;
    readonly severity: DocAnnotationSeverity;
    readonly raisedById: string;
    readonly raisedByName: string;
    readonly claim: string;
    readonly proposedFix?: string;
    readonly requiredRoles?: readonly DocAnnotationRole[];
  },
): DocReviewAnnotation {
  const filePath = normalizeRelPath(input.filePath);
  if (!filePath || filePath.includes('..')) {
    throw new ForgeError('VALIDATION_ERROR', 'Invalid annotation file path.');
  }
  const claim = input.claim.trim();
  if (!claim) {
    throw new ForgeError('VALIDATION_ERROR', 'Annotation claim is required.');
  }
  const lineStart = Math.max(1, Math.trunc(input.lineStart ?? 1));
  const lineEnd = Math.max(lineStart, Math.trunc(input.lineEnd ?? lineStart));
  const now = new Date().toISOString();
  const defaultRequired: readonly DocAnnotationRole[] =
    input.severity === 'veto'
      ? ['pm', 'architect', 'critic', 'human']
      : input.severity === 'blocking'
        ? ['pm', 'architect', 'critic']
        : ['pm'];
  const items = readAll(workspacePath);
  const existingDup = items.find(
    item =>
      item.status === 'open' &&
      normalizeRelPath(item.filePath) === filePath &&
      item.lineStart === lineStart &&
      item.claim.toLowerCase() === claim.toLowerCase(),
  );
  if (existingDup) return existingDup;

  const created: DocReviewAnnotation = {
    id: input.id?.trim() || `ANN-${randomUUID().slice(0, 8)}`,
    filePath,
    lineStart,
    lineEnd,
    ...(input.sectionHeading?.trim()
      ? {sectionHeading: input.sectionHeading.trim()}
      : {}),
    severity: input.severity,
    raisedById: input.raisedById.trim() || 'human',
    raisedByName: input.raisedByName.trim() || 'Reviewer',
    claim,
    proposedFix: (input.proposedFix ?? '').trim(),
    requiredRoles:
      input.requiredRoles && input.requiredRoles.length > 0
        ? [...new Set(input.requiredRoles)]
        : defaultRequired,
    votes: [],
    status: 'open',
    createdAt: now,
    updatedAt: now,
  };
  writeAll(workspacePath, [created, ...items]);
  return created;
}

export function voteOnDocAnnotation(
  workspacePath: string,
  annotationId: string,
  vote: {
    readonly actorId: string;
    readonly actorName: string;
    readonly role: DocAnnotationRole;
    readonly stance: DocAnnotationStance;
    readonly note?: string;
  },
): DocReviewAnnotation {
  const items = readAll(workspacePath);
  const idx = items.findIndex(item => item.id === annotationId);
  if (idx < 0) {
    throw new ForgeError(
      'NOT_FOUND',
      `Annotation not found: ${annotationId}`,
      404,
    );
  }
  const current = items[idx]!;
  const now = new Date().toISOString();
  const nextVote: DocAnnotationVote = {
    actorId: vote.actorId.trim() || vote.role,
    actorName: vote.actorName.trim() || vote.role,
    role: vote.role,
    stance: vote.stance,
    note: (vote.note ?? '').trim(),
    votedAt: now,
  };
  const filteredVotes = current.votes.filter(v => v.role !== nextVote.role);
  const updated: DocReviewAnnotation = {
    ...current,
    votes: [...filteredVotes, nextVote],
    updatedAt: now,
  };
  const next = [...items];
  next[idx] = updated;
  writeAll(workspacePath, next);
  return updated;
}

export function resolveDocAnnotation(
  workspacePath: string,
  annotationId: string,
  input: {
    readonly status: 'resolved' | 'rejected' | 'open';
    readonly resolvedBy: string;
    readonly actorRole: DocAnnotationRole;
    readonly resolutionNote: string;
  },
): DocReviewAnnotation {
  const items = readAll(workspacePath);
  const idx = items.findIndex(item => item.id === annotationId);
  if (idx < 0) {
    throw new ForgeError(
      'NOT_FOUND',
      `Annotation not found: ${annotationId}`,
      404,
    );
  }
  const current = items[idx]!;
  const note = input.resolutionNote.trim();
  if (input.status !== 'open' && !note) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      '决议关闭批注时必须填写一句决议说明（留痕）。',
    );
  }
  if (
    input.status !== 'open' &&
    (current.severity === 'blocking' || current.severity === 'veto')
  ) {
    const missing = missingRolesForAnnotation(current);
    const humanFinalOverride = input.actorRole === 'human';
    if (missing.length > 0 && !humanFinalOverride) {
      throw new ForgeError(
        'CONFLICT',
        `无法关闭 ${current.severity.toUpperCase()} 批注 ${current.id}：以下角色尚未表态决议：${missing.join(', ')}。需全员表态或由人类负责人最终拍板留痕。`,
        409,
      );
    }
    if (current.severity === 'veto' && !humanFinalOverride) {
      throw new ForgeError(
        'CONFLICT',
        `VETO 级批注 ${current.id} 必须由人类负责人显式拍板关闭。`,
        409,
      );
    }
  }

  const now = new Date().toISOString();
  const nextVotes =
    input.status !== 'open' &&
    !current.votes.some(v => v.role === input.actorRole)
      ? [
          ...current.votes,
          {
            actorId: input.resolvedBy,
            actorName: input.resolvedBy,
            role: input.actorRole,
            stance:
              input.status === 'resolved'
                ? ('agree' as const)
                : ('disagree' as const),
            note,
            votedAt: now,
          },
        ]
      : current.votes;

  const updated: DocReviewAnnotation = {
    ...current,
    votes: nextVotes,
    status: input.status,
    resolutionNote: input.status === 'open' ? undefined : note,
    resolvedBy: input.status === 'open' ? undefined : input.resolvedBy,
    updatedAt: now,
  };
  const next = [...items];
  next[idx] = updated;
  writeAll(workspacePath, next);
  return updated;
}

export function extractLineRangeFromAnchor(anchor: string): {
  readonly lineStart: number;
  readonly lineEnd: number;
} {
  const match = /#L(\d+)(?:-L?(\d+))?/i.exec(anchor);
  if (!match) return {lineStart: 1, lineEnd: 1};
  const start = Math.max(1, Number(match[1]));
  const end = match[2] ? Math.max(start, Number(match[2])) : start;
  return {lineStart: start, lineEnd: end};
}
