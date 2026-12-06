import type {TestRunReport} from './testing-types.ts';

export const acceptanceKinds = [
  'functional',
  'nonfunctional',
  'integration',
  'ui',
  'human_visual',
] as const;

export interface QualityCriterion {
  readonly id: string;
  readonly requirementId: string;
  readonly condition: string;
  readonly kind: (typeof acceptanceKinds)[number];
  readonly required: boolean;
}

export interface QualityTaskBinding {
  readonly workflowId: string;
  readonly stage: 'coding' | 'module' | 'integration' | 'review' | 'system';
  readonly suite?: string;
  readonly candidateThreadId?: string;
}

export interface QualityExecution {
  readonly id: string;
  readonly taskId: string;
  readonly dispatchId: string;
  readonly revision: string;
  readonly tree: string;
  readonly specDigest: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly environment: string;
  readonly decision:
    'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_RUN' | 'REVIEW_REQUIRED';
  readonly reason: string;
  readonly reports: readonly {
    readonly key: string;
    readonly testDigest: string;
    readonly report: Omit<TestRunReport, 'artifacts'>;
  }[];
  readonly files: readonly {
    readonly index: number;
    readonly name: string;
    readonly mediaType: 'image/png' | 'application/zip';
    readonly sha256: string;
    readonly suite: string;
    readonly criteria: readonly string[];
  }[];
}

export interface QualityHumanDecision {
  readonly action: 'approve' | 'return';
  readonly note: string;
  readonly at: string;
  readonly evidenceId: string;
}

export interface QualityAcceptanceCard {
  readonly workflowId: string;
  readonly project: string;
  readonly changeId: string;
  readonly runId: string;
  readonly taskId: string;
  readonly status:
    QualityExecution['decision'] | 'STALE' | 'APPROVED' | 'RETURNED';
  readonly threadId: string | null;
  readonly criteria: readonly QualityCriterion[];
  readonly visualNotApplicable: string;
  readonly evidence: QualityExecution | null;
  readonly history: readonly QualityHumanDecision[];
  readonly attempts: readonly Pick<
    QualityExecution,
    'id' | 'decision' | 'revision' | 'finishedAt'
  >[];
}
