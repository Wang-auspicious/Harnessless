import type {ConsistencyGateReport} from '../main/spec-workflow/doc-consistency-gate.ts';
import type {
  ReqOpenQuestion,
  ReqRequirementSpec,
} from '../main/spec-workflow/req-lead-orchestrator.ts';

export type SpecWorkflowStatus =
  | 'grounding'
  | 'drafting'
  | 'reviewing'
  | 'awaiting_human'
  | 'changes_requested'
  | 'ready_to_freeze'
  | 'frozen'
  | 'drifted'
  | 'handed_off';

export interface GroundingEvidenceItem {
  readonly id: string;
  readonly category: 'structure' | 'stack' | 'docs' | 'tests' | 'vcs';
  readonly path: string;
  readonly summary: string;
}

export interface StructureProbeResult {
  readonly topDirs: readonly string[];
  readonly sourceRoots: readonly string[];
  readonly configFiles: readonly string[];
}

export interface StackProbeResult {
  readonly packageTooLarge?: boolean;
  readonly ecosystem: string;
  readonly packageName: string | null;
  readonly scripts: Readonly<Record<string, string>>;
  readonly keyDependencies: readonly string[];
}

export interface DocsBaselineProbeResult {
  readonly hasConstraints: boolean;
  readonly hasContext: boolean;
  readonly hasDecisions: boolean;
  readonly hasHandoff: boolean;
  readonly hasAgentsGuide: boolean;
  readonly hasReadme: boolean;
  readonly existingSpecs: readonly string[];
  readonly existingChanges: readonly string[];
}

export interface TestsVcsProbeResult {
  readonly statusUnavailable?: boolean;
  readonly bootstrapReadmeSha256?: string | null;
  readonly otherFileCount?: number;
  readonly testDirs: readonly string[];
  readonly testFileCount: number;
  readonly isGitRepo: boolean;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly dirtyCount: number;
}

export interface CodebaseGroundingReport {
  readonly workspacePath: string;
  readonly projectName: string;
  readonly collectedAt: string;
  readonly durationMs: number;
  readonly probes: {
    readonly structure: StructureProbeResult;
    readonly stackAndScripts: StackProbeResult;
    readonly docsAndBaseline: DocsBaselineProbeResult;
    readonly testsAndVcs: TestsVcsProbeResult;
  };
  readonly evidenceItems: readonly GroundingEvidenceItem[];
  readonly risks: readonly string[];
}

export interface SpecCritiqueFinding {
  readonly annotationId?: string;
  readonly id: string;
  readonly round: number;
  readonly severity: 'blocking' | 'required' | 'advisory';
  readonly contract?: {
    category: string;
    requirement: string;
    evidence: string;
    counterexample: string;
    impact: string;
    reason: string;
    fix: string;
    closure: string;
    owner: string;
  };
  readonly delivery?: {
    task: string;
    test: string;
    commit: string;
    job: string;
    ranAt: string;
  };
  readonly authorBotId: string;
  readonly authorBotName: string;
  readonly modelLabel: string;
  readonly targetDoc: string;
  readonly summary: string;
  readonly citation: string | null;
  readonly status: 'open' | 'resolved';
  readonly resolution: string | null;
  readonly createdAt: string;
}

export interface SpecReviewParticipant {
  readonly botId: string;
  readonly botName: string;
  readonly role: string;
  readonly modelLabel: string;
  readonly vendorFamily: string;
}

export interface ChiefReviewDecision {
  readonly actor: 'chief-supervisor';
  readonly verdict: 'accept' | 'repair';
  readonly decidedAt: string;
  readonly reviewDigest: string;
  readonly originalBlockers: number;
  readonly findings: readonly {
    readonly id: string;
    readonly quote: string;
    readonly reason: string;
  }[];
}

export interface SpecReviewRound {
  readonly chiefDecision?: ChiefReviewDecision;
  readonly panelComplete?: boolean;
  readonly authorEdits?: Readonly<
    Record<
      string,
      {
        digest: string;
        count: number;
        requestedFindings?: readonly string[];
        inputDigests?: Readonly<Record<string, string>>;
      }
    >
  >;
  readonly annotationMessageId?: string;
  readonly citationRecheck?: {
    readonly botId: string;
    readonly messageId: string;
    readonly annotationIds: readonly string[];
    readonly additional?: readonly {
      botId: string;
      annotationIds: readonly string[];
    }[];
  };
  readonly round: number;
  readonly reviewStage?: 'spec' | 'tasks_and_test' | 'full';
  readonly documentDigest?: string;
  readonly specDigest?: string;
  readonly requirementDigest?: string;
  readonly effectiveDigest?: string;
  readonly sourceCheck?: {
    readonly token: string;
    readonly verdict: 'OK' | 'GAP';
    readonly actualModel: string;
    readonly sessionId: string;
    readonly operationId: string;
  };
  readonly baseline?: readonly {file: string; content: string}[];
  readonly diagnostics?: {
    mode: 'focused' | 'complete';
    basisRound?: number;
    scopeReason?: string;
    affected?: string[];
    reopened?: string[];
    expanded?: string[];
    recovery?: string;
    unresolved?: number;
    changed: string[];
    added: number;
    closed: number;
    resolvedBlockers?: string[];
    repairTarget?: {
      annotationId: string;
      requirement: string;
      source: string;
      file: string;
      line: number;
      findingId: string;
    };
    boundConflict?: {
      annotationId: string;
      file: string;
      line: number;
      confirmedBy: string;
      capacity: number;
      minima: number[];
    };
    duplicates: number;
    missing: string[];
    invalid: string[];
    stalled: boolean;
    elapsedMs: number;
    upstream: string[];
  };
  readonly groupId: string;
  readonly threadId: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly participants: readonly SpecReviewParticipant[];
  readonly crossVendor: boolean;
  readonly reassessment?: {
    readonly previousOutcome: 'partial';
    readonly messageId: string;
    readonly assessedAt: string;
    readonly reason: 'vendor-policy';
  };
  readonly outcome: 'approved' | 'changes_requested' | 'partial';
  readonly blockingCount: number;
  readonly advisoryCount: number;
  readonly acceptanceDigest?: string;
  readonly replies: readonly {
    readonly botId: string;
    readonly botName: string;
    readonly modelLabel: string;
    readonly status: 'completed' | 'failed' | 'quiet';
    readonly excerpt: string;
    readonly error?: string | null;
  }[];
}

export interface SpecFrozenFileDigest {
  readonly relPath: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface UserInputVersion {
  readonly messageId: string;
  readonly receivedAt: string;
  readonly sha256: string;
  readonly version: number;
  readonly amendment?: string;
}
export interface UserInputHistory {
  readonly sessionId: string;
  readonly channelId: string;
  readonly versions: readonly UserInputVersion[];
  readonly digest: string;
}

export interface SpecFreezeManifest {
  readonly sourceDigest?: string;
  readonly effectiveDigest?: string;
  readonly frozenAt: string;
  readonly changeDir: string;
  readonly reviewRound: number;
  readonly consistencySummary: string;
  readonly files: readonly SpecFrozenFileDigest[];
}

export interface SpecFreezeIntegrity {
  readonly ok: boolean;
  readonly status: 'not_frozen' | 'intact' | 'drifted';
  readonly checkedAt: string;
  readonly missingFiles: readonly string[];
  readonly modifiedFiles: readonly string[];
  readonly consistencyOk: boolean;
  readonly summary: string;
}

export interface RequirementSpecWorkflow {
  readonly projectIdentity?: {
    readonly root: string;
    readonly directoryId: string;
    readonly birth: string;
    readonly gitId: string | null;
  };
  readonly repoId?: string;
  readonly triage?: import('../main/spec-workflow/blast-radius-triage.ts').BlastRadiusTriageResult;
  readonly id: string;
  readonly changeId: string;
  readonly workspacePath: string;
  readonly projectName: string;
  readonly rawRequest: string;
  readonly userInput?: UserInputHistory;
  readonly modules: readonly string[];
  readonly status: SpecWorkflowStatus;
  readonly grounding: CodebaseGroundingReport;
  readonly requirements: readonly ReqRequirementSpec[];
  readonly acceptancePlan?: unknown;
  readonly runtimeEnvSetup: string;
  readonly nonGoals: readonly string[];
  readonly openQuestions: readonly ReqOpenQuestion[];
  readonly pendingAnnotationFreeze?: string;
  readonly humanConfirmed: boolean;
  readonly reviewGroupId: string | null;
  readonly revisionDigest?: string;
  readonly reviewRounds: readonly SpecReviewRound[];
  readonly critiqueFindings: readonly SpecCritiqueFinding[];
  readonly generatedFiles: readonly string[];
  readonly derivedTaskCards?: Readonly<Record<string, string>>;
  readonly importedPackage?: boolean;
  readonly consistencyReport: ConsistencyGateReport | null;
  readonly freezeManifest: SpecFreezeManifest | null;
  readonly integrity: SpecFreezeIntegrity | null;
  readonly lastReviewError?: string;
  readonly pendingReview?: {
    readonly messageId: string;
    readonly requestDigest: string;
    readonly startedAt: string;
  };
  readonly pendingReceipt?: {
    readonly runId: string;
    readonly updates: readonly {relPath: string; content: string}[];
  };
  readonly taskBindings?: readonly {
    code: string;
    taskId: string;
    frozenAt: string;
  }[];
  readonly handedOffTaskIds: readonly string[];
  readonly handedOffAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const SAFE_CHANGE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,80}$/;

export function validateChangeId(raw: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    !SAFE_CHANGE_ID_RE.test(trimmed)
  ) {
    throw new Error(
      `Invalid changeId "${raw}". Must match ${SAFE_CHANGE_ID_RE.source} without path separators or "..".`,
    );
  }
  return trimmed;
}

export function slugifyWorkflowChangeId(raw: string): string {
  const date = new Date().toISOString().slice(0, 10);
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return `chg-${date}-${slug || 'spec'}`;
}

export function inferModelVendorFamily(modelLabel: string): string {
  const lower = modelLabel.toLowerCase();
  if (lower.includes('deepseek')) return 'deepseek';
  if (lower.includes('glm') || lower.includes('zhipu')) return 'glm';
  if (lower.includes('claude') || lower.includes('anthropic'))
    return 'anthropic';
  if (lower.includes('gemini') || lower.includes('google')) return 'google';
  if (
    lower.includes('gpt') ||
    lower.includes('codex') ||
    lower.includes('openai')
  )
    return 'openai';
  if (lower.includes('qwen')) return 'qwen';
  if (lower.includes('minimax')) return 'minimax';
  return 'unknown';
}

export function detectCrossVendorCoverage(
  participants: readonly Pick<SpecReviewParticipant, 'vendorFamily'>[],
): boolean {
  const families = new Set(
    participants
      .map(p => p.vendorFamily.trim().toLowerCase())
      .filter(f => f.length > 0 && f !== 'unknown'),
  );
  return families.size >= 2;
}

// Matches real LLM bullet/numbered/bold/backtick critique lines in English or Chinese:
// e.g. `` `[BLOCKING] [spec.md]` ... ``, `- **[BLOCKING]** [spec.md] ...`, `1. [ADVISORY] (test.md) ...`, `- [阻塞] [prd.md] ...`
const FINDING_LINE_RE =
  /^\s*(?:#{1,4}\s*)?(?:(?:[-*•]|\d+[.)])\s*)?[`*_]{0,3}\[(VETO|BLOCKING|REQUIRED|ADVISORY|否决|阻塞|阻断|建议)\][`*_]{0,3}(?:\s*[`*_]{0,3}[[(]([^\]()]+)[\])][`*_]{0,3})?[`*_]{0,3}(?:[:：\s—–-]+)(.+)$/iu;

const CITATION_RE =
  /`([^`\s]+(?:\.[a-z0-9]+(?::\d+(?:-\d+)?)?))`|\b((?:src|docs|tests|app|packages)\/[^\s,;)]+)/i;

export function critiqueFields(text: string) {
  const fields: string[] = [];
  let start = 0;
  let ticks = 0;
  for (let i = 0; i < text.length; i++) {
    if (!ticks && text[i] === '\\') {
      i++;
    } else if (text[i] === '`') {
      const first = i;
      while (text[i + 1] === '`') i++;
      const width = i - first + 1;
      if (!ticks) ticks = width;
      else if (ticks === width) ticks = 0;
    } else if (!ticks && text[i] === '|') {
      fields.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (ticks) return [];
  fields.push(text.slice(start).trim());
  return fields;
}

export function parseBotCritiqueReply(input: {
  readonly round: number;
  readonly authorBotId: string;
  readonly authorBotName: string;
  readonly modelLabel: string;
  readonly replyText: string;
  readonly nextIndex: () => number;
  readonly timestamp: string;
}): SpecCritiqueFinding[] {
  const findings: SpecCritiqueFinding[] = [];
  const lines = input.replyText.split(/\r?\n/);

  for (const line of lines) {
    const match = FINDING_LINE_RE.exec(line);
    if (!match) continue;
    const rawTag = match[1]!.toUpperCase();
    const isVeto = rawTag === 'VETO' || rawTag === '否决';
    const severity =
      isVeto || rawTag === 'BLOCKING' || rawTag === '阻塞' || rawTag === '阻断'
        ? 'blocking'
        : rawTag === 'REQUIRED'
          ? 'required'
          : 'advisory';
    const rawTarget = (match[2] ?? '').trim();
    const rawSummary = match[3]!.replace(/^\*{1,2}\s*/, '').trim();
    if (!rawSummary) continue;
    const summary = isVeto ? `[VETO] ${rawSummary}` : rawSummary;

    const citationMatch = CITATION_RE.exec(summary);
    const citation = citationMatch?.[1] ?? citationMatch?.[2] ?? null;
    const targetDoc =
      rawTarget ||
      (/\b(proposal|prd|design|spec|tasks|test|evidence)\.md\b/i.exec(
        summary,
      )?.[0] ??
        'spec.md');

    const fields = critiqueFields(rawSummary);
    const [
      category,
      requirement,
      evidence,
      counterexample,
      impact,
      reason,
      fix,
      closure,
      owner,
    ] = fields;
    const contract =
      fields.length === 9 &&
      category &&
      [
        'business',
        'technical',
        'boundary',
        'test',
        'verification',
        'risk',
      ].includes(category) &&
      requirement &&
      evidence &&
      counterexample &&
      impact &&
      reason &&
      fix &&
      closure &&
      owner
        ? {
            category,
            requirement,
            evidence,
            counterexample,
            impact,
            reason,
            fix,
            closure,
            owner,
          }
        : undefined;
    findings.push({
      ...(contract ? {contract} : {}),
      id: `CRIT-R${input.round}-${input.nextIndex()}`,
      round: input.round,
      severity,
      authorBotId: input.authorBotId,
      authorBotName: input.authorBotName,
      modelLabel: input.modelLabel,
      targetDoc,
      summary,
      citation,
      status: 'open',
      resolution: null,
      createdAt: input.timestamp,
    });
  }

  return findings;
}
