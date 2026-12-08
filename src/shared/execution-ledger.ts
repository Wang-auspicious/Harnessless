export interface ExecutionRunLogEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly level: 'info' | 'pass' | 'warn' | 'error' | 'repair' | 'ci';
  readonly phase: string;
  readonly actor: string;
  readonly command?: string;
  readonly exitCode?: number;
  readonly durationMs?: number;
  readonly summary: string;
  readonly detail?: string;
}

export interface TaskSubNodeSpec {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly stageLabel: string;
  readonly stageTone:
    'ingest' | 'generate' | 'followup' | 'verify' | 'review' | 'schedule';
  readonly status:
    | 'done'
    | 'running'
    | 'failed'
    | 'paused'
    | 'awaiting_human'
    | 'pending'
    | 'skipped';
  readonly metricLabel: string;
  readonly durationLabel: string;
  readonly brand: 'codex' | 'pi' | 'code' | 'master';
  readonly col: number;
  readonly row: number;
  readonly designedBy: string;
  readonly designedAtStage: string;
  readonly checkpointId?: string | null;
  readonly inputRows: readonly {
    readonly key: string;
    readonly value: string;
    readonly status?: 'ok' | 'warn' | 'error' | 'muted';
  }[];
  readonly outputRows: readonly {
    readonly key: string;
    readonly value: string;
    readonly status?: 'ok' | 'warn' | 'error' | 'muted';
  }[];
  readonly diffSummary?: string | null;
  readonly runLogs: readonly ExecutionRunLogEntry[];
}

export interface TaskSubEdgeSpec {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly label?: string;
  readonly active: boolean;
}

export interface TaskExecutionLedgerItem {
  readonly taskId: string;
  readonly title: string;
  readonly designedBy: string;
  readonly designedAtStage: string;
  readonly designRationale: string;
  readonly executor: string;
  readonly durationLabel: string;
  readonly subNodes: readonly TaskSubNodeSpec[];
  readonly subEdges: readonly TaskSubEdgeSpec[];
}

export interface CiJobReceipt {
  readonly id: string;
  readonly name: string;
  readonly stage: 'lint' | 'typecheck' | 'build' | 'regression' | 'security';
  readonly command: string;
  readonly status: 'passed' | 'failed' | 'pending';
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly ranAt: string;
  readonly summary: string;
  readonly outputExcerpt?: string;
}

export interface ChangeExecutionLedger {
  readonly version: 1;
  readonly changeId: string;
  readonly project: string;
  readonly generatedByStage: string;
  readonly updatedAt: string;
  readonly ciSummary: {
    readonly status: 'passed' | 'failed' | 'pending';
    readonly pipelineName: string;
    readonly commitSha: string;
    readonly totalDurationMs: number;
    readonly jobs: readonly CiJobReceipt[];
  };
  readonly testTotals: {
    readonly passed: number;
    readonly total: number;
  };
  readonly tasks: Readonly<Record<string, TaskExecutionLedgerItem>>;
}
