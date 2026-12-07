export type SignalSource =
  | 'human_chat'
  | 'github_pr'
  | 'github_issue'
  | 'ci_alert'
  | 'runtime_alert'
  | 'workstream_loop'
  | 'post_merge_regression';

export type SignalSeverity = 'low' | 'medium' | 'high' | 'critical';
export type SignalEntryMode = 'interactive' | 'workstream';
export type SignalStatus = 'queued' | 'claimed' | 'resolved' | 'dismissed';

export interface FoundationSignal {
  readonly id: string;
  readonly source: SignalSource;
  readonly projectPath: string;
  readonly projectName: string;
  readonly severity: SignalSeverity;
  readonly entryMode: SignalEntryMode;
  readonly title: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly dedupeKey: string;
  readonly occurrences: number;
  readonly status: SignalStatus;
  readonly claimedBy: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BrownfieldOnboardingReport {
  readonly workspacePath: string;
  readonly projectName: string;
  readonly isGitRepo: boolean;
  readonly packageManager: string;
  readonly specRootRel: string;
  readonly detectedDocs: readonly string[];
  readonly detectedWorkflows: readonly string[];
  readonly buildCommands: readonly string[];
  readonly testCommands: readonly string[];
  readonly createdFiles: readonly string[];
  readonly existingFilesPreserved: readonly string[];
  readonly durationMs: number;
}

export interface SelfContainedDecisionPacket {
  readonly id: string;
  readonly projectPath: string;
  readonly title: string;
  readonly background: string;
  readonly scope: string;
  readonly recommendedOption: string;
  readonly alternatives: readonly {
    readonly id: string;
    readonly label: string;
    readonly tradeoff: string;
  }[];
  readonly safeDefaultAction: string;
  readonly slaExpiresAt: string;
  readonly status: 'open' | 'stale' | 'resolved';
  readonly chosenOption: string | null;
  readonly resolvedBy: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

export interface PreferenceCalibrationRecord {
  readonly id: string;
  readonly botId: string;
  readonly mode: 'ab_choice' | 'rating_1_4';
  readonly prompt: string;
  readonly chosenLabel: string;
  readonly rating?: number;
  readonly distilledRule: string;
  readonly memoryFilePath: string;
  readonly decisionsFilePath?: string;
  readonly recordedAt: string;
}

export interface OwnershipLineageEntry {
  readonly changeId: string;
  readonly signals: readonly FoundationSignal[];
  readonly decisions: readonly SelfContainedDecisionPacket[];
  readonly commits: readonly {
    readonly sha: string;
    readonly subject: string;
    readonly authoredAt: string;
  }[];
  readonly evidenceIds: readonly string[];
  readonly riskLevel: 'Low' | 'Medium' | 'High' | 'Unknown';
}
