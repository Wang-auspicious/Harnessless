export type DocAnnotationRole =
  'human' | 'chief' | 'pm' | 'architect' | 'critic' | 'qa';

export type DocAnnotationSeverity = 'veto' | 'blocking' | 'advisory';
export type DocAnnotationStance = 'agree' | 'revise' | 'disagree';
export type DocAnnotationStatus = 'open' | 'resolved' | 'rejected';

export interface DocAnnotationVote {
  readonly actorId: string;
  readonly actorName: string;
  readonly role: DocAnnotationRole;
  readonly stance: DocAnnotationStance;
  readonly note: string;
  readonly reviewMessageId?: string;
  readonly documentDigest?: string;
  readonly quote?: string;
  readonly votedAt: string;
}

export interface DocReviewAnnotation {
  readonly id: string;
  readonly filePath: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly sectionHeading?: string;
  readonly severity: DocAnnotationSeverity;
  readonly raisedById: string;
  readonly raisedByName: string;
  readonly claim: string;
  readonly proposedFix: string;
  readonly requiredRoles: readonly DocAnnotationRole[];
  readonly votes: readonly DocAnnotationVote[];
  readonly status: DocAnnotationStatus;
  readonly resolutionNote?: string;
  readonly resolvedBy?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DocAnnotationGateStatus {
  readonly ok: boolean;
  readonly openBlockingCount: number;
  readonly openVetoCount: number;
  readonly openAdvisoryCount: number;
  readonly missingConsensusRoles: Readonly<
    Record<string, readonly DocAnnotationRole[]>
  >;
  readonly blockingIds: readonly string[];
}

export interface DocAnnotationsResponse {
  readonly annotations: readonly DocReviewAnnotation[];
  readonly gate: DocAnnotationGateStatus;
}

export interface ReviewDecisionCard {
  readonly workflowId: string;
  readonly changeId: string;
  readonly revision: string;
  readonly reviewing: boolean;
  readonly signoff: boolean;
  readonly awaitingDecision?: boolean;
  readonly annotations: readonly (DocReviewAnnotation & {
    readonly needsDecision: boolean;
    readonly missingReviewers: readonly DocAnnotationRole[];
  })[];
}
