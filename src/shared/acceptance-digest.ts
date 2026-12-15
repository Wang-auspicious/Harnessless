import type {DocAnnotationGateStatus} from './doc-review-annotations.ts';
import type {ChangeExecutionLedger} from './execution-ledger.ts';

export interface ChangeDigestItem {
  readonly filePath: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed' | 'existing';
  readonly previousPath?: string;
  readonly addedLines: number;
  readonly deletedLines: number;
  readonly summary: string;
  readonly reqTag?: string;
}

export interface ChangeDigestGroup {
  readonly category: string;
  readonly items: readonly ChangeDigestItem[];
}

export interface LiveAcceptanceProbeEntry {
  readonly id: string;
  readonly title: string;
  readonly kind: 'ui_browser' | 'agent_runtime' | 'cli_api' | 'unit_gate';
  readonly command?: string;
  readonly status: 'passed' | 'failed' | 'pending';
  readonly exitCode?: number | null;
  readonly durationMs?: number;
  readonly outputExcerpt?: string;
  readonly ranAt?: string;
}

export interface AcceptanceEvidenceDoc {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly filePath: string;
  readonly exists: boolean;
}

export interface AcceptanceVisualArtifact {
  readonly id: string;
  readonly fileName: string;
  readonly relPath: string;
  readonly caption: string;
  readonly widthHint?: string;
}

export interface AcceptanceCheckRow {
  readonly id: string;
  readonly label: string;
  readonly status: 'passed' | 'failed' | 'pending' | 'confirm_required';
  readonly statusText: string;
  readonly probeId?: string;
}

export interface AcceptanceBlockerItem {
  readonly id: string;
  readonly severity: 'veto' | 'blocking';
  readonly revisionPinId?: string;
  readonly annotation?: {
    readonly createdAt: string;
    readonly proposedFix: string;
    readonly needsDecision: boolean;
    readonly priorVersion: boolean;
  };
  readonly title: string;
  readonly author: string;
  readonly filePath?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
}

export interface ArchivedProjectRun {
  readonly title: string;
  readonly startedAt: string;
  readonly source: string;
  readonly text: string;
}

export interface AcceptanceDigestPayload {
  readonly hasRunArchive?: boolean;
  readonly projectName: string;
  readonly changeId: string | null;
  readonly changeIds: readonly string[];
  readonly workspacePath: string;
  readonly isGitRepo: boolean;
  readonly branch: string;
  readonly headSha: string;
  readonly sourceLabel: string;
  readonly annotationGate: DocAnnotationGateStatus;
  readonly groups: readonly ChangeDigestGroup[];
  readonly totalFiles: number;
  readonly liveProbes: readonly LiveAcceptanceProbeEntry[];
  readonly runnableProbes: readonly {
    readonly id: string;
    readonly label: string;
    readonly command: string;
    readonly kind: LiveAcceptanceProbeEntry['kind'];
  }[];
  readonly evidenceDocs: readonly AcceptanceEvidenceDoc[];
  readonly visualArtifacts: readonly AcceptanceVisualArtifact[];
  readonly overviewChecks: readonly AcceptanceCheckRow[];
  readonly openBlockers: readonly AcceptanceBlockerItem[];
  readonly humanConfirmItems: readonly string[];
  readonly autoTestSummary: {
    readonly passed: number;
    readonly total: number;
  };
  readonly objectiveSummary: {
    readonly passed: number;
    readonly total: number;
  };
  readonly ciSummary?: ChangeExecutionLedger['ciSummary'] | null;
  readonly markdownTemplate: string;
}

export function validTestCounts(passed: number, total: number) {
  return (
    Number.isSafeInteger(passed) &&
    Number.isSafeInteger(total) &&
    passed >= 0 &&
    total >= passed
  );
}
