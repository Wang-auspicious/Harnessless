/**
 * Active runtime domain models (codebase probe, memory, forensics, evidence).
 */

export type ExecutionMode = 'live' | 'simulation';

export type TriageTrack = 'express' | 'standard' | 'full_hama';

export type MissionStage =
  | 'understand'
  | 'converge_spec'
  | 'plan_validate'
  | 'build_verify'
  | 'certify_deliver';

export interface MissionEventRecord {
  readonly id: string;
  readonly missionId: string;
  readonly seq: number;
  readonly eventType: string;
  readonly actor: string;
  readonly payloadJson: string;
  readonly prevHash: string;
  readonly eventHash: string;
  readonly createdAt: string;
}

export interface MergeReadinessReport {
  readonly ready: boolean;
  readonly checkedAt: string;
  readonly repositories: readonly {
    readonly repoId: string;
    readonly repoName: string;
    readonly changeId: string;
    readonly changeCode: string;
    readonly targetBranch: string;
    readonly changeBranch: string;
    readonly clean: boolean;
    readonly conflictFiles: readonly string[];
    readonly diagnostic: string;
  }[];
}

export interface EpistemicItemRecord {
  readonly id: string;
  readonly changeId: string;
  readonly nodeId: string | null;
  readonly executionEpoch: number;
  readonly kind: 'spec_confirmed' | 'hypothesis' | 'conflict' | 'forensics';
  readonly content: string;
  readonly evidenceRef: string | null;
  readonly createdAt: string;
}

export type FailureCategory =
  'infra_env' | 'test_tampering' | 'spec_gap' | 'logic_bug';

export interface FailureDiagnosis {
  readonly category: FailureCategory;
  readonly fingerprint: string;
  readonly plainTitleZh: string;
  readonly plainTitleEn: string;
  readonly plainAdviceZh: string;
  readonly plainAdviceEn: string;
  readonly shouldRetryCoder: boolean;
  readonly evidenceLines: readonly string[];
}

export interface FailureForensicsCard {
  readonly failedNodeId: string;
  readonly failedNodeCode: string;
  readonly reasonCode: string;
  readonly summary: string;
  readonly diagnostics: readonly string[];
  readonly targetCheckpointLabel: string;
  readonly rescueRef: string;
  readonly failedAt: string;
  readonly category?: FailureCategory;
  readonly errorFingerprint?: string;
  readonly spinDetected?: boolean;
  readonly suggestedAction?: string;
}

export interface EvidenceBundle {
  readonly schemaVersion: 1;
  readonly missionId: string;
  readonly missionCode: string;
  readonly executionMode: ExecutionMode;
  readonly baselineId: string | null;
  readonly baselineSha256: string | null;
  readonly exportedAt: string;
  readonly traceabilityMatrix: readonly {
    readonly requirementId: string;
    readonly scopeKey: string;
    readonly acceptanceIds: readonly string[];
    readonly nodeIds: readonly string[];
    readonly changeIds: readonly string[];
    readonly certified: boolean;
  }[];
  readonly changes: readonly {
    readonly changeId: string;
    readonly code: string;
    readonly repoId: string;
    readonly gitBranch: string;
    readonly baseCommitSha: string;
    readonly headCheckpointSha: string | null;
    readonly status: string;
  }[];
  readonly mergeReadiness: MergeReadinessReport | null;
  readonly events: readonly MissionEventRecord[];
  readonly testing?: readonly (Omit<
    import('./testing-types.ts').TestExecutionEvidence,
    'artifacts'
  > & {
    readonly artifacts?: readonly (Omit<
      import('./testing-types.ts').TestArtifact,
      'base64'
    > & {readonly index: number})[];
  })[];
  readonly bundleSha256: string;
}

export interface EvidenceVerificationResult {
  readonly valid: boolean;
  readonly checkedEvents: number;
  readonly errors: readonly string[];
}

export type MemoryAuthorityTier = 'L3_locked' | 'L2_verified' | 'L1_observed';

export type MemoryFactKind =
  | 'world'
  | 'experience'
  | 'decision'
  | 'constraint'
  | 'pitfall'
  | 'rejected_option';

export type ObservationBeliefStatus =
  'active' | 'contested' | 'superseded' | 'retired';

export type LivingDocKind =
  | 'mental_model'
  | 'agent_wiki'
  | 'ddd_map'
  | 'pitfall_runbook'
  | 'baseline_changelog';

export interface MemoryDocumentRecord {
  readonly id: string;
  readonly hubId: string;
  readonly repoId: string | null;
  readonly missionId: string | null;
  readonly executionMode: ExecutionMode;
  readonly sourceType: string;
  readonly occurredAt: string;
  readonly contentSha256: string;
  readonly rawText: string;
  readonly metadataJson: string;
  readonly createdAt: string;
}

export interface MemoryChunkRecord {
  readonly id: string;
  readonly documentId: string;
  readonly hubId: string;
  readonly executionMode: ExecutionMode;
  readonly seq: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly text: string;
  readonly tokenEstimate: number;
  readonly createdAt: string;
}

export interface MemoryFactRecord {
  readonly id: string;
  readonly hubId: string;
  readonly repoId: string | null;
  readonly missionId: string | null;
  readonly executionMode: ExecutionMode;
  readonly kind: MemoryFactKind;
  readonly subjectKey: string;
  readonly claim: string;
  readonly confidence: number;
  readonly authorityTier: MemoryAuthorityTier;
  readonly eventStartAt: string;
  readonly eventEndAt: string | null;
  readonly ingestedAt: string;
  readonly validUntil: string | null;
  readonly supersededByFactId: string | null;
  readonly sourceDocumentId: string;
  readonly sourceChunkId: string;
  readonly pathAnchors: readonly string[];
  readonly entityIds: readonly string[];
  readonly stabilityHours: number;
  readonly recallCount: number;
  readonly lastRecalledAt: string;
  readonly consolidated: boolean;
}

export interface ObservationHistoryEntry {
  readonly statement: string;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly reason: string;
  readonly factIds: readonly string[];
}

export interface MemoryObservationRecord {
  readonly id: string;
  readonly hubId: string;
  readonly repoId: string | null;
  readonly executionMode: ExecutionMode;
  readonly kind?: MemoryFactKind;
  readonly subjectKey: string;
  readonly title: string;
  readonly statement: string;
  readonly beliefStatus: ObservationBeliefStatus;
  readonly authorityTier: MemoryAuthorityTier;
  readonly history: readonly ObservationHistoryEntry[];
  readonly supportingFactIds: readonly string[];
  readonly contradictingFactIds: readonly string[];
  readonly entityIds: readonly string[];
  readonly pathAnchors: readonly string[];
  readonly stabilityHours: number;
  readonly recallCount: number;
  readonly lastRecalledAt: string;
  readonly staleSuspect: boolean;
  readonly updatedAt: string;
  readonly createdAt: string;
}

export interface MemoryEntityRecord {
  readonly id: string;
  readonly hubId: string;
  readonly executionMode: ExecutionMode;
  readonly entityType: string;
  readonly canonicalKey: string;
  readonly displayName: string;
  readonly aliases: readonly string[];
  readonly updatedAt: string;
}

export interface MemoryEdgeRecord {
  readonly id: string;
  readonly hubId: string;
  readonly executionMode: ExecutionMode;
  readonly sourceEntityId: string;
  readonly targetEntityId: string;
  readonly relation: string;
  readonly weight: number;
  readonly sourceFactId: string | null;
  readonly validFrom: string;
  readonly validUntil: string | null;
  readonly createdAt: string;
}

export interface MemoryLivingDocRecord {
  readonly id: string;
  readonly hubId: string;
  readonly repoId: string | null;
  readonly executionMode: ExecutionMode;
  readonly docKind: LivingDocKind;
  readonly slug: string;
  readonly title: string;
  readonly standingQuestion: string;
  readonly scopeEntities: readonly string[];
  readonly contentMarkdown: string;
  readonly citedObservationIds: readonly string[];
  readonly version: number;
  readonly stale: boolean;
  readonly refreshedAt: string;
  readonly updatedAt: string;
}

export interface MemoryRecallQuery {
  readonly hubId: string;
  readonly executionMode: ExecutionMode;
  readonly query: string;
  readonly limit?: number;
  readonly sinceIso?: string;
  readonly untilIso?: string;
  readonly includeRejected?: boolean;
}

export interface MemoryRecallHit {
  readonly targetKind: 'observation' | 'fact' | 'chunk';
  readonly targetId: string;
  readonly title: string;
  readonly content: string;
  readonly kind: MemoryFactKind | 'chunk';
  readonly authorityTier: MemoryAuthorityTier;
  readonly score: number;
  readonly retentionFactor: number;
  readonly channelsMatched: readonly (
    'fts' | 'vector' | 'graph' | 'temporal'
  )[];
  readonly sourceChunkExcerpt: string | null;
  readonly observationHistoryCount: number;
  readonly rejectedWarning: string | null;
  readonly pathAnchors: readonly string[];
}

export interface MemoryRecallResult {
  readonly query: string;
  readonly executionMode: ExecutionMode;
  readonly embeddingSpace: string;
  readonly hits: readonly MemoryRecallHit[];
}

export interface MemoryReflectResult {
  readonly question: string;
  readonly answerMarkdown: string;
  readonly confirmedFacts: readonly string[];
  readonly inferences: readonly string[];
  readonly contradictions: readonly string[];
  readonly citedChunkIds: readonly string[];
  readonly citedObservationIds: readonly string[];
  readonly usedLivingDocIds: readonly string[];
}

export interface CodebaseProbeFileHit {
  readonly repoId: string;
  readonly repoName: string;
  readonly filePath: string;
  readonly score: number;
  readonly lineCount: number;
  readonly matchedKeywords: readonly string[];
  readonly exports: readonly string[];
  readonly importers: readonly string[];
  readonly excerpt: string;
}

export interface CodebaseImportEdge {
  readonly repoId: string;
  readonly fromFile: string;
  readonly toFile: string;
  readonly specifier: string;
}

export interface CodebaseRealityNote {
  readonly level: 'info' | 'warning' | 'challenge';
  readonly titleZh: string;
  readonly titleEn: string;
  readonly detailZh: string;
  readonly detailEn: string;
  readonly relatedFiles: readonly string[];
}

export interface CodebaseProbeReport {
  readonly probedAt: string;
  readonly repoCount: number;
  readonly scannedFilesCount: number;
  readonly matchedFiles: readonly CodebaseProbeFileHit[];
  readonly importEdges: readonly CodebaseImportEdge[];
  readonly detectedVerifyCommands: readonly {
    readonly repoId: string;
    readonly repoName: string;
    readonly command: string;
  }[];
  readonly recentHotspots: readonly {
    readonly repoId: string;
    readonly filePath: string;
    readonly commitCount: number;
    readonly lastSubject: string;
  }[];
  readonly recentReverts: readonly {
    readonly repoId: string;
    readonly sha: string;
    readonly subject: string;
    readonly files: readonly string[];
  }[];
  readonly realityNotes: readonly CodebaseRealityNote[];
  readonly blastRadius: 'low' | 'medium' | 'high';
  readonly recommendedTrack: TriageTrack;
  readonly plainRationaleZh: string;
  readonly plainRationaleEn: string;
  readonly estimatedCostRangeUsd: readonly [number, number];
  readonly recalledMemories: readonly {
    readonly id: string;
    readonly title: string;
    readonly authorityTier: MemoryAuthorityTier;
    readonly rejectedWarning: string | null;
  }[];
}

export interface GitReconcileResult {
  readonly checkedRepos: number;
  readonly contestedObservationIds: readonly string[];
  readonly detectedReverts: readonly {
    readonly repoId: string;
    readonly sha: string;
    readonly subject: string;
  }[];
  readonly retainedPitfalls: number;
  readonly checkedAt: string;
}

export interface ReconcileObservationInput {
  readonly resolution: 'adopt_code' | 'keep_rule' | 'retire';
  readonly newStatement?: string;
  readonly note?: string;
}
