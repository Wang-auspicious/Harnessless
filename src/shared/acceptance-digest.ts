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
  readonly beforeRelPath?: string;
  readonly beforeCaption?: string;
  readonly viewport?: 'desktop' | 'mobile';
  readonly theme?: 'light' | 'dark';
  readonly status?: 'passed' | 'failed' | 'pending';
  readonly group?: string;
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

const NOISE_TITLE_OR_SOURCE_RE =
  /(?:隔离运行记录|探活|心跳|协议自修复|内部重试|自动重试|isolated[\s_-]*run|health[\s_-]*check|liveness|heartbeat|protocol[\s_-]*repair|auto[\s_-]*retry)/i;
const PURE_RETRY_TITLE_RE =
  /^(?:(?:第\s*\d+\s*[轮次]|Run\s+\d+)\s*·\s*)?(?:失败|中断|取消|Failed|Interrupted|Cancelled)?\s*(?:·\s*)?(?:重试|retry|探活|ping|probe)(?:\s*#?\d+)?$/i;
const ARCHIVE_LOG_HEADING_RE =
  /^(?:工具和授权记录|Tool and approval log)\s*$/im;
const TRIVIAL_BODY_RE =
  /^(?:重试|retry|探活|ping|ok|pong|heartbeat|done|empty|无输出|\s|[-—·.:!?，。])*$/i;

export function isLowSignalArchivedRun(run: ArchivedProjectRun): boolean {
  const title = (run.title ?? '').trim();
  const source = (run.source ?? '').trim();
  const text = (run.text ?? '').trim();
  if (!text) return true;
  if (
    NOISE_TITLE_OR_SOURCE_RE.test(title) ||
    NOISE_TITLE_OR_SOURCE_RE.test(source)
  ) {
    return true;
  }
  if (PURE_RETRY_TITLE_RE.test(title)) {
    return true;
  }
  const bodyBeforeLog = text.split(ARCHIVE_LOG_HEADING_RE, 2)[0]?.trim() ?? '';
  if (!bodyBeforeLog || TRIVIAL_BODY_RE.test(bodyBeforeLog)) {
    return true;
  }
  return false;
}

export function filterHighSignalArchivedRuns(
  runs: readonly ArchivedProjectRun[],
): ArchivedProjectRun[] {
  return runs.filter(run => !isLowSignalArchivedRun(run));
}
