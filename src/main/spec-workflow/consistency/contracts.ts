import type {ArtifactRef, ExecutionMode} from '../../../shared/v3-types.ts';

export const CONSISTENCY_POLICY = 'engineering-consistency/1';
export type ConsistencyDecision =
  'PASS' | 'FAIL' | 'REVIEW_REQUIRED' | 'BLOCKED' | 'NOT_RUN';
export type ConsistencyPhase = 'baseline' | 'pre_coding';

export interface ConsistencyFinding {
  id: string;
  category: 'structure' | 'semantic' | 'source' | 'evidence';
  severity: 'blocking' | 'warning' | 'info';
  evidenceRefs: readonly string[];
  description: string;
  owner:
    | 'requirements'
    | 'software_design'
    | 'dev_lead'
    | 'pm'
    | 'qa_lead'
    | 'human';
  action: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface ConsistencyReport {
  phase: ConsistencyPhase;
  decision: ConsistencyDecision;
  policy: string;
  executionMode: ExecutionMode;
  fingerprint: string;
  checkedAt: string;
  documents: readonly ArtifactRef[];
  sourceRevisions: Readonly<Record<string, string | null>>;
  structural: 'PASS' | 'FAIL' | 'NOT_RUN';
  semantic: 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_RUN';
  findings: readonly ConsistencyFinding[];
  limits: readonly string[];
  planningFailure?: 'qa_lead';
  revisionFeedback?: string;
}
