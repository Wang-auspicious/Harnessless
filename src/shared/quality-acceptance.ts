import type {TestRunReport} from './testing-types.ts';

export const acceptanceKinds = [
  'functional',
  'nonfunctional',
  'integration',
  'ui',
  'human_visual',
] as const;

export type TableCheck = {readonly file: string} & (
  | {readonly operation: 'columns'; readonly expected: readonly string[]}
  | {readonly operation: 'rows'; readonly expected: number}
  | {
      readonly operation: 'rowSumMismatches';
      readonly column: string;
      readonly addends: readonly string[];
      readonly expected: 0;
    }
  | {
      readonly operation: 'sum' | 'nonempty';
      readonly column: string;
      readonly expected: number;
    }
);

export interface TableMeasurement {
  readonly criterionId: string;
  readonly check: TableCheck;
  readonly actual: number | readonly string[] | null;
  readonly missingColumns?: readonly string[];
  readonly mismatchedLines?: readonly number[];
  readonly rows?: number;
  readonly sha256?: string;
  readonly decision: 'PASS' | 'FAIL' | 'BLOCKED';
}

export interface QualityCriterion {
  readonly sourceIds?: readonly string[];
  readonly taskId?: string;
  readonly tableCheck?: TableCheck;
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

export type RepairOwner =
  | 'core-builder'
  | 'qa-visual-verifier'
  | 'architect-lead'
  | 'independent-critic';

export interface QualityFinding {
  readonly id: string;
  readonly requirementId?: string;
  readonly affectedSuites?: readonly string[];
  readonly measurementFile?: string;
  readonly kind:
    | 'implementation'
    | 'verification'
    | 'requirement'
    | 'environment'
    | 'investigate';
  readonly owner: RepairOwner;
  readonly summary: string;
  readonly criterionId?: string;
  readonly suite?: string;
  readonly test?: {file: string; name: string};
  readonly openedBy: string;
  readonly openedRevision?: string;
  readonly diagnosisId?: string;
  readonly verification?: {evidenceId: string; note: string};
}

export type VerificationCharge =
  | 'formal'
  | 'recheck'
  | 'context'
  | 'infrastructure'
  | 'protocol'
  | 'diagnosis'
  | 'business'
  | 'acceptance';
export interface VerificationBudget {
  readonly reason:
    | 'RESOURCE_LIMIT'
    | 'ACTIVE_DISPATCH'
    | 'RECOVERY_LIMIT'
    | 'FORMAL_LIMIT'
    | null;
  readonly used: Readonly<Record<VerificationCharge, number>>;
  readonly valid: number;
  readonly grants: number;
  readonly candidates: number;
  readonly dispatches: number;
  readonly lane: 'formal' | 'recheck';
  readonly latest: string;
  readonly remaining: {
    formal: number;
    recheck: number;
    task: number;
    workflow: number;
  };
}
export interface AcceptanceStageResult {
  readonly budget?: VerificationBudget;
  readonly taskId: string;
  readonly stage: QualityTaskBinding['stage'];
  readonly suite?: string;
  readonly evidenceId?: string;
  readonly decision: QualityExecution['decision'];
  readonly findings: readonly QualityFinding[];
  readonly reason?: string;
}

export interface QualityExecution {
  readonly verificationMethod?: 'tests';
  readonly testOnlyParent?: string;
  readonly reviewedWithAssignedTests?: readonly string[];
  readonly charge?: VerificationCharge;
  readonly measurements?: readonly TableMeasurement[];
  readonly findings?: readonly QualityFinding[];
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
  readonly testDigests?: Readonly<Record<string, string>>;
  readonly reports: readonly {
    readonly key: string;
    readonly testDigest: string;
    readonly reusedFrom?: string;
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

export interface ReturnObservation {
  readonly criterionId: string;
  readonly observation: string;
}

export interface ReturnTarget extends ReturnObservation {
  readonly code: string;
  readonly taskId: string;
  readonly threadId: string;
  readonly dispatchId: string;
  readonly previousCommit: string;
  readonly issueId: string;
}

export interface ReturnFile {
  readonly criterionId: string;
  readonly file: string;
  readonly lane: 'business' | 'acceptance';
  readonly dispatchId: string;
  readonly taskId: string;
  readonly attempt: number;
}

export interface NodeTestGap {
  readonly repairs: number;
  readonly scope: string;
  readonly receipt: string;
  readonly digest: string;
  readonly systemDispatch: string;
  readonly previousCommit: string;
  readonly executionTree: string;
  readonly attempt: number;
  readonly suite: string;
  readonly passed: number;
  readonly criteria: readonly string[];
}

export interface ReturnAllowance {
  readonly testGap?: NodeTestGap;
  readonly reviewDispatchId: string;
  readonly systemDispatchId: string;
  readonly nodes: readonly {
    readonly code: string;
    readonly dispatchId: string;
    readonly extraNodeRepair: boolean;
    readonly restriction?: ReturnFile;
  }[];
}

export interface QualityHumanDecision {
  readonly action: 'approve' | 'return';
  readonly note: string;
  readonly at: string;
  readonly evidenceId: string;
  readonly targets?: readonly ReturnTarget[];
  readonly allowance?: ReturnAllowance & {readonly note: string};
}

export interface QualityAcceptanceCard {
  readonly checkout?: string;
  readonly returnProgress?: {
    readonly integrated: number;
    readonly total: number;
    readonly code?: string;
    readonly state:
      'waiting' | 'running' | 'blocked' | 'integrated' | 'needs_regression';
  };
  readonly returnTaskCodes?: Readonly<Record<string, string>>;
  readonly returnableCriteria?: readonly string[];
  readonly returnAllowance?: ReturnAllowance;
  readonly pendingNodes?: readonly string[];
  readonly failedNodes?: readonly {
    readonly code: string;
    readonly reason: string;
  }[];
  readonly requirementTrace?: string;
  readonly stages?: readonly AcceptanceStageResult[];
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

export interface ReplayProposal {
  readonly browserTest?: string;
  readonly test?: {
    readonly eventId: number;
    readonly evidenceId: string;
    readonly attempt: number;
    readonly base: string;
    readonly sha256: string;
  };
  readonly dispatchId: string;
  readonly workerId: string;
  readonly tree: string;
  readonly digest: string;
  readonly files: readonly string[];
}

export interface TestExtension {
  readonly nodeGap?: NodeTestGap;
  readonly continuation?: {
    readonly original: string;
    readonly worker: string;
    readonly revision: string;
    readonly tree: string;
    readonly sha256: string;
    readonly logDigest: string;
    readonly digest: string;
    readonly observation: string;
  };
  readonly reviewDispatch: string;
  readonly evidenceId: string;
  readonly issueId: string;
  readonly criterionId: string;
  readonly revision: string;
  readonly tree: string;
  readonly code: string;
  readonly threadId: string;
  readonly taskId: string;
  readonly dispatchId: string;
  readonly file: string;
  readonly nodeRepairs: number;
  readonly paired?: {
    readonly returnId: string;
    readonly reviewBase: string;
    readonly implementation: string;
    readonly source?: {
      readonly testDispatch: string;
      readonly testFile: string;
      readonly testTree: string;
      readonly casesDigest: string;
      readonly passed: number;
      readonly requestHash: string;
    };
    readonly attempt: number;
    readonly reason: string;
    readonly receiptHash: string;
  };
}

export interface ReportRevision {
  readonly interruption?: string;
  readonly citationReview?: {
    readonly images: number;
    readonly digest: string;
    readonly comparison?: {readonly images: number; readonly digest: string};
  };
  readonly browserCheck?: {
    readonly suite: string;
    readonly digest: string;
    readonly total: number;
  };
  readonly code: string;
  readonly rejected: string;
  readonly evidenceId: string;
  readonly revision: string;
  readonly tree: string;
  readonly report: string;
  readonly scope: string;
}

export interface ReturnRegression {
  readonly comparison?: {readonly suite: string; readonly total: number};
  readonly retryOf?: string;
  readonly sessionId: string;
  readonly repoId: string;
  readonly workflowId: string;
  readonly evidenceId: string;
  readonly dispatchId: string;
  readonly revision: string;
  readonly tree: string;
  readonly file: string;
  readonly observation: string;
  readonly digest: string;
}

export interface ReviewRecovery {
  readonly coverage?: {
    readonly issueId: string;
    readonly criterionId: string;
    readonly assigned: string;
    readonly browser: string;
  };
  readonly evidenceId: string;
  readonly returnId: string;
  readonly revision: string;
  readonly tree: string;
  readonly digest: string;
}

export interface EntryLinkRepair {
  readonly ownerCode: string;
  readonly ownerThreadId: string;
  readonly ownerDispatchId: string;
  readonly code: string;
  readonly threadId: string;
  readonly dispatchId: string;
  readonly taskId: string;
  readonly base: string;
  readonly entry: string;
  readonly modules: readonly string[];
  readonly digest: string;
}

export interface RecoveryRequest {
  readonly entryLink?: EntryLinkRepair;
  readonly reviewRecovery?: ReviewRecovery;
  readonly regression?: ReturnRegression;
  readonly reportRevision?: ReportRevision;
  readonly extension?: TestExtension;
  readonly replay?: ReplayProposal;
  createdAt: string;
  sessionId: string;
  repoId: string;
  workflowId: string;
  taskId: string;
  runId: string;
  threadId: string | null;
  dispatchId: string;
  project: string;
  title: string;
  failure: string;
  limit: string;
  lane: string;
  candidates: number;
  counts: Record<string, number>;
  remaining: number;
}

export interface NativeUsageRow {
  role: string;
  cli: string;
  model: string | null;
  attested: number;
  attempts: number;
  unsettled: number;
  failed: number;
  milliseconds: number | null;
  observedResponses: number | null;
  providerRetries: number | null;
  withInput: number;
  withOutput: number;
  withCache: number;
  withReasoning: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  costUSD: number | null;
}
export interface ProjectNativeUsage {
  rows: NativeUsageRow[];
  limits: {attempts: number; tokens: number};
}
